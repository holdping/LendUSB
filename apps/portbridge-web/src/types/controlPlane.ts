/**
 * LendUSB 控制面协议 v0 前端强类型契约
 * 严格对齐 docs/api/control-plane-v0.md 与后端 src/usb_bridge/lease.py、protocol.py
 */

/** 固定 24 字节控制面 Envelope 与租约默认参数常量 */
export const CONTROL_PLANE_CONSTANTS = {
  MAGIC: 0x55534258,
  VERSION: 1,
  HEADER_BYTES: 24,
  MAX_PAYLOAD_BYTES: 1024 * 1024,
  DEFAULT_LEASE_TTL_SEC: 60,
  MAX_LEASE_TTL_SEC: 3600,
  HEARTBEAT_INTERVAL_MS: 5000,
  HEARTBEAT_TIMEOUT_MS: 15000,
  MAX_URB_PER_SEC: 1024
} as const;

export type Platform = "LINUX" | "WINDOWS" | "MACOS";

export type AccessMode = "TRANSPARENT" | "SDK";

export type LocalRole = "both" | "host" | "client";

export type BindScope = "lan" | "loopback" | "relay";

export type DeviceCategory =
  | "uart"
  | "bulk"
  | "printer"
  | "hid_boot"
  | "storage"
  | "isoch"
  | "composite";

/** 对齐控制面协议 DEVICE_LIST.state 与 src/usb_bridge/lease.py DeviceState */
export type ProtocolDeviceState =
  | "SHAREABLE"
  | "RESERVED"
  | "ACTIVE"
  | "BLOCKED"
  | "OFFLINE";

/** 对齐控制面协议第 5 节公开错误码 */
export type ControlErrorCode =
  | "UNAUTHENTICATED"
  | "PERMISSION_DENIED"
  | "NOT_FOUND"
  | "ALREADY_CLAIMED"
  | "STALE_LEASE"
  | "UNSUPPORTED"
  | "INVALID_ARGUMENT"
  | "RESOURCE_EXHAUSTED"
  | "DEVICE_GONE"
  | "DRIVER_BUSY"
  | "TRANSFER_FAILED"
  | "TRANSPORT_UNAVAILABLE"
  | "SERVICE_UNAVAILABLE"
  | "VERSION_MISMATCH"
  | "INTERNAL";

/** 控制面结构化错误对象（UI 展示错误说明与关联 detailId） */
export class ControlPlaneError extends Error {
  public readonly code: ControlErrorCode;
  public readonly retryable: boolean;
  public readonly detailId: string;
  public readonly retryAfterMs?: number;

  /**
   * 构造机器可读的控制面错误
   * @param code 公开错误码
   * @param retryable 是否可重试
   * @param detailId 本地日志关联 ID
   * @param message 可选诊断摘要
   * @param retryAfterMs 建议重试等待毫秒数
   */
  constructor(
    code: ControlErrorCode,
    retryable: boolean,
    detailId: string,
    message?: string,
    retryAfterMs?: number
  ) {
    super(message ?? code);
    this.name = "ControlPlaneError";
    this.code = code;
    this.retryable = retryable;
    this.detailId = detailId;
    this.retryAfterMs = retryAfterMs;
  }
}

export type InterfaceRiskLevel = "low" | "medium" | "high";

/**
 * 首版接口级审计仅提供诚实的二态决策（allow / isolate）
 * 透明模式与无协议语义解析的 SDK 端点过滤无法保证“仅限只读”
 */
export type InterfaceAuditDecision = "allow" | "isolate";

export interface EndpointSummary {
  addr: string;
  type: "Control" | "Bulk" | "Interrupt" | "Isochronous";
  maxPacketBytes: number;
}

/** 复合设备单个 USB 接口描述符与审计结论 */
export interface UsbInterfaceDescriptor {
  bInterfaceNumber: number;
  name: string;
  classCode: string;
  boundDriver: string;
  risk: InterfaceRiskLevel;
  endpoints: string;
  decision: InterfaceAuditDecision;
  note: string;
}

/** 接口级审计提交记录（整机独占前提下生成 allow_mask，仅 SDK 模式生效） */
export interface InterfaceAuditSubmission {
  deviceId: string;
  descriptorHash: string;
  interfaces: UsbInterfaceDescriptor[];
  allowMask: number;
  allowMaskHex: string;
  highRiskAcknowledged: boolean;
  auditor: string;
}

/** 控制面 CLAIM_GRANT 摘要（fencingToken 采用随机 32 位 hex 字符串对齐后端 lease.py） */
export interface LeaseGrant {
  leaseId: string;
  fencingToken: string;
  expiresAtIso: string;
  ttlSeconds: number;
  mode: AccessMode;
  dataEndpoint: string;
  descriptorDigest: string;
  interfaceAllowMask: number;
}

/** 前端聚合设备模型 */
export interface DeviceRecord {
  id: string;
  name: string;
  vendor: string;
  category: DeviceCategory;
  vidPid: string;
  busId: string;
  speedLabel: string;
  origin: "local" | "remote";
  nodeId: string;
  nodeName: string;
  driverState: string;
  localDriverName: string;
  /** 本机设备是否已解绑原驱动并向控制面导出 */
  localExported: boolean;
  protocolState: ProtocolDeviceState;
  owner: string | null;
  preferredMode: AccessMode;
  ttlSeconds: number;
  ttlLabel: string;
  rttMs: number | null;
  throughputKbps: number | null;
  descriptorHash: string;
  auditedDescriptorHash: string | null;
  allowMaskHex: string | null;
  overrideApproved: boolean;
  readOnlyOnly?: boolean;
  endpoints: EndpointSummary[];
  interfaces?: UsbInterfaceDescriptor[];
  note: string;
  lease?: LeaseGrant;
}

export interface NodeRecord {
  id: string;
  name: string;
  os: string;
  role: string;
  addr: string;
  fingerprint: string;
  latency: string;
  modeSupport: string;
  x: number;
  y: number;
}

export interface UrbLogEntry {
  deviceId: string;
  time: string;
  seq: string;
  direction: string;
  command: "SUBMIT" | "RET_SUBMIT" | "UNLINK";
  endpoint: string;
  length: string;
  status: string;
}

export interface AuditLogEntry {
  time: string;
  code: string;
  target: string;
  actor: string;
  result: string;
  detail: string;
}

export type PolicyMatrix = Record<Exclude<DeviceCategory, "isoch">, boolean>;

export type ActiveView = "quickstart" | "devices" | "nodes" | "diagnostics" | "security" | "settings";

export type DevicePrimaryActionKind =
  | "none"
  | "audit_drawer"
  | "override"
  | "export"
  | "unexport"
  | "mount"
  | "release"
  | "revoke";

export interface DeviceActionPlan {
  kind: DevicePrimaryActionKind;
  label: string;
  tone: "primary" | "secondary" | "danger";
  disabled: boolean;
}
