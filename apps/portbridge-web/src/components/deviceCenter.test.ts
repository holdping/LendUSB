/**
 * LendUSB 0.5.0 设备中心与诊断报告组件静态渲染测试。
 * 不依赖 JSX/tsx 或 jsdom，验证监控指标展示、USB P95 未测语义、
 * 断网自动恢复禁用条件、高风险提醒及诊断报告导出入口。
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SavedDevice, TransferSession } from "../services/desktopV5";
import {
  FavoriteHostsBar,
  FavoritesSection,
  PortTelemetryStrip
} from "./DeviceCenterView";
import { DiagnosticsPanel } from "./DiagnosticsPanel";

const KEY_SERIAL = "a".repeat(64);
const KEY_DISK = "b".repeat(64);

const serialSession: TransferSession = {
  key: KEY_SERIAL,
  host: "192.168.88.51",
  busid: "7-2",
  port: 1,
  name: "USB-Enhanced-SERIAL CH343",
  vidPid: "1a86:55d3",
  elapsedMs: 125_000,
  upBytes: 4096,
  downBytes: 2_097_152,
  upBps: 1024,
  downBps: 512_000,
  rttUs: 1850,
  usbP95Us: null,
  interruptions: 1,
  encrypted: true,
  autoEligible: true
};

const savedSerial: SavedDevice = {
  key: KEY_SERIAL,
  host: "192.168.88.51",
  busid: "7-2",
  name: "USB-Enhanced-SERIAL CH343",
  vidPid: "1a86:55d3",
  autoRecover: false,
  autoEligible: true,
  state: "saved"
};

const savedDiskBlocked: SavedDevice = {
  key: KEY_DISK,
  host: "192.168.88.52",
  busid: "2-1",
  name: "SanDisk USB 大容量存储",
  vidPid: "0781:5581",
  autoRecover: false,
  autoEligible: false,
  state: "manual"
};

describe("PortTelemetryStrip", () => {
  it("收起态展示简洁速率、时长、加密与中断次数，并提供展开和收藏按钮", () => {
    const html = renderToStaticMarkup(
      createElement(PortTelemetryStrip, {
        session: serialSession,
        favorite: undefined,
        expanded: false,
        disabled: false,
        onToggleExpand: vi.fn(),
        onFavorite: vi.fn()
      })
    );
    expect(html).toContain("1.0 KB/s");
    expect(html).toContain("500.0 KB/s");
    expect(html).toContain("2 分 05 秒");
    expect(html).toContain("中断 1 次");
    expect(html).toContain("加密");
    expect(html).toContain("网络延迟低");
    expect(html).toContain("详情");
    expect(html).toContain("收藏");
    expect(html).not.toContain("USB P95");
  });

  it("展开态高延迟时给出 TCP 网络排查提示，rttUs 为 null 时显示网络待测", () => {
    const highHtml = renderToStaticMarkup(
      createElement(PortTelemetryStrip, {
        session: { ...serialSession, rttUs: 68_000 },
        favorite: undefined,
        expanded: true,
        disabled: false,
        onToggleExpand: vi.fn(),
        onFavorite: vi.fn()
      })
    );
    expect(highHtml).toContain("网络延迟高");
    expect(highHtml).toContain("TCP");
    expect(highHtml).toMatch(/有线|Wi-Fi/);
    expect(highHtml).not.toContain("USB 延迟高");

    const unknownHtml = renderToStaticMarkup(
      createElement(PortTelemetryStrip, {
        session: { ...serialSession, rttUs: null },
        favorite: undefined,
        expanded: false,
        disabled: false,
        onToggleExpand: vi.fn(),
        onFavorite: vi.fn()
      })
    );
    expect(unknownHtml).toContain("网络待测");
  });

  it("展开态呈现完整传输指标，TCP RTT 转 ms，USB P95 为 null 显示未测", () => {
    const html = renderToStaticMarkup(
      createElement(PortTelemetryStrip, {
        session: serialSession,
        favorite: savedSerial,
        expanded: true,
        disabled: false,
        onToggleExpand: vi.fn(),
        onFavorite: vi.fn()
      })
    );
    expect(html).toContain("4.0 KB");
    expect(html).toContain("2.0 MB");
    expect(html).toContain("TLS 加密");
    expect(html).toContain("1.9 ms");
    expect(html).toContain("USB P95");
    expect(html).toContain("未测");
    expect(html).toContain("已收藏");
    /* 已收藏必须是只读标签，禁止作为可误触按钮出现在设备行 */
    expect(html).not.toMatch(/<button[^>]*>已收藏<\/button>/);
  });
});

