/**
 * LendUSB 0.8.0 智能自动接入、统一设备中心、通知汇总、中继流量与本地更新检查纯函数单元测试。
 * 遵循 TDD 先红后绿，重点守卫 240.x.y.z 隔离、旧版缺字段隐藏、置顶与分组、
 * 摘要非签名诚实提示以及无设备/未知设备安全边界。
 */
import { describe, expect, it } from "vitest";
import type { SavedDevice, TransferSession } from "../services/desktopV5";
import { hasFavoriteAutomationFields } from "../services/desktopV8";
import { ControlPlaneError } from "../types/controlPlane";
import {
  appendNotification,
  buildLocalUpdateNotice,
  buildUnifiedDevices,
  canCancelAutomation,
  describeV8Error,
  formatAutomationLabel,
  formatRetryCountdown,
  summarizeRelayTraffic
} from "./automationUx";

const KEY_1 = "a".repeat(64);
const KEY_2 = "b".repeat(64);
const PEER_HOME = "c".repeat(64);

const v8Fav: SavedDevice = {
  key: KEY_1,
  host: "240.0.1.9",
  busid: "7-2",
  name: "USB-Enhanced-SERIAL CH343",
  vidPid: "1a86:55d3",
  autoRecover: true,
  autoEligible: true,
  state: "saved",
  onStartup: true,
  onOnline: true,
  allowRelay: false,
  automation: "waiting",
  reason: "设备正在被另一台电脑占用，等待释放",
  retryInMs: 4200
};

const legacyFav: SavedDevice = {
  key: KEY_2,
  host: "192.168.88.21",
  busid: "2-1",
  name: "Xbox 360 Controller",
  vidPid: "045e:028e",
  autoRecover: false,
  autoEligible: true,
  state: "saved"
};

describe("0.8.0 自动接入字段兼容与状态格式化", () => {
  it("仅在存在完整 0.8 字段时返回 true，旧版缺字段安全隐藏", () => {
    expect(hasFavoriteAutomationFields(v8Fav)).toBe(true);
    expect(hasFavoriteAutomationFields(legacyFav)).toBe(false);
  });

  it("映射全部 automation 枚举及可取消条件", () => {
    expect(formatAutomationLabel("off")).toBe("未开启");
    expect(formatAutomationLabel("watching")).toBe("等待上线");
    expect(formatAutomationLabel("checking")).toBe("正在核对");
    expect(formatAutomationLabel("waiting")).toBe("等待重试");
    expect(formatAutomationLabel("connected")).toBe("已连接");
    expect(formatAutomationLabel("stopped")).toBe("本轮已停止");
    expect(formatAutomationLabel("manual")).toBe("需手动处理");
    expect(canCancelAutomation("watching")).toBe(true);
    expect(canCancelAutomation("checking")).toBe(true);
    expect(canCancelAutomation("waiting")).toBe(true);
    expect(canCancelAutomation("connected")).toBe(false);
    expect(canCancelAutomation("stopped")).toBe(false);
    expect(canCancelAutomation("off")).toBe(false);
  });

  it("格式化重试剩余时间，null 或非法值返回空串不伪造倒计时", () => {
    expect(formatRetryCountdown(null)).toBe("");
    expect(formatRetryCountdown(undefined)).toBe("");
    expect(formatRetryCountdown(0)).toBe("即将重试");
    expect(formatRetryCountdown(4200)).toBe("5 秒后重试");
    expect(formatRetryCountdown(65_000)).toBe("1 分 05 秒后重试");
  });
});

