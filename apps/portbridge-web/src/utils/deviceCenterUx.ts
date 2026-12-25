/**
 * PortBridge 0.5.0 设备中心前端纯函数模块。
 * 负责 Windows 0.5+ 常驻能力门槛判定、实时传输指标格式化（严禁填充假数据）、
 * 已确认会话与端口精确匹配、0.4.3 快捷项去重（保留换设备风险）、常用地址汇总及故障引导。
 */
import type { PortRecord, UsbDevice } from "../services/desktopAgent";
import type { SavedDevice, TransferSession } from "../services/desktopV5";
import type { ReconnectEntry } from "../services/reconnect";
import type { TauriAgentIpcStatus } from "../services/tauriClient";
import { ControlPlaneError } from "../types/controlPlane";
import { describeControlError, type ErrorGuidance } from "./liveUx";
import { isDeviceCenterEnabledV6 } from "./platformUx";
import { describeSecurityError, parseSemver } from "./securityUx";

/** 收藏地址聚合条目（仅用于接入页快捷查找，绝不触发自动接入）。 */
export interface FavoriteHostSummary {
  host: string;
  count: number;
  label: string;
}

/** 合法 64 位小写十六进制收藏键正则。 */
export const FAVORITE_KEY_PATTERN = /^[0-9a-f]{64}$/;

/** 判断版本号是否 >= 0.5.0。 */
export function isAtLeastV05(raw?: string | null): boolean {
  const parsed = parseSemver(raw);
  if (!parsed) return false;
  const [major, minor] = parsed;
  return major > 0 || minor >= 5;
}

/** 复用跨平台能力矩阵：Windows 0.5+ 常驻与 Linux 0.6+ 安全常驻启用，macOS sdkOnly 禁用。 */
export function isDeviceCenterEnabled(
  status?: Pick<
    TauriAgentIpcStatus,
    "platform" | "appVersion" | "resident" | "secureAgent" | "sdkOnly"
  > | null,
  fallbackVersion?: string
): boolean {
  return isDeviceCenterEnabledV6(status, fallbackVersion);
}

/** 将字节数按 1024 进制格式化为人类可读体积，非法值安全归零。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

/** 将每秒字节数格式化为简洁速率字符串。 */
export function formatBps(bps: number): string {
  return `${formatBytes(bps)}/s`;
}

/** 将毫秒连接时长格式化为自然中文。 */
export function formatDuration(elapsedMs: number): string {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return "0 秒";
  const totalSec = Math.floor(elapsedMs / 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (totalSec < 60) return `${totalSec} 秒`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins} 分 ${pad(secs)} 秒`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours} 小时 ${pad(remMins)} 分`;
}

/** 将 TCP RTT 微秒转换为毫秒文本；未知或非法值返回「未测」。 */
export function formatRttMs(rttUs: number | null): string {
  if (typeof rttUs !== "number" || !Number.isFinite(rttUs) || rttUs < 0) return "未测";
  const ms = rttUs / 1000;
  /* 采用整微秒整数缩放舍入，避免 1.45 等十进制值受二进制浮点误差影响被截成 1.4。 */
  return ms < 10 ? `${(Math.round(rttUs / 100) / 10).toFixed(1)} ms` : `${Math.round(ms)} ms`;
}

/** 基于 TCP RTT 的网络质量摘要结果（不代表 USB 请求延迟，也不依据流量空闲推断断线）。 */
export interface NetworkQuality {
  label: string;
  tone: "ok" | "neutral" | "warn";
  tip: string;
}

/** 将 USB 请求 P95 延迟微秒转换为毫秒文本；null 时明确显示「未测」，严禁填假数据。 */
export function formatUsbP95(usbP95Us: number | null): string {
  return formatRttMs(usbP95Us);
}

/** 仅依据 TCP RTT 微秒值给出易读的网络延迟分级，null 或非法值返回「网络待测」。 */
export function describeNetworkQuality(rttUs: number | null): NetworkQuality {
  if (typeof rttUs !== "number" || !Number.isFinite(rttUs) || rttUs < 0) {
    return { label: "网络待测", tone: "neutral", tip: "" };
  }
  if (rttUs <= 10_000) {
    return { label: "网络延迟低", tone: "ok", tip: "" };
  }
  if (rttUs <= 50_000) {
    return { label: "网络延迟一般", tone: "neutral", tip: "" };
  }
  return {
    label: "网络延迟高",
    tone: "warn",
    tip: "当前 TCP 延迟较高，可尝试改用有线网络、靠近路由器或检查 Wi-Fi 干扰。"
  };
}

/** 映射收藏设备的中文状态标签。 */
export function formatSavedStateLabel(state: SavedDevice["state"]): string {
  switch (state) {
    case "connected":
      return "已接入";
    case "recovering":
      return "正在恢复";
    case "manual":
      return "需手动接入";
    case "saved":
      return "未接入";
  }
}