describe("FavoritesSection", () => {
  it("显式提示自动恢复前置条件；!autoEligible 合并准确原因并展示只读提示，不重复显示不建议", () => {
    const html = renderToStaticMarkup(
      createElement(FavoritesSection, {
        favorites: [savedSerial, savedDiskBlocked],
        occupiedKeys: [],
        conflictKeys: [],
        waitingKey: "",
        waitingStatus: null,
        disabled: false,
        onConnect: vi.fn(),
        onToggleAutoRecover: vi.fn(),
        onRemove: vi.fn()
      })
    );
    expect(html).toContain("收藏的设备");
    expect(html).toContain("0.5");
    expect(html).toContain("始终允许");
    expect(html).toContain("主动断开");
    expect(html).toContain("仅支持手动接入");
    expect(html).not.toContain("不建议开启断网自动恢复");
    expect(html).toContain("需手动接入");
    /* 只保留可自动恢复条目的复选框，不可用条目不渲染禁用复选框 */
    expect((html.match(/type="checkbox"/g) || []).length).toBe(1);
  });

  it("历史已开启自动恢复但当前 !autoEligible 时仍保留可点击开关用于关闭", () => {
    const legacyEnabled: SavedDevice = {
      ...savedDiskBlocked,
      autoRecover: true
    };
    const html = renderToStaticMarkup(
      createElement(FavoritesSection, {
        favorites: [legacyEnabled],
        occupiedKeys: [],
        conflictKeys: [],
        waitingKey: "",
        waitingStatus: null,
        disabled: false,
        onConnect: vi.fn(),
        onToggleAutoRecover: vi.fn(),
        onRemove: vi.fn()
      })
    );
    expect(html).toContain('type="checkbox"');
    expect(html).not.toMatch(/<input[^>]*type="checkbox"[^>]*disabled/);
  });

  it("无 clientTool 时禁用收藏接入、提示打开诊断并保留取消收藏可用", () => {
    const html = renderToStaticMarkup(
      createElement(FavoritesSection, {
        favorites: [savedSerial],
        occupiedKeys: [],
        conflictKeys: [],
        waitingKey: "",
        waitingStatus: null,
        disabled: false,
        clientToolReady: false,
        onOpenDiagnostics: vi.fn(),
        onConnect: vi.fn(),
        onToggleAutoRecover: vi.fn(),
        onRemove: vi.fn()
      })
    );
    expect(html).toContain("打开诊断");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>接入<\/button>/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>取消收藏<\/button>/);
  });
});

describe("FavoriteHostsBar", () => {
  it("展示收藏常用地址，无数据时不渲染", () => {
    expect(
      renderToStaticMarkup(
        createElement(FavoriteHostsBar, {
          items: [],
          disabled: false,
          onPickHost: vi.fn()
        })
      )
    ).toBe("");
    const html = renderToStaticMarkup(
      createElement(FavoriteHostsBar, {
        items: [{ host: "192.168.88.51", count: 2, label: "CH343" }],
        disabled: false,
        onPickHost: vi.fn()
      })
    );
    expect(html).toContain("192.168.88.51");
    expect(html).toContain("收藏地址");
  });
});

describe("DiagnosticsPanel 0.5 导出报告扩展", () => {
  it("未传 onExportReport 时保持既有视图不显示导出按钮", () => {
    const html = renderToStaticMarkup(
      createElement(DiagnosticsPanel, {
        checks: null,
        busy: false,
        disabled: false,
        errorText: "",
        onRun: vi.fn()
      })
    );
    expect(html).not.toContain("导出脱敏报告");
  });

  it("传入导出回调与提示时渲染按钮、成功路径提示与错误提示", () => {
    const html = renderToStaticMarkup(
      createElement(DiagnosticsPanel, {
        checks: null,
        busy: false,
        disabled: false,
        errorText: "",
        onRun: vi.fn(),
        onExportReport: vi.fn(),
        exporting: false,
        reportNotice: "已导出脱敏报告至下载目录：LendUSB-diagnostics-sample.json",
        reportError: ""
      })
    );
    expect(html).toContain("导出脱敏报告");
    expect(html).toContain("LendUSB-diagnostics-sample.json");
  });
});
