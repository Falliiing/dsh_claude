//! 底层终端帧差分。接收 UTF-8 `text x y fg bg style payload` 指令，只返回 ANSI 字节。
//! fg/bg 为 r,g,b 或 -，样式位为 1 粗体、2 暗淡、4 斜体、8 下划线。
use napi::{bindgen_prelude::Buffer, Error, Result};
use std::fmt::Write;
use std::sync::Mutex;
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

#[derive(Clone, Copy, Default, PartialEq)]
struct Style {
    fg: Option<[u8; 3]>,
    bg: Option<[u8; 3]>,
    flags: u8,
}

impl Style {
    fn apply(self, out: &mut String) {
        out.push_str("\x1b[0m");
        for (flag, sgr) in [(1, 1), (2, 2), (4, 3), (8, 4)] {
            if self.flags & flag != 0 {
                let _ = write!(out, "\x1b[{sgr}m");
            }
        }
        for (code, color) in [(38, self.fg), (48, self.bg)] {
            if let Some([r, g, b]) = color {
                let _ = write!(out, "\x1b[{code};2;{r};{g};{b}m");
            }
        }
    }
}

fn rgb(s: &str) -> Option<[u8; 3]> {
    let mut it = s.split(',');
    let color = [
        it.next()?.parse().ok()?,
        it.next()?.parse().ok()?,
        it.next()?.parse().ok()?,
    ];
    it.next().is_none().then_some(color)
}

// 空白格不分配字符串。宽字形的后半格不能单独输出。
#[derive(Clone, PartialEq, Default)]
enum Cell {
    #[default]
    Blank,
    Glyph(Box<str>, Style),
    Continuation,
}

struct Screen {
    cols: usize,
    cells: Vec<Cell>,
}

impl Screen {
    fn draw(&mut self, line: &str) {
        let mut fields = line.splitn(7, ' ');
        if fields.next() != Some("text") {
            return;
        }
        let Some(mut x) = fields.next().and_then(|v| v.parse::<usize>().ok()) else {
            return;
        };
        let Some(y) = fields.next().and_then(|v| v.parse::<usize>().ok()) else {
            return;
        };
        if x >= self.cols || y >= self.cells.len() / self.cols {
            return;
        }
        let style = Style {
            fg: fields.next().and_then(rgb),
            bg: fields.next().and_then(rgb),
            flags: fields
                .next()
                .and_then(|s| s.parse::<u8>().ok())
                .unwrap_or(0)
                & 15,
        };
        let row = &mut self.cells[y * self.cols..(y + 1) * self.cols];
        for glyph in fields.next().unwrap_or_default().graphemes(true) {
            if glyph.chars().any(char::is_control) {
                continue;
            }
            let width = glyph.width();
            if width == 0 {
                continue;
            }
            if x + width > self.cols {
                break;
            }
            // 同一帧的后续指令可能只覆盖已有宽字形的一部分。
            if row[x] == Cell::Continuation {
                let mut start = x;
                while start > 0 && row[start] == Cell::Continuation {
                    start -= 1;
                }
                row[start..x].fill(Cell::Blank);
            }
            for cell in &mut row[x + width..] {
                if *cell != Cell::Continuation {
                    break;
                }
                *cell = Cell::Blank;
            }
            row[x] = if glyph == " " && style == Style::default() {
                Cell::Blank
            } else {
                Cell::Glyph(glyph.into(), style)
            };
            row[x + 1..x + width].fill(Cell::Continuation);
            x += width;
        }
    }

    fn patch(&self, old: Option<&Screen>) -> String {
        let old = old.filter(|s| s.cols == self.cols && s.cells.len() == self.cells.len());
        let mut out = String::new();
        let mut active = None;
        let mut contiguous = false;
        for (i, cell) in self.cells.iter().enumerate() {
            if i % self.cols == 0 {
                contiguous = false;
            }
            let (glyph, style) = match cell {
                Cell::Blank => (" ", Style::default()),
                Cell::Glyph(g, s) => (g.as_ref(), *s),
                Cell::Continuation => continue,
            };
            if old.is_some_and(|s| s.cells[i] == *cell) {
                contiguous = false;
                continue;
            }
            if out.is_empty() {
                out.push_str("\x1b[?2026h");
            }
            if !contiguous {
                let _ = write!(out, "\x1b[{};{}H", i / self.cols + 1, i % self.cols + 1);
            }
            // 比较本次输出流的实际 SGR，而非上一帧相同位置的样式。
            if active != Some(style) {
                style.apply(&mut out);
                active = Some(style);
            }
            out.push_str(glyph);
            contiguous = true;
        }
        if !out.is_empty() {
            out.push_str("\x1b[0m\x1b[?2026l");
        }
        out
    }
}

static FRONT: Mutex<Option<Screen>> = Mutex::new(None);

/// 单个终端的增量帧。无变化时返回空 Buffer，首次调用和尺寸变化时整帧重绘。
#[napi(js_name = "diffScreenBuffers")]
pub fn diff_screen_buffers(commands: &[u8], cols: u32, rows: u32) -> Result<Buffer> {
    let len = cols
        .checked_mul(rows)
        .filter(|n| (1..=1_000_000).contains(n))
        .ok_or_else(|| Error::from_reason("screen dimensions must contain 1–1,000,000 cells"))?;
    let text = std::str::from_utf8(commands)
        .map_err(|e| Error::from_reason(format!("draw commands 必须是 UTF-8: {e}")))?;
    let mut back = Screen {
        cols: cols as usize,
        cells: vec![Cell::Blank; len as usize],
    };
    for line in text.lines() {
        back.draw(line);
    }
    let mut front = FRONT
        .lock()
        .map_err(|_| Error::from_reason("frame buffer unavailable"))?;
    let patch = back.patch(front.as_ref());
    *front = Some(back);
    Ok(patch.into_bytes().into())
}
