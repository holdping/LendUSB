/**
 * 0.2 桌面端只读扩展。发现的地址仅供选择，任何接入都必须先查找设备并再次确认。
 */
import { invokeAgentControlCall } from "./tauriClient";

/** 地址来自实际应答的数据包，名称仅用于显示，不能作为认证凭据。 */
export interface LanHost {
  host: string;
  name: string;
  /** 0.2 应答或无版本应答保留空值，不能推断具体版本。 */
  appVersion?: string | null;
  /** 0.6.0 可选跨平台元信息，旧报文缺省时界面隐藏对应字段。 */
  platform?: "WINDOWS" | "LINUX" | "MACOS";
  arch?: string;
  osVersion?: string;
}

/** 每项只读探测单独报告状态，缺失的角色不妨碍另一个角色使用。 */
export interface DiagnosticCheck {
  id: string;
  label: string;
  state: "ok" | "warn" | "error";
  detail: string;
}

/** 用户明确选择的远端才参与诊断。未指定时仅检查本机。 */
export const desktopV2 = {
  discover: () => invokeAgentControlCall<LanHost[]>("DISCOVER_HOSTS", {}),
  diagnose: (host?: string) => invokeAgentControlCall<DiagnosticCheck[]>("DIAGNOSE", host === undefined ? {} : { host })
};
