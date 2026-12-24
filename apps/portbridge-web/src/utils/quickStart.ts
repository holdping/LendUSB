/**
 * PortBridge 面向普通用户的快速开始流程。
 * 这里仅负责筛选安全候选和决定下一步动作，真正的写操作仍由 App 统一经过 IPC 执行。
 */
import type {
  DevicePrimaryActionKind,
  DeviceRecord,
  NodeRecord,
  PolicyMatrix
} from "../types/controlPlane";
import { isDevicePolicyBlocked } from "./policy";

/** 快速开始的两种目标，分别对应 Host 共享和 Client 接入。 */
export type QuickStartRole = "share" | "connect";

/** 快速开始主按钮的可解释动作。 */
export interface QuickStartAction {
  kind: DevicePrimaryActionKind;
  label: string;
  ready: boolean;
  detail: string;
}

/**
 * 为向导筛选候选设备。
 * 共享模式只展示本机设备，接入模式只展示远程且处于空闲可挂载状态的设备。
 */
export function getQuickStartCandidates(
  devices: DeviceRecord[],
  policies: PolicyMatrix,
  role: QuickStartRole
): DeviceRecord[] {
  return devices.filter((device) => {
    if (device.protocolState === "OFFLINE" || isDevicePolicyBlocked(device, policies)) {
      return false;
    }
    if (role === "share") {
      return device.origin === "local" && (device.protocolState === "SHAREABLE" || device.localExported);
    }
    return device.origin === "remote" && device.protocolState === "SHAREABLE" && device.owner === null;
  });
}

/**
 * 将设备当前状态翻译成一个不含技术细节的主动作。
 * 已经共享的设备不会重复执行 export，避免普通用户误触发反向操作。
 */
/**
 * 按操作角色筛选目标节点，避免普通用户把设备所在 Host 或当前电脑选成目标。
 * 接入模式只保留设备真实所在的 Host，保证摘要和后续 IPC 请求指向同一来源。
 */
export function getQuickStartNodes(
  nodes: NodeRecord[],
  device: DeviceRecord | null,
  role: QuickStartRole,
  currentHostName: string
): NodeRecord[] {
  if (!device) {
    return [];
  }

  const isDeviceHost = (node: NodeRecord): boolean =>
    node.id === device.nodeId || node.name === device.nodeName;

  if (role === "connect") {
    return nodes.filter(isDeviceHost);
  }

  return nodes.filter((node) => !isDeviceHost(node) && node.name !== currentHostName);
}

export function getQuickStartAction(device: DeviceRecord, role: QuickStartRole): QuickStartAction {
  if (role === "share") {
    if (device.origin !== "local") {
      return {
        kind: "none",
        label: "需要选择本机设备",
        ready: false,
        detail: "共享模式只能选择插在这台电脑上的 USB 设备。"
      };
    }
    if (device.localExported) {
      return {
        kind: "none",
        label: "设备已在共享",
        ready: true,
        detail: "这台设备已经可以被另一台电脑发现。"
      };
    }
    return {
      kind: "export",
      label: "开始共享",
      ready: false,
      detail: "PortBridge 会先安全释放本机驱动，再启动 USB/IP 共享。"
    };
  }

  if (device.origin !== "remote" || device.protocolState !== "SHAREABLE") {
    return {
      kind: "none",
      label: "设备暂不可接入",
      ready: false,
      detail: "请让 Host 先共享设备，并等待状态变为空闲可挂载。"
    };
  }
  return {
    kind: "mount",
    label: "接入到本机",
    ready: false,
    detail: "PortBridge 会申请短租约并把设备接入到这台电脑。"
  };
}

/** 返回向导当前应聚焦的步骤编号，编号只表示真实的操作顺序。 */
export function getQuickStartStep(
  _role: QuickStartRole,
  device: DeviceRecord | null,
  node: NodeRecord | null
): 1 | 2 | 3 {
  if (!device) return 1;
  if (!node) return 2;
  return 3;
}
