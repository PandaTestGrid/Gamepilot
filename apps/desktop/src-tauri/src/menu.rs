//! macOS 原生菜单栏（屏幕顶部那排，见 DESIGN 的标题栏约定）。
//!
//! Windows 的菜单画在自绘标题栏里（`layout/shell/MenuBar.tsx`）；macOS 按系统习惯
//! 交给 AppKit，窗口里不再画文字菜单。这里只建菜单结构、不写业务：点中菜单项后把 id
//! 通过 `app-menu` 事件发回前端，由 `MenuBar.tsx` 复用同一套动作。
//!
//! id 与前端 `MenuBar.tsx` 里的开关一一对应，改一处要同步改另一处。

#[cfg(target_os = "macos")]
pub fn install(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::Emitter;
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};

    let about = MenuItem::with_id(app, "help.about", "关于 GamePilot", true, None::<&str>)?;
    let app_menu = Submenu::with_items(
        app,
        "GamePilot",
        true,
        &[
            &about,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, Some("服务"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some("隐藏 GamePilot"))?,
            &PredefinedMenuItem::hide_others(app, Some("隐藏其他"))?,
            &PredefinedMenuItem::show_all(app, Some("显示全部"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, Some("退出 GamePilot"))?,
        ],
    )?;

    let open_assets = MenuItem::with_id(app, "file.assets", "打开资产面板", true, None::<&str>)?;
    let file = Submenu::with_items(
        app,
        "文件",
        true,
        &[
            &open_assets,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, Some("关闭窗口"))?,
        ],
    )?;

    // 编辑：前半是系统文本编辑（macOS 没有这些菜单项，输入框里 Cmd+C/V 会失效），
    // 画布的撤销/重做单独两项，不和输入框的 Cmd+Z 抢快捷键。
    let undo_flow = MenuItem::with_id(app, "edit.undo", "撤销画布修改", true, None::<&str>)?;
    let redo_flow = MenuItem::with_id(app, "edit.redo", "重做画布修改", true, None::<&str>)?;
    let edit = Submenu::with_items(
        app,
        "编辑",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("撤销"))?,
            &PredefinedMenuItem::redo(app, Some("重做"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("剪切"))?,
            &PredefinedMenuItem::copy(app, Some("复制"))?,
            &PredefinedMenuItem::paste(app, Some("粘贴"))?,
            &PredefinedMenuItem::select_all(app, Some("全选"))?,
            &PredefinedMenuItem::separator(app)?,
            &undo_flow,
            &redo_flow,
        ],
    )?;

    let run_toggle = MenuItem::with_id(
        app,
        "run.toggle",
        "运行 / 停止当前工作流",
        true,
        None::<&str>,
    )?;
    let run = Submenu::with_items(app, "运行", true, &[&run_toggle])?;

    let window = Submenu::with_items(
        app,
        "窗口",
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some("最小化"))?,
            &PredefinedMenuItem::maximize(app, Some("缩放"))?,
            &PredefinedMenuItem::fullscreen(app, Some("全屏"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::bring_all_to_front(app, Some("前置全部窗口"))?,
        ],
    )?;

    let self_check = MenuItem::with_id(app, "tools.selfcheck", "引擎自检", true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "tools.restart", "重启引擎", true, None::<&str>)?;
    let reset_layout = MenuItem::with_id(
        app,
        "tools.reset-layout",
        "恢复默认布局",
        true,
        None::<&str>,
    )?;
    let tools = Submenu::with_items(
        app,
        "工具",
        true,
        &[
            &self_check,
            &restart,
            &PredefinedMenuItem::separator(app)?,
            &reset_layout,
        ],
    )?;

    let menu = Menu::with_items(app, &[&app_menu, &file, &edit, &run, &window, &tools])?;
    app.set_menu(menu)?;

    app.on_menu_event(|app, event| {
        let id = event.id().0.as_str();
        log::info!("系统菜单: {id}");
        if let Err(error) = app.emit("app-menu", id) {
            log::warn!("广播系统菜单事件失败: {error}");
        }
    });

    Ok(())
}
