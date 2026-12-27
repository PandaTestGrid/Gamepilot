//! 多窗口：把任一栏弹成独立窗口（DESIGN.md §4.6）。
//!
//! 用 Tauri 原生多 WebView 实现，前端通过 URL query 决定渲染哪一栏：
//!     ?pane=screen&device=dev-a
//! 同一个 (pane, device) 只会存在一个窗口，重复调用会把已有窗口置顶。
//!
//! 窗口 label 不能直接塞设备 id：adb 序列号带 `:`，Tauri 的 label 虽然允许冒号，
//! 但 capabilities 的 glob（`pane-*`）和部分 WebView2 路径会踩坑。所以 label 只留
//! 字母数字和连字符，设备 id 走 query（百分号编码）。

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const MAIN_WINDOW: &str = "main";
const SPLASH_WINDOW: &str = "splash";

/// 冷启动只显示固定尺寸的小窗口；工作台在后台预创建但保持隐藏。
/// 这样任务栏只出现一个应用，且大窗口不会先以整屏空白画面闪一下。
pub fn create_windows(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window(MAIN_WINDOW).is_none() {
        let mut builder = WebviewWindowBuilder::new(
            app,
            MAIN_WINDOW,
            WebviewUrl::App("index.html?launch=main".into()),
        )
        .title("GamePilot")
        .inner_size(1440.0, 900.0)
        .min_inner_size(1100.0, 700.0)
        .resizable(true)
        .visible(false)
        .center()
        .theme(Some(tauri::Theme::Dark));

        // WebView2 的原生文件拖放会吞掉 Dockview 的 HTML5 标签拖拽，只在 Windows 关掉。
        // macOS 保留原生 handler：扩展/工作区拖入要靠它拿真实路径。
        #[cfg(target_os = "windows")]
        {
            builder = builder.disable_drag_drop_handler();
        }

        // 标题栏分平台：
        // - Windows：自绘（UE 式），原生标题栏让出来，窗口控件（最小化/最大化/关闭）
        //   由前端 `layout/MenuBar.tsx` 提供；
        // - macOS：保留系统红绿灯和窗口圆角 / 投影，只把原生标题栏做成透明 Overlay，
        //   内容铺到标题栏下面。前端据此不再画右侧 `— □ ✕`，并给红绿灯留出左边距。
        #[cfg(target_os = "macos")]
        {
            builder = builder
                .decorations(true)
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                // 自绘标题栏高 36px（比原生 28px 高 8px）。wry 按「红绿灯上沿距顶 =
                // y - 6」铺按钮，y=16 时上沿 10px、按钮 16px，中心正好落在 18px 处。
                .traffic_light_position(tauri::LogicalPosition::new(12.0, 16.0));
        }
        #[cfg(not(target_os = "macos"))]
        {
            builder = builder.decorations(false);
        }
        let main = builder
            .build()
            .map_err(|error| format!("创建主窗口失败: {error}"))?;

        // The splash remains hidden after startup, so default last-window exit
        // never runs. Only destruction of main means application exit; startup
        // and closing detached panes must not trigger it.
        let app_for_exit = app.clone();
        main.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                log::info!("主窗口已关闭，退出应用及隐藏窗口");
                app_for_exit.exit(0);
            }
        });
    }

    if app.get_webview_window(SPLASH_WINDOW).is_none() {
        let mut builder = WebviewWindowBuilder::new(
            app,
            SPLASH_WINDOW,
            WebviewUrl::App("index.html?launch=splash".into()),
        )
        .title("GamePilot · 正在启动")
        .inner_size(520.0, 400.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .center()
        .theme(Some(tauri::Theme::Dark));
        let splash = builder
            .build()
            .map_err(|error| format!("创建启动窗口失败: {error}"))?;
        let app_for_close = app.clone();
        splash.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                let main_visible = app_for_close
                    .get_webview_window(MAIN_WINDOW)
                    .and_then(|window| window.is_visible().ok())
                    .unwrap_or(false);
                if !main_visible {
                    app_for_close.exit(0);
                }
            }
        });
    }

    crate::ai_cursor::create(app)?;

    Ok(())
}

