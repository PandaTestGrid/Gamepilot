//! 引擎 sidecar 桥：把 Python 引擎的 stdio JSON-RPC 暴露成两个 Tauri 命令。
//!
//! 契约（docs/rpc.md）：NDJSON，每行一个 JSON 对象。
//! - 前端调用 `engine_rpc` → 这里写一行请求，按 `id` 等待响应（上限 10s）
//! - 引擎主动推送（无 `id`）→ 转成 `engine://event` 事件发给前端
//!
//! 为什么要自己写这一层而不是用 shell 插件：
//! 需要「按 id 路由响应 + 区分通知 + 进程生命周期守护」，插件层做不了这个语义。

use std::collections::HashMap;
#[cfg(test)]
use std::io::Write;
use std::io::{BufRead, BufReader};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

#[path = "engine_transport.rs"]
mod transport;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::time::{Duration, Instant};
use transport::{PendingRequest, RpcWriter, lock_until};

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};

/// 引擎通知转发给前端时用的事件名（前端 src/lib/rpc.ts 订阅同名事件）
const EVENT_ENGINE: &str = "engine://event";
/// 单次 RPC 的等待上限；超时说明引擎卡死或崩溃
const RPC_TIMEOUT: Duration = Duration::from_secs(15);
/// 首次握手（ping / info / workspace.* / project.get）可能撞上 PyInstaller 单文件冷启动解压与杀软扫描。
/// 解压 192MB 在慢盘 / 杀软全量扫描的机器上能到 60s 以上（"别人电脑上引擎 timeout"的常见成因之一），
/// 所以给到 90s：慢一点可以等，误报"超时"会让人去查错方向。
const BOOT_RPC_TIMEOUT: Duration = Duration::from_secs(90);
/// 连接会等到首帧，ADB 降级可能先等待 scrcpy 再等一次完整截图。
const CONNECT_TIMEOUT: Duration = Duration::from_secs(45);
const SCAN_TIMEOUT: Duration = Duration::from_secs(30);
/// 首次 YOLOE 预览要加载模型 / 初始化 CUDA（冷启动可到几十秒），不能按普通 RPC 15s 判超时。
const PREVIEW_TIMEOUT: Duration = Duration::from_secs(180);
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

struct EngineProcess {
    child: Child,
    writer: Arc<RpcWriter>,
}

impl Drop for EngineProcess {
    fn drop(&mut self) {
        // A replaced process must never accept queued requests for its old stdin.
        self.writer.retire();
    }
}

/// 引擎桥的全局状态（Tauri `manage`）。
pub struct Bridge {
    process: Mutex<Option<EngineProcess>>,
    pending: Mutex<HashMap<u64, Sender<Value>>>,
    /// 每台设备的最新一帧 JPEG。
    ///
    /// 帧不随事件推送；前端用 `engine_frame` 按需拉取，事件只带元数据。
    frames: Mutex<HashMap<String, Vec<u8>>>,
    next_id: AtomicU64,
}

impl Bridge {
    pub fn new() -> Self {
        Self {
            process: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            frames: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(0),
        }
    }
}

impl Default for Bridge {
    fn default() -> Self {
        Self::new()
    }
}

/// 超时提示：只给和方法真正相关的猜测，不要把所有超时都写成"手机没授权"。
fn timeout_hint(method: &str) -> &'static str {
    if method.starts_with("device.") || method.starts_with("recording.") {
        "设备连接可能被占用或未授权（adb / 模拟器）。"
    } else if method.starts_with("engine.")
        || method.starts_with("workspace.")
        || method.starts_with("project.")
    {
        "引擎可能正在冷启动（解压 / 杀软扫描）。"
    } else {
        ""
    }
}

/// 日志文件路径（给用户看的那种）：出错信息里直接写出来，省得再问"日志在哪"。
fn log_file_hint(app: &AppHandle) -> String {
    match app.path().app_log_dir() {
        Ok(dir) => dir.join("GamePilot.log").display().to_string(),
        Err(_) => {
            "应用日志目录（%LOCALAPPDATA%\\com.gamepilot.desktop\\logs\\GamePilot.log）".to_string()
        }
    }
}

