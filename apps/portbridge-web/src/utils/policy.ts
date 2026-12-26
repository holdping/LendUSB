/**
 * 设备策略判定、接口级审计位掩码计算、操作路由与错误码映射纯函数
 * 所有核心安全不变量集中于此，确保 UI、IPC 层与单元测试共享单一事实源。
 */
import type {
  AccessMode,
  ControlErrorCode,
  DeviceActionPlan,
  DeviceCategory,
  DeviceRecord,
  Platform,
  PolicyMatrix,
  UsbInterfaceDescriptor
} from "../types/controlPlane";
import { CONTROL_PLANE_CONSTANTS, ControlPlaneError } from "../types/controlPlane";

export const CATEGORY_LABELS: Record<DeviceCategory, string> = {
  uart: "串口 UART",
  bulk: "自定义 Bulk",
  printer: "打印机",
  hid_boot: "启动关键输入",
  storage: "大容量存储",
  isoch: "等时音视频",
  composite: "复合设备"
};

export const HIGH_RISK_POLICY_KEYS: ReadonlyArray<keyof PolicyMatrix> = [
  "hid_boot",
  "storage",
  "composite"
];

export const PLATFORM_CAPABILITIES: Record<
  Platform,
  {
    label: string;
    hostName: string;
    capSummary: string;
    note: string;
    transparentAvailable: boolean;
    transparentReason: string;
  }
> = {
  LINUX: {
    label: "Linux",
    hostName: "linux-bench-01",
    capSummary: "Host + Client · vhci 就绪",
    note: "当前视角：Linux（vhci_hcd 透明模式可用）",
    transparentAvailable: true,
    transparentReason: "内核 vhci_hcd 与 usbip_host 支持透明模式。"
  },
  WINDOWS: {
    label: "Windows",
    hostName: "win-lab-host",
    capSummary: "Host + Client · UDE 就绪",
    note: "当前视角：Windows（usbip-win2 UDE 与 WinUSB 可用）",
    transparentAvailable: true,
    transparentReason: "通过 usbip-win2 UDE 驱动加载虚拟 USB 设备。"
  },
  MACOS: {
    label: "macOS",
    hostName: "macbook-pro-m3",
    capSummary: "SDK 模式就绪 · 透明待验证",
    note: "当前视角：macOS（透明模式待 DriverKit 签名验证，自动采用 SDK 模式）",
    transparentAvailable: false,
    transparentReason: "macOS 透明模式需完成 DriverKit 原型与系统扩展签名验证，当前仅开放 SDK 模式。"
  }
};

const ERROR_CODE_TEXT: Record<ControlErrorCode, string> = {
  UNAUTHENTICATED: "身份未认证或证书指纹无效",
  PERMISSION_DENIED: "当前策略禁止此操作",
  NOT_FOUND: "目标设备或租约不存在",
  ALREADY_CLAIMED: "设备已被其他客户端独占持有",
  STALE_LEASE: "租约或 fencing token 已过期",
  UNSUPPORTED: "协议版本、平台或设备能力不支持",
  INVALID_ARGUMENT: "参数格式或范围不合法",
  RESOURCE_EXHAUSTED: "队列、内存或并发配额已满",
  DEVICE_GONE: "物理 USB 设备已拔出",
  DRIVER_BUSY: "本地驱动尚未释放设备",
  TRANSFER_FAILED: "单个 USB 传输请求失败",
  TRANSPORT_UNAVAILABLE: "当前网络传输路径不可用",
  SERVICE_UNAVAILABLE: "后台系统服务暂未响应或无权访问",
  VERSION_MISMATCH: "命令行、桌面与后台服务版本不一致",
  INTERNAL: "Agent 内部错误，请查看 detail_id"
};

/**
 * 将公开错误码映射为可读中文说明
 * @param code control-plane-v0 公开错误码
 */
export function describeControlError(code: ControlErrorCode): string {
  return ERROR_CODE_TEXT[code];
}

/**
 * 将任意异常格式化为包含 detailId 的安全用户提示
 * @param error 捕获到的异常对象
 */
export function formatErrorFeedback(error: unknown): string {
  if (error instanceof ControlPlaneError) {
    return `${describeControlError(error.code)}（detail_id: ${error.detailId}）`;
  }
  return "操作失败，请检查本地 Agent 连接状态。";
}

/**
 * 统一审计日志目标字段格式：VID:PID (BusID)
 * @param device 设备记录
 */
export function formatAuditTarget(device: Pick<DeviceRecord, "vidPid" | "busId">): string {
  return `${device.vidPid} (${device.busId})`;
}

