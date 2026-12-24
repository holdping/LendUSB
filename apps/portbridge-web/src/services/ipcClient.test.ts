/**
 * MockAgentClient 安全边界、随机 fencingToken、macOS SDK 约束与接口审计校验单元测试
 */
import { describe, expect, it } from "vitest";
import { createMockAgentClient } from "./ipcClient";
import { INITIAL_DEVICES, INITIAL_POLICIES } from "../data/mockFixtures";
import { ControlPlaneError } from "../types/controlPlane";

describe("PortBridge MockAgentClient security guards", () => {
  it("rejects TRANSPARENT claim on macOS with UNSUPPORTED", async () => {
    const ipc = createMockAgentClient();
    const uart = INITIAL_DEVICES.find((d) => d.id === "dev-ft232")!;
    await expect(ipc.claimDevice(uart, "MACOS", "TRANSPARENT", 60, 0xffffffff)).rejects.toMatchObject({
      name: "ControlPlaneError",
      code: "UNSUPPORTED"
    });
  });

  it("issues opaque string leaseId and fencingToken and clamps SDK allowMask", async () => {
    const ipc = createMockAgentClient();
    const printer = INITIAL_DEVICES.find((d) => d.id === "dev-printer")!;
    const g1 = await ipc.claimDevice(printer, "MACOS", "SDK", 60, 0b11);
    const g2 = await ipc.claimDevice(printer, "MACOS", "SDK", 60, 0b11);
    expect(typeof g1.fencingToken).toBe("string");
    expect(g1.fencingToken.startsWith("fence-")).toBe(true);
    expect(g1.fencingToken).not.toBe(g2.fencingToken);
    expect(g1.interfaceAllowMask).toBe(3);
  });

  it("rejects un-audited composite export and non-host lease revoke", async () => {
    const ipc = createMockAgentClient();
    const composite = INITIAL_DEVICES.find((d) => d.id === "dev-composite")!;
    await expect(ipc.exportDevice(composite, { ...INITIAL_POLICIES, composite: true })).rejects.toBeInstanceOf(
      ControlPlaneError
    );
    await expect(ipc.revokeLease(composite, false)).rejects.toMatchObject({
      code: "PERMISSION_DENIED"
    });
  });

  it("rejects high-risk interface audit without explicit acknowledgement and stale descriptor hash", async () => {
    const ipc = createMockAgentClient();
    const composite = INITIAL_DEVICES.find((d) => d.id === "dev-composite")!;
    const risky = (composite.interfaces || []).map((i) => ({ ...i, decision: "allow" as const }));
    await expect(
      ipc.submitInterfaceAudit(composite, {
        deviceId: composite.id,
        descriptorHash: composite.descriptorHash,
        interfaces: risky,
        allowMask: 0b111,
        allowMaskHex: "0x00000007",
        highRiskAcknowledged: false,
        auditor: "macbook-pro-m3"
      })
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    await expect(
      ipc.submitInterfaceAudit(composite, {
        deviceId: composite.id,
        descriptorHash: "sha256:stale",
        interfaces: composite.interfaces || [],
        allowMask: 0b011,
        allowMaskHex: "0x00000003",
        highRiskAcknowledged: false,
        auditor: "macbook-pro-m3"
      })
    ).rejects.toMatchObject({ code: "STALE_LEASE" });
  });

  it("requires OVERRIDE for high-risk policy enable and acknowledgement for TLS downgrade", async () => {
    const ipc = createMockAgentClient();
    await expect(ipc.updatePolicy("storage", true, "")).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(ipc.updatePolicy("storage", true, "OVERRIDE")).resolves.toBeUndefined();
    await expect(ipc.updateSecurityFlag("tlsStrict", false, false)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(ipc.updateSecurityFlag("tlsStrict", false, true)).resolves.toBeUndefined();
  });
});