/** 映射收藏设备状态的语义色层级。 */
export function savedStateTone(state: SavedDevice["state"]): "ok" | "accent" | "warn" | "neutral" {
  switch (state) {
    case "connected":
      return "ok";
    case "recovering":
      return "accent";
    case "manual":
      return "warn";
    case "saved":
      return "neutral";
  }
}

/** 仅按 host + busid + port 完整三元组匹配已确认的传输会话，绝不猜外部端口。 */
export function findSessionForPort(
  port: PortRecord,
  sessions: TransferSession[]
): TransferSession | undefined {
  if (port.host === null) return undefined;
  return sessions.find(
    (item) => item.port === port.port && item.host === port.host && item.busid === port.busid
  );
}

/** 构造可供 getDeviceRiskHints 复用的最小 UsbDevice 探测对象。 */
export function toRiskProbeFromSaved(fav: SavedDevice): UsbDevice {
  return {
    id: fav.key,
    name: fav.name,
    busid: fav.busid,
    vidPid: fav.vidPid,
    allowed: true,
    forced: false,
    state: "remote",
    client: null
  };
}

/**
 * 对 0.4.3 内存快捷重接项做安全去重：
 * 仅当已收藏项唯一对应相同 host + busid + name + vidPid 且同接口没有其他身份条目时才隐藏重复项；
 * 若型号、名称不同或出现多条同接口记录，全部保留以提示换设备风险。
 */
export function dedupeReconnectEntries(
  entries: ReconnectEntry[],
  favorites: SavedDevice[]
): ReconnectEntry[] {
  if (favorites.length === 0) return entries;
  return entries.filter((entry) => {
    const samePortEntries = entries.filter(
      (item) => item.host === entry.host && item.device.busid === entry.device.busid
    );
    if (samePortEntries.length > 1) return true;
    const matchedFav = favorites.find(
      (fav) =>
        fav.host === entry.host &&
        fav.busid === entry.device.busid &&
        fav.name === entry.device.name &&
        fav.vidPid === entry.device.vidPid
    );
    return !matchedFav;
  });
}

/** 找出与当前快捷重接记录存在同接口不同型号/名称冲突的收藏键。 */
export function findFavoriteConflictKeys(
  favorites: SavedDevice[],
  entries: ReconnectEntry[]
): string[] {
  if (favorites.length === 0 || entries.length === 0) return [];
  const conflicts: string[] = [];
  for (const fav of favorites) {
    const samePortEntries = entries.filter(
      (item) => item.host === fav.host && item.device.busid === fav.busid
    );
    const hasMismatch =
      samePortEntries.length > 1 ||
      samePortEntries.some(
        (item) => item.device.name !== fav.name || item.device.vidPid !== fav.vidPid
      );
    if (hasMismatch) conflicts.push(fav.key);
  }
  return conflicts;
}

/** 从收藏列表提取去重后的常用局域网地址（保序），仅用于接入页快速查找。 */
export function collectFavoriteHosts(favorites: SavedDevice[]): FavoriteHostSummary[] {
  const map = new Map<string, FavoriteHostSummary>();
  for (const fav of favorites) {
    if (!fav.host) continue;
    const existing = map.get(fav.host);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(fav.host, {
        host: fav.host,
        count: 1,
        label: fav.name || fav.host
      });
    }
  }
  return Array.from(map.values());
}

/** 为 0.5.0 收藏、解析与诊断报告导出提供针对性故障引导。 */
export function describeV5Error(
  reason: unknown,
  options: { remote?: boolean; context: "center" | "favorite" | "resolve" | "report" }
): ErrorGuidance {
  const secErr = describeSecurityError(reason, { remote: Boolean(options.remote) });
  if (secErr.kind !== "OTHER") {
    return {
      title: secErr.title,
      actionHint: secErr.actionHint,
      code: secErr.code,
      detailId: secErr.detailId,
      retryable: secErr.retryable
    };
  }
  const base = describeControlError(reason);
  if (reason instanceof ControlPlaneError) {
    if (options.context === "resolve" && reason.code === "DEVICE_GONE") {
      return {
        ...base,
        title: reason.message || "原设备已拔出或身份已变更",
        actionHint: "未发起接入。请确认设备已插回原电脑，或前往「接入远程设备」重新查找核对。"
      };
    }
    if (options.context === "favorite" && reason.code === "RESOURCE_EXHAUSTED") {
      return {
        ...base,
        actionHint: "收藏数量已达上限（最多 32 个）。请先取消不再使用的收藏后再重试。"
      };
    }
    if (options.context === "report" && reason.code === "DRIVER_BUSY") {
      return {
        ...base,
        actionHint: "诊断导出或驱动探测正在忙，请等待当前操作结束后再点「导出脱敏报告」。"
      };
    }
    if (options.context === "report" && reason.code === "PERMISSION_DENIED") {
      return {
        ...base,
        actionHint: "无法写入下载目录，请检查当前 Windows 账户对下载目录的写入权限后重试。"
      };
    }
  }
  return base;
}
