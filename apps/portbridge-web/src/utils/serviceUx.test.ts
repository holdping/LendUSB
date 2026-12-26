/**
 * LendUSB 0.9.0 后台系统服务与无人值守自动共享纯函数单元测试。
 * 遵循 TDD 先红后绿，守卫 64 位小写 hex ID 校验、平台安装引导文案、
 * 服务状态语义映射、不支持/旧版错误识别以及服务停止时不误导规则已删除。
 */
import { describe, expect, it } from "vitest";
import { ControlPlaneError } from "../types/controlPlane";
import {
  describeServiceError,
  formatServiceDeviceState,
  getServiceExitPolicy,
  getServiceExitSummary,
  getServiceInstallGuide,
  getServiceRunStateMeta,
  isServiceUnavailableError,
  isServiceUnsupportedError,
  isValidServiceRuleId
} from "./serviceUx";

const VALID_ID = "a".repeat(64);

describe("0.9.0 服务规则标识与状态语义", () => {
  it("严格校验 64 位小写十六进制设备标识", () => {
    expect(isValidServiceRuleId(VALID_ID)).toBe(true);
    expect(isValidServiceRuleId(VALID_ID.toUpperCase())).toBe(false);
    expect(isValidServiceRuleId("1-2")).toBe(false);
    expect(isValidServiceRuleId("")).toBe(false);
  });

  it("完整映射 6 种规则/候选设备状态中文与语义色", () => {
    expect(formatServiceDeviceState("available").label).toBe("可共享");
    expect(formatServiceDeviceState("shared").label).toBe("已共享");
    expect(formatServiceDeviceState("attached").label).toBe("使用中");
    expect(formatServiceDeviceState("offline").label).toBe("已拔出");
    expect(formatServiceDeviceState("paused").label).toBe("已暂停");
    expect(formatServiceDeviceState("blocked").label).toBe("已阻止");
  });
});

describe("跨平台未安装引导与错误识别", () => {
  it("Windows 引导提示完整退出桌面并在默认安装目录以管理员执行安装，提醒重新配对且指向下方命令", () => {
    const guide = getServiceInstallGuide("WINDOWS");
    expect(guide.command).toBe(".\\lendusb.exe service install");
    expect(guide.summary).toContain("完整退出桌面");
    expect(guide.summary).toContain("管理员");
    expect(guide.summary).toContain("重新配对");
    expect(guide.summary).toContain("下方命令");
    expect(guide.summary).not.toContain("上方命令");
  });

  it("Linux 引导提示完整退出桌面并由普通用户执行 lendusb service install 且指向下方命令", () => {
    const guide = getServiceInstallGuide("LINUX");
    expect(guide.command).toBe("lendusb service install");
    expect(guide.summary).toContain("完整退出桌面");
    expect(guide.summary).toContain("普通用户");
    expect(guide.summary).toContain("下方命令");
    expect(guide.summary).not.toContain("上方命令");
    expect(guide.summary).not.toContain("sudo lendusb");
  });

  it("准确识别旧版/不支持命令错误，不把普通权限或服务停止误判为不支持", () => {
    expect(
      isServiceUnsupportedError(new ControlPlaneError("UNSUPPORTED", false, "d1", "unknown command"))
    ).toBe(true);
    expect(
      isServiceUnsupportedError(new ControlPlaneError("INTERNAL", false, "d2", "unknown command SERVICE_STATUS"))
    ).toBe(true);
    expect(
      isServiceUnsupportedError(new ControlPlaneError("PERMISSION_DENIED", false, "d3", "需要管理员权限"))
    ).toBe(false);
  });

  it("映射管理员权限、服务不可达与版本错配错误到可执行引导", () => {
    const perm = describeServiceError(
      new ControlPlaneError("PERMISSION_DENIED", false, "s1", "access denied"),
      "control"
    );
    expect(perm.actionHint).toContain("管理员");

    const down = describeServiceError(
      new ControlPlaneError("TRANSPORT_UNAVAILABLE", true, "s2", "service stopped"),
      "status"
    );
    expect(down.actionHint).toContain("服务");

    const unavailable = describeServiceError(
      new ControlPlaneError("SERVICE_UNAVAILABLE", true, "s3", "后台服务未响应"),
      "status"
    );
    expect(unavailable.actionHint).toContain("不代表");
    expect(unavailable.actionHint).toContain("刷新");

    const mismatch = describeServiceError(
      new ControlPlaneError("VERSION_MISMATCH", false, "s4", "版本不同"),
      "status"
    );
    expect(mismatch.actionHint).toContain("版本");
  });

  it("识别 SERVICE_UNAVAILABLE 且不误判其他错误码", () => {
    expect(
      isServiceUnavailableError(
        new ControlPlaneError("SERVICE_UNAVAILABLE", true, "u1", "后台服务未响应")
      )
    ).toBe(true);
    expect(isServiceUnavailableError({ code: "SERVICE_UNAVAILABLE", message: "offline" })).toBe(true);
    expect(
      isServiceUnavailableError(
        new ControlPlaneError("PERMISSION_DENIED", false, "u2", "access denied")
      )
    ).toBe(false);
    expect(
      isServiceUnavailableError(new ControlPlaneError("UNSUPPORTED", false, "u3", "old"))
    ).toBe(false);
  });
});

