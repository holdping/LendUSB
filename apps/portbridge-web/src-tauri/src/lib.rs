/**
 * LendUSB Tauri v2 原生壳核心库
 * 职责：
 * 1. 在 macOS / Windows 启用原生半透明材质（Linux 自动降级为实体低饱和侧栏）；
 * 2. 暴露白名单校验后的最小 IPC 命令网关，绝不向 WebView 暴露任意文件系统或驱动写权限；
 * 3. 与 docs/api/control-plane-v0.md 对齐错误码与 detail_id 返回结构。
 */
mod agent;
/** 独立命令行入口，仅使用本机服务，无需创建 Tauri 窗口。 */
pub fn cli() -> i32 {
    agent::cli::main()
}
/** 开发者使用的同步用户态接口，不注册 WebView 命令。 */
pub use agent::sdk;
/* 只有桌面目标需要托盘、更新窗口和 Tauri IPC。 */
#[cfg(feature = "desktop")]
mod tray;
#[cfg(any(feature = "desktop", test))]
mod update;
/** 公钥的来源不依赖图形界面，命令行和桌面构建都可读取。 */
const UPDATE_PUBLIC_KEY: Option<&str> = option_env!("LENDUSB_UPDATE_PUBLIC_KEY");
use serde::{Deserialize, Serialize};
#[cfg(feature = "desktop")]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(feature = "desktop")]
use tauri::Manager;

/** 前端与原生壳共享的结构化错误响应 */
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IpcErrorPayload {
    pub code: String,
    pub retryable: bool,
    pub detail_id: String,
    pub message: String,
}

/** 运行时平台信息与本地 usbbridge-agent IPC 端点路径 */
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub platform: String,
    pub arch: String,
    pub transparent_client_supported: bool,
    pub native_vibrancy_enabled: bool,
    pub agent_ipc_endpoint: String,
}

/** 同一桌面进程内只允许一项硬件事务，防止重复点击并发修改同一端口。 */
#[cfg(feature = "desktop")]
static AGENT_LOCK: std::sync::RwLock<()> = std::sync::RwLock::new(());
#[cfg(feature = "desktop")]
static TRAY_ACTIVE: AtomicBool = AtomicBool::new(false);

/** 后台刷新、发现与诊断各有独立的只读通道。硬件写入始终独占且不排队。 */
#[cfg(feature = "desktop")]
static READ_SLOTS: [std::sync::Mutex<()>; 3] = [
    std::sync::Mutex::new(()),
    std::sync::Mutex::new(()),
    std::sync::Mutex::new(()),
];
#[cfg(feature = "desktop")]
static DISCOVERY_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
#[cfg(feature = "desktop")]
static DIAGNOSTIC_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/** 生成用于排障关联的轻量 detail_id（不包含敏感业务载荷） */
fn make_detail_id(tag: &str) -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    format!("tauri-{tag}-{nanos:08x}")
}

/** 将 Rust 目标平台映射为前端契约枚举名 */
fn contract_platform_name() -> String {
    if cfg!(target_os = "macos") {
        String::from("MACOS")
    } else if cfg!(target_os = "windows") {
        String::from("WINDOWS")
    } else {
        String::from("LINUX")
    }
}

/** 返回当前桌面壳运行平台、透明模式支持情况及材质状态 */
#[cfg(feature = "desktop")]
#[tauri::command]
fn get_runtime_info() -> RuntimeInfo {
    let has_vibrancy = cfg!(any(target_os = "macos", target_os = "windows"));
    RuntimeInfo {
        platform: contract_platform_name(),
        arch: String::from(std::env::consts::ARCH),
        transparent_client_supported: agent::client_available(),
        native_vibrancy_enabled: has_vibrancy,
        agent_ipc_endpoint: agent::ENDPOINT.into(),
    }
}