/// Center the workspace on the primary display's visible area. A restored/off-screen
/// frame from a disconnected monitor must not leave the main window invisible.
fn center_main_on_primary(main: &tauri::WebviewWindow) -> Result<(), String> {
    let monitor = main
        .primary_monitor()
        .map_err(|error| error.to_string())?
        .or_else(|| main.current_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return main.center().map_err(|error| error.to_string());
    };
    let area = monitor.work_area();
    let (origin_x, origin_y, area_width, area_height) = if area.size.width > 0 && area.size.height > 0 {
        (area.position.x, area.position.y, area.size.width, area.size.height)
    } else {
        let origin = monitor.position();
        let size = monitor.size();
        (origin.x, origin.y, size.width, size.height)
    };
    let size = main.outer_size().map_err(|error| error.to_string())?;
    let x = origin_x + ((area_width as i32 - size.width as i32).max(0)) / 2;
    let y = origin_y + ((area_height as i32 - size.height as i32).max(0)) / 2;
    main.set_position(tauri::PhysicalPosition::new(x, y))
        .map_err(|error| format!("定位主窗口失败: {error}"))
}

/// 启动页完成真实握手后才显示工作台，并关闭启动窗口。
#[tauri::command]
pub fn finish_startup(app: AppHandle) -> Result<(), String> {
    let main = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or("主窗口不存在，请重新启动 GamePilot")?;
    center_main_on_primary(&main)?;
    let _ = main.unminimize();
    main.show().map_err(|error| error.to_string())?;
    main.set_focus().map_err(|error| error.to_string())?;

    Ok(())
}

/// 主窗口完成首次 React 提交后再隐藏启动窗口。Splash 先留在后台，关闭用户仍会
/// 触发自身的退出路径；主窗口就绪后由它发 `close_launch_window` 收口。
#[tauri::command]
pub fn close_launch_window(app: AppHandle) -> Result<(), String> {
    // The hidden main WebView can become ready before the splash probe. Never
    // remove the only visible window until the main window has been shown.
    let main = app.get_webview_window(MAIN_WINDOW).ok_or("主窗口不存在")?;
    if !main.is_visible().map_err(|error| error.to_string())? {
        center_main_on_primary(&main).ok();
        main.show().map_err(|error| error.to_string())?;
        main.set_focus().map_err(|error| error.to_string())?;
    }
    if let Some(splash) = app.get_webview_window(SPLASH_WINDOW) {
        // 先失焦再隐藏，避免 Windows 在销毁启动窗口时把应用事件循环也退出。
        // 启动窗口不参与后续业务，隐藏比销毁更稳定；主窗口仍是唯一的可见界面。
        splash
            .hide()
            .map_err(|error| format!("隐藏启动窗口失败: {error}"))?;
    }
    Ok(())
}