#[derive(Clone, Serialize)]
struct Notification {
    method: String,
    params: Value,
}

/// 启动引擎（幂等）。开发态用仓库内 `engine/.venv`，打包后走 `GAMEPILOT_ENGINE_BIN`。
#[tauri::command]
pub async fn engine_start(app: AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bridge = app.state::<Bridge>();
        start_engine_process(app.clone(), &bridge)
    })
    .await
    .map_err(|error| format!("引擎启动任务失败: {error}"))?
}

fn start_engine_process(app: AppHandle, bridge: &Bridge) -> Result<String, String> {
    let mut guard = bridge.process.lock().map_err(|e| e.to_string())?;

    // 已在运行：直接返回，不重复拉起
    if let Some(existing) = guard.as_mut()
        && existing
            .child
            .try_wait()
            .map_err(|e| e.to_string())?
            .is_none()
    {
        return Ok("already-running".to_string());
    }

    let (program, args, cwd) = resolve_engine_command()?;

    // 帧走独立通道：引擎把 JPEG 以原始字节写进这个 unix socket。
    // 走 stdout 的话，两台设备就是 2.4MB/s 的 base64 JSON 挤在控制通道上，
    // RPC 响应排在几万行帧后面，界面会"卡在 connecting、一帧都收不到"。
    let mut command = Command::new(&program);
    command
        .args(&args)
        .current_dir(&cwd)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        // 引擎日志留在应用日志目录，不继承控制台，也不污染协议 stdout。
        .stderr(Stdio::piped());
    // 开发 venv 有时只 sync 了第三方依赖、没 editable 安装本包；桌面壳也不会继承终端里的 PYTHONPATH。
    let engine_src = cwd.join("src");
    if engine_src.join("gamepilot").is_dir() {
        command.env("PYTHONPATH", engine_src);
    }
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    // 帧走独立通道，不和 JSON-RPC 挤同一根 stdout。
    // unix：AF_UNIX socket；Windows：本机 TCP（标准库没有 AF_UNIX，不能走 unix socket）。
    #[cfg(unix)]
    {
        let frame_socket = bind_frame_socket();
        if let Some((path, listener)) = frame_socket {
            command.env("GAMEPILOT_FRAME_SOCKET", &path);
            let app_for_frames = app.clone();
            std::thread::spawn(move || read_frames(app_for_frames, listener));
            log::info!("帧通道: {}", path.display());
        }
    }
    #[cfg(windows)]
    {
        if let Some((endpoint, listener)) = bind_frame_tcp() {
            command.env("GAMEPILOT_FRAME_SOCKET", &endpoint);
            let app_for_frames = app.clone();
            std::thread::spawn(move || read_frames_tcp(app_for_frames, listener));
            log::info!("帧通道: {endpoint}");
        }
    }

    let mut child = command
        .spawn()
        .map_err(|e| format!("启动引擎失败 ({}): {e}", program.display()))?;

    let stdin = child.stdin.take().ok_or("无法获取引擎 stdin")?;
    let stdout = child.stdout.take().ok_or("无法获取引擎 stdout")?;
    let stderr = child.stderr.take().ok_or("无法获取引擎 stderr")?;

    let app_handle = app.clone();
    std::thread::spawn(move || read_loop(app_handle, stdout));
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).split(b'\n') {
            let line = match line {
                Ok(bytes) => bytes,
                Err(error) => {
                    log::warn!("读取引擎 stderr 失败: {error}");
                    break;
                }
            };
            // 第三方库可能仍写系统代码页字节；不能因一条日志解码失败就丢掉后面所有诊断。
            let line = String::from_utf8_lossy(&line);
            log::info!(target: "gamepilot.engine", "{line}");
        }
    });

    if let Ok(Some(status)) = child.try_wait() {
        return Err(format!(
            "引擎进程启动后立刻退出 ({status})，原因见日志 {}（里面的 gamepilot.engine 那几行）",
            log_file_hint(&app)
        ));
    }

    let started_pid = child.id();
    *guard = Some(EngineProcess {
        child,
        writer: Arc::new(RpcWriter::new(stdin)),
    });
    drop(guard);
    watch_engine_exit(app, started_pid);
    Ok(format!("started: {}", program.display()))
}

