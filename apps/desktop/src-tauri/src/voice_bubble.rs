//! Draggable dialogue bubble: a small mirror of the latest live utterance.
//! Text comes from the shared VoiceHud channel; the window defaults to the bottom-center
//! of the primary work area, remembers where it was dragged, and fits its content width
//! so only the visible pill captures mouse input.

use std::sync::Mutex;

use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

const BUBBLE_WINDOW: &str = "voice-bubble";
/// Initial (and maximum) width; the overlay measures the pill and asks for a tighter fit.
const BUBBLE_WIDTH: f64 = 300.0;
const BUBBLE_MIN_WIDTH: f64 = 72.0;
const BUBBLE_HEIGHT: f64 = 32.0;
/// Gap between the work-area bottom (above the Dock/taskbar) and the bubble.
const BOTTOM_MARGIN: f64 = 24.0;

/// Last known horizontal centre and top edge (physical pixels); set after a drag/hide so
/// new utterances reuse the user's spot instead of jumping back to the bottom-center.
static BUBBLE_POSITION: Mutex<Option<(i32, i32)>> = Mutex::new(None);

fn stored_position() -> Option<(i32, i32)> {
    BUBBLE_POSITION.lock().ok().and_then(|slot| *slot)
}

fn work_bounds(window: &WebviewWindow) -> Option<(i32, i32, u32, u32)> {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())?;
    let area = monitor.work_area();
    if area.size.width > 0 && area.size.height > 0 {
        Some((area.position.x, area.position.y, area.size.width, area.size.height))
    } else {
        let origin = monitor.position();
        let size = monitor.size();
        Some((origin.x, origin.y, size.width, size.height))
    }
}

fn clamp_rect(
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

fn remember_position(window: &WebviewWindow) {
    if let (Ok(position), Ok(size)) = (window.outer_position(), window.outer_size()) {
        if let Ok(mut slot) = BUBBLE_POSITION.lock() {
            *slot = Some((position.x + size.width as i32 / 2, position.y));
        }
    }
}

fn ensure_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(BUBBLE_WINDOW) {
        return Ok(window);
    }
    WebviewWindowBuilder::new(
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
    .accept_first_mouse(true)
    .transparent(true)
    .visible(false)
    .build()
    .map_err(|error| format!("创建对话气泡窗口失败: {error}"))
}

#[tauri::command]
pub fn voice_bubble_show(app: AppHandle) -> Result<(), String> {
    let window = ensure_window(&app)?;
    window
        .set_always_on_top(true)
        .map_err(|error| format!("设置对话气泡置顶失败: {error}"))?;
    window
        .set_ignore_cursor_events(false)
        .map_err(|error| format!("设置对话气泡鼠标事件失败: {error}"))?;
    if window.is_visible().unwrap_or(false) {
        return Ok(());
    }
    let Ok(size) = window.outer_size() else {
        return Ok(());
    };
    let width = size.width.max(1);
    let height = size.height.max(1);
    let scale = window.scale_factor().unwrap_or(1.0);
    let bounds = work_bounds(&window);
    let default_center_x = bounds
        .map(|(origin_x, _, area_width, _)| origin_x + area_width as i32 / 2)
        .unwrap_or(width as i32 / 2);
    let margin = (BOTTOM_MARGIN * scale).round() as i32;
    let default_y = bounds
        .map(|(_, origin_y, _, area_height)| origin_y + area_height as i32 - height as i32 - margin)
        .unwrap_or(0);
    let (center_x, y) = stored_position().unwrap_or((default_center_x, default_y));
    let (x, y) = clamp_rect(center_x - width as i32 / 2, y, width, height, bounds);
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(|error| format!("定位对话气泡失败: {error}"))?;
    window
        .show()
        .map_err(|error| format!("显示对话气泡失败: {error}"))?;
    Ok(())
}

/// Fit the window to the bubble's measured CSS width while keeping its horizontal centre.
#[tauri::command]
pub fn voice_bubble_resize(app: AppHandle, width: f64) -> Result<(), String> {
    if !width.is_finite() || width <= 0.0 {
        return Ok(());
    }
    let window = ensure_window(&app)?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let target_width = ((width.clamp(BUBBLE_MIN_WIDTH, BUBBLE_WIDTH)) * scale).round() as u32;
    let target_height = (BUBBLE_HEIGHT * scale).round() as u32;
    let (Ok(position), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return Ok(());
    };
    if size.width == target_width && size.height == target_height {
        return Ok(());
    }
    let bounds = work_bounds(&window);
    let x = position.x + (size.width as i32 - target_width as i32) / 2;
    let (x, y) = clamp_rect(x, position.y, target_width, target_height, bounds);
    window
        .set_size(PhysicalSize::new(target_width, target_height))
        .map_err(|error| format!("设置对话气泡尺寸失败: {error}"))?;
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(|error| format!("定位对话气泡失败: {error}"))?;
    Ok(())
}

#[tauri::command]
pub fn voice_bubble_hide(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(BUBBLE_WINDOW) {
        remember_position(&window);
        window
            .hide()
            .map_err(|error| format!("隐藏对话气泡失败: {error}"))?;
    }
    Ok(())
}