/**
 * 计算给定平台下的实际生效接入模式（macOS 强制收敛为 SDK 模式）
 * @param platform 当前平台
 * @param preferred 用户偏好模式
 */
export function resolveEffectiveMode(platform: Platform, preferred: AccessMode): AccessMode {
  if (!PLATFORM_CAPABILITIES[platform].transparentAvailable) {
    return "SDK";
  }
  return preferred;
}

/**
 * 格式化租约 TTL 说明（严格区分默认 60s 短租约与 3600s 上限）
 * @param ttlSeconds 租约秒数
 */
export function formatTtlLabel(ttlSeconds: number): string {
  if (ttlSeconds <= 0) {
    return "默认锁定";
  }
  const maxSec = CONTROL_PLANE_CONSTANTS.MAX_LEASE_TTL_SEC;
  if (ttlSeconds <= CONTROL_PLANE_CONSTANTS.DEFAULT_LEASE_TTL_SEC) {
    return `TTL ${ttlSeconds}s（上限 ${maxSec}s）`;
  }
  return `TTL ${ttlSeconds}s（5s 心跳续租）`;
}

/**
 * 根据二态接口级审计结论计算 32 位允许掩码
 * @param interfaces 接口描述符与审计决策列表
 * @throws RangeError 接口号越界或重复时抛出
 */
export function computeInterfaceAllowMask(interfaces: UsbInterfaceDescriptor[]): number {
  const seen = new Set<number>();
  let mask = 0;
  for (const iface of interfaces) {
    if (!Number.isInteger(iface.bInterfaceNumber) || iface.bInterfaceNumber < 0 || iface.bInterfaceNumber >= 32) {
      throw new RangeError(`bInterfaceNumber 超出 0..31 范围: ${iface.bInterfaceNumber}`);
    }
    if (seen.has(iface.bInterfaceNumber)) {
      throw new RangeError(`重复的 bInterfaceNumber: ${iface.bInterfaceNumber}`);
    }
    seen.add(iface.bInterfaceNumber);
    if (iface.decision === "allow") {
      mask |= (1 << iface.bInterfaceNumber);
    }
  }
  return mask >>> 0;
}

/** 将允许掩码格式化为定长 8 位十六进制字符串 */
export function formatAllowMaskHex(mask: number): string {
  return "0x" + (mask >>> 0).toString(16).toUpperCase().padStart(8, "0");
}

/** 解析设备的有效接口掩码；未审计的复合设备安全返回 0x00000000（禁止默认 0xFFFFFFFF） */
export function resolveDeviceAllowMask(device: DeviceRecord): number {
  if (device.category === "composite") {
    if (!isInterfaceAuditValid(device) || !device.allowMaskHex) {
      return 0;
    }
    const parsed = Number.parseInt(device.allowMaskHex, 16);
    return Number.isFinite(parsed) ? (parsed >>> 0) : 0;
  }
  return 0xffffffff;
}

/** 校验复合设备接口审计结论是否仍与当前 descriptor_hash 一致 */
export function isInterfaceAuditValid(device: DeviceRecord): boolean {
  if (!device.interfaces || device.interfaces.length === 0) {
    return false;
  }
  return (
    device.auditedDescriptorHash !== null &&
    device.auditedDescriptorHash === device.descriptorHash
  );
}

/** 检测是否存在未被隔离的高风险接口 */
export function hasUnisolatedHighRiskInterface(interfaces: UsbInterfaceDescriptor[]): boolean {
  return interfaces.some((iface) => iface.risk === "high" && iface.decision === "allow");
}

/**
 * 判断设备当前是否处于策略阻止状态
 * 安全不变量：
 * 1. 复合设备必须同时满足“指纹审计有效”且“allowMask > 0”，全局开关不能绕过；
 * 2. 重新关闭高危策略类别时，除设备本身仍有显式覆写标识需被撤销外，全局关闭即阻断。
 */
export function isDevicePolicyBlocked(device: DeviceRecord, policies: PolicyMatrix): boolean {
  if (device.readOnlyOnly || device.category === "isoch") {
    return true;
  }
  if (device.category === "composite") {
    if (!isInterfaceAuditValid(device)) {
      return true;
    }
    const mask = resolveDeviceAllowMask(device);
    if (mask === 0) {
      return true;
    }
    return false;
  }
  if (!policies[device.category] && !device.overrideApproved) {
    return true;
  }
  return false;
}

/**
 * 汇总设备状态徽标文本与语义色
 * 严格区分 OFFLINE / BLOCKED / RESERVED / ACTIVE（按 owner 归属判定本机或他人独占）
 */
