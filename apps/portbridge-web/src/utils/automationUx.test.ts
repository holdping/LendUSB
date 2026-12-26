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

  it("本地更新检查严格区分摘要与发布签名：仅摘要通过且签名 valid 才已验证并保留说明", () => {
    /* 1. 1.0.0 正式版高于 1.0.0-rc.1，且双通才显示「发布签名已验证」与说明 */
    const valid = buildLocalUpdateNotice(
      {
        version: "1.0.0",
        filename: "LendUSB-1.0.0-setup.exe",
        verified: true,
        signature: "valid",
        notes: "1.0 正式版发布"
      },
      "1.0.0-rc.1"
    );
    expect(valid.hasNewer).toBe(true);
    expect(valid.signature).toBe("valid");
    expect(valid.signatureVerified).toBe(true);
    expect(valid.tone).toBe("ok");
    expect(valid.integrityText).toContain("发布签名已验证");
    expect(valid.notes).toBe("1.0 正式版发布");
    expect(valid.scopeNote).toContain("不联网");
    expect(valid.scopeNote).toContain("手动决定");

    /* 2. 同版候选包（1.0.0-rc.1）不视为较新更新，但双通仍如实标明已验证 */
    const sameRc = buildLocalUpdateNotice(
      {
        version: "1.0.0-rc.1",
        filename: "LendUSB-1.0.0-rc.1-setup.exe",
        verified: true,
        signature: "valid",
        notes: "当前候选说明"
      },
      "1.0.0-rc.1"
    );
    expect(sameRc.hasNewer).toBe(false);
    expect(sameRc.signatureVerified).toBe(true);
    expect(sameRc.integrityText).toContain("发布签名已验证");
    expect(sameRc.notes).toBe("当前候选说明");

    /* 3. 旧端缺少 signature 字段时按未验证处理，不得误读为已验证，也不得输出说明 */
    const legacyNoSig = buildLocalUpdateNotice(
      { version: "0.8.1", filename: "LendUSB-0.8.1-setup.exe", verified: true, notes: "修复热插拔" },
      "0.8.0"
    );
    expect(legacyNoSig.hasNewer).toBe(true);
    expect(legacyNoSig.signature).toBe("missing");
    expect(legacyNoSig.signatureVerified).toBe(false);
    expect(legacyNoSig.tone).toBe("warn");
    expect(legacyNoSig.integrityText).toContain("未找到发布签名");
    expect(legacyNoSig.integrityText).not.toContain("已验证");
    expect(legacyNoSig.notes).toBe("");

    /* 4. 显式 missing 或未配置公钥 unconfigured 均视为未验证且隐藏说明 */
    const missing = buildLocalUpdateNotice(
      {
        version: "1.0.0",
        filename: "LendUSB-1.0.0-setup.exe",
        verified: true,
        signature: "missing",
        notes: "不应展示的说明"
      },
      "1.0.0-rc.1"
    );
    expect(missing.signatureVerified).toBe(false);
    expect(missing.tone).toBe("warn");
    expect(missing.integrityText).not.toContain("已验证");
    expect(missing.notes).toBe("");

    const unconfigured = buildLocalUpdateNotice(
      {
        version: "1.0.0",
        filename: "LendUSB-1.0.0-setup.exe",
        verified: true,
        signature: "unconfigured",
        notes: "不应展示的说明"
      },
      "1.0.0-rc.1"
    );
    expect(unconfigured.signatureVerified).toBe(false);
    expect(unconfigured.tone).toBe("warn");
    expect(unconfigured.integrityText).toContain("未配置发布公钥");
    expect(unconfigured.integrityText).not.toContain("已验证");
    expect(unconfigured.notes).toBe("");

    /* 5. 签名 invalid 或摘要失败一律红色警示「勿安装」，隐藏说明 */
    const invalidSig = buildLocalUpdateNotice(
      {
        version: "1.0.0",
        filename: "LendUSB-1.0.0-setup.exe",
        verified: true,
        signature: "invalid",
        notes: "篡改说明"
      },
      "1.0.0-rc.1"
    );
    expect(invalidSig.signatureVerified).toBe(false);
    expect(invalidSig.tone).toBe("danger");
    expect(invalidSig.integrityText).toContain("校验失败");
    expect(invalidSig.integrityText).toContain("勿安装");
    expect(invalidSig.integrityText).not.toContain("已验证");
    expect(invalidSig.notes).toBe("");

    const badDigestWithValidFlag = buildLocalUpdateNotice(
      {
        version: "1.0.0",
        filename: "LendUSB-1.0.0-setup.exe",
        verified: false,
        signature: "valid",
        notes: "摘要失败不应展示"
      },
      "1.0.0-rc.1"
    );
    expect(badDigestWithValidFlag.signatureVerified).toBe(false);
    expect(badDigestWithValidFlag.tone).toBe("danger");
    expect(badDigestWithValidFlag.integrityText).toContain("未通过");
    expect(badDigestWithValidFlag.integrityText).not.toContain("已验证");
    expect(badDigestWithValidFlag.notes).toBe("");

    const tampered = buildLocalUpdateNotice(
      { version: "0.8.1", filename: "LendUSB-0.8.1-setup.exe", verified: false, notes: "不应展示" },
      "0.8.0"
    );
    expect(tampered.integrityText).toContain("未通过");
    expect(tampered.tone).toBe("danger");
    expect(tampered.notes).toBe("");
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
