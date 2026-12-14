//! Checkpoint 内容寻址快照引擎（技术文档 §3.1.4）。
//!
//! - 修改型工具执行前，由 Host 触发：对目标文件计算 `blake3` 哈希，
//!   按内容寻址存入 `$DSH_HOME/checkpoints/<session_id>/objects/`，
//!   并写一份 `manifest.json`（checkpointId → [{ path, hash, size }]）；
//! - `/rewind` 时按 manifest 把对象库内容写回工作区，毫秒级恢复，
//!   不污染用户本地的 `git stash` / `git log`。

use crate::diff::atomic_write;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use napi::{Error, Result};
use serde::{Deserialize, Serialize};

fn err(msg: impl Into<String>) -> Error {
    Error::from_reason(msg.into())
}

#[derive(Serialize, Deserialize)]
struct ManifestEntry {
    /// 拍摄时的绝对路径
    path: String,
    /// blake3 内容哈希（内容寻址主键）
    hash: String,
    size: u64,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    checkpoint_id: String,
    created_at_ms: u64,
    entries: Vec<ManifestEntry>,
}

fn validate_id(id: &str) -> Result<()> {
    if id.is_empty()
        || id.ends_with('.')
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
    {
        return Err(err("无效的会话或快照 ID"));
    }
    Ok(())
}

fn checkpoints_root(session_id: &str) -> Result<PathBuf> {
    validate_id(session_id)?;
    let base = std::env::var("DSH_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir().join("dsh"));
    Ok(base.join("checkpoints").join(session_id))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn manifest_path(root: &Path, checkpoint_id: &str) -> PathBuf {
    root.join("manifests").join(format!("{checkpoint_id}.json"))
}

// 同一哈希只发布一次。Windows 竞争写入的错误码并不固定，按最终内容判断。
fn store_object(objects: &Path, hash: &str, bytes: &[u8]) -> io::Result<()> {
    let path = objects.join(hash);
    if !path.try_exists()? {
        let mut tmp = tempfile::NamedTempFile::new_in(objects)?;
        tmp.write_all(bytes)?;
        tmp.as_file().sync_all()?;
        match tmp.persist_noclobber(&path) {
            Ok(_) => return Ok(()),
            Err(e) if !path.try_exists()? => return Err(e.error),
            Err(_) => (),
        }
    }
    if fs::read(path)? != bytes {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "快照对象完整性校验失败",
        ));
    }
    Ok(())
}

/// 创建快照：对 paths 中每个存在的文件计算 blake3 并复制到对象库。
/// 返回可排序的 checkpointId，即使同一毫秒创建多份相同快照也互不覆盖。
#[napi(js_name = "createCheckpoint")]
pub async fn create_checkpoint(session_id: String, paths: Vec<String>) -> Result<String> {
    tokio::task::spawn_blocking(move || {
        let root = checkpoints_root(&session_id)?;
        let objects = root.join("objects");
        fs::create_dir_all(&objects)
            .and_then(|_| fs::create_dir_all(root.join("manifests")))
            .map_err(|e| err(format!("创建 checkpoint 目录失败: {e}")))?;

        let mut entries = Vec::new();
        for p in &paths {
            let path = std::path::absolute(p).map_err(|e| err(e.to_string()))?;
            if !path.is_file() {
                continue; // 新增文件尚无内容，无需备份
            }
            let bytes = fs::read(&path).map_err(|e| err(format!("读取 {p} 失败: {e}")))?;
            let hash = blake3::hash(&bytes).to_hex().to_string();
            store_object(&objects, &hash, &bytes)
                .map_err(|e| err(format!("写入对象库失败: {e}")))?;
            entries.push(ManifestEntry {
                path: path
                    .into_os_string()
                    .into_string()
                    .map_err(|_| err("路径不是 UTF-8"))?,
                hash,
                size: bytes.len() as u64,
            });
        }

        static SEQ: AtomicU64 = AtomicU64::new(0);
        let stamp = now_ms();
        let checkpoint_id = format!(
            "{stamp}-{:016x}-{}",
            SEQ.fetch_add(1, Ordering::Relaxed),
            std::process::id()
        );
        let manifest = Manifest {
            checkpoint_id: checkpoint_id.clone(),
            created_at_ms: stamp,
            entries,
        };
        let json = serde_json::to_string_pretty(&manifest)
            .map_err(|e| err(format!("序列化 manifest 失败: {e}")))?;
        atomic_write(&manifest_path(&root, &checkpoint_id), json.as_bytes())
            .map_err(|e| err(format!("写入 manifest 失败: {e}")))?;
        Ok(checkpoint_id)
    })
    .await
    .map_err(|e| Error::from_reason(format!("createCheckpoint 任务失败: {e}")))?
}

