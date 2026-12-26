/**
 * LendUSB 正式桌面端（Live UX）辅助逻辑与交互渲染单元测试
 * 覆盖私网 IPv4 校验、五级状态语义、情境风险提醒、错误恢复指引、设备筛选排序及关键 UI 元素渲染。
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QuickStartView } from "../components/QuickStartView";
import type { UsbDevice } from "../services/desktopAgent";
import { ControlPlaneError } from "../types/controlPlane";
import {
  describeControlError,
  filterAndSortLiveDevices,
  getDeviceActionLabel,
  getDeviceRiskHints,
  getDeviceStatusPresentation,
  validatePrivateIpv4
} from "./liveUx";

const BASE_STATUS = {
  platform: "WINDOWS" as const,
  addresses: ["192.168.88.21", "10.0.0.5"],
  hostTool: true,
  clientTool: true,
  connected: true,
  endpoint: "stdio://usbbridge-agent",
  protocolVersion: 1,
  note: ""
};

describe("Live UX 辅助逻辑", () => {
  it("严格校验私网 IPv4 并给出可理解的即时纠正提示", () => {
    expect(validatePrivateIpv4("192.168.88.21")).toEqual({
      valid: true,
      normalized: "192.168.88.21",
      message: ""
    });
    expect(validatePrivateIpv4("10.12.0.8").valid).toBe(true);
    expect(validatePrivateIpv4("172.16.5.2").valid).toBe(true);
    expect(validatePrivateIpv4("172.32.5.2").valid).toBe(false);
    expect(validatePrivateIpv4("8.8.8.8").message).toContain("私网地址");
    expect(validatePrivateIpv4("192.168.88.21:3240").message).toContain(":3240");
    expect(validatePrivateIpv4("http://192.168.88.21").message).toContain("http://");
    expect(validatePrivateIpv4("192.168.01.41").message).toContain("前导零");
    expect(validatePrivateIpv4("192.168.88.21", ["192.168.88.21"]).message).toContain("本机地址");
  });

  it("按五级语义区分正在使用、已共享、可共享/可接入、离线告警与只读状态", () => {
    const make = (overrides: Partial<UsbDevice>): UsbDevice => ({
      id: "d1",
      name: "Test USB",
      busid: "1-2",
      vidPid: "1234:5678",
      allowed: true,
      forced: false,
      state: "available",
      client: null,
      ...overrides
    });

    expect(getDeviceStatusPresentation(make({ state: "attached" }))).toEqual({
      label: "正在使用",
      tone: "ok"
    });
    expect(getDeviceStatusPresentation(make({ state: "shared", allowed: false }))).toEqual({
      label: "已共享",
      tone: "accent"
    });
    expect(getDeviceStatusPresentation(make({ state: "available" }))).toEqual({
      label: "可共享",
      tone: "ready"
    });
    expect(getDeviceStatusPresentation(make({ state: "remote" }))).toEqual({
      label: "可接入",
      tone: "ready"
    });
    expect(getDeviceStatusPresentation(make({ state: "offline", busid: "", allowed: false }))).toEqual({
      label: "已拔出 · 保留共享",
      tone: "warn"
    });
    expect(getDeviceStatusPresentation(make({ forced: true }))).toEqual({
      label: "需检查驱动",
      tone: "warn"
    });
    expect(getDeviceStatusPresentation(make({ state: "available", allowed: false }))).toEqual({
      label: "仅查看",
      tone: "neutral"
    });
  });

  it("按设备特征生成情境风险提醒，但不禁止任何设备操作", () => {
    const disk: UsbDevice = {
      id: "disk",
      name: "SanDisk USB 大容量存储",
      busid: "2-1",
      vidPid: "0781:5581",
      allowed: true,
      forced: false,
      state: "available",
      client: null
    };
    const keyboard: UsbDevice = {
      ...disk,
      id: "kb",
      name: "Logitech 无线键盘接收器"
    };
    const gamepad: UsbDevice = {
      ...disk,
      id: "pad",
      name: "XBOX 360 手柄"
    };

    expect(getDeviceRiskHints(disk, "share")[0]?.title).toContain("卸载卷");
    expect(getDeviceRiskHints(keyboard, "share")[0]?.title).toContain("备用操控");
    expect(getDeviceRiskHints(gamepad, "share")).toEqual([]);
    /* 情境提醒绝不禁用操作按钮 */
    expect(getDeviceActionLabel(disk, true)).toBe("开始共享");
    expect(getDeviceActionLabel(keyboard, true)).toBe("开始共享");
  });

  it("将 ControlPlaneError 映射为对应的下一步可执行恢复建议", () => {
    const transferErr = describeControlError(
      new ControlPlaneError("TRANSFER_FAILED", true, "diag-101", "远端回读超时")
    );
    expect(transferErr.code).toBe("TRANSFER_FAILED");
    expect(transferErr.detailId).toBe("diag-101");
    expect(transferErr.actionHint).toContain("不要直接重试写入");

    /* 只读枚举遇到 Linux USB 总线错误时不应误导为写入不确定，且不含 0.8.0 旧文案 */
    const readOnlyBusErr = describeControlError(
      new ControlPlaneError("TRANSPORT_UNAVAILABLE", true, "tauri-agent-3459f661", "无法读取 Linux USB 总线。"),
      { readOnly: true, source: "local" }
    );
    expect(readOnlyBusErr.actionHint).toContain("USB 总线");
    expect(readOnlyBusErr.actionHint).toContain("运行状态");
    expect(readOnlyBusErr.actionHint).not.toContain("0.8.0");
    expect(readOnlyBusErr.actionHint).not.toContain("系统命令可能已经生效");
    expect(readOnlyBusErr.actionHint).not.toContain("不要直接重试写入");

    const serviceDownErr = describeControlError(
      new ControlPlaneError("SERVICE_UNAVAILABLE", true, "svc-1", "后台服务未响应"),
      { readOnly: true, source: "local" }
    );
    expect(serviceDownErr.actionHint).toContain("运行状态");
    expect(serviceDownErr.actionHint).toContain("权限");
    expect(serviceDownErr.actionHint).not.toContain("系统命令可能已经生效");

    const versionMismatchErr = describeControlError(
      new ControlPlaneError("VERSION_MISMATCH", false, "svc-2", "版本不同")
    );
    expect(versionMismatchErr.actionHint).toContain("版本不一致");
    expect(versionMismatchErr.actionHint).toContain("重启服务");

    const permErr = describeControlError(
      new ControlPlaneError("PERMISSION_DENIED", false, "diag-102", "权限不足")
    );
    expect(permErr.actionHint).toContain("管理员");

    const unknownErr = describeControlError(new Error("boom"));
    expect(unknownErr.code).toBeNull();
    expect(unknownErr.actionHint).toContain("立即刷新");
  });

  it("支持按关键词与状态筛选并把共享中设备排在前面", () => {
    const list: UsbDevice[] = [
      { id: "ro", name: "未知设备", busid: "1-1", vidPid: "0000:0000", allowed: false, forced: false, state: "available", client: null },
      { id: "off", name: "离线打印机", busid: "", vidPid: "04b8:0202", allowed: false, forced: false, state: "offline", client: null },
      { id: "av", name: "CH343 串口", busid: "3-2", vidPid: "1a86:55d3", allowed: true, forced: false, state: "available", client: null },
      { id: "sh", name: "XBOX 手柄", busid: "7-3", vidPid: "045e:028e", allowed: false, forced: false, state: "shared", client: null }
    ];

    expect(filterAndSortLiveDevices(list, "", "all", true).map((d) => d.id)).toEqual(["sh", "av", "off", "ro"]);
    expect(filterAndSortLiveDevices(list, "", "active", true).map((d) => d.id)).toEqual(["sh"]);
    expect(filterAndSortLiveDevices(list, "", "ready", true).map((d) => d.id)).toEqual(["av"]);
    expect(filterAndSortLiveDevices(list, "", "offline", true).map((d) => d.id)).toEqual(["off"]);
    expect(filterAndSortLiveDevices(list, "1a86:55d3", "all", true).map((d) => d.id)).toEqual(["av"]);
  });

  it("QuickStartView 正确渲染一键复制地址、最近主机、即时校验与情境风险提示", () => {
    const shareHtml = renderToStaticMarkup(
      createElement(QuickStartView, {
        role: "share",
        devices: [
          {
            id: "usb-disk",
            name: "SanDisk USB 大容量存储",
            busid: "2-1",
            vidPid: "0781:5581",
            allowed: true,
            forced: false,
            state: "available",
            client: null
          }
        ],
        selectedId: "usb-disk",
        disabled: false,
        status: BASE_STATUS,
        address: "",
        source: "",
        noClient: "",
        lastSyncedAt: "23:55:00",
        copiedValue: "192.168.88.21",
        onCopyText: vi.fn(),
        onSelect: vi.fn(),
        onRequest: vi.fn(),
        onAddress: vi.fn(),
        onSearch: vi.fn()
      })
    );

    expect(shareHtml).toContain("同步于 23:55:00");
    expect(shareHtml).toContain("已复制");
    expect(shareHtml).toContain("选同网段地址");
    expect(shareHtml).toContain("存储设备请先安全卸载卷");
    expect(shareHtml).toContain("开始共享");

    const connectHtml = renderToStaticMarkup(
      createElement(QuickStartView, {
        role: "connect",
        devices: null,
        selectedId: "",
        disabled: false,
        status: BASE_STATUS,
        address: "192.168.88.21:3240",
        source: "",
        noClient: "",
        recentHosts: ["192.168.88.50"],
        onPickRecentHost: vi.fn(),
        onRemoveRecentHost: vi.fn(),
        onSelect: vi.fn(),
        onRequest: vi.fn(),
        onAddress: vi.fn(),
        onSearch: vi.fn()
      })
    );

    expect(connectHtml).toContain("无需填写 :3240 端口");
    expect(connectHtml).toContain("aria-describedby=\"connect-address-hint\"");
    expect(connectHtml).toContain("最近使用");
    expect(connectHtml).toContain("192.168.88.50");
    expect(connectHtml).toContain("如何接入另一台电脑的 USB 设备");
  });

  it("支持 0.2.0 发现/最近使用插槽去重与本地别名安全叠加展示", () => {
    const slotHtml = renderToStaticMarkup(
      createElement(QuickStartView, {
        role: "connect",
        devices: [
          {
            id: "pad-remote",
            name: "XBOX 360 手柄",
            busid: "7-3",
            vidPid: "045e:028e",
            allowed: true,
            forced: false,
            state: "remote",
            client: null
          }
        ],
        selectedId: "pad-remote",
        disabled: false,
        status: BASE_STATUS,
        address: "192.168.88.21",
        source: "192.168.88.21",
        noClient: "",
        recentHosts: ["192.168.88.50"],
        discoverySlot: createElement("div", { "data-slot": "discovery" }, "发现局域网电脑"),
        recentSlot: createElement("div", { "data-slot": "recent" }, "最近设备列表"),
        getDeviceDisplayAlias: () => "客厅测试手柄",
        onSelect: vi.fn(),
        onRequest: vi.fn(),
        onAddress: vi.fn(),
        onSearch: vi.fn()
      })
    );

    expect(slotHtml).toContain("发现局域网电脑");
    expect(slotHtml).toContain("最近设备列表");
    /* 查找成功并显示目标设备后，收起地址快捷入口。 */
    expect(slotHtml).not.toContain("192.168.88.50");
    /* 展示用户别名时同时保留真实设备原名、VID:PID 与接口编号 */
    expect(slotHtml).toContain("客厅测试手柄");
    expect(slotHtml).toContain("设备原名：XBOX 360 手柄");
    expect(slotHtml).toContain("045e:028e");
    expect(slotHtml).toContain("接口 7-3");
  });

  it("已查找态支持一键更换电脑，静默刷新异常展示恢复占位且不冒充空列表", () => {
    const emptyConnectHtml = renderToStaticMarkup(
      createElement(QuickStartView, {
        role: "connect",
        devices: [],
        selectedId: "",
        disabled: false,
        status: BASE_STATUS,
        address: "192.168.88.21",
        source: "192.168.88.21",
        noClient: "",
        recentHosts: ["192.168.88.50"],
        onClearSource: vi.fn(),
        onSelect: vi.fn(),
        onRequest: vi.fn(),
        onAddress: vi.fn(),
        onSearch: vi.fn()
      })
    );

    expect(emptyConnectHtml).toContain("更换电脑");
    expect(emptyConnectHtml).toContain("返回局域网发现并更换其他电脑");
    expect(emptyConnectHtml).not.toContain("192.168.88.50");

    const staleShareHtml = renderToStaticMarkup(
      createElement(QuickStartView, {
        role: "share",
        devices: null,
        selectedId: "",
        disabled: false,
        status: BASE_STATUS,
        address: "",
        source: "",
        noClient: "",
        staleSync: true,
        onSelect: vi.fn(),
        onRequest: vi.fn(),
        onAddress: vi.fn(),
        onSearch: vi.fn()
      })
    );

    expect(staleShareHtml).toContain("正在重新读取设备状态");
    expect(staleShareHtml).not.toContain("没有检测到在线 USB 设备");
  });

  it("QuickStartView 共享提示根据服务模式退出策略同步文案，服务未确认运行不承诺退出语义", () => {
    const runningHtml = renderToStaticMarkup(
      createElement(QuickStartView, {
        role: "share",
        devices: [],
        selectedId: "",
        disabled: false,
        status: BASE_STATUS,
        address: "",
        source: "",
        noClient: "",
        requireSecurity: true,
        serviceExitPolicy: "service_running",
        onSelect: vi.fn(),
        onRequest: vi.fn(),
        onAddress: vi.fn(),
        onSearch: vi.fn()
      })
    );
    expect(runningHtml).toContain("退出桌面不会中断共享");
    expect(runningHtml).not.toContain("退出会结束加密隧道");

    const indeterminateHtml = renderToStaticMarkup(
      createElement(QuickStartView, {
        role: "share",
        devices: [],
        selectedId: "",
        disabled: false,
        status: BASE_STATUS,
        address: "",
        source: "",
        noClient: "",
        requireSecurity: true,
        serviceExitPolicy: "service_indeterminate",
        onSelect: vi.fn(),
        onRequest: vi.fn(),
        onAddress: vi.fn(),
        onSearch: vi.fn()
      })
    );
    expect(indeterminateHtml).not.toContain("退出会结束加密隧道");
    expect(indeterminateHtml).not.toContain("退出桌面不会中断共享");
    expect(indeterminateHtml).toContain("以服务实际状态为准");
  });
});
