/**
 * 本地 Agent IPC 抽象接口与严格校验的 Mock 实现
 * 所有写操作必须经由此层执行二次安全检查，禁止 UI 直接绕过控制面修改状态。
 */
import type {
  AccessMode,
  DeviceRecord,
  InterfaceAuditSubmission,
  LeaseGrant,
  NodeRecord,
  Platform,
  PolicyMatrix
} from "../types/controlPlane";
import { CONTROL_PLANE_CONSTANTS, ControlPlaneError } from "../types/controlPlane";
import { INITIAL_DEVICES, INITIAL_NODES } from "../data/mockFixtures";
import { PLATFORM_CAPABILITIES, computeInterfaceAllowMask } from "../utils/policy";

export interface PortBridgeIpcClient {
  listDevices(): Promise<DeviceRecord[]>;
  listNodes(): Promise<NodeRecord[]>;
  refreshBus(): Promise<DeviceRecord[]>;
  exportDevice(device: DeviceRecord, policies: PolicyMatrix): Promise<void>;
  unexportDevice(device: DeviceRecord): Promise<void>;
  claimDevice(
    device: DeviceRecord,
    platform: Platform,
    requestedMode: AccessMode,
    ttlSec: number,
    interfaceAllowMask: number
  ): Promise<LeaseGrant>;
  releaseDevice(device: DeviceRecord, leaseId?: string, fencingToken?: string): Promise<void>;
  revokeLease(device: DeviceRecord, isLocalHost: boolean): Promise<void>;
  overridePolicy(device: DeviceRecord, confirmationText: string, acknowledged: boolean): Promise<void>;
  submitInterfaceAudit(device: DeviceRecord, submission: InterfaceAuditSubmission): Promise<void>;
  updatePolicy(key: keyof PolicyMatrix, enabled: boolean, confirmationText?: string): Promise<void>;
  updateSecurityFlag(flag: "tlsStrict" | "rateLimitEnabled", enabled: boolean, acknowledged: boolean): Promise<void>;
  reconnectSession(device: DeviceRecord, platform: Platform, mode: AccessMode, ttlSec: number, allowMask: number): Promise<LeaseGrant>;
  pairNode(name: string, addr: string, fingerprint: string): Promise<NodeRecord>;
}

