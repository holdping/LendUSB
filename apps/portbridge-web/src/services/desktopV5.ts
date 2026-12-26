/** Windows 0.5 本机 IPC。收藏键由常驻 Agent 生成，不允许界面指定网络地址或工具路径。 */
import type { UsbDevice } from "./desktopAgent";
import { invokeAgentControlCall } from "./tauriClient";

/** 设备与配对证书关联。host 是最近核实的地址，不是授权依据。 */
export interface SavedDevice {
  key: string;
  host: string;
  busid: string;
  name: string;
  vidPid: string;
  autoRecover: boolean;
  autoEligible: boolean;
  state: "saved" | "connected" | "recovering" | "manual";
  /** 0.8.0 可选自动接入偏好与运行时状态；旧版 Agent 缺省时隐藏新开关。 */
  onStartup?: boolean;
  onOnline?: boolean;
  allowRelay?: boolean;
  automation?: "off" | "watching" | "checking" | "waiting" | "connected" | "stopped" | "manual";
  reason?: string;
  retryInMs?: number | null;
}

/** 接入端视角的累计计数。rttUs 来自 TCP，USB 请求延迟没有可靠测量值时保持未知。 */
export interface TransferSession {
  key: string;
  host: string;
  busid: string;
  port: number;
  name: string;
  vidPid: string;
  elapsedMs: number;
  upBytes: number;
  downBytes: number;
  upBps: number;
  downBps: number;
  rttUs: number | null;
  usbP95Us: number | null;
  interruptions: number;
  encrypted: boolean;
  autoEligible: boolean;
  /** 0.7.0 可选连接路径；缺省时由界面保持兼容展示，中继时 RTT 仅反映本机到中继这一段。 */
  path?: "direct" | "relay";
}

/** 快照只反映当前用户的收藏和经驱动回读的加密连接。 */
export interface DeviceCenter {
  favorites: SavedDevice[];
  sessions: TransferSession[];
}

/** 托盘仅发送不含地址的操作意图，窗口核验当前选择并复用现有风险确认。 */
export interface TrayDeviceAction {
  key: string;
  action: "connect" | "disconnect";
}

/** 保存、移除和自动恢复偏好均需用户明确操作，解析原设备不会接入。 */
export const desktopV5 = {
  center: () => invokeAgentControlCall<DeviceCenter>("DEVICE_CENTER", {}),
  save: (key: string, enabled: boolean, autoRecover: boolean) =>
    invokeAgentControlCall<DeviceCenter>("FAVORITE_SET", { key, enabled, autoRecover }),
  resolve: (key: string) => invokeAgentControlCall<{ host: string; device: UsbDevice }>("FAVORITE_RESOLVE", { key }),
  report: () => invokeAgentControlCall<{ filename: string }>("EXPORT_DIAGNOSTICS", {})
};