/// 盯着引擎进程：**它退出时必须有声音**。
///
/// 以前没人盯：子进程死了，界面上只会冒出一句"引擎未启动，请先调用 engine_start"（开发者文案），
/// 日志里也一行都没有 —— 崩溃现场就这么没了（用户报的「滑动录到一半直接就崩了」）。
/// 现在退出会：写一条 WARN（含退出码）+ 把「引擎已退出」推给前端，界面直接给「重启引擎」。
fn watch_engine_exit(app: AppHandle, pid: u32) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_millis(500));
            let bridge = app.state::<Bridge>();
            let mut guard = match bridge.process.lock() {
                Ok(guard) => guard,
                Err(_) => return,
            };
            let Some(process) = guard.as_mut() else {
                return; // 已经有人清掉了（engine_stop / 上一次退出）
            };
            if process.child.id() != pid {
                return; // 换了新进程：老进程的事不归我管
            }
            match process.child.try_wait() {
                Ok(Some(status)) => {
                    log::warn!("引擎进程已退出: {status}（界面会提示「重启引擎」）");
                    *guard = None;
                    drop(guard);
                    notify_engine_exit(&app, &status.to_string());
                    return;
                }
                Ok(None) => drop(guard),
                Err(error) => {
                    log::warn!("查询引擎进程状态失败: {error}");
                    return;
                }
            }
        }
    });
}

/// 把「引擎退出了」推给前端（走和引擎通知同一条事件通道）。
fn notify_engine_exit(app: &AppHandle, detail: &str) {
    let params = json!({ "reason": detail });
    if let Err(error) = app.emit(
        EVENT_ENGINE,
        Notification {
            method: "engine.exited".to_string(),
            params,
        },
    ) {
        log::warn!("转发引擎退出通知失败: {error}");
    }
}

/// 绑定帧通道的 unix socket（仅 unix 编译）。
#[cfg(unix)]
fn bind_frame_socket() -> Option<(std::path::PathBuf, std::os::unix::net::UnixListener)> {
    // 必须用短路径：macOS 的 AF_UNIX 地址上限约 104 字节，
    // std::env::temp_dir()（/var/folders/...）叠上文件名有超限风险
    let path =
        std::path::PathBuf::from(format!("/tmp/gamepilot-frames-{}.sock", std::process::id()));
    let _ = std::fs::remove_file(&path);
    match std::os::unix::net::UnixListener::bind(&path) {
        Ok(listener) => Some((path, listener)),
        Err(error) => {
            log::warn!("帧通道 socket 创建失败（回退 base64 通道）: {error}");
            None
        }
    }
}

/// Windows 没有 AF_UNIX：本机 TCP 同样把 JPEG 原始字节从 stdout 里拆出去。
#[cfg(windows)]
fn bind_frame_tcp() -> Option<(String, std::net::TcpListener)> {
    match std::net::TcpListener::bind("127.0.0.1:0") {
        Ok(listener) => match listener.local_addr() {
            Ok(addr) => Some((format!("tcp:{addr}"), listener)),
            Err(error) => {
                log::warn!("帧通道 TCP 地址读取失败（回退 base64 通道）: {error}");
                None
            }
        },
        Err(error) => {
            log::warn!("帧通道 TCP 创建失败（回退 base64 通道）: {error}");
            None
        }
    }
}

/// 读帧通道：`[idLen u8][deviceId][jpegLen u32 BE][jpeg bytes]`，循环下去。
#[cfg(unix)]
fn read_frames(app: AppHandle, listener: std::os::unix::net::UnixListener) {
    // 一台设备一条连接（每个 DeviceSession 各连一次）：循环 accept，
    // 每条连接开一个读取线程 —— 只 accept 一次的话，第二台设备的帧会堵在 backlog 里
    for incoming in listener.incoming() {
        match incoming {
            Ok(stream) => {
                let app = app.clone();
                std::thread::spawn(move || read_one_frame_stream(app, stream));
            }
            Err(error) => {
                log::warn!("帧通道连接失败: {error}");
                break;
            }
        }
    }
}

