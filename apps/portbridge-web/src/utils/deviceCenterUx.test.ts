/**
 * PortBridge 0.5.0 设备中心纯函数单元测试。
 * 覆盖版本门槛判定、速率/字节/时长/TCP RTT 微秒转 ms/USB P95 null「未测」、
 * 端口与会话三元组匹配、0.4.3 快捷项去重与换设备风险提示、常用地址去重以及故障引导。
 */
import { describe, expect, it } from "vitest";
import type { PortRecord, UsbDevice } from "../services/desktopAgent";
import type { SavedDevice, TransferSession } from "../services/desktopV5";
import type { ReconnectEntry } from "../services/reconnect";
import { ControlPlaneError } from "../types/controlPlane";
import {
  collectFavoriteHosts,
  dedupeReconnectEntries,
  describeNetworkQuality,
  describeV5Error,
  findSessionForPort,
  formatBps,
  formatBytes,
  formatDuration,
  formatRttMs,
  formatSavedStateLabel,
  formatUsbP95,
  isDeviceCenterEnabled
} from "./deviceCenterUx";

const KEY_A = "a".repeat(64);
const KEY_B = "b".repeat(64);

const baseSession: TransferSession = {
  key: KEY_A,
  host: "192.168.88.51",
  busid: "7-2",
  port: 1,
  name: "USB-Enhanced-SERIAL CH343",
  vidPid: "1a86:55d3",
  elapsedMs: 185_000,
  upBytes: 2048,
  downBytes: 1_572_864,
  upBps: 512,
  downBps: 256_000,
  rttUs: 1450,
  usbP95Us: null,
  interruptions: 2,
  encrypted: true,
  autoEligible: true
};

const baseFavorite: SavedDevice = {
  key: KEY_A,
  host: "192.168.88.51",
  busid: "7-2",
  name: "USB-Enhanced-SERIAL CH343",
  vidPid: "1a86:55d3",
  autoRecover: false,
  autoEligible: true,
  state: "saved"
};

const baseDevice: UsbDevice = {
  id: "1".repeat(64),
  busid: "7-2",
  vidPid: "1a86:55d3",
  name: "USB-Enhanced-SERIAL CH343",
  allowed: true,
  forced: false,
  state: "remote",
  client: null
};

describe("isDeviceCenterEnabled", () => {
  it("仅在 Windows 常驻且版本 >= 0.5.0 时启用", () => {
    expect(isDeviceCenterEnabled({ platform: "WINDOWS", appVersion: "0.5.0", resident: true })).toBe(true);
    expect(isDeviceCenterEnabled({ platform: "WINDOWS", appVersion: "0.5.1", resident: true })).toBe(true);
    expect(isDeviceCenterEnabled({ platform: "WINDOWS", appVersion: "0.4.3", resident: true })).toBe(false);
    expect(isDeviceCenterEnabled({ platform: "WINDOWS", appVersion: "0.5.0", resident: false })).toBe(false);
    expect(isDeviceCenterEnabled({ platform: "LINUX", appVersion: "0.5.0", resident: true })).toBe(false);
    expect(isDeviceCenterEnabled({ platform: "MACOS", appVersion: "0.5.0", resident: true })).toBe(false);
    expect(isDeviceCenterEnabled(null)).toBe(false);
  });
});

describe("监控指标格式化", () => {
  it("正确格式化速率、字节与时长，不填假数据", () => {
    expect(formatBps(0)).toBe("0 B/s");
    expect(formatBps(1536)).toBe("1.5 KB/s");
    expect(formatBps(2 * 1024 * 1024)).toBe("2.0 MB/s");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1_572_864)).toBe("1.5 MB");
    expect(formatDuration(12_000)).toBe("12 秒");
    expect(formatDuration(185_000)).toBe("3 分 05 秒");
    expect(formatDuration(3_725_000)).toBe("1 小时 02 分");
  });

  it("TCP RTT 微秒转毫秒，USB P95 为 null 时明确返回未测", () => {
    expect(formatRttMs(1450)).toBe("1.5 ms");
    expect(formatRttMs(12_000)).toBe("12 ms");
    expect(formatRttMs(null)).toBe("未测");
    expect(formatRttMs(-1)).toBe("未测");
    expect(formatUsbP95(null)).toBe("未测");
    expect(formatUsbP95(4200)).toBe("4.2 ms");
  });

  it("按 TCP RTT 严格划分网络质量摘要阈值与 null 待测，不混用 USB 延迟或流量猜测", () => {
    expect(describeNetworkQuality(null).label).toBe("网络待测");
    expect(describeNetworkQuality(-1).label).toBe("网络待测");
    expect(describeNetworkQuality(0).label).toBe("网络延迟低");
    expect(describeNetworkQuality(10_000).label).toBe("网络延迟低");
    expect(describeNetworkQuality(10_001).label).toBe("网络延迟一般");
    expect(describeNetworkQuality(50_000).label).toBe("网络延迟一般");
    const high = describeNetworkQuality(50_001);
    expect(high.label).toBe("网络延迟高");
    expect(high.tone).toBe("warn");
    expect(high.tip).toContain("TCP");
    expect(high.tip).toMatch(/有线|Wi-Fi/);
  });

  it("状态文案映射清晰可读", () => {
    expect(formatSavedStateLabel("saved")).toBe("未接入");
    expect(formatSavedStateLabel("connected")).toBe("已接入");
    expect(formatSavedStateLabel("recovering")).toBe("正在恢复");
    expect(formatSavedStateLabel("manual")).toBe("需手动接入");
  });
});

