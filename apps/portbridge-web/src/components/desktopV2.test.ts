/**
 * PortBridge 0.2.0 四个独立 UI 组件的静态渲染与纯逻辑行为测试。
 * 使用 Vitest + React.createElement + renderToStaticMarkup，不依赖 JSX/tsx 或 jsdom。
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DiagnosticCheck, LanHost } from "../services/desktopV2";
import type { DeviceMemory } from "../services/deviceMemory";
import { HostDiscoveryPanel } from "./HostDiscoveryPanel";
import {
  RECENT_VISIBLE_LIMIT,
  RecentDevicesList,
  clampAlias,
  formatMemoryKey,
  splitRecentEntries
} from "./RecentDevicesList";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { SyncStatusBar } from "./SyncStatusBar";

const sampleHosts: LanHost[] = [
  { host: "192.168.88.21", name: "WORK-WIN11" },
  { host: "192.168.88.52", name: "LAB-UBUNTU" }
];

const sampleEntries: DeviceMemory[] = [
  {
    host: "192.168.88.21",
    name: "USB Serial",
    alias: "左侧串口",
    busid: "1-2",
    vidPid: "0403:6001"
  },
  {
    host: "192.168.88.21",
    name: "USB Serial",
    alias: "",
    busid: "1-3",
    vidPid: "0403:6001"
  },
  {
    host: "192.168.88.52",
    name: "STM32 ST-Link",
    alias: "烧录器",
    busid: "2-1.4",
    vidPid: "0483:3748"
  }
];

const sampleChecks: DiagnosticCheck[] = [
  { id: "network", label: "局域网连接", state: "ok", detail: "检测到私网 IPv4 192.168.88.10" },
  { id: "host", label: "共享工具", state: "warn", detail: "未检测到 usbipd-win 服务" },
  { id: "client", label: "接入工具", state: "error", detail: "驱动加载失败" },
  { id: "access", label: "系统权限", state: "ok", detail: "当前用户可执行只读探测" }
];

describe("HostDiscoveryPanel", () => {
  it("idle 状态展示扫描按钮且不渲染候选列表", () => {
    const html = renderToStaticMarkup(
      createElement(HostDiscoveryPanel, {
        hosts: null,
        state: "idle",
        errorText: "",
        disabled: false,
        onScan: vi.fn(),
        onPickHost: vi.fn()
      })
    );
    expect(html).toContain("局域网自动发现");
    expect(html).toContain("扫描局域网");
    expect(html).not.toContain("pbv2-host-row");
  });

  it("scanning 状态禁用扫描按钮并显示进度提示", () => {
    const html = renderToStaticMarkup(
      createElement(HostDiscoveryPanel, {
        hosts: null,
        state: "scanning",
        errorText: "",
        disabled: false,
        onScan: vi.fn(),
        onPickHost: vi.fn()
      })
    );
    expect(html).toContain("扫描中");
    expect(html).toContain("disabled=\"\"");
  });

  it("ready 有候选时渲染名称与 IP，并明确提示不作为认证凭据", () => {
    const html = renderToStaticMarkup(
      createElement(HostDiscoveryPanel, {
        hosts: sampleHosts,
        state: "ready",
        errorText: "",
        disabled: false,
        onScan: vi.fn(),
        onPickHost: vi.fn()
      })
    );
    expect(html).toContain("WORK-WIN11");
    expect(html).toContain("192.168.88.21");
    expect(html).toContain("LAB-UBUNTU");
    expect(html).toContain("192.168.88.52");
    expect(html).toContain("不作为身份认证");
    expect(html).toContain("重新扫描");
    expect(html).toContain("不会自动接入");
    expect(html).not.toContain("接入到本机");
  });

  it("ready 空数组提示未发现并引导手动输入 IP", () => {
    const html = renderToStaticMarkup(
      createElement(HostDiscoveryPanel, {
        hosts: [],
        state: "ready",
        errorText: "",
        disabled: false,
        onScan: vi.fn(),
        onPickHost: vi.fn()
      })
    );
    expect(html).toContain("未发现可响应的电脑");
    expect(html).toContain("手动输入");
  });

  it("error 状态展示错误文本并提示手输 IP，不得冒充无结果空态", () => {
    const html = renderToStaticMarkup(
      createElement(HostDiscoveryPanel, {
        hosts: null,
        state: "error",
        errorText: "旧版 Agent 不支持自动发现",
        disabled: false,
        onScan: vi.fn(),
        onPickHost: vi.fn()
      })
    );
    expect(html).toContain("role=\"alert\"");
    expect(html).toContain("旧版 Agent 不支持自动发现");
    expect(html).toContain("手动输入");
    expect(html).not.toContain("未发现可响应的电脑");
  });

  it("disabled 时禁用扫描按钮与所有候选按钮", () => {
    const html = renderToStaticMarkup(
      createElement(HostDiscoveryPanel, {
        hosts: sampleHosts,
        state: "ready",
        errorText: "",
        disabled: true,
        onScan: vi.fn(),
        onPickHost: vi.fn()
      })
    );
    const disabledMatches = html.match(/disabled=""/g) ?? [];
    expect(disabledMatches.length).toBeGreaterThanOrEqual(3);
  });
});

describe("RecentDevicesList", () => {
  it("空记录时不渲染任何内容", () => {
    const html = renderToStaticMarkup(
      createElement(RecentDevicesList, {
        entries: [],
        disabled: false,
        onFillHost: vi.fn(),
        onRename: vi.fn(),
        onForget: vi.fn()
      })
    );
    expect(html).toBe("");
  });

  it("默认最多直接显示两项并折叠其余条目，且区分同型号不同接口", () => {
    const split = splitRecentEntries(sampleEntries);
    expect(RECENT_VISIBLE_LIMIT).toBe(2);
    expect(split.visible).toHaveLength(2);
    expect(split.hidden).toHaveLength(1);

    const html = renderToStaticMarkup(
      createElement(RecentDevicesList, {
        entries: sampleEntries,
        disabled: false,
        onFillHost: vi.fn(),
        onRename: vi.fn(),
        onForget: vi.fn()
      })
    );
    expect(html).toContain("左侧串口");
    expect(html).toContain("USB Serial");
    expect(html).toContain("1-2");
    expect(html).toContain("1-3");
    expect(html).toContain("展开其余 1 项");
    expect(html).not.toContain("烧录器");
  });

  it("别名按字符数严格限制在 32 字以内，键名区分主机与接口", () => {
    const longAlias = "  " + "设".repeat(40) + "  ";
    expect(Array.from(clampAlias(longAlias)).length).toBe(32);
    expect(clampAlias("   ")).toBe("");
    expect(formatMemoryKey(sampleEntries[0])).not.toBe(formatMemoryKey(sampleEntries[1]));
    expect(formatMemoryKey(sampleEntries[0])).not.toBe(formatMemoryKey(sampleEntries[2]));
  });

  it("超长原名同型号手柄下优先展示来源 IP 与接口编号，原名与 VID:PID 置于次行", () => {
    const longControllers: DeviceMemory[] = [
      {
        host: "192.168.88.21",
        name: "支持 Windows 的 XBOX 360 游戏控制器（超长测试设备名称用于窄屏防挤出检查）",
        alias: "左手柄",
        busid: "1-2",
        vidPid: "045e:028e"
      },
      {
        host: "192.168.88.21",
        name: "支持 Windows 的 XBOX 360 游戏控制器（超长测试设备名称用于窄屏防挤出检查）",
        alias: "右手柄",
        busid: "1-3",
        vidPid: "045e:028e"
      }
    ];
    const html = renderToStaticMarkup(
      createElement(RecentDevicesList, {
        entries: longControllers,
        disabled: false,
        onFillHost: vi.fn(),
        onRename: vi.fn(),
        onForget: vi.fn()
      })
    );
    const primaryIdx = html.indexOf("pbv2-recent-primary-meta");
    const subIdx = html.indexOf("pbv2-recent-sub-meta");
    expect(primaryIdx).toBeGreaterThan(-1);
    expect(subIdx).toBeGreaterThan(primaryIdx);
    expect(html).toContain("192.168.88.21");
    expect(html).toContain("1-2");
    expect(html).toContain("1-3");
    expect(html).toContain("045e:028e");
    expect(html).toContain("title=\"支持 Windows 的 XBOX 360 游戏控制器（超长测试设备名称用于窄屏防挤出检查） · 045e:028e\"");
  });

  it("disabled 时禁用查找、别名与删除按钮", () => {
    const html = renderToStaticMarkup(
      createElement(RecentDevicesList, {
        entries: sampleEntries.slice(0, 1),
        disabled: true,
        onFillHost: vi.fn(),
        onRename: vi.fn(),
        onForget: vi.fn()
      })
    );
    const disabledMatches = html.match(/disabled=""/g) ?? [];
    expect(disabledMatches.length).toBeGreaterThanOrEqual(3);
  });
});

describe("DiagnosticsPanel", () => {
  it("初始 null 状态展示一键诊断按钮及驱动与服务只读说明", () => {
    const html = renderToStaticMarkup(
      createElement(DiagnosticsPanel, {
        checks: null,
        busy: false,
        disabled: false,
        errorText: "",
        onRun: vi.fn()
      })
    );
    expect(html).toContain("本机环境诊断");
    expect(html).toContain("一键诊断");
    expect(html).toContain("pbv2-sub");
    expect(html).toContain("驱动与服务");
    expect(html).toContain("只读检查");
    expect(html).toContain("系统权限");
    expect(html).toContain("点击一键诊断，只读检查网络、工具、驱动与服务状态及系统权限。");
  });

  it("busy 状态禁用诊断按钮并展示进行中文案", () => {
    const html = renderToStaticMarkup(
      createElement(DiagnosticsPanel, {
        checks: null,
        busy: true,
        disabled: false,
        errorText: "",
        onRun: vi.fn()
      })
    );
    expect(html).toContain("正在诊断");
    expect(html).toContain("disabled=\"\"");
  });

  it("errorText 非空时展示告警并不伪造正常状态", () => {
    const html = renderToStaticMarkup(
      createElement(DiagnosticsPanel, {
        checks: null,
        busy: false,
        disabled: false,
        errorText: "DIAGNOSE 返回 UNSUPPORTED",
        onRun: vi.fn()
      })
    );
    expect(html).toContain("role=\"alert\"");
    expect(html).toContain("DIAGNOSE 返回 UNSUPPORTED");
    expect(html).not.toContain("pbv2-diag-state-ok");
  });

  it("分别渲染 ok、warn、error 三态语义且不互遮挡", () => {
    const html = renderToStaticMarkup(
      createElement(DiagnosticsPanel, {
        checks: sampleChecks,
        busy: false,
        disabled: false,
        errorText: "",
        onRun: vi.fn()
      })
    );
    expect(html).toContain("局域网连接");
    expect(html).toContain("共享工具");
    expect(html).toContain("接入工具");
    expect(html).toContain("系统权限");
    expect(html).toContain("pbv2-diag-state-ok");
    expect(html).toContain("pbv2-diag-state-warn");
    expect(html).toContain("pbv2-diag-state-error");
    expect(html).toContain("正常");
    expect(html).toContain("待处理");
    expect(html).toContain("异常");
  });
});

describe("SyncStatusBar", () => {
  it("空消息或仅空白字符时返回空内容隐藏状态条", () => {
    const empty = renderToStaticMarkup(
      createElement(SyncStatusBar, {
        message: "",
        stale: false,
        onRefresh: vi.fn(),
        disabled: false
      })
    );
    const spaces = renderToStaticMarkup(
      createElement(SyncStatusBar, {
        message: "   ",
        stale: true,
        onRefresh: vi.fn(),
        disabled: false
      })
    );
    expect(empty).toBe("");
    expect(spaces).toBe("");
  });

  it("正常变更消息使用 status 语义，stale 异常使用 alert 与警告样式", () => {
    const info = renderToStaticMarkup(
      createElement(SyncStatusBar, {
        message: "已更新当前设备列表",
        stale: false,
        onRefresh: vi.fn(),
        disabled: false
      })
    );
    const stale = renderToStaticMarkup(
      createElement(SyncStatusBar, {
        message: "网络连接中断，当前结果可能已过期",
        stale: true,
        onRefresh: vi.fn(),
        disabled: true
      })
    );
    expect(info).toContain("role=\"status\"");
    expect(info).toContain("pbv2-sync-info");
    expect(info).toContain("已更新当前设备列表");
    expect(info).not.toContain("disabled=\"\"");

    expect(stale).toContain("role=\"alert\"");
    expect(stale).toContain("pbv2-sync-stale");
    expect(stale).toContain("网络连接中断，当前结果可能已过期");
    expect(stale).toContain("disabled=\"\"");
  });
});