#[cfg(windows)]
fn read_frames_tcp(app: AppHandle, listener: std::net::TcpListener) {
    for incoming in listener.incoming() {
        match incoming {
            Ok(stream) => {
                let _ = stream.set_nodelay(true);
                let app = app.clone();
                std::thread::spawn(move || read_one_frame_stream(app, stream));
            }
            Err(error) => {
                log::warn!("帧通道连接失败: {error}");
                break;
            }
        }
    }
}

fn read_one_frame_stream(app: AppHandle, stream: impl std::io::Read) {
    use std::io::{BufReader, Read};

    let mut reader = BufReader::new(stream);
    loop {
        let mut id_len = [0u8; 1];
        if reader.read_exact(&mut id_len).is_err() {
            break;
        }
        let mut id_buf = vec![0u8; id_len[0] as usize];
        if reader.read_exact(&mut id_buf).is_err() {
            break;
        }
        let mut size_buf = [0u8; 4];
        if reader.read_exact(&mut size_buf).is_err() {
            break;
        }
        let size = u32::from_be_bytes(size_buf) as usize;
        if size == 0 || size > 8 * 1024 * 1024 {
            log::warn!("帧通道收到非法长度 {size}，断开");
            break;
        }
        let mut jpeg = vec![0u8; size];
        if reader.read_exact(&mut jpeg).is_err() {
            break;
        }
        let device_id = String::from_utf8_lossy(&id_buf).to_string();
        if let Ok(mut frames) = app.state::<Bridge>().frames.lock() {
            frames.insert(device_id, jpeg);
        }
    }
    log::debug!("帧通道连接已关闭");
}

/// 发一个 JSON-RPC 请求并等待对应响应。
#[tauri::command]
pub async fn engine_rpc(
    app: AppHandle,
    _bridge: State<'_, Bridge>,
    method: String,
    params: Option<Value>,
) -> Result<Value, String> {
    let started = Instant::now();
    let timeout = match method.as_str() {
        "device.connect" | "device.virtualDisplay.create" => CONNECT_TIMEOUT,
        "device.apk.install" => Duration::from_secs(195),
        "device.apps" => Duration::from_secs(45),
        "device.list" => SCAN_TIMEOUT,
        // 首屏启动时的引擎握手与工作区读取：允许单文件 sidecar 冷启动解压完成
        "engine.ping" | "engine.info" | "workspace.list" | "workspace.tree" | "project.get" => {
            BOOT_RPC_TIMEOUT
        }
        // OCR 识别在引擎内异步执行，RPC 只负责提交任务
        "ocr.recognize" | "ocr.cancel" | "ocr.load" | "ocr.status" => Duration::from_secs(30),
        // YOLOE / 检测预览：首次调用要加载模型，冷启动可能几十秒。
        // `assist.annotate` 同样是「加载模型 + 用示例框 configure」，不归进来的话
        // 一次冷启动的 configure 就会撞上 15s 默认超时，报成"超时"让人去查错方向。
        "recognizer.preview" | "yolo.assist.warmup" | "assist.annotate" => PREVIEW_TIMEOUT,
        "device.touch" => Duration::from_secs(20),
        // Local annotation bundles can contain hundreds of exact recording frames.
        "training.dataset.save"
        | "training.dataset.load"
        | "annotationProject.save"
        | "annotationProject.open"
        | "recognizer.annotations.save"
        | "recognizer.annotations.load" => Duration::from_secs(300),
        _ => RPC_TIMEOUT,
    };
    let deadline = started + timeout;
    // One absolute deadline includes thread-pool scheduling, locks, serialization,
    // writing, and receiving. Pipe IO never holds the process lifecycle mutex.
    let write_deadline = deadline.min(started + RPC_TIMEOUT);
    tauri::async_runtime::spawn_blocking(move || {
        let bridge = app.state::<Bridge>();
        let id = bridge.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        let writer = {
            let guard = lock_until(&bridge.process, write_deadline)?;
            guard.as_ref()
                .ok_or("引擎没在运行（可能刚退出）：点「重启引擎」重开一次")?
                .writer.clone()
        };
        let (sender, receiver) = channel::<Value>();
        let _pending = PendingRequest::register(&bridge.pending, id, sender, write_deadline)?;
        let mut bytes = serde_json::to_vec(&json!({
            "jsonrpc": "2.0", "id": id, "method": method,
            "params": params.unwrap_or_else(|| json!({})),
        })).map_err(|error| error.to_string())?;
        bytes.push(b'\n');
        writer.send_before(bytes, write_deadline)?;
        let received = receiver.recv_timeout(deadline.saturating_duration_since(Instant::now()));
        match received {
        Ok(payload) => {
            if let Some(error) = payload.get("error") {
                // 只把 `message` 给人看。
                // 之前整块 `{code, message}` 打过去，界面上就是一坨 JSON：
                // `引擎返回错误: {"code":-32603,"message":"RuntimeError: 『相机』还在被使用…"}`
                // —— 重点（被哪个界面引用了）全被埋住了。
                // `code` / `data` 留在日志里排查用，不进用户可见的文案。
                let message = error
                    .get("message")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or_else(|| error.to_string());
                return Err(format!("引擎返回错误: {message}"));
            }
            Ok(payload.get("result").cloned().unwrap_or(Value::Null))
        }
        Err(_) => {
            // 以前只说"超时"，既不说哪个方法，也不说日志在哪 —— 别人电脑上就只能来问我们
            // 引擎那侧同时在写"慢请求 / 卡在哪一行（线程栈）"，两边对着看就能定位
            log::warn!(
                "引擎响应超时（>{timeout:?}）: {method}（引擎可能还在忙：它的日志里会有这个请求的耗时与线程栈）"
            );
            Err(format!(
                "引擎响应超时（>{timeout:?}）：{method} 没回。{}细节见 {}",
                timeout_hint(&method),
                log_file_hint(&app)
            ))
        }
        }
    }).await.map_err(|error| error.to_string())?
}

