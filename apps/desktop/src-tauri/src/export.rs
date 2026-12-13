//! 「在文件管理器中显示」原生能力。
//!
//! 为什么在壳里：WebView 打不开系统文件管理器，只能由原生进程拉起。
//! 导出的内容（整个工作流目录打成 zip）由引擎负责，壳不碰文件内容，只负责把用户
//! 看到的路径定位出来 —— 所以这里只剩 `reveal_path` 一个命令。

use std::path::Path;

/// 在系统文件管理器里定位路径：文件就选中它，目录就直接打开。
///
/// 只负责拉起文件管理器进程、不等它退出 —— explorer / open 会一直挂到用户关窗口，
/// 等待会把命令拖死。spawn 成功即算成功。
#[tauri::command]
pub fn reveal_path(path: String) -> Result<(), String> {
    let raw = path.trim();
    if raw.is_empty() {
        return Err("要定位的路径为空".into());
    }
    let target = Path::new(raw);
    if !target.exists() {
        return Err(format!("路径不存在: {raw}"));
    }
    spawn_reveal(raw, target.is_dir())
}

#[cfg(target_os = "windows")]
fn spawn_reveal(path: &str, is_dir: bool) -> Result<(), String> {
    use std::process::Command;

    let mut command = Command::new("explorer");
    if is_dir {
        command.arg(path);
    } else {
        // `/select,<path>` 必须是一个完整参数：explorer 对空格分隔的路径会当成新窗口位置，
        // 带空格的文件路径（比如 `我的 工作流.zip`）就会定位失败。
        command.arg(format!("/select,{path}"));
    }
    command
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("打开文件管理器失败: {error}"))
}

#[cfg(target_os = "macos")]
fn spawn_reveal(path: &str, is_dir: bool) -> Result<(), String> {
    use std::process::Command;

    let mut command = Command::new("open");
    if !is_dir {
        // Finder 里选中文件而不是打开它；目录直接打开。
        command.arg("-R");
    }
    command
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("打开访达失败: {error}"))
}

#[cfg(target_os = "linux")]
fn spawn_reveal(path: &str, is_dir: bool) -> Result<(), String> {
    use std::process::Command;

    // xdg-open 只能打开目录，不能选中文件；文件就退一步打开它所在目录。
    let opened = if is_dir {
        Path::new(path).to_path_buf()
    } else {
        Path::new(path)
            .parent()
            .filter(|dir| !dir.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .ok_or_else(|| format!("找不到所在目录: {path}"))?
    };
    Command::new("xdg-open")
        .arg(opened)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("打开文件管理器失败: {error}"))
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn spawn_reveal(_path: &str, _is_dir: bool) -> Result<(), String> {
    Err("当前平台不支持在文件管理器中定位".into())
}
