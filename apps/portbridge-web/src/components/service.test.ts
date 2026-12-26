/**
 * LendUSB 0.9.0 后台系统服务与无人值守自动共享面板静态渲染测试。
 * 不依赖 JSX/tsx 或 jsdom，覆盖未安装引导、服务停止不误导空规则、
 * 服务模式运行态、规则关闭/候选开启/blocked 禁用与不支持平台安静降级。
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ServiceSnapshot } from "../services/desktopV9";
import { ServicePanel } from "./ServicePanel";

const RULE_ID = "a".repeat(64);
const CAND_ID = "b".repeat(64);
const BLOCKED_ID = "c".repeat(64);

const runningManagedSnapshot: ServiceSnapshot = {
  supported: true,
  installed: true,
  running: true,
  managed: true,
  autoStart: true,
  version: "0.9.0",
  reason: "",
  rules: [
    {
      id: RULE_ID,
      busid: "7-2",
      vidPid: "1a86:55d3",
      name: "ESP32-S3 Serial",
      state: "shared",
      reason: ""
    }
  ],
  candidates: [
    {
      id: CAND_ID,
      busid: "3-1",
      vidPid: "045e:028e",
      name: "Xbox 360 Controller",
      state: "available",
      reason: ""
    },
    {
      id: BLOCKED_ID,
      busid: "4-1",
      vidPid: "0781:5581",
      name: "SanDisk USB 大容量存储",
      state: "blocked",
      reason: "存储设备不支持无人值守自动共享"
    }
  ]
};

describe("ServicePanel", () => {
  it("Windows 未安装服务时给出准确管理员安装命令、重新配对提醒与登录启动区别说明", () => {
    const html = renderToStaticMarkup(
      createElement(ServicePanel, {
        platform: "WINDOWS",
        snapshot: {
          supported: true,
          installed: false,
          running: false,
          managed: false,
          autoStart: false,
          version: "",
          reason: "",
          rules: [],
          candidates: []
        },
        legacyUnsupported: false,
        loading: false,
        busy: false,
        disabled: false,
        errorText: "",
        noticeText: "",
        copiedCommand: false,
        onRefresh: vi.fn(),
        onCopyCommand: vi.fn(),
        onRequestControl: vi.fn(),
        onRequestEnableRule: vi.fn(),
        onDisableRule: vi.fn()
      })
    );
    expect(html).toContain(".\\lendusb.exe service install");
    expect(html).toContain("完整退出桌面");
    expect(html).toContain("重新配对");
    expect(html).toContain("管理员");
    expect(html).toContain("登录");
    expect(html).not.toContain("重启服务");
  });

  it("Linux 独立前台服务组合（running=true managed=true installed=false autoStart=false）仅展示独立运行与规则操作", () => {
    const html = renderToStaticMarkup(
      createElement(ServicePanel, {
        platform: "LINUX",
        snapshot: {
          supported: true,
          installed: false,
          running: true,
          managed: true,
          autoStart: false,
          version: "0.9.0",
          reason: "安全监听或端口隔离尚未就绪。",
          rules: runningManagedSnapshot.rules,
          candidates: runningManagedSnapshot.candidates
        },
        legacyUnsupported: false,
        loading: false,
        busy: false,
        disabled: false,
        errorText: "",
        noticeText: "",
        copiedCommand: false,
        onRefresh: vi.fn(),
        onCopyCommand: vi.fn(),
        onRequestControl: vi.fn(),
        onRequestEnableRule: vi.fn(),
        onDisableRule: vi.fn()
      })
    );
    expect(html).toContain("独立服务运行中");
    expect(html).toContain("未注册开机服务");
    expect(html).toContain("安全监听或端口隔离尚未就绪。");
    expect(html).toContain("ESP32-S3 Serial");
    expect(html).toContain("关闭自动共享");
    expect(html).toContain("Xbox 360 Controller");
    expect(html).toContain("开启自动共享");
    expect(html).not.toContain("lendusb service install");
    expect(html).not.toContain("保持桌面模式");
    expect(html).not.toContain("尚未启用后台系统服务");
    expect(html).not.toContain("启动服务");
    expect(html).not.toContain("重启服务");
    expect(html).not.toContain("停止服务");
    expect(html).not.toContain("桌面模式");
  });

  it("已安装且明确停止时显示已停止与启动服务按钮，并说明空列表不代表规则已删除", () => {
    const html = renderToStaticMarkup(
      createElement(ServicePanel, {
        platform: "LINUX",
        snapshot: {
          supported: true,
          installed: true,
          running: false,
          managed: true,
          autoStart: true,
          version: "0.9.0",
          reason: "",
          rules: [],
          candidates: []
        },
        legacyUnsupported: false,
        loading: false,
        busy: false,
        disabled: false,
        errorText: "",
        noticeText: "",
        copiedCommand: false,
        onRefresh: vi.fn(),
        onCopyCommand: vi.fn(),
        onRequestControl: vi.fn(),
        onRequestEnableRule: vi.fn(),
        onDisableRule: vi.fn()
      })
    );
    expect(html).toContain("启动服务");
    expect(html).toContain("已停止");
    expect(html).toContain("不代表");
    expect(html).toContain("已删除");
  });

  it("reason 提示权限或未响应时不得断言已停止，仍保留刷新与启动服务入口", () => {
    const html = renderToStaticMarkup(
      createElement(ServicePanel, {
        platform: "WINDOWS",
        snapshot: {
          supported: true,
          installed: true,
          running: false,
          managed: true,
          autoStart: true,
          version: "",
          reason: "后台服务未响应。请检查服务、当前账户权限和版本，Windows 请以管理员身份管理。",
          rules: [],
          candidates: []
        },
        legacyUnsupported: false,
        loading: false,
        busy: false,
        disabled: false,
        errorText: "",
        noticeText: "",
        copiedCommand: false,
        onRefresh: vi.fn(),
        onCopyCommand: vi.fn(),
        onRequestControl: vi.fn(),
        onRequestEnableRule: vi.fn(),
        onDisableRule: vi.fn()
      })
    );
    expect(html).toContain("启动服务");
    expect(html).toContain("刷新服务状态");
    expect(html).toContain("不代表");
    expect(html).toContain("已删除");
    expect(html).toContain("未响应");
    expect(html).not.toContain("已停止");
  });

  it("reason 仅提示权限不足时不得断言已停止", () => {
    const html = renderToStaticMarkup(
      createElement(ServicePanel, {
        platform: "LINUX",
        snapshot: {
          supported: true,
          installed: true,
          running: false,
          managed: true,
          autoStart: true,
          version: "",
          reason: "当前用户无权限访问后台服务",
          rules: [],
          candidates: []
        },
        legacyUnsupported: false,
        loading: false,
        busy: false,
        disabled: false,
        errorText: "",
        noticeText: "",
        copiedCommand: false,
        onRefresh: vi.fn(),
        onCopyCommand: vi.fn(),
        onRequestControl: vi.fn(),
        onRequestEnableRule: vi.fn(),
        onDisableRule: vi.fn()
      })
    );
    expect(html).toContain("权限");
    expect(html).not.toContain("已停止");
    expect(html).toContain("启动服务");
  });

  it("运行中且服务模式托管时展示规则、候选、禁用 blocked 项及不替用户批准提示", () => {
    const html = renderToStaticMarkup(
      createElement(ServicePanel, {
        platform: "WINDOWS",
        snapshot: runningManagedSnapshot,
        legacyUnsupported: false,
        loading: false,
        busy: false,
        disabled: false,
        errorText: "",
        noticeText: "",
        copiedCommand: false,
        onRefresh: vi.fn(),
        onCopyCommand: vi.fn(),
        onRequestControl: vi.fn(),
        onRequestEnableRule: vi.fn(),
        onDisableRule: vi.fn()
      })
    );
    expect(html).toContain("ESP32-S3 Serial");
    expect(html).toContain("关闭自动共享");
    expect(html).toContain("Xbox 360 Controller");
    expect(html).toContain("开启自动共享");
    expect(html).toContain("SanDisk USB 大容量存储");
    expect(html).toContain("重启服务");
    expect(html).toContain("停止服务");
    expect(html).toContain("退出桌面");
    expect(html).toContain("不中断");
    expect(html).toContain("不会自动批准");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>开启自动共享<\/button>/);
  });

  it("旧版 Agent 不支持 0.9 命令时静默返回空，不制造误报", () => {
    const html = renderToStaticMarkup(
      createElement(ServicePanel, {
        platform: "WINDOWS",
        snapshot: null,
        legacyUnsupported: true,
        loading: false,
        busy: false,
        disabled: false,
        errorText: "",
        noticeText: "",
        copiedCommand: false,
        onRefresh: vi.fn(),
        onCopyCommand: vi.fn(),
        onRequestControl: vi.fn(),
        onRequestEnableRule: vi.fn(),
        onDisableRule: vi.fn()
      })
    );
    expect(html).toBe("");
  });
});
