//! 极速检索与 `@` 文件模糊索引（技术文档 §3.1.1）。
//!
//! - `fast_glob` / `fast_grep`：基于 `ignore`（ripgrep 同源）串行遍历，
//!   在 Tokio 工作线程中执行以避免阻塞 Node.js 主循环，
//!   自动遵守 `.gitignore` / `.dshignore` / 隐藏文件规则；
//! - `rebuild_file_index` + `fuzzy_match_files`：工作区文件路径内存索引 +
//!   `nucleo`（Helix 同款）亚毫秒级模糊匹配，供前端 `@` 补全使用。

use std::path::Path;
use std::sync::{LazyLock, RwLock};

use globset::{Glob, GlobSetBuilder};
use grep_matcher::Matcher as _;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::{sinks::UTF8, BinaryDetection, SearcherBuilder};
use ignore::WalkBuilder;
use napi::{Error, Result, Status};
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use serde::Serialize;

/// 全局文件路径内存索引（相对路径），由 Host 层在插件挂载 / Watcher 事件时重建。
static FILE_INDEX: LazyLock<RwLock<Vec<String>>> = LazyLock::new(|| RwLock::new(Vec::new()));

/// 单条 Grep 命中结果，对齐 `index.d.ts` 的 SearchMatch。
#[derive(Serialize)]
#[napi(object)]
pub struct SearchMatch {
    pub path: String,
    pub line: u32,
    pub column: u32,
    pub content: String,
}

fn invalid(msg: impl Into<String>) -> Error {
    Error::new(Status::InvalidArg, msg.into())
}

/// 工作区授权由调用方负责，内核仅校验根目录存在且可遍历。
fn ensure_within_root(root: &Path) -> Result<()> {
    let canonical = root
        .canonicalize()
        .map_err(|e| invalid(format!("workspaceRoot 无效: {e}")))?;
    if !canonical.is_dir() {
        return Err(invalid("workspaceRoot 必须是已存在的目录"));
    }
    Ok(())
}

fn new_walker(root: &str) -> WalkBuilder {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(true) // 跳过隐藏文件
        .git_ignore(true)
        .git_exclude(true)
        // 不强制要求 git 仓库：非 git 目录下 .gitignore/.dshignore 同样生效
        //（ignore crate 默认 require_git=true，会导致裸目录忽略规则全部失效）
        .require_git(false)
        .add_custom_ignore_filename(".dshignore");
    builder
}

/// Glob 文件检索。pattern 支持 `**`（如 `src/**/*.ts`）。
#[napi(js_name = "fastGlob")]
pub async fn fast_glob(root: String, pattern: String, limit: Option<u32>) -> Result<Vec<String>> {
    tokio::task::spawn_blocking(move || {
        let root_path = Path::new(&root);
        ensure_within_root(root_path)?;

        let glob = Glob::new(&pattern).map_err(|e| invalid(format!("glob 模式非法: {e}")))?;
        let matcher = glob.compile_matcher();
        let limit = limit.unwrap_or(1000) as usize;
        if limit == 0 {
            return Ok(Vec::new());
        }

        let mut results = Vec::new();
        for entry in new_walker(&root).build().flatten() {
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                continue;
            }
            let rel = match entry.path().strip_prefix(root_path) {
                Ok(p) => p.to_string_lossy().replace('\\', "/"),
                Err(_) => continue,
            };
            if matcher.is_match(&rel) {
                results.push(rel);
                if results.len() >= limit {
                    break;
                }
            }
        }
        Ok(results)
    })
    .await
    .map_err(|e| Error::from_reason(format!("fastGlob 任务失败: {e}")))?
}

