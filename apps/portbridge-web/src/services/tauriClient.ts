/**
 * Tauri v2 原生壳运行时检测与 IPC 桥接辅助模块
 * 在纯浏览器开发环境下自动返回 null，不强依赖 __TAURI_INTERNALS__。
 */
import { invoke } from "@tauri-apps/api/core";
import type { Platform } from "../types/controlPlane";
import { ControlPlaneError } from "../types/controlPlane";

export interface TauriRuntimeInfo {
  platform: Platform;
  arch: string;
  transparentClientSupported: boolean;
  nativeVibrancyEnabled: boolean;
  agentIpcEndpoint: string;
}

/** 每次调用都会向实际 Agent 发起一次握手。工具路径与设备实例路径只在原生端使用。 */
export interface TauriAgentIpcStatus {
  /** 旧版可缺省，托盘不可用时按正常关窗退出。 */
  appVersion?: string;
  /** 0.6.0 跨平台扩展字段，旧端可缺省。 */
  arch?: string;
  osVersion?: string;
  secureAgent?: boolean;
  sdkOnly?: boolean;
  roleSetup?: boolean;
  resident?: boolean;
  trayActive?: boolean;
  platform: Platform;
  addresses: string[];
  hostTool: boolean;
  clientTool: boolean;
  connected: boolean;
  endpoint: string;
  protocolVersion: number;
  note: string;
}

/** 判断当前前端是否运行在 Tauri v2 WebView 容器内 */
export function isTauriEnvironment(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in window
  );
}

/** 读取 Rust 原生壳返回的平台能力与本地 IPC 路径 */
export async function getTauriRuntimeInfo(): Promise<TauriRuntimeInfo | null> {
  if (!isTauriEnvironment()) {
    return null;
  }
  return invoke<TauriRuntimeInfo>("get_runtime_info");
}

/** 探测本地 usbbridge-agent IPC 端点连通性 */
export async function getTauriAgentStatus(): Promise<TauriAgentIpcStatus | null> {
  if (!isTauriEnvironment()) {
    return null;
  }
  return invoke<TauriAgentIpcStatus>("agent_ipc_status").catch(reportAgentFailure);
}

/** 统一握手与操作错误，保留原生端的诊断编号，避免将可处理的故障泛化。 */
function reportAgentFailure(err: unknown): never {
  if (err && typeof err === "object" && "code" in err && "detailId" in err) {
    const e = err as {
      code: ControlPlaneError["code"];
      retryable?: boolean;
      detailId: string;
      message?: string;
    };
    throw new ControlPlaneError(e.code, Boolean(e.retryable), e.detailId, e.message);
  }
  throw new ControlPlaneError("INTERNAL", false, "tauri-unknown", "Tauri IPC 调用失败。");
}

/** 通过 Rust 白名单网关转发控制面命令，并将错误结构转换为 ControlPlaneError */
export async function invokeAgentControlCall<T>(
  command: string,
  payload: Record<string, unknown>
): Promise<T> {
  if (!isTauriEnvironment()) {
    throw new ControlPlaneError(
      "TRANSPORT_UNAVAILABLE",
      true,
      "web-no-tauri",
      "当前处于浏览器环境，未启用 Tauri 原生 IPC 网关。"
    );
  }
  return invoke<T>("agent_control_call", { command, payload }).catch(reportAgentFailure);
}
