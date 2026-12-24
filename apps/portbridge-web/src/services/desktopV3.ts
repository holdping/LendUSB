/**
 * 桌面 0.3 的版本与恢复契约。后台只读检查，用户点击后重新查找并走原有确认流程。
 */
import { version } from "../../package.json";
import { invokeAgentControlCall } from "./tauriClient";

export const APP_VERSION = version;

/** 仅本次会话确认接入的端口可以进入恢复列表。 */
export interface RecoveryItem {
  host: string;
  busid: string;
  port: number;
  state: "checking" | "offline" | "missing" | "changed" | "ready";
}

/** 清除提示只传来源与原端口，不向 Agent 提交 UI 状态或驱动参数。 */
export const desktopV3 = {
  peerVersion: (host: string) => invokeAgentControlCall<string | null>("PEER_VERSION", { host }),
  recovery: () => invokeAgentControlCall<RecoveryItem[]>("RECOVERY_LIST", {}),
  dismiss: ({host, busid, port}: RecoveryItem) => invokeAgentControlCall<RecoveryItem[]>("DISMISS_RECOVERY", {host, busid, port})
};
