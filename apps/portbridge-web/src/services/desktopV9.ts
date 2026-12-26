/**
 * LendUSB 0.9.0 后台系统服务与无人值守自动共享桌面 IPC 封装。
 * 严格对齐 docs/api/desktop-0.9.md：全部字段必填且不附带多余字段，
 * 三个命令均返回完整的 ServiceSnapshot 快照，绝不伪造成功或修改系统权限。
 */
import { invokeAgentControlCall } from "./tauriClient";

/** 系统服务启停与重启控制动作枚举。 */
export type ServiceControlAction = "start" | "stop" | "restart";

/** 自动共享规则与候选设备的运行状态枚举。 */
export type ServiceDeviceState =
  | "available"
  | "shared"
  | "attached"
  | "offline"
  | "paused"
  | "blocked";

/** 单条自动共享规则或候选设备记录（id 为完整 64 位小写十六进制）。 */
export interface ServiceRuleItem {
  id: string;
  busid: string;
  vidPid: string;
  name: string;
  state: ServiceDeviceState;
  reason: string;
}

/** 后台系统服务只读快照（未启用或不可达时空列表不代表规则已删除）。 */
export interface ServiceSnapshot {
  supported: boolean;
  installed: boolean;
  running: boolean;
  managed: boolean;
  autoStart: boolean;
  version: string;
  reason: string;
  rules: ServiceRuleItem[];
  candidates: ServiceRuleItem[];
}

const RULE_ID_PATTERN = /^[0-9a-f]{64}$/;

/** 严格校验规则/候选设备标识为 64 位小写十六进制。 */
function assertRuleId(id: string): string {
  const clean = id.trim();
  if (!RULE_ID_PATTERN.test(clean)) {
    throw new Error("无效的设备规则标识");
  }
  return clean;
}

/** LendUSB 0.9.0 后台系统服务 IPC 命令集。 */
export const desktopV9 = {
  /** 只读读取本机后台系统服务状态；即使服务已停止也可查询。 */
  status: () => invokeAgentControlCall<ServiceSnapshot>("SERVICE_STATUS", {}),
  /** 控制已配置的本机系统服务（stop/restart 会中断现有连接）。 */
  control: (action: ServiceControlAction) =>
    invokeAgentControlCall<ServiceSnapshot>("SERVICE_CONTROL", { action }),
  /** 开启或关闭指定设备的无人值守自动共享规则（关闭仅取消自动共享）。 */
  setUnattended: (id: string, enabled: boolean) =>
    invokeAgentControlCall<ServiceSnapshot>("SET_UNATTENDED", {
      id: assertRuleId(id),
      enabled
    })
};
