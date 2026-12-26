/**
 * LendUSB 0.6.0 跨平台能力矩阵与发现状态纯函数单元测试。
 * 重点守卫：禁止把 Linux 0.5 误判为安全端、旧 Linux 0.5 不兼容提示、
 * macOS sdkOnly 边界、系统版本仅保留数字以及 Linux 角色配置校验。
 */
import { describe, expect, it } from "vitest";
import type { LanHost } from "../services/desktopV2";
import { ControlPlaneError } from "../types/controlPlane";
import {
  compareSemver,
  describeConfigureRoleError,
  formatHostStatus,
  formatOsVersionDigits,
  formatPlatformLabel,
  getVisiblePagesForPlatform,
  isDeviceCenterEnabledV6,
  isLegacyPeerForPlatform,
  isPrereleaseVersion,
  isRoleSetupAvailable,
  isSdkOnlyMode,
  isSecurityEnabledV6
} from "./platformUx";

describe("跨平台安全与能力矩阵", () => {
  it("Linux 0.6 secureAgent=true 启用安全与设备中心，禁止把 0.5 Linux 误判为安全", () => {
    expect(
      isSecurityEnabledV6({ platform: "LINUX", appVersion: "0.6.0", secureAgent: true })
    ).toBe(true);
    expect(
      isDeviceCenterEnabledV6({
        platform: "LINUX",
        appVersion: "0.6.0",
        resident: true,
        secureAgent: true
      })
    ).toBe(true);
    /* 0.5 Linux 未实现加密互通，即便缺省 secureAgent 也绝不可误判为安全 */
    expect(isSecurityEnabledV6({ platform: "LINUX", appVersion: "0.5.0" })).toBe(false);
    expect(
      isSecurityEnabledV6({ platform: "LINUX", appVersion: "0.5.0", secureAgent: false })
    ).toBe(false);
    expect(
      isDeviceCenterEnabledV6({
        platform: "LINUX",
        appVersion: "0.5.0",
        resident: true
      })
    ).toBe(false);
  });

  it("Windows 沿用 0.4 安全与 0.5 设备中心兼容口径", () => {
    expect(isSecurityEnabledV6({ platform: "WINDOWS", appVersion: "0.4.3" })).toBe(true);
    expect(isSecurityEnabledV6({ platform: "WINDOWS", appVersion: "0.3.1" })).toBe(false);
    expect(
      isDeviceCenterEnabledV6({ platform: "WINDOWS", appVersion: "0.5.0", resident: true })
    ).toBe(true);
    expect(
      isDeviceCenterEnabledV6({ platform: "WINDOWS", appVersion: "0.4.3", resident: true })
    ).toBe(false);
  });

  it("macOS sdkOnly 模式仅开放发现/配对/枚举/诊断，隐藏共享与透明挂载", () => {
    const mac = { platform: "MACOS" as const, appVersion: "0.6.0", sdkOnly: true, secureAgent: true };
    expect(isSdkOnlyMode(mac)).toBe(true);
    expect(isSecurityEnabledV6(mac)).toBe(true);
    expect(isDeviceCenterEnabledV6({ ...mac, resident: true })).toBe(false);
    expect(getVisiblePagesForPlatform(mac)).toEqual(["connect", "security", "status"]);
  });

  it("Linux 仅在 roleSetup=true 时显示角色安装修复面板", () => {
    expect(isRoleSetupAvailable({ platform: "LINUX", roleSetup: true })).toBe(true);
    expect(isRoleSetupAvailable({ platform: "LINUX", roleSetup: false })).toBe(false);
    expect(isRoleSetupAvailable({ platform: "WINDOWS", roleSetup: true })).toBe(false);
    expect(isRoleSetupAvailable({ platform: "MACOS", roleSetup: true })).toBe(false);
  });
});

