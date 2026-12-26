/**
 * LendUSB 0.8.0 统一设备中心、四开关自动接入、消息通知中心、中继连通性/流量面板静态渲染测试。
 * 不依赖 JSX/tsx 或 jsdom，确保在 Node 环境稳定执行。
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SavedDevice } from "../services/desktopV5";
import { FavoritesSection } from "./DeviceCenterView";
import { UnifiedDeviceCenter } from "./UnifiedDeviceCenter";
import { NotificationCenterPanel } from "./NotificationCenterPanel";
import { RelaySettingsPanel } from "./RelayViews";

const KEY_V8 = "a".repeat(64);
const KEY_OLD = "b".repeat(64);

const v8Fav: SavedDevice = {
  key: KEY_V8,
  host: "240.0.1.9",
  busid: "7-2",
  name: "USB-Enhanced-SERIAL CH343",
  vidPid: "1a86:55d3",
  autoRecover: true,
  autoEligible: true,
  state: "saved",
  onStartup: true,
  onOnline: false,
  allowRelay: false,
  automation: "waiting",
  reason: "目标电脑离线，稍后自动复查",
  retryInMs: 9000
};

const oldFav: SavedDevice = {
  key: KEY_OLD,
  host: "192.168.88.21",
  busid: "2-1",
  name: "Xbox 360 Controller",
  vidPid: "045e:028e",
  autoRecover: false,
  autoEligible: true,
  state: "saved"
};

describe("FavoritesSection 0.8.0 四开关与向后兼容", () => {
  it("新版快照渲染四个独立开关、中文原因、重试倒计时和停止自动按钮", () => {
    const html = renderToStaticMarkup(
      createElement(FavoritesSection, {
        favorites: [v8Fav],
        occupiedKeys: [],
        conflictKeys: [],
        waitingKey: "",
        waitingStatus: null,
        disabled: false,
        formatHostLabel: (host: string) => (host === "240.0.1.9" ? "家中工作站" : host),
        onConnect: vi.fn(),
        onToggleAutoRecover: vi.fn(),
        onUpdateAutomation: vi.fn(),
        onCancelAutomation: vi.fn(),
        onRemove: vi.fn()
      })
    );
    expect(html).toContain("启动后接入");
    expect(html).toContain("上线后接入");
    expect(html).toContain("断线后恢复");
    expect(html).toContain("允许使用中继");
    expect(html).toContain("目标电脑离线，稍后自动复查");
    expect(html).toContain("9 秒后重试");
    expect(html).toContain("停止自动");
    expect(html).toContain("家中工作站");
    expect(html).not.toContain("240.0.1.9");
    expect(html).toContain("下次桌面应用启动");
    expect(html).toContain("先观察设备不可用再上线");
    expect(html).toContain("保留开关");
    expect(html).toContain("可区分");
    expect(html).not.toContain("完全退出重启和主动断开不会自动接入");
    expect(html).not.toContain("需双方 0.5");
  });

  it("不支持自动接入且四项全关的设备必须禁用全部四个开关（含允许使用中继）", () => {
    const ineligibleFav: SavedDevice = {
      ...v8Fav,
      key: "f".repeat(64),
      name: "SanDisk USB 大容量存储",
      vidPid: "0781:5581",
      autoEligible: false,
      autoRecover: false,
      onStartup: false,
      onOnline: false,
      allowRelay: false,
      automation: "manual",
      reason: "存储设备需手动确认",
      retryInMs: null
    };
    const html = renderToStaticMarkup(
      createElement(FavoritesSection, {
        favorites: [ineligibleFav],
        occupiedKeys: [],
        conflictKeys: [],
        waitingKey: "",
        waitingStatus: null,
        disabled: false,
        onConnect: vi.fn(),
        onToggleAutoRecover: vi.fn(),
        onUpdateAutomation: vi.fn(),
        onCancelAutomation: vi.fn(),
        onRemove: vi.fn()
      })
    );
    const disabledChecks = html.match(/<input[^>]*type="checkbox"[^>]*disabled=""/g) || [];
    expect(disabledChecks.length).toBe(4);
  });

  it("旧版快照缺少 0.8 字段时隐藏新开关与停止自动按钮", () => {
    const html = renderToStaticMarkup(
      createElement(FavoritesSection, {
        favorites: [oldFav],
        occupiedKeys: [],
        conflictKeys: [],
        waitingKey: "",
        waitingStatus: null,
        disabled: false,
        onConnect: vi.fn(),
        onToggleAutoRecover: vi.fn(),
        onUpdateAutomation: vi.fn(),
        onCancelAutomation: vi.fn(),
        onRemove: vi.fn()
      })
    );
    expect(html).not.toContain("启动后接入");
    expect(html).not.toContain("上线后接入");
    expect(html).not.toContain("允许使用中继");
    expect(html).not.toContain("停止自动");
    expect(html).toContain("自动恢复");
  });
});

describe("UnifiedDeviceCenter 统一设备中心", () => {
  it("渲染分组、搜索、筛选、置顶与批量操作入口且隐藏 240.x", () => {
    const html = renderToStaticMarkup(
      createElement(UnifiedDeviceCenter, {
        groups: [
          {
            groupKey: "local",
            groupLabel: "本机",
            groupPath: "local",
            items: [
              {
                uid: "local:loc-1",
                groupKey: "local",
                kind: "local",
                displayName: "CH340 开发板",
                originalName: "USB Serial CH340",
                host: "",
                hostLabel: "本机",
                busid: "1-2",
                vidPid: "1a86:7523",
                statusLabel: "可共享",
                statusTone: "ready",
                pinned: true,
                aliasKey: "local:1a86:7523:1-2",
                canBatchConnect: false,
                canBatchDisconnect: false,
                localDevice: {
                  id: "loc-1",
                  name: "USB Serial CH340",
                  busid: "1-2",
                  vidPid: "1a86:7523",
                  allowed: true,
                  forced: false,
                  state: "available",
                  client: null
                }
              }
            ]
          }
        ],
        query: "",
        scope: "all",
        selectedBatchUids: [],
        batchResults: [],
        disabled: false,
        clientToolReady: true,
        hostToolReady: true,
        unreadCount: 2,
        onQueryChange: vi.fn(),
        onScopeChange: vi.fn(),
        onTogglePin: vi.fn(),
        onRename: vi.fn(),
        onToggleBatchSelect: vi.fn(),
        onBatchConnect: vi.fn(),
        onBatchDisconnect: vi.fn(),
        onOpenNotifications: vi.fn(),
        onShareAction: vi.fn(),
        onConnectFavorite: vi.fn(),
        onConnectRemote: vi.fn(),
        onDisconnectPort: vi.fn(),
        onCancelAutomation: vi.fn(),
        onOpenSecurity: vi.fn(),
        onOpenLookup: vi.fn(),
        onClearBatchResults: vi.fn()
      })
    );
    expect(html).toContain("统一设备中心");
    expect(html).toContain("CH340 开发板");
    expect(html).toContain("已置顶");
    expect(html).toContain("全部");
    expect(html).toContain("本机");
    expect(html).toContain("通知 (2)");
  });

  it("本机列表读取失败时仍展示其他健康来源并明确说明失败来源", () => {
    const html = renderToStaticMarkup(
      createElement(UnifiedDeviceCenter, {
        groups: [
          {
            groupKey: "host:192.168.88.21",
            groupLabel: "192.168.88.21",
            groupPath: "lan",
            items: [
              {
                uid: `fav:${KEY_OLD}`,
                groupKey: "host:192.168.88.21",
                kind: "favorite",
                displayName: "Xbox 360 Controller",
                originalName: "Xbox 360 Controller",
                host: "192.168.88.21",
                hostLabel: "192.168.88.21",
                busid: "2-1",
                vidPid: "045e:028e",
                statusLabel: "已收藏",
                statusTone: "neutral",
                pinned: false,
                aliasKey: KEY_OLD,
                canBatchConnect: true,
                canBatchDisconnect: false,
                favorite: oldFav
              }
            ]
          }
        ],
        sourceWarnings: ["无法读取本机 USB 设备列表：无法读取 Linux USB 总线。请检查 USB 总线或前往「运行状态」排查。"],
        query: "",
        scope: "all",
        selectedBatchUids: [],
        batchResults: [],
        disabled: false,
        clientToolReady: true,
        hostToolReady: false,
        unreadCount: 0,
        onQueryChange: vi.fn(),
        onScopeChange: vi.fn(),
        onTogglePin: vi.fn(),
        onRename: vi.fn(),
        onToggleBatchSelect: vi.fn(),
        onBatchConnect: vi.fn(),
        onBatchDisconnect: vi.fn(),
        onOpenNotifications: vi.fn(),
        onShareAction: vi.fn(),
        onConnectFavorite: vi.fn(),
        onConnectRemote: vi.fn(),
        onDisconnectPort: vi.fn(),
        onCancelAutomation: vi.fn(),
        onOpenSecurity: vi.fn(),
        onOpenLookup: vi.fn(),
        onClearBatchResults: vi.fn()
      })
    );
    expect(html).toContain("无法读取本机 USB 设备列表");
    expect(html).toContain("Xbox 360 Controller");
  });
});

describe("NotificationCenterPanel 消息通知中心", () => {
  it("渲染通知列表、定位设备入口与全部已读按钮", () => {
    const html = renderToStaticMarkup(
      createElement(NotificationCenterPanel, {
        open: true,
        items: [
          {
            id: "n1",
            timeMs: 1_800_000_000_000,
            kind: "disconnect",
            title: "设备意外断开",
            detail: "家中工作站 · 接口 7-2",
            targetPage: "ports",
            read: false
          }
        ],
        onClose: vi.fn(),
        onLocate: vi.fn(),
        onMarkAllRead: vi.fn(),
        onClear: vi.fn()
      })
    );
    expect(html).toContain("消息通知");
    expect(html).toContain("设备意外断开");
    expect(html).toContain("定位设备");
    expect(html).toContain("全部已读");
  });
});

describe("RelaySettingsPanel 0.8.0 连通性测试与流量面板", () => {
  it("展示测试连通性按钮、测试耗时及直连/中继/USB P95 分离指标", () => {
    const html = renderToStaticMarkup(
      createElement(RelaySettingsPanel, {
        status: {
          endpoint: "relay.example.com:43242",
          registered: true,
          inviteExpiresAtMs: null,
          computers: []
        },
        activeInvite: null,
        nowMs: 1_800_000_000_000,
        busy: false,
        disabled: false,
        errorText: "",
        noticeText: "",
        relayTestSupported: true,
        relayTesting: false,
        relayTestLatencyMs: 37,
        relayTestError: "",
        relayTraffic: {
          relayCount: 1,
          directCount: 1,
          relayUpBps: 512,
          relayDownBps: 2048,
          relayUpBytes: 10_240,
          relayDownBytes: 40_960,
          relayRttUs: 26_000,
          directRttUs: 3_000,
          usbP95Us: null
        },
        onTestRelay: vi.fn(),
        onConfigure: vi.fn(),
        onDisable: vi.fn(),
        onCreateInvite: vi.fn(),
        onCancelInvite: vi.fn(),
        onCopyInvite: vi.fn()
      })
    );
    expect(html).toContain("测试连通性");
    expect(html).toContain("37 ms");
    expect(html).toContain("直连 RTT");
    expect(html).toContain("到中继 RTT");
    expect(html).toContain("USB P95");
    expect(html).toContain("未测");
  });
});