/// 取某台设备的最新一帧 JPEG（原始字节）。
///
/// 前端拿到的是 ArrayBuffer，可以直接 `new Blob([buf])` 造 URL 给 `<img>`，
/// 不用 base64 解码，也没有大 JSON 的 IPC 开销。
#[tauri::command]
pub fn engine_frame(
    bridge: State<'_, Bridge>,
    device_id: String,
) -> Result<tauri::ipc::Response, String> {
    let bytes = bridge
        .frames
        .lock()
        .map_err(|error| error.to_string())?
        .get(&device_id)
        .cloned()
        .unwrap_or_default();
    Ok(tauri::ipc::Response::new(bytes))
}

/// 同上的 base64 版本：万一某些平台把二进制 IPC 序列化成别的形状，前端可以退回这条。
#[tauri::command]
pub fn engine_frame_base64(bridge: State<'_, Bridge>, device_id: String) -> Result<String, String> {
    let frames = bridge.frames.lock().map_err(|error| error.to_string())?;
    Ok(frames
        .get(&device_id)
        .map(|bytes| base64_encode(bytes))
        .unwrap_or_default())
}

/// 停止引擎。先发 `engine.shutdown` 让它把设备会话（含 iPhone 开发隧道）干净关掉，
/// 等不到退出才强杀 —— 直接杀会让手机一直占着开发隧道，之后的连接都被手机拒绝。
#[tauri::command]
pub async fn engine_stop(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bridge = app.state::<Bridge>();
        stop_engine_process(&bridge)
    })
    .await
    .map_err(|error| format!("引擎停止任务失败: {error}"))?
}

/// 优雅退出的最长等待：iPhone 隧道关闭最多十几秒，超过就强杀。
const GRACEFUL_EXIT_WAIT: Duration = Duration::from_secs(8);

