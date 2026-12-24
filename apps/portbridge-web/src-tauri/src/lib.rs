/**
 * PortBridge Tauri v2 原生壳核心库
 * 职责：
 * 1. 在 macOS / Windows 启用原生半透明材质（Linux 自动降级为实体低饱和侧栏）；
 * 2. 暴露白名单校验后的最小 IPC 命令网关，绝不向 WebView 暴露任意文件系统或驱动写权限；
 * 3. 与 docs/api/control-plane-v0.md 对齐错误码与 detail_id 返回结构。
 */
mod agent;
use serde::{Deserialize, Serialize};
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
static AGENT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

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

/** 将 I/O 放到阻塞线程池，不占用 WebView 线程，写操作不排队重放。 */
async fn invoke_agent(
    command: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, IpcErrorPayload> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = AGENT_LOCK
            .try_lock()
            .map_err(|_| agent::fail("DRIVER_BUSY", "本地 Agent 正在执行其他操作，请稍后刷新。"))?;
        agent::call(command, payload)
    })
    .await
    .map_err(|_| agent::fail("INTERNAL", "本地 Agent 调度失败。"))?
}

/** 实际握手返回运行平台、主机地址和共享端、接入端的工具可用性。 */
#[tauri::command]
async fn agent_ipc_status() -> Result<serde_json::Value, IpcErrorPayload> {
    invoke_agent("STATUS".into(), serde_json::json!({})).await
}

/** 仅允许本地主窗口调用，所有命令由原生 Agent 再校验。 */
#[tauri::command]
async fn agent_control_call(
    window: tauri::WebviewWindow,
    command: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, IpcErrorPayload> {
    if window.label() != "main" {
        return Err(agent::fail("PERMISSION_DENIED", "请使用主窗口。"));
    }
    invoke_agent(command, payload).await
}

/** 按平台挂接原生半透明侧栏材质，失败时安全降级不影响窗口启动 */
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
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    /* 同一程序的私有管道入口必须先于 Tauri 初始化，避免弹出第二个窗口。 */
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--usbbridge-agent")) {
        agent::serve();
        return;
    }
    let builder = tauri::Builder::default()
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                configure_native_vibrancy(&window);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            agent_ipc_status,
            agent_control_call
        ]);

    if let Err(err) = builder.run(tauri::generate_context!()) {
        eprintln!("PortBridge Tauri runtime error: {err}");
    }
}