export function getDeviceStatusBadge(
  device: DeviceRecord,
  policies: PolicyMatrix,
  currentHostName: string,
  isRecoveryHoldTarget: boolean
): { text: string; tone: "ok" | "warn" | "danger" | "neutral" } {
  if (device.protocolState === "OFFLINE") {
    return { text: "已离线", tone: "neutral" };
  }
  if (isRecoveryHoldTarget) {
    return { text: "断连待确认", tone: "warn" };
  }
  if (device.readOnlyOnly || device.category === "isoch") {
    return { text: "策略阻止", tone: "danger" };
  }
  if (device.category === "composite" && isDevicePolicyBlocked(device, policies)) {
    if (device.auditedDescriptorHash && device.auditedDescriptorHash !== device.descriptorHash) {
      return { text: "指纹已变", tone: "danger" };
    }
    return {
      text: isInterfaceAuditValid(device) && resolveDeviceAllowMask(device) === 0 ? "全隔离" : "待接口审计",
      tone: "danger"
    };
  }
  if (isDevicePolicyBlocked(device, policies)) {
    return {
      text: device.category === "hid_boot" ? "默认锁定" : "策略阻止",
      tone: "danger"
    };
  }
  if (device.protocolState === "ACTIVE") {
    return device.owner === currentHostName
      ? { text: "已挂载本机", tone: "ok" }
      : { text: "他人独占", tone: "warn" };
  }
  if (device.protocolState === "RESERVED") {
    return { text: "租约预留中", tone: "warn" };
  }
  if (device.origin === "local" && !device.localExported) {
    return { text: "本地绑定", tone: "neutral" };
  }
  if (device.protocolState === "SHAREABLE") {
    return { text: "空闲可挂载", tone: "ok" };
  }
  return { text: "策略阻止", tone: "danger" };
}

/**
 * 集中计算设备检查器的主操作按钮行为，彻底杜绝空按钮与非法状态操作
 */
export function resolveDevicePrimaryAction(
  device: DeviceRecord,
  policies: PolicyMatrix,
  currentHostName: string,
  isBusy: boolean
): DeviceActionPlan {
  if (isBusy) {
    return { kind: "none", label: "处理中", tone: "secondary", disabled: true };
  }
  if (device.protocolState === "OFFLINE") {
    return { kind: "none", label: "设备已离线（请重插）", tone: "secondary", disabled: true };
  }
  if (device.readOnlyOnly || device.category === "isoch") {
    return { kind: "none", label: "首版仅支持只读检查", tone: "secondary", disabled: true };
  }
  const hasInterfaces = Boolean(device.interfaces && device.interfaces.length > 0);
  const blocked = isDevicePolicyBlocked(device, policies);
  if (hasInterfaces && blocked) {
    return {
      kind: "audit_drawer",
      label:
        device.auditedDescriptorHash && device.auditedDescriptorHash !== device.descriptorHash
          ? "重新执行接口审计"
          : "打开接口级审计抽屉",
      tone: "primary",
      disabled: false
    };
  }
  if (blocked) {
    return { kind: "override", label: "风险覆写解锁", tone: "danger", disabled: false };
  }
  if (device.protocolState === "ACTIVE") {
    if (device.owner === currentHostName) {
      return { kind: "release", label: "安全释放租约", tone: "secondary", disabled: false };
    }
    if (device.origin === "local") {
      return { kind: "revoke", label: "Host 强制回收租约", tone: "danger", disabled: false };
    }
    return { kind: "none", label: "需由 Host 端释放或回收", tone: "secondary", disabled: true };
  }
  if (device.protocolState === "RESERVED") {
    return { kind: "none", label: "正在建立数据通道", tone: "secondary", disabled: true };
  }
  if (device.origin === "local" && !device.localExported) {
    return { kind: "export", label: "导出共享设备", tone: "primary", disabled: false };
  }
  if (device.origin === "local" && device.localExported) {
    return { kind: "unexport", label: "停止导出并恢复驱动", tone: "secondary", disabled: false };
  }
  return { kind: "mount", label: "挂载到本机", tone: "primary", disabled: false };
}

/**
 * 判断协议帧状态样式（TIMEOUT / ABORT 严禁标绿）
 */
export function getUrbStatusTone(status: string): "ok" | "warn" | "danger" {
  const upper = status.toUpperCase();
  if (upper.includes("TIMEOUT") || upper.includes("FAIL") || upper.includes("ERR")) {
    return "danger";
  }
  if (upper.includes("ABORT") || upper.includes("CANCEL")) {
    return "warn";
  }
  return "ok";
}