/// 把某一栏弹成独立窗口。
///
/// **必须是 `async`**：Tauri 在 Windows 上的 Webview2 创建是同步等待 COM 的，
/// 同步命令里 `build()` 会死锁 —— 表现就是点一下「独立窗口」整个应用立刻未响应
/// （`docs` 里 Known issues：`WebviewWindowBuilder::build` 在同步命令/事件处理器里
/// 会 deadlock，应使用 `async` 命令）。改异步后命令跑在异步运行时上，
/// 由 runtime 把创建请求投递给事件循环，主线程不会自锁。
#[tauri::command]
pub async fn open_pane_window(
    app: AppHandle,
    pane: String,
    device_id: String,
    rec_label: Option<String>,
) -> Result<String, String> {
    let allowed = [
        "screen",
        "graph",
        "events",
        "ai",
        "segmentation",
        "extension",
    ];
    if !allowed.contains(&pane.as_str()) {
        return Err(format!("未知的面板类型: {pane}"));
    }
    if device_id.trim().is_empty() {
        return Err("打开独立窗口需要设备 id".into());
    }

    let label = pane_window_label(&pane, &device_id, rec_label.as_deref());
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.set_focus();
        return Ok(label);
    }

    let mut url = if pane == "extension" {
        let panel = rec_label
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "打开扩展窗口需要面板 id".to_string())?;
        format!(
            "index.html?pane=extension&extension={}&panel={}",
            percent_encode_component(&device_id),
            percent_encode_component(panel)
        )
    } else {
        format!(
            "index.html?pane={pane}&device={}",
            percent_encode_component(&device_id)
        )
    };
    if pane == "ai" {
        if let Some(rec) = rec_label.as_deref().filter(|rec| !rec.trim().is_empty()) {
            url.push_str(&format!("&label={}", percent_encode_component(rec)));
        }
    }
    let title = match pane.as_str() {
        "screen" => "GamePilot · 画面".to_string(),
        "extension" => "GamePilot · 扩展".to_string(),
        "graph" => "GamePilot · 状态图".to_string(),
        "segmentation" => "GamePilot · 分割预览".to_string(),
        "ai" => match rec_label.as_deref().filter(|rec| !rec.trim().is_empty()) {
            Some(rec) => format!("GamePilot · AI 识别（{rec}）"),
            None => "GamePilot · AI 识别".to_string(),
        },
        _ => "GamePilot · 事件".to_string(),
    };

    let (inner_size, min_size) = if pane == "segmentation" {
        ((1440.0, 900.0), (800.0, 560.0))
    } else if pane == "ai" {
        ((1180.0, 820.0), (760.0, 560.0))
    } else {
        ((820.0, 960.0), (420.0, 320.0))
    };

    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        .title(title)
        .inner_size(inner_size.0, inner_size.1)
        .min_inner_size(min_size.0, min_size.1)
        // AI 识别窗口和主窗口一样自绘标题栏：原生标题栏让出来，最小化/最大化/关闭
        // 由前端 `YoloRecognizerPane` 自己画（拖动区域用 data-tauri-drag-region）。
        .decorations(true)
        .theme(Some(tauri::Theme::Dark));
    let window = builder
        .build()
        .map_err(|error| format!("创建窗口失败: {error}"))?;

    let app_for_close = app.clone();
    let closed_id = device_id.clone();
    window.on_window_event(move |event| {
        if pane == "screen" && matches!(event, tauri::WindowEvent::Destroyed) {
            let _ = app_for_close.emit("pane-window-closed", &closed_id);
        }
    });

    Ok(label)
}

/// 关掉某个独立窗口（「收回主窗口」用）。
///
/// 走这条命令而不是前端直接 `getCurrentWindow().close()`：收回动作发生在**主窗口**里，
/// 它要关的是另一个 WebView。窗口销毁后 Rust 会照常发 `pane-window-closed`，
/// 主窗口据此把 `windowed` 复位并恢复拉帧 —— 只有一处真源。
#[tauri::command]
pub fn close_pane_window(
    app: AppHandle,
    pane: String,
    device_id: String,
    rec_label: Option<String>,
) -> Result<(), String> {
    let label = pane_window_label(&pane, &device_id, rec_label.as_deref());
    if let Some(window) = app.get_webview_window(&label) {
        window
            .close()
            .map_err(|error| format!("关闭窗口失败: {error}"))?;
    }
    Ok(())
}

