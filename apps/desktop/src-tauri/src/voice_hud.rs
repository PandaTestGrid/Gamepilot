//! Always-on-top foreground overlay: a compact voice bar and, when drawing is enabled,
//! a full-screen ink layer that embeds the same bar so its controls stay clickable.
//! State and actions stay in the main window and travel over the shared VoiceHud channel.

use std::sync::Mutex;

use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

const HUD_WINDOW: &str = "voice-hud";
const INK_WINDOW: &str = "voice-ink";
const HUD_WIDTH: f64 = 360.0;
const HUD_HEIGHT: f64 = 36.0;
/// 4px root padding top/bottom + 28px bar + 4px gap + 80px drawer.
const HUD_EXPANDED_HEIGHT: f64 = 120.0;
/// Both the compact HUD and the full-screen ink layer start below the menu bar; the
/// embedded HUD inside the ink window then lines up with the standalone HUD window.
const TOP_MARGIN: f64 = 32.0;

/// Last known top-left position, so hiding the bar (drawing mode, settings toggle)
/// and showing it again keeps the user's dragged location instead of recentering.
static HUD_POSITION: Mutex<Option<(i32, i32)>> = Mutex::new(None);
/// When the drawer cannot open upward (bar near the top), remember the expanded top so
/// closing the drawer restores the bar to the same top instead of leaving it lower.
static HUD_EXPAND_RESTORE: Mutex<Option<(i32, i32)>> = Mutex::new(None);

fn remember_position(window: &WebviewWindow) {
    if let Ok(position) = window.outer_position() {
        if let Ok(mut slot) = HUD_POSITION.lock() {
            *slot = Some((position.x, position.y));
        }
    }
}

fn stored_position() -> Option<(i32, i32)> {
    HUD_POSITION.lock().ok().and_then(|slot| *slot)
}

fn monitor_bounds(window: &WebviewWindow) -> Option<(i32, i32, u32, u32)> {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())?;
    let origin = monitor.position();
    let area = monitor.size();
    Some((origin.x, origin.y, area.width, area.height))
}

fn clamp_position(
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    bounds: Option<(i32, i32, u32, u32)>,
) -> (i32, i32) {
    let Some((origin_x, origin_y, area_width, area_height)) = bounds else {
        return (x, y);
    };
    let max_x = (origin_x + area_width as i32 - width as i32).max(origin_x);
    let max_y = (origin_y + area_height as i32 - height as i32).max(origin_y);
    (x.clamp(origin_x, max_x), y.clamp(origin_y, max_y))
}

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
    .accept_first_mouse(true)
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
    if let Err(error) = window.set_size(PhysicalSize::new(
        area.width,
        area.height.saturating_sub(top_physical),
    )) {
        log::warn!("设置屏幕画笔尺寸失败: {error}");
    }
}

fn restore_or_fit(window: &WebviewWindow, height: f64) {
    let scale = window.scale_factor().unwrap_or(1.0);
    let width_px = (HUD_WIDTH * scale).round() as u32;
    let height_px = (height * scale).round() as u32;
    let bounds = monitor_bounds(window);
    if let Some((x, y)) = stored_position() {
        let (x, y) = clamp_position(x, y, width_px, height_px, bounds);
        if let Err(error) = window.set_size(PhysicalSize::new(width_px, height_px)) {
            log::warn!("设置浮层尺寸失败: {error}");
        }
        if let Err(error) = window.set_position(PhysicalPosition::new(x, y)) {
            log::warn!("恢复浮层位置失败: {error}");
        }
        return;
    }
    fit_to_primary(window, HUD_WIDTH, height);
}

/// Resize a visible bar while keeping the pill anchored: when the drawer opens above
/// the pill, move the window up by the added height; when it cannot fit above (bar near
/// the top), keep the old top and restore it when the drawer closes. The user's dragged
/// x/y position is never recentered by bubble/task activity.
fn resize_visible(window: &WebviewWindow, height: f64) {
    let Ok(old_position) = window.outer_position() else {
        return;
    };
    let Ok(old_size) = window.inner_size() else {
        return;
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let width_px = (HUD_WIDTH * scale).round() as u32;
    let height_px = (height * scale).round() as u32;
    if old_size.width == width_px && old_size.height == height_px {
        remember_position(window);
        return;
    }
    let bounds = monitor_bounds(window);
    let expanding = height_px > old_size.height;
    let mut y;
    if expanding {
        y = old_position.y - (height_px as i32 - old_size.height as i32);
        let mut clamped = false;
        if let Some((_, origin_y, _, area_height)) = bounds {
            let max_y = (origin_y + area_height as i32 - height_px as i32).max(origin_y);
            if y < origin_y || y > max_y {
                y = old_position.y;
                clamped = true;
            }
        }
        if let Ok(mut slot) = HUD_EXPAND_RESTORE.lock() {
            *slot = if clamped {
                Some((old_position.y, old_position.y))
            } else {
                None
            };
        }
    } else {
        let restore = HUD_EXPAND_RESTORE
            .lock()
            .ok()
            .and_then(|mut slot| slot.take())
            .filter(|(expanded_top, _)| *expanded_top == old_position.y)
            .map(|(_, restore_top)| restore_top);
        y = restore.unwrap_or(old_position.y + (old_size.height as i32 - height_px as i32));
    }
    let x = old_position.x;
    let (x, y) = clamp_position(x, y, width_px, height_px, bounds);
    if let Err(error) = window.set_size(PhysicalSize::new(width_px, height_px)) {
        log::warn!("设置浮层尺寸失败: {error}");
    }
    if let Err(error) = window.set_position(PhysicalPosition::new(x, y)) {
        log::warn!("移动浮层失败: {error}");
    }
    remember_position(window);
}

#[tauri::command]
pub fn voice_hud_open(app: AppHandle, drawer: bool) -> Result<(), String> {
    let window = ensure_hud_window(&app)?;
    let height = if drawer {
        HUD_EXPANDED_HEIGHT
    } else {
        HUD_HEIGHT
    };
    let visible = window.is_visible().unwrap_or(false);
    window
        .set_always_on_top(true)
        .map_err(|error| format!("设置语音浮层置顶失败: {error}"))?;
    if visible {
        resize_visible(&window, height);
    } else {
        restore_or_fit(&window, height);
        window
            .show()
            .map_err(|error| format!("显示语音浮层失败: {error}"))?;
        remember_position(&window);
    }
    Ok(())
}

#[tauri::command]
pub fn voice_hud_close(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(HUD_WINDOW) {
        remember_position(&window);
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
    // Click-through AI annotation must never steal focus from the target window; user
    // drawing mode becomes focusable so the embedded bar and canvas can receive input.
    if let Err(error) = window.set_focusable(drawing) {
        log::warn!("设置屏幕画笔聚焦能力失败: {error}");
    }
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