/** 生成不可预测的 32 位十六进制随机令牌（对齐后端 secrets.token_hex(16)） */
function generateSecureHexToken(prefix: string): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}-${hex}`;
}

/** 生成用于日志排障关联的 detail_id */
function makeDetailId(): string {
  return generateSecureHexToken("det").slice(0, 16);
}

/** 创建带完整安全校验的 Mock Agent IPC 客户端 */
export function createMockAgentClient(): PortBridgeIpcClient {
  return {
    async listDevices() {
      return INITIAL_DEVICES.map((d) => ({ ...d }));
    },

    async listNodes() {
      return INITIAL_NODES.map((n) => ({ ...n }));
    },

    async refreshBus() {
      return INITIAL_DEVICES.map((d) => ({ ...d }));
    },

    async exportDevice(device, policies) {
      if (device.protocolState === "OFFLINE") {
        throw new ControlPlaneError("DEVICE_GONE", false, makeDetailId(), "device is offline");
      }
      if (device.readOnlyOnly || device.category === "isoch") {
        throw new ControlPlaneError("UNSUPPORTED", false, makeDetailId(), "isochronous devices unsupported in MVP");
      }
      if (device.category === "composite") {
        if (!device.auditedDescriptorHash || device.auditedDescriptorHash !== device.descriptorHash) {
          throw new ControlPlaneError("PERMISSION_DENIED", false, makeDetailId(), "composite audit missing or stale");
        }
        if (!device.allowMaskHex || Number.parseInt(device.allowMaskHex, 16) === 0) {
          throw new ControlPlaneError("PERMISSION_DENIED", false, makeDetailId(), "all composite interfaces isolated");
        }
      } else if (!policies[device.category] && !device.overrideApproved) {
        throw new ControlPlaneError("PERMISSION_DENIED", false, makeDetailId(), "category blocked by policy");
      }
    },

    async unexportDevice(device) {
      if (device.protocolState === "ACTIVE" || device.protocolState === "RESERVED") {
        throw new ControlPlaneError("DRIVER_BUSY", true, makeDetailId(), "cannot unexport leased device");
      }
    },

    async claimDevice(device, platform, requestedMode, ttlSec, interfaceAllowMask) {
      if (device.protocolState === "OFFLINE") {
        throw new ControlPlaneError("DEVICE_GONE", false, makeDetailId(), "device is offline");
      }
      if (device.protocolState === "ACTIVE" || device.protocolState === "RESERVED") {
        throw new ControlPlaneError("ALREADY_CLAIMED", true, makeDetailId(), "device already claimed", 1500);
      }
      if (requestedMode === "TRANSPARENT" && !PLATFORM_CAPABILITIES[platform].transparentAvailable) {
        throw new ControlPlaneError("UNSUPPORTED", false, makeDetailId(), "transparent mode unsupported on macOS");
      }
      if (ttlSec < 1 || ttlSec > CONTROL_PLANE_CONSTANTS.MAX_LEASE_TTL_SEC) {
        throw new ControlPlaneError("INVALID_ARGUMENT", false, makeDetailId(), "ttl out of bounds");
      }
      if (device.category === "composite" && (interfaceAllowMask >>> 0) === 0) {
        throw new ControlPlaneError("PERMISSION_DENIED", false, makeDetailId(), "allow_mask must be non-zero");
      }
      return {
        leaseId: generateSecureHexToken("lease"),
        fencingToken: generateSecureHexToken("fence"),
        expiresAtIso: new Date(Date.now() + ttlSec * 1000).toISOString(),
        ttlSeconds: ttlSec,
        mode: requestedMode,
        dataEndpoint: "192.168.10.21:3241",
        descriptorDigest: device.descriptorHash,
        interfaceAllowMask: requestedMode === "SDK" ? (interfaceAllowMask >>> 0) : 0xffffffff
      };
    },

    async releaseDevice(device, leaseId, fencingToken) {
      if (device.lease && (device.lease.leaseId !== leaseId || device.lease.fencingToken !== fencingToken)) {
        throw new ControlPlaneError("STALE_LEASE", false, makeDetailId(), "stale fencing token");
      }
    },

    async revokeLease(device, isLocalHost) {
      if (!isLocalHost) {
        throw new ControlPlaneError("PERMISSION_DENIED", false, makeDetailId(), "only host may force revoke lease");
      }
      if (device.protocolState === "OFFLINE") {
        throw new ControlPlaneError("DEVICE_GONE", false, makeDetailId(), "device is offline");
      }
    },

    async overridePolicy(device, confirmationText, acknowledged) {
      if (device.readOnlyOnly || device.category === "isoch") {
        throw new ControlPlaneError("UNSUPPORTED", false, makeDetailId(), "cannot override unsupported category");
      }
      if (!acknowledged || confirmationText.trim().toUpperCase() !== "OVERRIDE") {
        throw new ControlPlaneError("INVALID_ARGUMENT", false, makeDetailId(), "missing OVERRIDE confirmation");
      }
    },

    async submitInterfaceAudit(device, submission) {
      if (submission.descriptorHash !== device.descriptorHash) {
        throw new ControlPlaneError("STALE_LEASE", false, makeDetailId(), "descriptor hash changed during audit");
      }
      const computed = computeInterfaceAllowMask(submission.interfaces);
      if (computed !== (submission.allowMask >>> 0)) {
        throw new ControlPlaneError("INVALID_ARGUMENT", false, makeDetailId(), "allow_mask mismatch");
      }
      const hasRisk = submission.interfaces.some((i) => i.risk === "high" && i.decision === "allow");
      if (hasRisk && !submission.highRiskAcknowledged) {
        throw new ControlPlaneError("PERMISSION_DENIED", false, makeDetailId(), "high risk acknowledgement required");
      }
    },

    async updatePolicy(key, enabled, confirmationText) {
      if (enabled && (key === "storage" || key === "hid_boot" || key === "composite")) {
        if ((confirmationText ?? "").trim().toUpperCase() !== "OVERRIDE") {
          throw new ControlPlaneError("INVALID_ARGUMENT", false, makeDetailId(), "OVERRIDE required for high-risk policy");
        }
      }
    },

    async updateSecurityFlag(_flag, enabled, acknowledged) {
      if (!enabled && !acknowledged) {
        throw new ControlPlaneError("PERMISSION_DENIED", false, makeDetailId(), "explicit acknowledgement required to downgrade security");
      }
    },

    async reconnectSession(device, platform, mode, ttlSec, allowMask) {
      if (device.protocolState === "OFFLINE") {
        throw new ControlPlaneError("DEVICE_GONE", false, makeDetailId(), "device is offline");
      }
      if (mode === "TRANSPARENT" && !PLATFORM_CAPABILITIES[platform].transparentAvailable) {
        throw new ControlPlaneError("UNSUPPORTED", false, makeDetailId(), "transparent mode unsupported");
      }
      return {
        leaseId: generateSecureHexToken("lease"),
        fencingToken: generateSecureHexToken("fence"),
        expiresAtIso: new Date(Date.now() + ttlSec * 1000).toISOString(),
        ttlSeconds: ttlSec,
        mode,
        dataEndpoint: "192.168.10.21:3241",
        descriptorDigest: device.descriptorHash,
        interfaceAllowMask: mode === "SDK" ? (allowMask >>> 0) : 0xffffffff
      };
    },

    async pairNode(name, addr, fingerprint) {
      const cleanName = name.trim();
      const cleanAddr = addr.trim();
      if (!cleanName || !cleanAddr) {
        throw new ControlPlaneError("INVALID_ARGUMENT", false, makeDetailId(), "node name and address required");
      }
      return {
        id: generateSecureHexToken("node").slice(0, 14),
        name: cleanName,
        os: "Linux arm64",
        role: "Host（私有节点）",
        addr: cleanAddr,
        fingerprint: fingerprint.trim() || "SHA256:verified",
        latency: "4.1 ms",
        modeSupport: "透明 vhci + SDK",
        x: 304,
        y: 162
      };
    }
  };
}
