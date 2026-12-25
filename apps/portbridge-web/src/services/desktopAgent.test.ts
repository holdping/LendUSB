/** 验证正式入口、操作参数以及工具返回失败时的处理。 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { App } from "../App";
import { QuickStartView } from "../components/QuickStartView";
import { ControlPlaneError } from "../types/controlPlane";
import { desktopAgent, type UsbDevice } from "./desktopAgent";
import * as bridge from "./tauriClient";

describe("桌面 Agent", () => {
  /** 通过实际选择组件检查两种角色，不在前端单独判断设备型号。 */
  function renderDevice(state: UsbDevice["state"], allowed = true, forced = false) {
    return renderToStaticMarkup(createElement(QuickStartView, {
      role: state === "remote" ? "connect" : "share", selectedId: "pad", disabled: false,
      noClient: "", address: "192.168.88.21", source: "192.168.88.21",
      status: { platform: "WINDOWS", addresses: [], hostTool: true, clientTool: true,
        connected: true, endpoint: "stdio://usbbridge-agent", protocolVersion: 1, note: "" },
      devices: [{ id: "pad", state, name: "XBOX 360 手柄", vidPid: "045e:028e",
        busid: "7-3", allowed, forced, client: null }],
      onSelect: vi.fn(), onRequest: vi.fn(), onAddress: vi.fn(), onSearch: vi.fn()
    }));
  }

  /** 双端能选择原先被过滤的设备，并在共享前解释整台设备会被移交。 */
  it("手柄可以按接口共享或接入，不再显示串口限制", () => {
    const local = renderDevice("available");
    expect(local).toContain("开始共享");
    expect(local).toContain("接口 7-3");
    expect(local).toContain("整台设备");
    expect(local).not.toContain("转串口");
    expect(renderDevice("remote")).toContain("接入到本机");
    expect(renderDevice("shared", false)).toContain("停止共享");
  });

  /** 只读原因必须对应实际状态，不能再提示更换串口设备。 */
  it("占用、强制绑定和身份缺失时禁止新建共享", () => {
    for (const html of [renderDevice("attached", false), renderDevice("available", false, true),
      renderDevice("unavailable", false), renderDevice("available", false)]) {
      expect(html).not.toMatch(/开始共享|串口设备|类型未开放/);
    }
    expect(renderDevice("remote", false)).not.toContain("接入到本机");
    expect(renderDevice("available", false)).toContain("设备信息不完整");
  });

  /** Linux 读取 sysfs 不要求安装 usbip，但没有工具时不能进入写操作确认。 */
  it("缺少共享工具时只读显示真实设备和安装提示", () => {
    const html = renderToStaticMarkup(createElement(QuickStartView, {
      role: "share", selectedId: "board", disabled: false, noClient: "", address: "", source: "",
      status: { platform: "LINUX", addresses: [], hostTool: false, clientTool: false,
        connected: true, endpoint: "stdio://usbbridge-agent", protocolVersion: 1, note: "" },
      devices: [{ id: "board", state: "available", name: "CH343", vidPid: "1a86:55d3",
        busid: "7-2", allowed: true, forced: false, client: null }],
      onSelect: vi.fn(), onRequest: vi.fn(), onAddress: vi.fn(), onSearch: vi.fn()
    }));
    expect(html).toContain("CH343");
    expect(html).toContain("安装 usbip");
    expect(html).not.toContain("开始共享");
  });

  /** WebView 抛出的是序列化对象，握手失败也应保留可供定位的错误编号。 */
  it("握手错误保留 Agent 诊断信息", async () => {
    const error = { code: "DRIVER_BUSY", detailId: "diag-42", message: "设备忙", retryable: true };
    vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke: vi.fn().mockRejectedValue(error) } });
    try {
      const failure = await bridge.getTauriAgentStatus().catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(ControlPlaneError);
      expect(failure).toMatchObject(error);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("浏览器只提示启动桌面端且不加载模拟设备", () => {
    const html = renderToStaticMarkup(createElement(App));
    expect(html).toContain("请打开 PortBridge 桌面版");
    expect(html).not.toMatch(/演示数据|FT232R|win-workstation|macbook-pro-m3/);
  });

  it("仅传入原生枚举返回的设备标识，释放要求端口和来源完全匹配", async () => {
    const spy = vi.spyOn(bridge, "invokeAgentControlCall").mockResolvedValue([]);
    try {
      await desktopAgent.share("hardware-1");
      await desktopAgent.stop("hardware-1");
      await desktopAgent.connect("192.168.88.21", "remote-1");
      await desktopAgent.disconnect({ port: 3, host: "192.168.88.21", busid: "7-2" });
      expect(spy.mock.calls).toEqual([
        ["EXPORT_DEVICE", { id: "hardware-1" }],
        ["UNEXPORT_DEVICE", { id: "hardware-1" }],
        ["CLAIM", { host: "192.168.88.21", id: "remote-1" }],
        ["RELEASE", { port: 3, host: "192.168.88.21", busid: "7-2" }]
      ]);
      spy.mockRejectedValueOnce(new Error("USB 工具不可用"));
      await expect(desktopAgent.local()).rejects.toThrow("USB 工具不可用");
    } finally {
      spy.mockRestore();
    }
  });

  it("0.4.1 支持 ticket 校验与 CHECK_APPROVAL / RESUME_CLAIM / CANCEL_CLAIM IPC 契约", async () => {
    const { isClaimTicket } = await import("./desktopAgent");
    const validTicket = "0123456789abcdef".repeat(4);
    expect(isClaimTicket({ ticket: validTicket })).toBe(true);
    expect(isClaimTicket({ ticket: validTicket.toUpperCase() })).toBe(false);
    expect(isClaimTicket({ ticket: "short" })).toBe(false);
    expect(isClaimTicket([])).toBe(false);
    expect(isClaimTicket(null)).toBe(false);

    const spy = vi.spyOn(bridge, "invokeAgentControlCall")
      .mockResolvedValueOnce("waiting")
      .mockResolvedValueOnce([{ port: 1, host: "192.168.88.21", busid: "7-3" }])
      .mockResolvedValueOnce(true);
    try {
      expect(await desktopAgent.checkApproval("192.168.88.21", "remote-1", validTicket)).toBe("waiting");
      expect(await desktopAgent.resumeClaim("192.168.88.21", "remote-1", validTicket)).toEqual([
        { port: 1, host: "192.168.88.21", busid: "7-3" }
      ]);
      expect(await desktopAgent.cancelClaim("192.168.88.21", "remote-1", validTicket)).toBe(true);
      expect(spy.mock.calls).toEqual([
        ["CHECK_APPROVAL", { host: "192.168.88.21", id: "remote-1", ticket: validTicket }],
        ["RESUME_CLAIM", { host: "192.168.88.21", id: "remote-1", ticket: validTicket }],
        ["CANCEL_CLAIM", { host: "192.168.88.21", id: "remote-1", ticket: validTicket }]
      ]);
    } finally {
      spy.mockRestore();
    }
  });
});
