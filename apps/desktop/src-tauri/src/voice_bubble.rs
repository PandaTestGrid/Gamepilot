//! Click-through left-side dialogue bubble: a small mirror of the latest live utterance.
//! Text comes from the shared VoiceHud channel; this window only owns its placement and visibility.

use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

const BUBBLE_WINDOW: &str = "voice-bubble";
const BUBBLE_WIDTH: f64 = 300.0;
const BUBBLE_HEIGHT: f64 = 32.0;
const LEFT_MARGIN: f64 = 32.0;

fn ensure_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(BUBBLE_WINDOW) {
        return Ok(window);
    }
    let window = WebviewWindowBuilder::new(
        app,
        BUBBLE_WINDOW,
        WebviewUrl::App("index.html?overlay=voice-bubble".into()),
    )
    .title("GamePilot 实时对话")
    .inner_size(BUBBLE_WIDTH, BUBBLE_HEIGHT)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .closable(false)
    .decorations(false)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .focusable(false)
    .transparent(true)
    .visible(false)
    .build()
    .map_err(|error| format!("创建对话气泡窗口失败: {error}"))?;
    window
        .set_ignore_cursor_events(true)
        .map_err(|error| format!("设置对话气泡鼠标穿透失败: {error}"))?;
    Ok(window)
}

fn place_on_primary(window: &WebviewWindow) {
    let Ok(Some(monitor)) = window.primary_monitor() else {
        return;
    };
    let scale = monitor.scale_factor();
    let origin = monitor.position();
    let area = monitor.size();
    let width = (BUBBLE_WIDTH * scale).round() as u32;
    let height = (BUBBLE_HEIGHT * scale).round() as u32;
    let x = origin.x + (LEFT_MARGIN * scale).round() as i32;
    let y = origin.y + ((area.height as i32 - height as i32) / 2).max(0);
    if let Err(error) = window.set_size(PhysicalSize::new(width, height)) {
        log::warn!("设置对话气泡尺寸失败: {error}");
    }
    if let Err(error) = window.set_position(PhysicalPosition::new(x, y)) {
        log::warn!("定位对话气泡失败: {error}");
    }
}

#[tauri::command]
pub fn voice_bubble_show(app: AppHandle) -> Result<(), String> {
    let window = ensure_window(&app)?;
    place_on_primary(&window);
    window
        .set_always_on_top(true)
        .map_err(|error| format!("设置对话气泡置顶失败: {error}"))?;
    window
        .set_ignore_cursor_events(true)
        .map_err(|error| format!("设置对话气泡鼠标穿透失败: {error}"))?;
    if !window.is_visible().unwrap_or(false) {
        window
            .show()
            .map_err(|error| format!("显示对话气泡失败: {error}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn voice_bubble_hide(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(BUBBLE_WINDOW) {
        window
            .hide()
            .map_err(|error| format!("隐藏对话气泡失败: {error}"))?;
    }
    Ok(())
}