describe("发现行元数据过滤与旧版不兼容判定", () => {
  it("osVersion 仅保留数字与点号，拒绝主机名或字母泄漏", () => {
    expect(formatOsVersionDigits("24.04")).toBe("24.04");
    expect(formatOsVersionDigits("11")).toBe("11");
    expect(formatOsVersionDigits("Ubuntu 24.04 my-laptop")).toBe("");
    expect(formatOsVersionDigits("DESKTOP-1234")).toBe("");
    expect(formatOsVersionDigits("")).toBe("");
    expect(formatOsVersionDigits(undefined)).toBe("");
  });

  it("旧版 Linux 0.5 判定为不兼容，不误示为安全可配对", () => {
    expect(isLegacyPeerForPlatform("0.6.0", { appVersion: "0.5.0", platform: "LINUX" }, true)).toBe(true);
    expect(isLegacyPeerForPlatform("0.6.0", { appVersion: "0.6.0", platform: "LINUX" }, true)).toBe(false);
    expect(isLegacyPeerForPlatform("0.6.0", { appVersion: "0.4.3", platform: "WINDOWS" }, true)).toBe(false);
    expect(isLegacyPeerForPlatform("0.6.0", { appVersion: "0.3.1", platform: "WINDOWS" }, true)).toBe(true);

    const legacyLinux: LanHost = {
      host: "192.168.88.71",
      name: "旧版工位 Linux",
      appVersion: "0.5.0",
      platform: "LINUX",
      arch: "x86_64",
      osVersion: "22.04"
    };
    const status = formatHostStatus(legacyLinux, "0.6.0", true);
    expect(status.incompatible).toBe(true);
    expect(status.label).toContain("不兼容");
    expect(status.label).not.toContain("已配对");
  });

  it("未认证的发现应答绝不显示为已配对或已信任", () => {
    const linuxOk: LanHost = {
      host: "192.168.88.72",
      name: "Linux 工作站",
      appVersion: "0.6.0",
      platform: "LINUX",
      arch: "aarch64",
      osVersion: "24.04"
    };
    const status = formatHostStatus(linuxOk, "0.6.0", true);
    expect(status.incompatible).toBe(false);
    expect(status.label).not.toMatch(/已配对|已信任/);
    expect(formatPlatformLabel("MACOS")).toBe("macOS");
  });
});

describe("Linux 角色配置错误映射", () => {
  it("取消系统授权给出明确未修改提示，且不引导 root 启动桌面", () => {
    const denied = describeConfigureRoleError(
      new ControlPlaneError("PERMISSION_DENIED", false, "role-cancel", "用户取消授权")
    );
    expect(denied.actionHint).toContain("未修改");
    expect(denied.actionHint).not.toMatch(/使用\s*root\s*启动/);
  });
});

describe("1.0.0 跨大版本与候选版语义版本比较", () => {
  it("正式版 1.0.0 高于 1.0.0-rc.1，正确排序预发布标识与 0.9 跨 1.x 版本", () => {
    expect(compareSemver("1.0.0", "1.0.0-rc.1")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-rc.1", "1.0.0")).toBeLessThan(0);
    expect(compareSemver("1.0.0-rc.2", "1.0.0-rc.1")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-rc.10", "1.0.0-rc.2")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-rc.1", "1.0.0-beta.9")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-rc.1", "0.9.9")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareSemver("1.0.1", "1.0.0")).toBeGreaterThan(0);
    expect(compareSemver("v1.0.0-rc.1+build.5", "1.0.0-rc.1")).toBe(0);
    expect(compareSemver("invalid", "1.0.0")).toBe(0);

    expect(isPrereleaseVersion("1.0.0-rc.1")).toBe(true);
    expect(isPrereleaseVersion("v1.0.0-beta.2")).toBe(true);
    expect(isPrereleaseVersion("1.0.0")).toBe(false);
    expect(isPrereleaseVersion("1.0.0+build.1")).toBe(false);
    expect(isPrereleaseVersion("")).toBe(false);
  });

  it("1.0.0-rc.1 与 0.9.0 互通兼容，且仍正确拦截 Linux 0.5 / Windows 0.3", () => {
    expect(isSecurityEnabledV6({ platform: "WINDOWS", appVersion: "1.0.0-rc.1" })).toBe(true);
    expect(
      isDeviceCenterEnabledV6({
        platform: "LINUX",
        appVersion: "1.0.0-rc.1",
        resident: true,
        secureAgent: true
      })
    ).toBe(true);
    expect(isLegacyPeerForPlatform("1.0.0-rc.1", { appVersion: "0.9.0", platform: "LINUX" }, true)).toBe(false);
    expect(isLegacyPeerForPlatform("0.9.0", { appVersion: "1.0.0", platform: "WINDOWS" }, true)).toBe(false);
    expect(isLegacyPeerForPlatform("1.0.0-rc.1", { appVersion: "0.5.0", platform: "LINUX" }, true)).toBe(true);
    expect(isLegacyPeerForPlatform("1.0.0-rc.1", { appVersion: "0.3.1", platform: "WINDOWS" }, true)).toBe(true);

    const peerStatus = formatHostStatus(
      { appVersion: "1.0.0", platform: "WINDOWS" },
      "1.0.0-rc.1",
      true
    );
    expect(peerStatus.incompatible).toBe(false);
    expect(peerStatus.label).toBe("版本不同");
  });
});
