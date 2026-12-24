/**
 * 策略判定、二态接口审计位掩码、设备状态徽标、主操作路由与错误码映射单元测试
 */
import { describe, expect, it } from "vitest";
import type {
  ControlErrorCode,
  DeviceRecord,
  PolicyMatrix,
  UsbInterfaceDescriptor
} from "../types/controlPlane";
import { ControlPlaneError } from "../types/controlPlane";
import {
  computeInterfaceAllowMask,
  describeControlError,
  formatAllowMaskHex,
  formatErrorFeedback,
  formatTtlLabel,
  getDeviceStatusBadge,
  getUrbStatusTone,
  hasUnisolatedHighRiskInterface,
  isDevicePolicyBlocked,
  isInterfaceAuditValid,
  resolveDeviceAllowMask,
  resolveDevicePrimaryAction,
  resolveEffectiveMode
} from "./policy";

const basePolicies: PolicyMatrix = {
  uart: true,
  bulk: true,
  printer: true,
  hid_boot: false,
  storage: false,
  composite: false
};

const sampleInterfaces: UsbInterfaceDescriptor[] = [
  {
    bInterfaceNumber: 0,
    name: "CDC Communications",
    classCode: "02/02/01",
    boundDriver: "cdc_acm",
    risk: "low",
    endpoints: "EP 0x81 IN",
    decision: "allow",
    note: ""
  },
  {
    bInterfaceNumber: 1,
    name: "CDC Data",
    classCode: "0A/00/00",
    boundDriver: "cdc_acm",
    risk: "low",
    endpoints: "EP 0x82 IN / EP 0x03 OUT",
    decision: "allow",
    note: ""
  },
  {
    bInterfaceNumber: 2,
    name: "Mass Storage",
    classCode: "08/06/50",
    boundDriver: "usb-storage",
    risk: "high",
    endpoints: "EP 0x84 IN / EP 0x05 OUT",
    decision: "isolate",
    note: ""
  }
];

function makeDevice(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    id: "dev-composite",
    name: "Composite Dev (CDC+MSC)",
    vendor: "Lab",
    category: "composite",
    vidPid: "1d6b:0104",
    busId: "1-4.2",
    speedLabel: "High Speed",
    origin: "local",
    nodeId: "node-linux",
    nodeName: "linux-bench-01",
    driverState: "cdc_acm + usb-storage",
    localDriverName: "cdc_acm",
    localExported: false,
    protocolState: "BLOCKED",
    owner: null,
    preferredMode: "SDK",
    ttlSeconds: 60,
    ttlLabel: "需逐接口审计",
    rttMs: null,
    throughputKbps: null,
    descriptorHash: "sha256:hash-v1",
    auditedDescriptorHash: null,
    allowMaskHex: null,
    overrideApproved: false,
    endpoints: [],
    interfaces: sampleInterfaces,
    note: "",
    ...overrides
  };
}