/// 正则全文检索。glob 可选（如 `*.ts`），max_results 默认 200，截断保护防上下文爆炸。
#[napi(js_name = "fastGrep")]
pub async fn fast_grep(
    root: String,
    regex: String,
    glob: Option<String>,
    max_results: Option<u32>,
) -> Result<Vec<SearchMatch>> {
    tokio::task::spawn_blocking(move || {
        let root_path = Path::new(&root);
        ensure_within_root(root_path)?;

        let matcher = RegexMatcherBuilder::new()
            .build(&regex)
            .map_err(|e| invalid(format!("正则非法: {e}")))?;

        let glob_set = match &glob {
            Some(g) => {
                let mut b = GlobSetBuilder::new();
                b.add(Glob::new(g).map_err(|e| invalid(format!("glob 模式非法: {e}")))?);
                Some(
                    b.build()
                        .map_err(|e| invalid(format!("glob 构建失败: {e}")))?,
                )
            }
            None => None,
        };

        let max = max_results.unwrap_or(200) as usize;
        if max == 0 {
            return Ok(Vec::new());
        }
        let mut results: Vec<SearchMatch> = Vec::new();
        let mut searcher = SearcherBuilder::new()
            .binary_detection(BinaryDetection::quit(0))
            .line_number(true)
            .build();

        for entry in new_walker(&root).build().flatten() {
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                continue;
            }
            let rel = match entry.path().strip_prefix(root_path) {
                Ok(p) => p.to_string_lossy().replace('\\', "/"),
                Err(_) => continue,
            };
            if let Some(gs) = &glob_set {
                if !gs.is_match(&rel) {
                    continue;
                }
            }
            let rel_for_sink = rel.clone();
            let sink = UTF8(|line, content| {
                // Matcher::find 返回 Result<Option<Match>>：单行匹配失败不应中断搜索
                let column = matcher
                    .find(content.as_bytes())
                    .ok()
                    .flatten()
                    .map(|m| (m.start() + 1) as u32)
                    .unwrap_or(1);
                results.push(SearchMatch {
                    path: rel_for_sink.clone(),
                    line: line as u32,
                    column,
                    content: content.trim_end_matches(['\r', '\n']).to_string(),
                });
                Ok::<bool, std::io::Error>(results.len() < max)
            });
            // 二进制文件 / 编码异常直接跳过，不中断整体搜索
            let _ = searcher.search_path(&matcher, entry.path(), sink);
            if results.len() >= max {
                break;
            }
        }
        Ok(results)
    })
    .await
    .map_err(|e| Error::from_reason(format!("fastGrep 任务失败: {e}")))?
}

/// 重建进程内的文件索引，limit 为 0 时清空。
#[napi(js_name = "rebuildFileIndex")]
pub async fn rebuild_file_index(root: String, limit: Option<u32>) -> Result<u32> {
    tokio::task::spawn_blocking(move || {
        let root_path = Path::new(&root);
        ensure_within_root(root_path)?;
        let limit = limit.unwrap_or(50_000) as usize;
        if limit == 0 {
            *FILE_INDEX.write().unwrap() = Vec::new();
            return Ok(0);
        }

        let mut paths = Vec::new();
        for entry in new_walker(&root).build().flatten() {
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                continue;
            }
            if let Ok(rel) = entry.path().strip_prefix(root_path) {
                paths.push(rel.to_string_lossy().replace('\\', "/"));
                if paths.len() >= limit {
                    break;
                }
            }
        }
        let count = paths.len() as u32;
        *FILE_INDEX.write().unwrap() = paths;
        Ok(count)
    })
    .await
    .map_err(|e| Error::from_reason(format!("rebuildFileIndex 任务失败: {e}")))?
}

/// `@` 引用模糊匹配：对内存索引执行 nucleo 打分，返回 Top-K 相对路径。
/// 同步接口（索引在内存中，典型耗时 < 1ms），不阻塞 Event Loop。
#[napi(js_name = "fuzzyMatchFiles")]
pub fn fuzzy_match_files(query: String, limit: Option<u32>) -> Result<Vec<String>> {
    let limit = limit.unwrap_or(20) as usize;
    if limit == 0 {
        return Ok(Vec::new());
    }
    let index = FILE_INDEX.read().unwrap();
    let mut matcher = Matcher::new(Config::DEFAULT);
    let pattern = Pattern::parse(&query, CaseMatching::Smart, Normalization::Smart);

    // Utf32Str 需要可复用的 char 缓冲（nucleo 零分配打分的关键）
    let mut buf = Vec::new();
    let mut scored: Vec<(u32, &String)> = index
        .iter()
        .filter_map(|p| {
            pattern
                .score(Utf32Str::new(p, &mut buf), &mut matcher)
                .map(|s| (s, p))
        })
        .collect();
    scored.sort_unstable_by_key(|(score, _)| std::cmp::Reverse(*score));
    Ok(scored
        .into_iter()
        .take(limit)
        .map(|(_, p)| p.clone())
        .collect())
}
