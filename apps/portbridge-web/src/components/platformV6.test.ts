/**
 * PortBridge 0.6.0 跨平台发现行与 Linux 角色配置面板静态渲染测试。
 * 使用 Vitest + React.createElement + renderToStaticMarkup，不依赖 JSX/tsx 或 jsdom。
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LanHost } from "../services/desktopV2";
import { HostDiscoveryPanel } from "./HostDiscoveryPanel";
import { LinuxRoleSetupPanel } from "./LinuxRoleSetupPanel";
import { PairAssistantPanel } from "./SecurityView";
import { PeerVersion } from "./ReleaseInfo";

const crossPlatformHosts: LanHost[] = [
  {
    host: "192.168.88.70",
    name: "Windows 桌面",
    appVersion: "0.6.0",
    platform: "WINDOWS",
    arch: "x86_64",
    osVersion: "11"
  },
  {
    host: "192.168.88.71",
    name: "Linux 节点",
    appVersion: "0.5.0",
    platform: "LINUX",
    arch: "aarch64",
    osVersion: "22.04"
  },
  {
    host: "192.168.88.72",
    name: "旧报文节点",
    appVersion: "0.6.0"
  }
];

describe("HostDiscoveryPanel 0.6.0 跨平台发现行", () => {
  it("展示平台图标、版本、架构、纯数字系统版本，隐藏缺失字段并警示旧 Linux 不兼容", () => {
    const html = renderToStaticMarkup(
      createElement(HostDiscoveryPanel, {
        hosts: crossPlatformHosts,
        state: "ready",
        errorText: "",
        disabled: false,
        localVersion: "0.6.0",
        requireSecurity: true,
        onScan: vi.fn(),
        onPickHost: vi.fn()
      })
    );
    expect(html).toContain("Windows");
    expect(html).toContain("x86_64");
    expect(html).toContain("11");
    expect(html).toContain("Linux");
    expect(html).toContain("aarch64");
    expect(html).toContain("22.04");
    expect(html).toContain("旧版不兼容");
    /* 同一行「旧版不兼容」只出现一次，禁止 PeerVersion 与额外标签重复渲染 */
    expect((html.match(/旧版不兼容/g) || []).length).toBe(1);
    expect(html).not.toMatch(/已配对|已信任/);
    /* 缺失架构/系统版本的旧报文不输出 undefined 或占位 null */
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("null");
  });
});

describe("PeerVersion 旧版 Linux 提示", () => {
  it("对端为 Linux 0.5 时明确提示不支持加密互通且需升级至 0.6.0 以上", () => {
    const html = renderToStaticMarkup(
      createElement(PeerVersion, {
        local: "0.6.0",
        remote: "0.5.0",
        remotePlatform: "LINUX",
        requireSecurity: true
      })
    );
    expect(html).toContain("0.6.0");
    expect(html).toContain("不会自动退回明文");
    expect(html).not.toContain("仍可配对和接入");
  });
});

describe("LinuxRoleSetupPanel", () => {
  it("默认保留已启用角色而不覆盖，缺失角色待手动添加，且不引导 root 启动", () => {
    const html = renderToStaticMarkup(
      createElement(LinuxRoleSetupPanel, {
        hostTool: true,
        clientTool: false,
        busy: false,
        disabled: false,
        errorText: "",
        noticeText: "",
        onRequestConfigure: vi.fn()
      })
    );
    expect(html).toContain("共享本机设备");
    expect(html).toContain("接入远程设备");
    expect(html).toContain("已就绪");
    expect(html).toContain("未配置");
    expect(html).toContain("只读");
    expect(html).toContain("最终角色");
    expect(html).toContain("系统授权");
    /* 初始 hostTool=true 默认保持勾选，clientTool=false 不默认勾选以避免隐式覆盖 */
    expect((html.match(/checked=""/g) || []).length).toBe(1);
    expect(html).toMatch(/共享本机设备[\s\S]*checked=""|checked=""[\s\S]*共享本机设备/);
    expect(html).not.toMatch(/使用\s*root\s*启动/);
  });
});

describe("PairAssistantPanel macOS SDK ready_info", () => {
  it("sdkOnly 模式下精简为配对与枚举核对文案，不提示接入设备", () => {
    const html = renderToStaticMarkup(
      createElement(PairAssistantPanel, {
        host: "192.168.88.70",
        mode: "ready_info",
        sdkOnly: true,
        requested: false,
        busy: false,
        errorText: "",
        onRequestPair: vi.fn(),
        onSubmitCode: vi.fn(),
        onRecheck: vi.fn()
      })
    );
    expect(html).toContain("macOS");
    expect(html).toContain("配对与枚举核对");
    expect(html).not.toContain("首次接入未授权设备");
  });
});