/// 恢复快照：按 manifest 把对象库内容写回原路径，返回已恢复的文件列表。
#[napi(js_name = "restoreCheckpoint")]
pub async fn restore_checkpoint(session_id: String, checkpoint_id: String) -> Result<Vec<String>> {
    tokio::task::spawn_blocking(move || {
        let root = checkpoints_root(&session_id)?;
        validate_id(&checkpoint_id)?;
        let json = fs::read_to_string(manifest_path(&root, &checkpoint_id))
            .map_err(|e| err(format!("checkpoint {checkpoint_id} 不存在或不可读: {e}")))?;
        let manifest: Manifest =
            serde_json::from_str(&json).map_err(|e| err(format!("manifest 解析失败: {e}")))?;
        if manifest.checkpoint_id != checkpoint_id {
            return Err(err("manifest checkpointId 与请求不匹配"));
        }

        let mut verified = Vec::new();
        for entry in &manifest.entries {
            let object_path = root.join("objects").join(&entry.hash);
            if entry.hash.len() != 64 || !entry.hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(err(format!("checkpoint 对象哈希非法: {}", entry.hash)));
            }
            let bytes = fs::read(&object_path)
                .map_err(|e| err(format!("读取快照对象 {} 失败: {e}", entry.hash)))?;
            if bytes.len() as u64 != entry.size
                || blake3::hash(&bytes).to_hex().as_str() != entry.hash
            {
                return Err(err(format!("快照对象 {} 完整性校验失败", entry.hash)));
            }
            let target = Path::new(&entry.path);
            if !target.is_absolute() {
                return Err(err(format!("快照目标路径必须是绝对路径: {}", entry.path)));
            }
            verified.push((target, bytes));
        }
        // 先校验所有对象，后续对象损坏时不能提前覆盖前面的文件。
        let mut restored = Vec::new();
        for (target, bytes) in verified {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| err(format!("创建恢复目录失败: {e}")))?;
            }
            atomic_write(target, &bytes)
                .map_err(|e| err(format!("恢复 {} 失败: {e}", target.display())))?;
            restored.push(target.to_string_lossy().into_owned());
        }
        Ok(restored)
    })
    .await
    .map_err(|e| Error::from_reason(format!("restoreCheckpoint 任务失败: {e}")))?
}

/// 列出某会话全部 checkpointId（按创建时间升序），供 `/rewind` 交互选择。
#[napi(js_name = "listCheckpoints")]
pub async fn list_checkpoints(session_id: String) -> Result<Vec<String>> {
    tokio::task::spawn_blocking(move || {
        let dir = checkpoints_root(&session_id)?.join("manifests");
        let mut ids: Vec<String> = fs::read_dir(&dir)
            .map(|rd| {
                rd.flatten()
                    .filter_map(|e| {
                        e.file_name()
                            .to_str()
                            .and_then(|n| n.strip_suffix(".json").map(String::from))
                    })
                    .collect()
            })
            .unwrap_or_default();
        ids.sort();
        Ok(ids)
    })
    .await
    .map_err(|e| Error::from_reason(format!("listCheckpoints 任务失败: {e}")))?
}