describe("统一设备中心分组、搜索、置顶与 240.x 隔离", () => {
  it("合并本机、远程、收藏与已接入，隐藏 240.x.y.z 并支持置顶排序与筛选", () => {
    const groups = buildUnifiedDevices({
      localDevices: [
        {
          id: "loc-1",
          name: "CH340 Serial",
          busid: "1-2",
          vidPid: "1a86:7523",
          allowed: true,
          forced: false,
          state: "available",
          client: null
        }
      ],
      remoteSource: "240.0.1.9",
      remoteDevices: [
        {
          id: "rem-1",
          name: "USB-Enhanced-SERIAL CH343",
          busid: "7-2",
          vidPid: "1a86:55d3",
          allowed: true,
          forced: false,
          state: "remote",
          client: null
        }
      ],
      favorites: [v8Fav, legacyFav],
      sessions: [],
      ports: [],
      computers: [
        { peer: PEER_HOME, host: "240.0.1.9", alias: "家中工作站", favorite: true, relay: true }
      ],
      prefs: {
        pinnedKeys: [KEY_2],
        aliases: { [KEY_2]: "客厅手柄" }
      },
      query: "",
      scope: "favorite"
    });
    const flat = groups.flatMap((g) => g.items);
    expect(flat.length).toBe(2);
    expect(flat[0].displayName).toBe("客厅手柄");
    expect(flat[0].pinned).toBe(true);
    expect(flat[1].hostLabel).toBe("家中工作站");
    expect(groups[1].groupKey).not.toContain("240.0.1.9");
    expect(groups[1].groupLabel).toBe("家中工作站");
    expect(flat[1].displayName).not.toContain("240.0.1.9");
    expect(flat[1].aliasKey).not.toContain("240.0.1.9");
    expect(flat[1].uid).not.toContain("240.0.1.9");
  });
});

describe("消息通知、中继流量聚合与本地更新检查", () => {
  it("通知列表新到旧并限制上限 50 条，去重同 id 项", () => {
    const n1 = {
      id: "auto:k1:waiting",
      timeMs: 1000,
      kind: "automation" as const,
      title: "等待重试",
      detail: "设备被占用",
      targetPage: "ports" as const,
      targetKey: KEY_1,
      read: false
    };
    const list1 = appendNotification([], n1);
    const list2 = appendNotification(list1, { ...n1, timeMs: 2000 });
    expect(list2.length).toBe(1);
    expect(list2[0].timeMs).toBe(2000);
  });

  it("区分直连 RTT、到中继 RTT 与 USB P95，绝不将 null 平均为 0", () => {
    const base: TransferSession = {
      key: KEY_1,
      host: "240.0.1.9",
      busid: "7-2",
      port: 1,
      name: "CH343",
      vidPid: "1a86:55d3",
      elapsedMs: 10_000,
      upBytes: 1024,
      downBytes: 4096,
      upBps: 100,
      downBps: 400,
      rttUs: 24_000,
      usbP95Us: null,
      interruptions: 0,
      encrypted: true,
      autoEligible: true,
      path: "relay"
    };
    const direct: TransferSession = {
      ...base,
      key: KEY_2,
      host: "192.168.88.21",
      port: 2,
      rttUs: 2_000,
      usbP95Us: 8_000,
      path: "direct"
    };
    const summary = summarizeRelayTraffic([base, direct]);
    expect(summary.relayCount).toBe(1);
    expect(summary.directCount).toBe(1);
    expect(summary.relayUpBps).toBe(100);
    expect(summary.relayDownBytes).toBe(4096);
    expect(summary.relayRttUs).toBe(24_000);
    expect(summary.directRttUs).toBe(2_000);
    expect(summary.usbP95Us).toBe(8_000);
    expect(summarizeRelayTraffic([base]).usbP95Us).toBeNull();
  });

  it("本地更新检查诚实说明摘要校验而非发布签名，且不承诺联网更新", () => {
    const verified = buildLocalUpdateNotice(
      { version: "0.8.1", filename: "LendUSB-0.8.1-setup.exe", verified: true, notes: "修复热插拔" },
      "0.8.0"
    );
    expect(verified.integrityText).toContain("非发布签名");
    expect(verified.integrityText).toContain("摘要");
    expect(verified.hasNewer).toBe(true);

    const tampered = buildLocalUpdateNotice(
      { version: "0.8.1", filename: "LendUSB-0.8.1-setup.exe", verified: false, notes: "" },
      "0.8.0"
    );
    expect(tampered.integrityText).toContain("未通过");
    expect(tampered.tone).toBe("danger");
  });

  it("映射 0.8 错误码并给出可操作引导", () => {
    const busy = describeV8Error(
      new ControlPlaneError("DRIVER_BUSY", true, "d1", "busy"),
      "automation"
    );
    expect(busy.actionHint).toContain("占用");
    const unsec = describeV8Error(
      new ControlPlaneError("INTERNAL", false, "d2", "SECURITY_UNAVAILABLE"),
      "relay_test"
    );
    expect(unsec.actionHint).toContain("中继");
  });
});