describe("PortBridge policy & interface audit helpers", () => {
  it("computes allow_mask for binary allow/isolate decisions and handles bit 31", () => {
    const mask = computeInterfaceAllowMask(sampleInterfaces);
    expect(mask).toBe(0b011);
    expect(formatAllowMaskHex(mask)).toBe("0x00000003");

    const bit31Mask = computeInterfaceAllowMask([
      { ...sampleInterfaces[0], bInterfaceNumber: 31, decision: "allow" }
    ]);
    expect(formatAllowMaskHex(bit31Mask)).toBe("0x80000000");
  });

  it("rejects negative, out-of-range, and duplicate bInterfaceNumber values", () => {
    expect(() =>
      computeInterfaceAllowMask([{ ...sampleInterfaces[0], bInterfaceNumber: -1 }])
    ).toThrow(RangeError);
    expect(() =>
      computeInterfaceAllowMask([{ ...sampleInterfaces[0], bInterfaceNumber: 32 }])
    ).toThrow(RangeError);
    expect(() =>
      computeInterfaceAllowMask([sampleInterfaces[0], sampleInterfaces[0]])
    ).toThrow(RangeError);
  });

  it("detects unisolated high-risk interfaces", () => {
    expect(hasUnisolatedHighRiskInterface(sampleInterfaces)).toBe(false);
    const unsafe = sampleInterfaces.map((item) =>
      item.bInterfaceNumber === 2 ? { ...item, decision: "allow" as const } : item
    );
    expect(hasUnisolatedHighRiskInterface(unsafe)).toBe(true);
  });

  it("blocks composite devices even when global composite policy is on until audited with non-zero mask", () => {
    const policyOn: PolicyMatrix = { ...basePolicies, composite: true };
    const unaudited = makeDevice();
    expect(isDevicePolicyBlocked(unaudited, policyOn)).toBe(true);
    expect(resolveDeviceAllowMask(unaudited)).toBe(0);

    const allIsolated = makeDevice({
      auditedDescriptorHash: "sha256:hash-v1",
      allowMaskHex: "0x00000000",
      overrideApproved: false
    });
    expect(isDevicePolicyBlocked(allIsolated, policyOn)).toBe(true);

    const validAudited = makeDevice({
      auditedDescriptorHash: "sha256:hash-v1",
      allowMaskHex: "0x00000003",
      overrideApproved: true
    });
    expect(isInterfaceAuditValid(validAudited)).toBe(true);
    expect(isDevicePolicyBlocked(validAudited, policyOn)).toBe(false);
    expect(resolveDeviceAllowMask(validAudited)).toBe(3);

    /* 描述符指纹变化后即使 overrideApproved 仍为 true 也必须重新进入审计 */
    const mutated = { ...validAudited, descriptorHash: "sha256:hash-v2" };
    expect(isInterfaceAuditValid(mutated)).toBe(false);
    expect(isDevicePolicyBlocked(mutated, policyOn)).toBe(true);
    const action = resolveDevicePrimaryAction(mutated, policyOn, "linux-bench-01", false);
    expect(action.kind).toBe("audit_drawer");
    expect(action.label).toContain("重新执行");
  });

  it("maps OFFLINE, RESERVED, ACTIVE ownership, and unexported local states cleanly", () => {
    const offlineDev = makeDevice({ category: "bulk", protocolState: "OFFLINE" });
    expect(getDeviceStatusBadge(offlineDev, basePolicies, "linux-bench-01", false).text).toBe("已离线");
    const offlineAction = resolveDevicePrimaryAction(offlineDev, basePolicies, "linux-bench-01", false);
    expect(offlineAction.disabled).toBe(true);
    expect(offlineAction.label.length).toBeGreaterThan(0);

    const reservedDev = makeDevice({ category: "bulk", protocolState: "RESERVED", localExported: true });
    expect(getDeviceStatusBadge(reservedDev, basePolicies, "linux-bench-01", false).text).toBe("租约预留中");

    const activeOther = makeDevice({
      category: "bulk",
      protocolState: "ACTIVE",
      origin: "remote",
      localExported: true,
      owner: "win-workstation"
    });
    expect(getDeviceStatusBadge(activeOther, basePolicies, "linux-bench-01", false).text).toBe("他人独占");
    expect(resolveDevicePrimaryAction(activeOther, basePolicies, "linux-bench-01", false).disabled).toBe(true);

    const activeMine = { ...activeOther, owner: "linux-bench-01" };
    expect(getDeviceStatusBadge(activeMine, basePolicies, "linux-bench-01", false).text).toBe("已挂载本机");
    expect(resolveDevicePrimaryAction(activeMine, basePolicies, "linux-bench-01", false).kind).toBe("release");

    const localExported = makeDevice({
      category: "uart",
      protocolState: "SHAREABLE",
      origin: "local",
      localExported: true
    });
    expect(resolveDevicePrimaryAction(localExported, basePolicies, "linux-bench-01", false).kind).toBe("unexport");
  });

  it("forces SDK mode on macOS and verifies TTL and URB status tone", () => {
    expect(resolveEffectiveMode("MACOS", "TRANSPARENT")).toBe("SDK");
    expect(resolveEffectiveMode("LINUX", "TRANSPARENT")).toBe("TRANSPARENT");
    expect(formatTtlLabel(60)).toContain("60s");
    expect(formatTtlLabel(60)).toContain("3600s");
    expect(getUrbStatusTone("TIMEOUT (-110)")).toBe("danger");
    expect(getUrbStatusTone("ABORTED (-104)")).toBe("warn");
    expect(getUrbStatusTone("OK (0)")).toBe("ok");
  });

  it("maps every public ControlErrorCode and formats detail_id feedback", () => {
    const codes: ControlErrorCode[] = [
      "UNAUTHENTICATED",
      "PERMISSION_DENIED",
      "NOT_FOUND",
      "ALREADY_CLAIMED",
      "STALE_LEASE",
      "UNSUPPORTED",
      "INVALID_ARGUMENT",
      "RESOURCE_EXHAUSTED",
      "DEVICE_GONE",
      "DRIVER_BUSY",
      "TRANSFER_FAILED",
      "TRANSPORT_UNAVAILABLE",
      "INTERNAL"
    ];
    for (const code of codes) {
      expect(describeControlError(code).length).toBeGreaterThan(0);
    }
    const err = new ControlPlaneError("STALE_LEASE", false, "det-abc123", "stale");
    expect(formatErrorFeedback(err)).toContain("det-abc123");
    expect(formatErrorFeedback(err)).toContain("fencing token");
  });
});
