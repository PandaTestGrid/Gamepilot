//! Click-through desktop overlay for the AI's own cursor indicator.

use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

const CURSOR_WINDOW: &str = "ai-cursor";

fn ensure_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(CURSOR_WINDOW) {
        return Ok(window);
    }
    let window = WebviewWindowBuilder::new(
        app,
        CURSOR_WINDOW,
        WebviewUrl::App("index.html?overlay=ai-cursor".into()),
    )
    .title("GamePilot AI Cursor")
    .inner_size(112.0, 112.0)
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
    .map_err(|error| format!("创建 AI 光标窗口失败: {error}"))?;
    window
        .set_ignore_cursor_events(true)
        .map_err(|error| format!("设置 AI 光标穿透失败: {error}"))?;
    Ok(window)
}

pub fn create(app: &AppHandle) -> Result<(), String> {
    ensure_window(app).map(|_| ())
}

#[tauri::command]
pub fn ai_cursor_show(
    app: AppHandle,
    x: f64,
    y: f64,
    action: String,
    label: String,
) -> Result<(), String> {
    let window = ensure_window(&app)?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let offset = (12.0 * scale).round() as i32;
    window
        .set_size(LogicalSize::new(112.0, 112.0))
        .map_err(|error| error.to_string())?;
    window
        .set_position(PhysicalPosition::new(
            x.round() as i32 - offset,
            y.round() as i32 - offset,
        ))
        .map_err(|error| error.to_string())?;
    window
        .set_always_on_top(true)
        .map_err(|error| error.to_string())?;
    window
        .set_ignore_cursor_events(true)
        .map_err(|error| error.to_string())?;
    window.show().map_err(|error| error.to_string())?;
    window
        .emit(
            "ai-cursor-state",
            serde_json::json!({
                "x": x,
                "y": y,
                "action": action,
                "label": label,
                "seq": std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|value| value.as_millis() as u64)
                    .unwrap_or(0),
            }),
        )
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn ai_cursor_hide(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(CURSOR_WINDOW) {
        window.hide().map_err(|error| error.to_string())?;
    }
    Ok(())
}