fn terminate_engine_tree(child: &mut Child) -> Result<(), String> {
    #[cfg(windows)]
    {
        // A venv launcher is not the actual interpreter. Killing it alone leaves
        // RPC, scrcpy and inference descendants holding sockets and GPU memory.
        let status = Command::new("taskkill")
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|error| format!("终止引擎进程树失败: {error}"))?;
        if status.success()
            || child
                .try_wait()
                .map_err(|error| error.to_string())?
                .is_some()
        {
            return Ok(());
        }
        return Err("无法终止引擎进程树".into());
    }
    #[cfg(not(windows))]
    child.kill().map_err(|error| error.to_string())
}

/// 请求引擎自己收尾退出；返回 true 表示它在 `GRACEFUL_EXIT_WAIT` 内已经退出。
fn request_graceful_exit(bridge: &Bridge, process: &mut EngineProcess) -> bool {
    let id = bridge.next_id.fetch_add(1, Ordering::SeqCst) + 1;
    let Ok(mut bytes) = serde_json::to_vec(&json!({
        "jsonrpc": "2.0", "id": id, "method": "engine.shutdown", "params": {},
    })) else {
        return false;
    };
    bytes.push(b'\n');
    if process
        .writer
        .send_before(bytes, Instant::now() + Duration::from_secs(1))
        .is_err()
    {
        return false;
    }
    let deadline = Instant::now() + GRACEFUL_EXIT_WAIT;
    while Instant::now() < deadline {
        if matches!(process.child.try_wait(), Ok(Some(_))) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}

fn stop_engine_process(bridge: &Bridge) -> Result<(), String> {
    let process = bridge.process.lock().map_err(|e| e.to_string())?.take();
    if let Some(mut process) = process {
        let exited = request_graceful_exit(bridge, &mut process);
        process.writer.retire();
        if !exited {
            terminate_engine_tree(&mut process.child)?;
        }
        let _ = process.child.wait();
    }
    bridge.pending.lock().map_err(|e| e.to_string())?.clear();
    Ok(())
}

/// 读引擎 stdout：带 `id` 的是响应（路由给等待方），其余是通知（转发给前端）。
fn read_loop(app: AppHandle, stdout: impl std::io::Read) {
    let bridge = app.state::<Bridge>();
    for line in BufReader::new(stdout).split(b'\n') {
        let line = match line {
            Ok(bytes) => bytes,
            Err(error) => {
                log::warn!("读取引擎 stdout 失败: {error}");
                return;
            }
        };
        let line = match std::str::from_utf8(&line) {
            Ok(line) => line,
            Err(error) => {
                log::warn!("引擎输出不是 UTF-8，已跳过该行并继续读取: {error}");
                continue;
            }
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(payload) = serde_json::from_str::<Value>(trimmed) else {
            // 协议帧解析失败不能打死读线程：多为引擎侧误写 stdout，记录后跳过
            log::warn!("引擎输出不是合法 JSON: {}", trimmed);
            continue;
        };

        if let Some(id) = payload.get("id").and_then(Value::as_u64) {
            let waiter = bridge
                .pending
                .lock()
                .ok()
                .and_then(|mut map| map.remove(&id));
            if let Some(sender) = waiter {
                let _ = sender.send(payload);
            } else {
                log::warn!("收到无人等待的响应 id={id}");
            }
            continue;
        }

        let method = payload
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_string();
        let mut params = payload.get("params").cloned().unwrap_or(Value::Null);

        // engine.frame：JPEG 留在本地缓存，事件里只留元数据（去掉 jpeg 字段）
        if method == "engine.frame" {
            if let Some(frame) = params.get("jpeg").and_then(Value::as_str)
                && let (Some(device_id), Some(bytes)) = (
                    params.get("deviceId").and_then(Value::as_str),
                    base64_decode(frame),
                )
                && let Ok(mut frames) = bridge.frames.lock()
            {
                frames.insert(device_id.to_string(), bytes);
            }
            if let Some(object) = params.as_object_mut() {
                object.remove("jpeg");
            }
        }

        if let Err(error) = app.emit(EVENT_ENGINE, Notification { method, params }) {
            log::warn!("转发引擎通知失败: {error}");
        }
    }
    log::info!("引擎 stdout 已关闭（进程退出？）");
}

/// 安装包 / `tauri build` 产出目录里的 PyInstaller sidecar（与主程序同目录）。
fn resolve_packaged_sidecar() -> Option<(PathBuf, PathBuf)> {
    let me = std::env::current_exe().ok()?;
    let dir = me.parent()?;
    let mut candidates = vec![env!("GAMEPILOT_SIDECAR_NAME")];
    #[cfg(windows)]
    candidates.push("gamepilot-engine.exe");
    #[cfg(not(windows))]
    candidates.push("gamepilot-engine");
    for name in candidates {
        let path = dir.join(name);
        if path.is_file() {
            return Some((path, dir.to_path_buf()));
        }
    }
    None
}

/// 仓库内 `engine/.venv` 解释器（`tauri dev` / 本地改引擎代码时用）。
fn resolve_repo_venv_engine() -> Option<(PathBuf, Vec<String>, PathBuf)> {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())?;
    let engine_dir = repo_root.join("engine");
    let venv_python = if cfg!(windows) {
        engine_dir.join(".venv").join("Scripts").join("python.exe")
    } else {
        engine_dir.join(".venv").join("bin").join("python")
    };
    if !venv_python.is_file() {
        return None;
    }
    Some((
        venv_python,
        vec!["-m".to_string(), "gamepilot.rpc".to_string()],
        engine_dir,
    ))
}

/// 解析如何启动引擎：
/// 1. `GAMEPILOT_ENGINE_BIN` —— 手动覆盖；
/// 2. **Debug 构建** —— 优先 `engine/.venv`（避免 debug 目录里旧 sidecar 盖住新依赖）；
/// 3. 与主程序同目录的 `gamepilot-engine-*` sidecar（Release 安装包）；
/// 4. 仓库 `engine/.venv`；
/// 5. 系统 `python3`。
fn resolve_engine_command() -> Result<(PathBuf, Vec<String>, PathBuf), String> {
    if let Ok(raw) = std::env::var("GAMEPILOT_ENGINE_BIN") {
        let program = PathBuf::from(raw);
        let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
        return Ok((program, vec!["--stdio".to_string()], cwd));
    }

    // `tauri dev` 会把 binaries/ 里的 sidecar 拷到 gamepilot.exe 旁边；那份往往是上次 build 的快照，
    // 不会跟着 `uv sync` 变。Debug 默认走 venv；要测 sidecar 可设 GAMEPILOT_USE_SIDECAR=1。
    if cfg!(debug_assertions)
        && std::env::var("GAMEPILOT_USE_SIDECAR").is_err()
        && let Some((program, args, cwd)) = resolve_repo_venv_engine()
    {
        log::info!("开发模式使用 engine/.venv: {}", program.display());
        return Ok((program, args, cwd));
    }

    if let Some((program, cwd)) = resolve_packaged_sidecar() {
        log::info!("使用内置引擎 sidecar: {}", program.display());
        return Ok((program, vec!["--stdio".to_string()], cwd));
    }

    if let Some((program, args, cwd)) = resolve_repo_venv_engine() {
        return Ok((program, args, cwd));
    }

    log::warn!("未找到 engine/.venv，回退到系统 python3（先跑 `cd engine && uv sync`）");
    Ok((
        PathBuf::from("python3"),
        vec!["-m".to_string(), "gamepilot.rpc".to_string()],
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .map(|p| p.join("engine"))
            .unwrap_or_else(|| PathBuf::from("engine")),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spawn_engine() -> (
        std::process::Child,
        std::process::ChildStdin,
        BufReader<std::process::ChildStdout>,
    ) {
        let (program, args, cwd) = resolve_engine_command().expect("解析引擎启动命令");
        let mut child = Command::new(&program)
            .args(&args)
            .current_dir(&cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap_or_else(|e| panic!("启动引擎失败 ({}): {e}", program.display()));
        let stdin = child.stdin.take().expect("stdin");
        let stdout = child.stdout.take().expect("stdout");
        (child, stdin, BufReader::new(stdout))
    }

    /// 骨架级端到端：Rust 侧启动命令解析出来的 Python 引擎，确实能 ping 通。
    #[test]
    fn engine_responds_to_ping_over_stdio() {
        let (mut child, mut stdin, mut reader) = spawn_engine();

        let mut line = String::new();
        reader.read_line(&mut line).expect("读取 engine.ready");
        let ready: Value = serde_json::from_str(line.trim()).expect("engine.ready 是合法 JSON");
        assert_eq!(ready["method"], "engine.ready");
        assert!(ready.get("id").is_none(), "通知不应带 id");

        writeln!(
            stdin,
            r#"{{"jsonrpc":"2.0","id":1,"method":"engine.ping","params":{{}}}}"#
        )
        .expect("写入请求");
        stdin.flush().expect("flush");

        line.clear();
        reader.read_line(&mut line).expect("读取 ping 响应");
        let response: Value = serde_json::from_str(line.trim()).expect("响应是合法 JSON");
        assert_eq!(response["id"], 1);
        assert_eq!(response["result"]["pong"], true);
        assert_eq!(response["result"]["protocol"], 3);

        super::terminate_engine_tree(&mut child).expect("清理引擎进程树");
        let _ = child.wait();
    }

    /// 开发态必须解析到仓库内的 venv 解释器（否则说明目录结构或 uv sync 有问题）。
    #[test]
    fn resolves_engine_interpreter_in_repo() {
        if std::env::var("GAMEPILOT_ENGINE_BIN").is_ok() {
            return;
        }
        let (program, args, cwd) = resolve_engine_command().expect("解析引擎启动命令");
        assert!(
            cwd.ends_with("engine"),
            "cwd 应为 engine 目录: {}",
            cwd.display()
        );
        assert_eq!(args, vec!["-m".to_string(), "gamepilot.rpc".to_string()]);
        if cfg!(debug_assertions) && std::env::var("GAMEPILOT_USE_SIDECAR").is_err() {
            let path = program.to_string_lossy();
            assert!(
                path.contains(".venv"),
                "Debug 应优先 venv，而不是 debug 目录里的 sidecar: {}",
                program.display()
            );
        }
        if resolve_repo_venv_engine().is_some() {
            assert!(
                program.exists(),
                "找不到 engine/.venv 解释器（先执行 cd engine && uv sync）: {}",
                program.display()
            );
        }
    }
}

/// 标准 base64 解码（忽略换行与 `=` 填充）。引擎只发 JPEG，字符集固定，够用。
fn base64_decode(input: &str) -> Option<Vec<u8>> {
    fn value(byte: u8) -> Option<u32> {
        match byte {
            b'A'..=b'Z' => Some((byte - b'A') as u32),
            b'a'..=b'z' => Some((byte - b'a' + 26) as u32),
            b'0'..=b'9' => Some((byte - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }

    let mut out = Vec::with_capacity(input.len() / 4 * 3);
    let mut buffer: u32 = 0;
    let mut bits = 0u32;
    for byte in input.bytes() {
        if byte == b'=' || byte == b'\n' || byte == b'\r' {
            continue;
        }
        let digit = value(byte)?;
        buffer = (buffer << 6) | digit;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xFF) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod frame_tests {
    use super::base64_decode;

    #[test]
    fn encodes_round_trip() {
        for sample in [
            &b""[..],
            b"a",
            b"ab",
            b"abc",
            b"hello world",
            &[0u8, 255, 128, 7][..],
        ] {
            let encoded = super::base64_encode(sample);
            assert_eq!(
                super::base64_decode(&encoded).unwrap(),
                sample,
                "样本: {sample:?}"
            );
        }
    }

    #[test]
    fn decodes_padding_and_newlines() {
        assert_eq!(base64_decode("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(base64_decode("aGVs\nbG8=").unwrap(), b"hello");
        assert_eq!(base64_decode("").unwrap(), Vec::<u8>::new());
        assert!(base64_decode("!!!").is_none());
    }
}

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// 标准 base64 编码（带 `=` 填充）。只用于帧数据的兜底通道。
fn base64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(BASE64_ALPHABET[((triple >> 18) & 0x3F) as usize] as char);
        out.push(BASE64_ALPHABET[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            BASE64_ALPHABET[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            BASE64_ALPHABET[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}