/// 把一个工作流文档标签拆成独立窗口（标签从主窗口移出，窗口按工作流目录唯一）。
#[tauri::command]
pub async fn open_workflow_window(
    app: AppHandle,
    workflow_root: String,
    title: Option<String>,
    device_id: Option<String>,
) -> Result<String, String> {
    if workflow_root.trim().is_empty() {
        return Err("打开工作流窗口需要工作流目录".into());
    }
    let label = workflow_window_label(&workflow_root);
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.set_focus();
        return Ok(label);
    }
    let mut url = format!(
        "index.html?pane=workflow&workflow={}",
        percent_encode_component(&workflow_root)
    );
    if let Some(device) = device_id.as_deref().filter(|value| !value.trim().is_empty()) {
        url.push_str(&format!("&device={}", percent_encode_component(device)));
    }
    let window_title = title
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            workflow_root
                .replace('\\', "/")
                .trim_end_matches('/')
                .rsplit('/')
                .next()
                .unwrap_or(&workflow_root)
                .to_string()
        });
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        .title(format!("GamePilot · {window_title}"))
        .inner_size(1280.0, 860.0)
        .min_inner_size(720.0, 480.0)
        .decorations(true)
        .theme(Some(tauri::Theme::Dark));
    let window = builder
        .build()
        .map_err(|error| format!("创建窗口失败: {error}"))?;
    let _ = window.set_focus();
    Ok(label)
}

/// 把独立窗口里的文档收回主窗口：通知主窗口重新打开标签并切到它，然后关掉本窗口。
#[tauri::command]
pub async fn redock_workflow_window(
    app: AppHandle,
    workflow_root: String,
) -> Result<(), String> {
    let _ = app.emit("workflow-window-redock", &workflow_root);
    Ok(())
}

#[tauri::command]
pub async fn close_workflow_window(
    app: AppHandle,
    workflow_root: String,
) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(&workflow_window_label(&workflow_root)) {
        window
            .close()
            .map_err(|error| format!("关闭窗口失败: {error}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn focus_main_window(app: AppHandle) -> Result<(), String> {
    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        main.set_focus()
            .map_err(|error| format!("聚焦主窗口失败: {error}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn focus_screen_window(app: AppHandle, device_id: String) -> Result<(), String> {
    let label = pane_window_label("screen", &device_id, None);
    let window = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("画面窗口不存在: {label}"))?;
    window
        .set_focus()
        .map_err(|error| format!("聚焦画面窗口失败: {error}"))?;
    Ok(())
}

/// 保存样本时自动落盘的标注项目目录（按设备 + 识别器区分，便于再次编辑时找回录像）。
///
/// 放在应用数据目录下，前端不直接读写文件：只把路径交给引擎的 `annotationProject.save`。
#[tauri::command]
pub fn annotation_project_dir(
    app: AppHandle,
    device_id: String,
    label: String,
) -> Result<String, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("找不到应用数据目录: {error}"))?;
    let key = format!("{device_id}#{label}");
    let mut safe = String::new();
    for ch in key.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            safe.push(ch);
        } else {
            safe.push('-');
        }
    }
    if safe.len() > 60 {
        safe.truncate(60);
    }
    let dir = base
        .join("annotation-projects")
        .join(format!("{safe}-{:x}", fnv1a_32(key.as_bytes())));
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建标注项目目录失败: {error}"))?;
    Ok(dir.to_string_lossy().into_owned())
}

fn pane_window_label(pane: &str, device_id: &str, rec_label: Option<&str>) -> String {
    // AI 识别器可以按名字各开一个窗口：把识别器名字并进 key
    let key = match rec_label.filter(|label| !label.trim().is_empty()) {
        Some(label) => format!("{device_id}#{label}"),
        None => device_id.to_string(),
    };
    let mut safe = String::new();
    for ch in key.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            safe.push(ch);
        } else {
            safe.push('-');
        }
    }
    if safe.len() > 48 {
        safe.truncate(48);
    }
    format!("pane-{pane}-{safe}-{:x}", fnv1a_32(key.as_bytes()))
}

fn workflow_window_label(root: &str) -> String {
    format!("pane-workflow-{:x}", fnv1a_32(root.as_bytes()))
}

fn fnv1a_32(bytes: &[u8]) -> u32 {
    let mut hash: u32 = 0x811c9dc5;
    for byte in bytes {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

fn percent_encode_component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(byte as char);
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}