describe("端口匹配与 0.4.3 快捷项去重", () => {
  it("仅按 host + busid + port 精确匹配 session，不猜外部端口", () => {
    const validPort: PortRecord = { host: "192.168.88.51", busid: "7-2", port: 1 };
    const externalPort: PortRecord = { host: null, busid: "7-2", port: 1 };
    const wrongPort: PortRecord = { host: "192.168.88.51", busid: "7-2", port: 9 };
    expect(findSessionForPort(validPort, [baseSession])?.key).toBe(KEY_A);
    expect(findSessionForPort(externalPort, [baseSession])).toBeUndefined();
    expect(findSessionForPort(wrongPort, [baseSession])).toBeUndefined();
  });

  it("已收藏同接口同型号单条目时去重快捷项，但保留不同型号或不同名称以提示风险", () => {
    const sameEntry: ReconnectEntry = { host: "192.168.88.51", device: baseDevice, port: null };
    const swappedVid: ReconnectEntry = {
      host: "192.168.88.51",
      device: { ...baseDevice, id: "2".repeat(64), vidPid: "0403:6001" },
      port: null
    };
    const sameModelDiffId: ReconnectEntry = {
      host: "192.168.88.51",
      device: { ...baseDevice, id: "3".repeat(64) },
      port: null
    };
    /* 完全匹配且无同接口冲突时隐藏重复快捷项 */
    expect(dedupeReconnectEntries([sameEntry], [baseFavorite])).toEqual([]);
    /* 型号变更时绝不隐藏，避免掩盖换设备风险 */
    expect(dedupeReconnectEntries([swappedVid], [baseFavorite])).toEqual([swappedVid]);
    /* 同接口出现两条不同设备身份记录时也不隐藏 */
    expect(dedupeReconnectEntries([sameEntry, sameModelDiffId], [baseFavorite])).toEqual([
      sameEntry,
      sameModelDiffId
    ]);
    /* 未收藏时保留原快捷项 */
    expect(dedupeReconnectEntries([sameEntry], [])).toEqual([sameEntry]);
  });

  it("汇总常用收藏地址时保持顺序去重并保留代表设备名", () => {
    const list = collectFavoriteHosts([
      baseFavorite,
      { ...baseFavorite, key: KEY_B, busid: "7-3", name: "CH343 右" },
      { ...baseFavorite, key: "c".repeat(64), host: "192.168.88.52", name: "SanDisk" }
    ]);
    expect(list).toEqual([
      { host: "192.168.88.51", count: 2, label: "USB-Enhanced-SERIAL CH343" },
      { host: "192.168.88.52", count: 1, label: "SanDisk" }
    ]);
  });
});

describe("describeV5Error", () => {
  it("清晰映射收藏上限、设备变更与驱动忙等故障", () => {
    const gone = describeV5Error(new ControlPlaneError("DEVICE_GONE", false, "d1", "设备已变更"), {
      remote: true,
      context: "resolve"
    });
    expect(gone.title).toContain("设备");
    expect(gone.actionHint).toContain("重新查找");

    const full = describeV5Error(new ControlPlaneError("RESOURCE_EXHAUSTED", false, "d2", "已达上限"), {
      context: "favorite"
    });
    expect(full.actionHint).toContain("32");

    const busy = describeV5Error(new ControlPlaneError("DRIVER_BUSY", true, "d3", "驱动忙"), {
      context: "report"
    });
    expect(busy.code).toBe("DRIVER_BUSY");
    expect(busy.detailId).toBe("d3");
  });
});
