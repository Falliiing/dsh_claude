//! dsh-cc-core —— DSH Claude Code 插件的 Rust 高性能原生内核。
//!
//! 职责边界（技术文档 §3.1）：
//! - 纯计算与系统 I/O 引擎，不感知任何 LLM 业务逻辑；
//! - 文件遍历、正则搜索、Diff 计算、语法高亮、快照哈希、TUI 帧差异计算；
//! - 所有重 I/O 经 Tokio Worker 线程执行，绝不阻塞 Node.js 主循环（napi AsyncTask）。

#![deny(clippy::all)]

#[macro_use]
extern crate napi_derive;

pub mod checkpoint;
pub mod diff;
pub mod search;
pub mod tui_buffer;
