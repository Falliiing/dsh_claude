//! 精确编辑与 Diff 引擎（技术文档 §3.1.2）。
//!
//! 对齐 Claude Code `Edit` 工具语义：
//! 1. 唯一匹配校验 —— 0 处或（非 replace_all 时）多处匹配一律拒绝写入并返回上下文；
//! 2. 原子写入 —— 先写临时文件再 `rename`，杜绝写一半崩溃留下损坏文件；
//! 3. 基于 `similar` 输出 Unified Hunk 与词内高亮区间。

use std::fs;
use std::io::Write;
use std::path::Path;

use napi::{Error, Result, Status};
use serde::Serialize;
use similar::{ChangeTag, TextDiff};

fn err(msg: impl Into<String>) -> Error {
    Error::new(Status::GenericFailure, msg.into())
}

#[derive(Serialize, Clone)]
#[napi(object)]
pub struct DiffLine {
    /// 'context' | 'add' | 'del'
    pub r#type: String,
    pub content: String,
    /// 词级高亮区间 [start, end)（JS UTF-16 下标），仅 add/del 行携带
    pub highlights: Option<Vec<(u32, u32)>>,
}

#[derive(Serialize)]
#[napi(object)]
pub struct DiffHunk {
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<DiffLine>,
}

/// 由新旧文本生成结构化 Hunk 数组（上下文 3 行，与 Claude Code 展示习惯一致）。
pub fn build_hunks(old_text: &str, new_text: &str) -> Vec<DiffHunk> {
    let diff = TextDiff::from_lines(old_text, new_text);
    let mut hunks = Vec::new();

    for group in diff.grouped_ops(3) {
        // as_tag_tuple: (tag, old_range, new_range)
        let first = group.first().unwrap().as_tag_tuple();
        let last = group.last().unwrap().as_tag_tuple();
        let mut hunk = DiffHunk {
            old_start: first.1.start as u32 + 1,
            old_lines: (last.1.end - first.1.start) as u32,
            new_start: first.2.start as u32 + 1,
            new_lines: (last.2.end - first.2.start) as u32,
            lines: Vec::new(),
        };
        for op in group {
            for change in diff.iter_inline_changes(&op) {
                let tag = change.tag();
                let content: String = change.iter_strings_lossy().map(|(_, s)| s).collect();
                let highlights = if matches!(tag, ChangeTag::Delete | ChangeTag::Insert) {
                    let spans: Vec<(u32, u32)> = change
                        .iter_strings_lossy()
                        .scan(0u32, |pos, (emphasized, s)| {
                            let start = *pos;
                            *pos += s.trim_end_matches(['\r', '\n']).encode_utf16().count() as u32;
                            Some(emphasized.then_some((start, *pos)))
                        })
                        .flatten()
                        .collect();
                    (!spans.is_empty()).then_some(spans)
                } else {
                    None
                };
                hunk.lines.push(DiffLine {
                    r#type: match tag {
                        ChangeTag::Equal => "context",
                        ChangeTag::Insert => "add",
                        ChangeTag::Delete => "del",
                    }
                    .to_string(),
                    content: content.trim_end_matches(['\r', '\n']).to_string(),
                    highlights,
                });
            }
        }
        hunks.push(hunk);
    }
    hunks
}

/// 同目录唯一临时文件；替换失败保留原文件并自动回收临时文件。
pub(crate) fn atomic_write(path: &Path, content: &[u8]) -> std::io::Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
    tmp.write_all(content)?;
    if let Ok(meta) = path.metadata() {
        tmp.as_file().set_permissions(meta.permissions())?;
    }
    tmp.as_file().sync_all()?;
    tmp.persist(path).map_err(|e| e.error)?;
    Ok(())
}

/// Claude Code 对等 Edit：读取 → 唯一匹配校验 → 原子写入 → 返回结构化 Diff。
/// replace_all=true 时全局替换；否则多处匹配直接报错（由 Host 层转为模型可读的修正提示）。
#[napi(js_name = "atomicEditAndDiff")]
pub async fn atomic_edit_and_diff(
    file_path: String,
    old_str: String,
    new_str: String,
    replace_all: Option<bool>,
) -> Result<Vec<DiffHunk>> {
    tokio::task::spawn_blocking(move || {
        if old_str.is_empty() {
            return Err(err("oldStr 不能为空"));
        }
        let path = Path::new(&file_path);
        let old_text = fs::read_to_string(path)
            .map_err(|e| err(format!("读取文件失败 {file_path}: {e}")))?;

        let matches = old_text.matches(&old_str).count();
        let replace_all = replace_all.unwrap_or(false);
        match matches {
            0 => {
                return Err(err(
                    "old_str 在文件中未找到。请重新 Read 文件确认当前内容（注意缩进与空白）。",
                ))
            }
            n if n > 1 && !replace_all => {
                return Err(err(format!(
                    "old_str 在文件中有 {n} 处匹配，非唯一。请提供更多上下文使其唯一，或设置 replaceAll=true。"
                )))
            }
            _ => {}
        }

        let new_text = if replace_all {
            old_text.replace(&old_str, &new_str)
        } else {
            old_text.replacen(&old_str, &new_str, 1)
        };

        // 原子写入替换后的完整文件内容
        if old_text == new_text {
            return Ok(Vec::new());
        }
        atomic_write(path, new_text.as_bytes()).map_err(|e| err(format!("原子写入失败: {e}")))?;
        Ok(build_hunks(&old_text, &new_text))
    })
    .await
    .map_err(|e| Error::from_reason(format!("atomicEditAndDiff 任务失败: {e}")))?
}