/** 设备枚举和诊断允许并读。写操作不入队，独占从预检到最终回读的整个子进程周期。 */
#[cfg(feature = "desktop")]
fn with_device_access<T>(
    command: &str,
    action: impl FnOnce() -> Result<T, IpcErrorPayload>,
) -> Result<T, IpcErrorPayload> {
    let busy = || agent::fail("DRIVER_BUSY", "本地 Agent 正在执行其他操作，请稍后刷新。");
    let _slot = match command {
        "SERVICE_STATUS" | "DEVICE_LIST" | "PORT_LIST" | "STATUS" | "REMOTE_LIST"
        | "PEER_VERSION" | "DEVICE_CENTER" | "FAVORITE_RESOLVE" | "RECOVERY_LIST"
        | "DISMISS_RECOVERY" | "SECURITY_STATUS" | "RELAY_STATUS" | "PEER_PROBE"
        | "CHECK_APPROVAL" => READ_SLOTS.iter().find_map(|slot| slot.try_lock().ok()),
        "DISCOVER_HOSTS" => DISCOVERY_LOCK.try_lock().ok(),
        "DIAGNOSE" | "EXPORT_DIAGNOSTICS" => DIAGNOSTIC_LOCK.try_lock().ok(),
        _ => {
            let _write = AGENT_LOCK.try_write().map_err(|_| busy())?;
            return action();
        }
    }
    .ok_or_else(busy)?;
    /* 网络发现、工具路径检查和远端列表均不访问本机硬件。 */
    let _read = if matches!(
        command,
        "DIAGNOSE" | "EXPORT_DIAGNOSTICS" | "DEVICE_LIST" | "PORT_LIST"
    ) {
        Some(AGENT_LOCK.try_read().map_err(|_| busy())?)
    } else {
        None
    };
    action()
}

/** 用嵌套调用验证锁的真实持有范围，禁止在测试中启动系统工具。 */
#[cfg(feature = "desktop")]
#[test]
fn prevent_writes_during_inventory_or_diagnostics() {
    for read in ["DIAGNOSE", "EXPORT_DIAGNOSTICS", "DEVICE_LIST", "PORT_LIST"] {
        let nested = with_device_access(read, || with_device_access("CLAIM", || Ok(())));
        assert_eq!(nested.unwrap_err().code, "DRIVER_BUSY");
        let nested = with_device_access("RELEASE", || with_device_access(read, || Ok(())));
        assert_eq!(nested.unwrap_err().code, "DRIVER_BUSY");
    }
    assert!(with_device_access("DIAGNOSE", || with_device_access("PORT_LIST", || Ok(()))).is_ok());
    assert!(
        with_device_access("EXPORT_DIAGNOSTICS", || with_device_access(
            "PORT_LIST",
            || Ok(())
        ))
        .is_ok()
    );
    assert!(
        with_device_access("CLAIM", || with_device_access("DISCOVER_HOSTS", || Ok(()))).is_ok()
    );
}

/** 将 I/O 放到阻塞线程池，不占用 WebView 线程，写操作不排队重放。 */
#[cfg(feature = "desktop")]
async fn invoke_agent(
    command: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, IpcErrorPayload> {
    tauri::async_runtime::spawn_blocking(move || {
        let diagnose = command == "DIAGNOSE";
        let mut result = with_device_access(&command, || agent::call(command.clone(), payload))?;
        if diagnose {
            agent::diagnostics::append_discovery(&mut result);
        }
        if command == "STATUS" {
            result["trayActive"] = TRAY_ACTIVE.load(Ordering::Acquire).into();
        }
        Ok(result)
    })
    .await
    .map_err(|_| agent::fail("INTERNAL", "本地 Agent 调度失败。"))?
}

/** 实际握手返回运行平台、主机地址和共享端、接入端的工具可用性。 */
#[cfg(feature = "desktop")]
#[tauri::command]
async fn agent_ipc_status() -> Result<serde_json::Value, IpcErrorPayload> {
    invoke_agent("STATUS".into(), serde_json::json!({})).await
}

/** 仅允许本地主窗口调用，所有命令由原生 Agent 再校验。 */
#[cfg(feature = "desktop")]
#[tauri::command]
async fn agent_control_call(
    window: tauri::WebviewWindow,
    command: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, IpcErrorPayload> {
    if window.label() != "main" {
        return Err(agent::fail("PERMISSION_DENIED", "请使用主窗口。"));
    }
    /* 下载目录由系统决定。校验大文件时不占用 USB 事务锁和窗口事件线程。 */
    if command == "CHECK_UPDATE" {
        if payload != serde_json::json!({}) {
            return Err(agent::fail(
                "INVALID_ARGUMENT",
                "检查更新不接受路径或参数。",
            ));
        }
        let dir = window
            .path()
            .download_dir()
            .map_err(|_| agent::fail("PERMISSION_DENIED", "无法定位下载目录。"))?;
        return tauri::async_runtime::spawn_blocking(move || {
            update::scan(
                &dir,
                std::env::consts::OS,
                std::env::consts::ARCH,
                env!("CARGO_PKG_VERSION"),
            )
        })
        .await
        .ok()
        .and_then(std::result::Result::ok)
        .ok_or_else(|| agent::fail("TRANSFER_FAILED", "无法读取下载目录。"));
    }
    if command == "EXPORT_DIAGNOSTICS" {
        let dir = window
            .path()
            .download_dir()
            .map_err(|_| agent::fail("PERMISSION_DENIED", "无法定位下载目录。"))?;
        let report = invoke_agent(command, payload).await?;
        let filename = write_report(&dir, &report)
            .map_err(|_| agent::fail("TRANSFER_FAILED", "请检查下载目录的写入权限和可用空间。"))?;
        return Ok(serde_json::json!({"filename":filename}));
    }
    invoke_agent(command, payload).await
}

/** Windows 报告保存到系统下载目录，不接收脚本传入的路径。 */
#[cfg(feature = "desktop")]
fn write_report(dir: &std::path::Path, report: &serde_json::Value) -> std::io::Result<String> {
    use std::io::Write;
    let nonce = getrandom::u64().map_err(|_| std::io::ErrorKind::Other)?;
    let name = format!("LendUSB-diagnostics-{nonce:016x}.json");
    let path = dir.join(&name);
    let data = serde_json::to_vec_pretty(report)?;
    let mut file = std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&path)?;
    if let Err(e) = file.write_all(&data).and_then(|_| file.sync_all()) {
        drop(file);
        let _ = std::fs::remove_file(path);
        return Err(e);
    }
    Ok(name)
}

/** 临时目录验证固定文件名、连续导出不覆盖及内容可读性。 */
#[cfg(feature = "desktop")]
#[test]
fn diagnostics_export_creates_unique_json() {
    let dir = std::env::temp_dir().join(format!("pb-report-{:x}", getrandom::u64().unwrap()));
    std::fs::create_dir(&dir).unwrap();
    let data = serde_json::json!({"sessionCount":1});
    let first = write_report(&dir, &data).unwrap();
    let next = write_report(&dir, &data).unwrap();
    assert_ne!(first, next);
    for name in [first, next] {
        assert!(name.starts_with("LendUSB-diagnostics-") && name.ends_with(".json"));
        let file = dir.join(&name);
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&std::fs::read(&file).unwrap()).unwrap(),
            data
        );
        std::fs::remove_file(file).unwrap();
    }
    std::fs::remove_dir(dir).unwrap();
}