describe("0.9.0 运行态语义判定（独立前台服务与冷启动待核对）", () => {
  it("准确区分未安装桌面模式与 Linux 独立前台服务实例", () => {
    const desktopMeta = getServiceRunStateMeta({
      installed: false,
      running: false,
      managed: false,
      autoStart: false,
      reason: "未启用后台系统服务，使用桌面模式。"
    });
    expect(desktopMeta.showInstallGuide).toBe(true);
    expect(desktopMeta.showRules).toBe(false);
    expect(desktopMeta.showControls).toBe(false);
    expect(desktopMeta.isStandalone).toBe(false);

    const standaloneMeta = getServiceRunStateMeta({
      installed: false,
      running: true,
      managed: true,
      autoStart: false,
      reason: "安全监听或端口隔离尚未就绪。"
    });
    expect(standaloneMeta.isStandalone).toBe(true);
    expect(standaloneMeta.runLabel).toBe("独立服务运行中");
    expect(standaloneMeta.installLabel).toBe("未注册开机服务");
    expect(standaloneMeta.showInstallGuide).toBe(false);
    expect(standaloneMeta.showControls).toBe(false);
    expect(standaloneMeta.showRules).toBe(true);
    expect(standaloneMeta.isIndeterminate).toBe(false);
  });

  it("reason 提示权限、未响应或版本不一致时不断言已停止", () => {
    const offlineMeta = getServiceRunStateMeta({
      installed: true,
      running: false,
      managed: true,
      autoStart: true,
      reason: "后台服务未响应。请检查服务、当前账户权限和版本，Windows 请以管理员身份管理。"
    });
    expect(offlineMeta.isIndeterminate).toBe(true);
    expect(offlineMeta.runLabel).not.toContain("已停止");
    expect(offlineMeta.modeLabel).not.toContain("退出桌面不中断");
    expect(offlineMeta.showControls).toBe(true);
    expect(offlineMeta.showRules).toBe(true);

    const permMeta = getServiceRunStateMeta({
      installed: true,
      running: false,
      managed: true,
      autoStart: true,
      reason: "无权限访问后台服务"
    });
    expect(permMeta.isIndeterminate).toBe(true);
    expect(permMeta.runLabel).not.toContain("已停止");
    expect(permMeta.runLabel).toContain("权限");

    const timeoutMeta = getServiceRunStateMeta({
      installed: true,
      running: false,
      managed: true,
      autoStart: true,
      reason: "服务当前未响应"
    });
    expect(timeoutMeta.isIndeterminate).toBe(true);
    expect(timeoutMeta.runLabel).not.toContain("已停止");
    expect(timeoutMeta.runLabel).toContain("未响应");

    const mismatchMeta = getServiceRunStateMeta({
      installed: true,
      running: false,
      managed: true,
      autoStart: true,
      reason: "命令行、桌面与后台服务版本不同，请更新并重启服务。"
    });
    expect(mismatchMeta.isIndeterminate).toBe(true);
    expect(mismatchMeta.runLabel).not.toContain("已停止");
    expect(mismatchMeta.runLabel).toContain("版本");

    const stoppedMeta = getServiceRunStateMeta({
      installed: true,
      running: false,
      managed: true,
      autoStart: true,
      reason: ""
    });
    expect(stoppedMeta.isIndeterminate).toBe(false);
    expect(stoppedMeta.runLabel).toBe("已停止");

    const standaloneDownMeta = getServiceRunStateMeta({
      installed: false,
      running: false,
      managed: true,
      autoStart: false,
      reason: "服务当前未响应"
    });
    expect(standaloneDownMeta.showInstallGuide).toBe(false);
    expect(standaloneDownMeta.showControls).toBe(false);
    expect(standaloneDownMeta.showRules).toBe(true);
    expect(standaloneDownMeta.isIndeterminate).toBe(true);
    expect(standaloneDownMeta.runLabel).not.toContain("已停止");
  });

  it("按服务托管与运行态统一推导退出语义，未确认运行时不承诺保留或结束", () => {
    expect(getServiceExitPolicy(null)).toBe("desktop");
    expect(getServiceExitPolicy({ managed: false, running: false })).toBe("desktop");
    expect(getServiceExitPolicy({ managed: true, running: true })).toBe("service_running");
    expect(getServiceExitPolicy({ managed: true, running: false })).toBe("service_indeterminate");

    expect(getServiceExitSummary("desktop", "sidebar")).toContain("退出会结束加密隧道");
    expect(getServiceExitSummary("service_running", "share")).toContain("退出桌面不会中断共享");
    expect(getServiceExitSummary("service_running", "security")).toContain("退出桌面不会中断共享");

    for (const scope of ["sidebar", "share", "security", "status_detail", "status_notice"] as const) {
      const text = getServiceExitSummary("service_indeterminate", scope);
      expect(text).not.toContain("退出会结束加密隧道");
      expect(text).not.toContain("退出桌面不会中断共享");
      expect(text).not.toContain("退出不中断共享");
    }
  });
});
