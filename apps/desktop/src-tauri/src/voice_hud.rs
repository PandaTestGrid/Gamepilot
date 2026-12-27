//! Always-on-top foreground overlay: a compact voice bar and, when drawing is enabled,
//! a full-screen ink layer that embeds the same bar so its controls stay clickable.
//! State and actions stay in the main window and travel over the shared VoiceHud channel.

use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

const HUD_WINDOW: &str = "voice-hud";
const INK_WINDOW: &str = "voice-ink";
const HUD_WIDTH: f64 = 720.0;
const HUD_HEIGHT: f64 = 72.0;
const HUD_EXPANDED_HEIGHT: f64 = 200.0;
/// Both the compact HUD and the full-screen ink layer start below the menu bar; the
/// embedded HUD inside the ink window then lines up with the standalone HUD window.
const TOP_MARGIN: f64 = 32.0;

fn ensure_hud_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(HUD_WINDOW) {
        return Ok(window);
    }
    WebviewWindowBuilder::new(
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
    .map_err(|error| format!("创建语音浮层失败: {error}"))
}

fn ensure_ink_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(INK_WINDOW) {
        return Ok(window);
    }
    WebviewWindowBuilder::new(
        app,
        INK_WINDOW,
        WebviewUrl::App("index.html?overlay=voice-ink".into()),
    )
    .title("GamePilot 屏幕画笔")
    .inner_size(1280.0, 720.0)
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
    .map_err(|error| format!("创建屏幕画笔窗口失败: {error}"))
}

fn fit_to_primary(window: &WebviewWindow, width: f64, height: f64) {
    let Ok(Some(monitor)) = window.primary_monitor() else {
        return;
    };
    let scale = monitor.scale_factor();
    let origin = monitor.position();
    let area = monitor.size();
    let physical_width = (width * scale).round() as i32;
    let x = origin.x + ((area.width as i32 - physical_width) / 2).max(0);
    let y = origin.y + (TOP_MARGIN * scale).round() as i32;
    if let Err(error) = window.set_size(PhysicalSize::new(
        (width * scale).round() as u32,
        (height * scale).round() as u32,
    )) {
        log::warn!("设置浮层尺寸失败: {error}");
    }
    if let Err(error) = window.set_position(PhysicalPosition::new(x, y)) {
        log::warn!("定位浮层失败: {error}");
    }
}

fn fill_primary(window: &WebviewWindow) {
    let Ok(Some(monitor)) = window.primary_monitor() else {
        return;
    };
    let origin = monitor.position();
    let area = monitor.size();
    let top = origin.y + (TOP_MARGIN * monitor.scale_factor()).round() as i32;
    let top_physical = (TOP_MARGIN * monitor.scale_factor()).round() as u32;
    if let Err(error) = window.set_position(PhysicalPosition::new(origin.x, top)) {
        log::warn!("定位屏幕画笔失败: {error}");
    }
    if let Err(error) = window.set_size(PhysicalSize::new(area.width, area.height.saturating_sub(top_physical))) {
        log::warn!("设置屏幕画笔尺寸失败: {error}");
    }
}

#[tauri::command]
pub fn voice_hud_open(app: AppHandle, drawer: bool) -> Result<(), String> {
    let window = ensure_hud_window(&app)?;
    let height = if drawer { HUD_EXPANDED_HEIGHT } else { HUD_HEIGHT };
    window
        .set_always_on_top(true)
        .map_err(|error| format!("设置语音浮层置顶失败: {error}"))?;
    fit_to_primary(&window, HUD_WIDTH, height);
    if !window.is_visible().unwrap_or(false) {
        window
            .show()
            .map_err(|error| format!("显示语音浮层失败: {error}"))?;
    }
    Ok(())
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

#[tauri::command]
pub fn voice_ink_show(app: AppHandle, drawing: bool) -> Result<(), String> {
    let window = ensure_ink_window(&app)?;
    let visible = window.is_visible().unwrap_or(false);
    if !visible {
        fill_primary(&window);
    }
    window
        .set_always_on_top(true)
        .map_err(|error| format!("设置屏幕画笔置顶失败: {error}"))?;
    window
        .set_ignore_cursor_events(!drawing)
        .map_err(|error| format!("设置屏幕画笔鼠标穿透失败: {error}"))?;
    if !visible {
        window
            .show()
            .map_err(|error| format!("显示屏幕画笔失败: {error}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn voice_ink_hide(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(INK_WINDOW) {
        window
            .hide()
            .map_err(|error| format!("隐藏屏幕画笔失败: {error}"))?;
    }
    Ok(())
}
