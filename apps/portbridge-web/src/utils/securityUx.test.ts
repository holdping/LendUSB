/**
 * PortBridge 0.4.0 Windows 安全共享纯逻辑单元测试。
 * 覆盖版本门槛、配对码校验、错误码可操作引导、中文事件映射与倒计时格式化。
 */
import { describe, expect, it } from "vitest";
import { ControlPlaneError } from "../types/controlPlane";
import {
  describeSecurityError,
  formatCountdown,
  formatFingerprint,
  formatPolicyLabel,
  formatSecurityEventAction,
  formatSecurityEventTime,
  getPendingActionCount,
  isLegacyPeerForSecurity,
  isSecurityEnabled,
  isValidPairingCode,
  parseSemver,
  resolvePendingCountdown
} from "./securityUx";

describe("securityUx 版本门槛与基础校验", () => {
  it("仅在 Windows 且版本 >= 0.4.0 时启用安全共享", () => {
    expect(parseSemver("v0.4.0")).toEqual([0, 4, 0]);
    expect(parseSemver("0.4.2-beta")).toEqual([0, 4, 2]);
    expect(parseSemver("bad")).toBeNull();

    expect(isSecurityEnabled({ platform: "WINDOWS", appVersion: "0.4.0" })).toBe(true);
    expect(isSecurityEnabled({ platform: "WINDOWS", appVersion: "0.5.1" })).toBe(true);
    expect(isSecurityEnabled({ platform: "WINDOWS", appVersion: "1.0.0" })).toBe(true);
    expect(isSecurityEnabled({ platform: "WINDOWS", appVersion: "0.3.9" })).toBe(false);
    expect(isSecurityEnabled({ platform: "WINDOWS", appVersion: undefined }, "0.4.0")).toBe(true);
    expect(isSecurityEnabled({ platform: "WINDOWS", appVersion: undefined }, "0.3.0")).toBe(false);
    expect(isSecurityEnabled({ platform: "LINUX", appVersion: "0.4.0" })).toBe(false);
    expect(isSecurityEnabled({ platform: "MACOS", appVersion: "0.4.0" })).toBe(false);
    expect(isSecurityEnabled(null, "0.4.0")).toBe(false);
  });

  it("识别 0.3 及以前的对端版本，未知版本不武断判旧", () => {
    expect(isLegacyPeerForSecurity("0.4.0", "0.3.1", true)).toBe(true);
    expect(isLegacyPeerForSecurity("0.4.0", "0.2.0", true)).toBe(true);
    expect(isLegacyPeerForSecurity("0.4.0", "0.4.0", true)).toBe(false);
    expect(isLegacyPeerForSecurity("0.4.0", "0.4.1", true)).toBe(false);
    expect(isLegacyPeerForSecurity("0.4.0", null, true)).toBe(false);
    expect(isLegacyPeerForSecurity("0.4.0", undefined, true)).toBe(false);
    expect(isLegacyPeerForSecurity("0.3.0", "0.2.0", false)).toBe(false);
  });

  it("严格校验 6 位数字配对码并正确计算倒计时", () => {
    expect(isValidPairingCode("123456")).toBe(true);
    expect(isValidPairingCode("000009")).toBe(true);
    expect(isValidPairingCode("12345")).toBe(false);
    expect(isValidPairingCode("1234567")).toBe(false);
    expect(isValidPairingCode("12a456")).toBe(false);
    expect(isValidPairingCode(" 123456 ")).toBe(false);

    expect(resolvePendingCountdown(10_000, 1_500)).toBe(9);
    expect(resolvePendingCountdown(10_000, 10_000)).toBe(0);
    expect(resolvePendingCountdown(10_000, 12_000)).toBe(0);
    expect(formatCountdown(120)).toBe("120 秒");
    expect(formatCountdown(0)).toBe("已过期");
  });

  it("汇总待处理申请数并脱敏缩短长指纹", () => {
    expect(getPendingActionCount(null)).toBe(0);
    expect(
      getPendingActionCount({
        fingerprint: "ABCDEF0123456789ABCDEF0123456789",
        guarded: true,
        listening: true,
        paused: false,
        autostart: false,
        peers: [],
        pairing: ["192.168.88.21"],
        pending: [
          {
            peer: "peer-1",
            host: "192.168.88.42",
            id: "dev-1",
            busid: "1-2",
            name: "测试串口"
          }
        ],
        active: [],
        events: []
      })
    ).toBe(2);

    expect(formatFingerprint("ABCDEF0123456789ABCDEF0123456789")).toBe("ABCDEF01…23456789");
    expect(formatFingerprint("SHORTFP")).toBe("SHORTFP");
  });
});