/** 按平台挂接原生半透明侧栏材质，失败时安全降级不影响窗口启动 */
#[cfg(feature = "desktop")]
fn configure_native_vibrancy(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial};
        let _ = apply_vibrancy(window, NSVisualEffectMaterial::Sidebar, None, None);
    }

    #[cfg(target_os = "windows")]
    {
        use window_vibrancy::{apply_acrylic, apply_mica};
        if apply_mica(window, None).is_err() {
            let _ = apply_acrylic(window, Some((245, 246, 249, 178)));
        }
    }

    #[cfg(target_os = "linux")]
    {
        let _ = window;
    }
}

/** 启动 Tauri v2 桌面应用运行时 */
#[cfg(feature = "desktop")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    if std::env::args().nth(1).as_deref() == Some("--lendusb-service") {
        agent::service::dispatcher();
        return;
    }
    /* 同一程序的私有管道入口必须先于 Tauri 初始化，避免弹出第二个窗口。 */
    if let Some(arg @ ("--usbbridge-agent" | "--usbbridge-agent-resident")) = std::env::args_os()
        .nth(1)
        .as_deref()
        .and_then(|s| s.to_str())
    {
        agent::serve(arg == "--usbbridge-agent-resident");
        return;
    }
    /* 管道子进程不参与桌面单实例判断，避免将每次 Agent 启动误当成打开窗口。 */
    let activation = tray::activate();
    if matches!(activation, tray::Activation::Restored) {
        return;
    }
    let builder = tauri::Builder::default()
        .setup(move |app| {
            if !agent::service::managed() {
                agent::discovery::start();
            }
            /* 登录后隐藏的 WebView 不执行前台轮询。由原生端独立启动常驻服务和监听器。 */
            tauri::async_runtime::spawn_blocking(|| {
                let _ = agent::call("SECURITY_STATUS".into(), serde_json::json!({}));
            });
            if let Some(window) = app.get_webview_window("main") {
                configure_native_vibrancy(&window);
                tray::listen(app.handle().clone(), activation);
                if tray::install(app, &window).is_ok() {
                    TRAY_ACTIVE.store(true, Ordering::Release);
                    /* 仅确认托盘可用后才允许登录启动时隐藏，避免没有恢复窗口的入口。 */
                    if std::env::args_os().nth(1).is_some_and(|a| a == "--tray") {
                        let _ = window.hide();
                    }
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            agent_ipc_status,
            agent_control_call
        ]);

    if let Err(err) = builder.run(tauri::generate_context!()) {
        eprintln!("LendUSB Tauri runtime error: {err}");
    }
}
