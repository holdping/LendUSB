/**
 * PortBridge Tauri v2 原生壳核心库
 * 职责：
 * 1. 在 macOS / Windows 启用原生半透明材质（Linux 自动降级为实体低饱和侧栏）；
 * 2. 暴露白名单校验后的最小 IPC 命令网关，绝不向 WebView 暴露任意文件系统或驱动写权限；
 * 3. 与 docs/api/control-plane-v0.md 对齐错误码与 detail_id 返回结构。
 */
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

/** 本地 Agent 连通性探测结果 */
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentIpcStatus {
    pub connected: bool,
    pub endpoint: String,
    pub protocol_version: u16,
    pub note: String,
}

/** 生成用于排障关联的轻量 detail_id（不包含敏感业务载荷） */
fn make_detail_id(tag: &str) -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    format!("tauri-{tag}-{nanos:08x}")
}

/** 按操作系统返回默认本地 IPC 通道路径（对齐 control-plane-v0.md 第 6 节） */
fn default_agent_ipc_endpoint() -> String {
    if cfg!(target_os = "windows") {
        String::from(r"\\.\pipe\usbbridge-agent")
    } else if cfg!(target_os = "macos") {
        String::from("/var/run/usbbridge-agent.sock")
    } else {
        String::from("/run/usbbridge/agent.sock")
    }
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

/** 允许经由统一网关转发的控制面命令白名单 */
fn is_allowed_control_command(command: &str) -> bool {
    matches!(
        command,
        "DEVICE_LIST"
            | "CLAIM"
            | "RELEASE"
            | "HEARTBEAT"
            | "EXPORT_DEVICE"
            | "UNEXPORT_DEVICE"
            | "INTERFACE_AUDIT"
            | "POLICY_UPDATE"
            | "FORCE_REVOKE"
    )
}

/** 返回当前桌面壳运行平台、透明模式支持情况及材质状态 */
#[tauri::command]
fn get_runtime_info() -> RuntimeInfo {
    let is_macos = cfg!(target_os = "macos");
    let has_vibrancy = cfg!(any(target_os = "macos", target_os = "windows"));
    RuntimeInfo {
        platform: contract_platform_name(),
        arch: String::from(std::env::consts::ARCH),
        transparent_client_supported: !is_macos,
        native_vibrancy_enabled: has_vibrancy,
        agent_ipc_endpoint: default_agent_ipc_endpoint(),
    }
}

/**
 * 探测本地 usbbridge-agent IPC 端点是否可达
 * 说明：首版壳初始化阶段只检查 Unix Socket 文件存在性，实际 mTLS / 帧协议由后续 Rust Agent 客户端接入。
 */
#[tauri::command]
fn agent_ipc_status() -> AgentIpcStatus {
    let endpoint = default_agent_ipc_endpoint();
    #[cfg(unix)]
    let connected = std::path::Path::new(&endpoint).exists();
    #[cfg(not(unix))]
    let connected = false;

    AgentIpcStatus {
        connected,
        endpoint,
        protocol_version: 1,
        note: if connected {
            String::from("检测到本地 Agent IPC 端点，可进入会话握手。")
        } else {
            String::from("尚未检测到本地 usbbridge-agent，前端可继续运行于演示模式。")
        },
    }
}

/**
 * 白名单控制面命令网关入口
 * 拒绝任何未登记的命令名或超过 1 MiB 上限的载荷，防止前端异常输入触发越权调用。
 */
#[tauri::command]
fn agent_control_call(
    command: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, IpcErrorPayload> {
    if !is_allowed_control_command(command.as_str()) {
        return Err(IpcErrorPayload {
            code: String::from("UNSUPPORTED"),
            retryable: false,
            detail_id: make_detail_id("cmd"),
            message: format!("拒绝未登记的控制面命令: {command}"),
        });
    }

    let serialized = serde_json::to_vec(&payload).map_err(|_| IpcErrorPayload {
        code: String::from("INVALID_ARGUMENT"),
        retryable: false,
        detail_id: make_detail_id("ser"),
        message: String::from("控制面载荷无法序列化。"),
    })?;

    if serialized.len() > (1 << 20) {
        return Err(IpcErrorPayload {
            code: String::from("RESOURCE_EXHAUSTED"),
            retryable: false,
            detail_id: make_detail_id("len"),
            message: String::from("控制面载荷超过 1 MiB 协议上限。"),
        });
    }

    Err(IpcErrorPayload {
        code: String::from("TRANSPORT_UNAVAILABLE"),
        retryable: true,
        detail_id: make_detail_id("ipc"),
        message: String::from("真实本地 usbbridge-agent IPC 通道尚未启动或未完成接入。"),
    })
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
