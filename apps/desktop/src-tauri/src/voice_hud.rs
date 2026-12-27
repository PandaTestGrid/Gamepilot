//! Always-on-top companion bar shown over the desktop while a voice/Agent task controls
//! a foreground Windows/macOS window. It hosts only the overlay UI; state and actions
//! stay in the main window and travel over the shared VoiceHud channel.

use tauri::{
    AppHandle, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

const HUD_WINDOW: &str = "voice-hud";
const HUD_WIDTH: f64 = 760.0;
const HUD_HEIGHT: f64 = 208.0;
const TOP_MARGIN: f64 = 24.0;

fn ensure_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(HUD_WINDOW) {
        return Ok(window);
    }
    let window = WebviewWindowBuilder::new(
        app,
        HUD_WINDOW,
        WebviewUrl::App("index.html?overlay=voice-hud".into()),
    )
    .title("GamePilot 语音浮层")
    .inner_size(HUD_WIDTH, HUD_HEIGHT)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .closable(false)
    .decorations(false)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .transparent(true)
    .visible(false)
    .build()
    .map_err(|error| format!("创建语音浮层失败: {error}"))?;
    Ok(window)
}

fn position_top_center(window: &WebviewWindow) {
    let Ok(Some(monitor)) = window.primary_monitor() else {
        return;
    };
    let scale = monitor.scale_factor();
    let origin = monitor.position();
    let area = monitor.size();
    let width = (HUD_WIDTH * scale).round() as i32;
    let x = origin.x + ((area.width as i32 - width) / 2).max(0);
    let y = origin.y + (TOP_MARGIN * scale).round() as i32;
    if let Err(error) = window.set_position(PhysicalPosition::new(x, y)) {
        log::warn!("定位语音浮层失败: {error}");
    }
}

#[tauri::command]
pub fn voice_hud_open(app: AppHandle) -> Result<(), String> {
    let window = ensure_window(&app)?;
    window
        .set_always_on_top(true)
        .map_err(|error| format!("设置语音浮层置顶失败: {error}"))?;
    if window.is_visible().unwrap_or(false) {
        return Ok(());
    }
    position_top_center(&window);
    window
        .show()
        .map_err(|error| format!("显示语音浮层失败: {error}"))
}

#[tauri::command]
pub fn voice_hud_close(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(HUD_WINDOW) {
        window
            .hide()
            .map_err(|error| format!("隐藏语音浮层失败: {error}"))?;
    }
    Ok(())
}