describe("securityUx 中文映射与可操作错误引导", () => {
  it("将策略与连接记录 action 映射为清晰中文", () => {
    expect(formatPolicyLabel("ask")).toBe("每次询问");
    expect(formatPolicyLabel("once")).toBe("仅本次（60 秒）");
    expect(formatPolicyLabel("always")).toBe("始终允许");
    expect(formatPolicyLabel("deny")).toBe("拒绝");

    expect(formatSecurityEventAction("PAIR_REQUEST")).toBe("收到配对申请");
    expect(formatSecurityEventAction("PAIR_OPEN")).toBe("已生成临时配对码");
    expect(formatSecurityEventAction("PAIR_CONNECT")).toBe("已完成设备配对");
    expect(formatSecurityEventAction("APPROVAL_REQUIRED")).toBe("等待授权审批");
    expect(formatSecurityEventAction("SET_POLICY")).toBe("已更新授权策略");
    expect(formatSecurityEventAction("REVOKE_PEER")).toBe("已撤销电脑信任");
    expect(formatSecurityEventAction("END_SESSION")).toBe("已断开加密连接");
    expect(formatSecurityEventAction("PAUSE_SHARING")).toBe("已暂停安全共享");
    expect(formatSecurityEventAction("RESUME_SHARING")).toBe("已恢复安全共享");
    expect(formatSecurityEventAction("CUSTOM_AUDIT_EVENT")).toContain("CUSTOM_AUDIT_EVENT");
    expect(formatSecurityEventTime(1735000000)).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(formatSecurityEventTime(0)).toBe("时间未知");
  });

  it("识别 PAIR_REQUIRED、APPROVAL_REQUIRED 与 SECURITY_UNAVAILABLE 并给出不退回明文的引导", () => {
    const pairErr = describeSecurityError(
      new ControlPlaneError("UNAUTHENTICATED", false, "d-1", "PAIR_REQUIRED: 尚未配对")
    );
    expect(pairErr.kind).toBe("PAIR_REQUIRED");
    expect(pairErr.canRequestPair).toBe(true);
    expect(pairErr.actionHint).toContain("申请配对");
    expect(pairErr.actionHint).toContain("明文");

    const approvalErr = describeSecurityError(
      new ControlPlaneError("PERMISSION_DENIED", true, "d-2", "APPROVAL_REQUIRED")
    );
    expect(approvalErr.kind).toBe("APPROVAL_REQUIRED");
    expect(approvalErr.shouldWaitManualRetry).toBe(true);
    expect(approvalErr.actionHint).toContain("等待");
    expect(approvalErr.actionHint).toContain("不会自动重放");

    const unavailableErr = describeSecurityError(
      new ControlPlaneError("TRANSPORT_UNAVAILABLE", false, "d-3", "SECURITY_UNAVAILABLE")
    );
    expect(unavailableErr.kind).toBe("SECURITY_UNAVAILABLE");
    expect(unavailableErr.isSecurityUnavailable).toBe(true);
    expect(unavailableErr.actionHint).toContain("不会自动退回明文");

    const rawPairErr = describeSecurityError({
      code: "PAIR_REQUIRED",
      detailId: "d-4",
      message: "需要先配对"
    });
    expect(rawPairErr.kind).toBe("PAIR_REQUIRED");
    expect(rawPairErr.canRequestPair).toBe(true);

    /* 远端 PERMISSION_DENIED 映射为拒绝访问，但本地驱动权限不足不得误判 */
    const remoteDenied = describeSecurityError(
      new ControlPlaneError("PERMISSION_DENIED", false, "d-5", "权限不足"),
      { remote: true }
    );
    expect(remoteDenied.kind).toBe("ACCESS_DENIED");
    expect(remoteDenied.actionHint).not.toContain("管理员");

    const localDenied = describeSecurityError(
      new ControlPlaneError("PERMISSION_DENIED", false, "d-6", "需要管理员权限")
    );
    expect(localDenied.kind).toBe("OTHER");
    expect(localDenied.actionHint).toContain("管理员");

    const certConflict = describeSecurityError(
      new ControlPlaneError("PERMISSION_DENIED", false, "d-7", "该地址已关联其他证书。请先核对并移除旧电脑。"),
      { remote: true }
    );
    expect(certConflict.kind).toBe("ACCESS_DENIED");
    expect(certConflict.title).toContain("证书");
  });

  it("支持按后端 codeHost 字段精准保留或擦除内存配对码", async () => {
    const { reconcileOpenCodes } = await import("./securityUx");
    const codes = {
      "192.168.88.49": { code: "482910", expiresAt: 200_000 }
    };
    expect(reconcileOpenCodes(codes, { codeHost: "192.168.88.49" })).toBe(codes);
    expect(reconcileOpenCodes(codes, { codeHost: null })).toEqual({});
    expect(reconcileOpenCodes(codes, { codeHost: "192.168.88.50" })).toEqual({});
    /* 旧后端未返回 codeHost 字段时保留现有内存态 */
    expect(reconcileOpenCodes(codes, {})).toBe(codes);
  });
});
