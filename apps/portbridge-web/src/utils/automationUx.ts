/**
 * LendUSB 0.8.0 智能自动接入、统一设备中心、消息通知、中继流量聚合与本地更新检查纯函数模块。
 * 所有数据展示均基于实时 Agent 快照，严禁伪造监控指标或持久化 240.x.y.z/密钥/邀请码。
 */
import type { ImportedPort, PortRecord, UsbDevice } from "../services/desktopAgent";
import type { SavedDevice, TransferSession } from "../services/desktopV5";
import type { Computer } from "../services/desktopV7";
import {
  hasFavoriteAutomationFields,
  type FavoriteAutomationState,
  type LocalUpdateInfo,
  type UpdateSignatureStatus
} from "../services/desktopV8";
import { ControlPlaneError } from "../types/controlPlane";
import { describeControlError, getDeviceStatusPresentation, type ErrorGuidance } from "./liveUx";
import { compareSemver } from "./platformUx";
import { formatPeerHostLabel, isRelayRefHost } from "./relayUx";

/** 统一设备中心筛选范围枚举。 */
export type UnifiedScope = "all" | "local" | "remote" | "favorite" | "connected";

/** 统一设备中心本地显示偏好（仅存置顶与别名，严禁存放 240.x.y.z、密钥或原生 ID）。 */
export interface DeviceCenterPrefs {
  pinnedKeys: string[];
  aliases: Record<string, string>;
}

/** 统一设备中心单条设备记录。 */
export interface UnifiedDeviceItem {
  uid: string;
  groupKey: string;
  kind: "local" | "remote" | "favorite" | "connected";
  displayName: string;
  originalName: string;
  host: string;
  hostLabel: string;
  busid: string;
  vidPid: string;
  port?: number;
  statusLabel: string;
  statusTone: "ok" | "accent" | "ready" | "warn" | "neutral";
  pathLabel?: string;
  automationLabel?: string;
  automationTone?: "ok" | "accent" | "warn" | "neutral";
  reason?: string;
  retryInMs?: number | null;
  canCancelAutomation?: boolean;
  pinned: boolean;
  aliasKey: string;
  canBatchConnect: boolean;
  canBatchDisconnect: boolean;
  localDevice?: UsbDevice;
  remoteDevice?: UsbDevice;
  favorite?: SavedDevice;
  connectedPort?: ImportedPort;
  externalPort?: boolean;
  session?: TransferSession;
}

/** 按电脑分组后的统一设备中心集合。 */
export interface UnifiedDeviceGroup {
  groupKey: string;
  groupLabel: string;
  groupPath: "local" | "lan" | "relay";
  items: UnifiedDeviceItem[];
}

/** 消息通知类型枚举。 */
export type NotificationKind =
  | "approval"
  | "online"
  | "disconnect"
  | "automation"
  | "relay"
  | "batch";

/** 内存消息通知条目（不落盘敏感信息与 240.x.y.z）。 */
export interface NotificationEntry {
  id: string;
  timeMs: number;
  kind: NotificationKind;
  title: string;
  detail: string;
  targetPage: "share" | "connect" | "ports" | "security" | "status";
  targetKey?: string;
  targetHost?: string;
  read: boolean;
}

/** 批量操作单项执行结果摘要。 */
export interface BatchOutcomeItem {
  uid: string;
  label: string;
  status: "ok" | "pending_approval" | "skipped" | "failed";
  detail: string;
}

/** 中继与直连分离的实时速率、累计流量与延迟摘要。 */
export interface RelayTrafficSummary {
  relayCount: number;
  directCount: number;
  relayUpBps: number;
  relayDownBps: number;
  relayUpBytes: number;
  relayDownBytes: number;
  relayRttUs: number | null;
  directRttUs: number | null;
  usbP95Us: number | null;
}

/** 本地下载目录更新检查展示摘要。 */
export interface LocalUpdateNotice {
  hasNewer: boolean;
  version: string;
  filename: string;
  signature: UpdateSignatureStatus;
  signatureVerified: boolean;
  integrityText: string;
  tone: "ok" | "warn" | "danger";
  scopeNote: string;
  notes: string;
}

const CENTER_PREFS_KEY = "lendusb.center-prefs.v1";
const MAX_NOTIFICATIONS = 50;
const MAX_ALIAS_LEN = 40;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;

/** 映射 0.8.0 automation 枚举为简洁中文状态。 */
export function formatAutomationLabel(state: FavoriteAutomationState): string {
  switch (state) {
    case "off":
      return "未开启";
    case "watching":
      return "等待上线";
    case "checking":
      return "正在核对";
    case "waiting":
      return "等待重试";
    case "connected":
      return "已连接";
    case "stopped":
      return "本轮已停止";
    case "manual":
      return "需手动处理";
  }
}

/** 映射 automation 状态到视觉语义色。 */
export function automationTone(
  state: FavoriteAutomationState
): "ok" | "accent" | "warn" | "neutral" {
  switch (state) {
    case "connected":
      return "ok";
    case "watching":
    case "checking":
      return "accent";
    case "waiting":
    case "manual":
      return "warn";
    case "off":
    case "stopped":
      return "neutral";
  }
}

/** 仅处于等待上线、核对或等待重试阶段时允许取消本轮自动尝试。 */
export function canCancelAutomation(state?: FavoriteAutomationState | null): boolean {
  return state === "watching" || state === "checking" || state === "waiting";
}

/** 将重试剩余毫秒数格式化为中文倒计时；缺失或非法值返回空串避免伪造倒计时。 */
export function formatRetryCountdown(retryInMs?: number | null): string {
  if (typeof retryInMs !== "number" || !Number.isFinite(retryInMs)) return "";
  if (retryInMs <= 0) return "即将重试";
  const totalSec = Math.ceil(retryInMs / 1000);
  if (totalSec < 60) return `${totalSec} 秒后重试`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins} 分 ${String(secs).padStart(2, "0")} 秒后重试`;
}

/** 按快照到达时刻与当前时钟插值剩余重试毫秒（下限 0，不伪造 null）。 */
export function resolveLiveRetryInMs(
  retryInMs: number | null | undefined,
  snapshotAtMs: number,
  nowMs: number
): number | null {
  if (typeof retryInMs !== "number" || !Number.isFinite(retryInMs)) return null;
  const elapsed = Math.max(0, nowMs - snapshotAtMs);
  return Math.max(0, retryInMs - elapsed);
}

/** 安全读取统一设备中心的置顶与别名偏好。 */
export function loadDeviceCenterPrefs(): DeviceCenterPrefs {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return { pinnedKeys: [], aliases: {} };
    }
    const raw = window.localStorage.getItem(CENTER_PREFS_KEY);
    if (!raw) return { pinnedKeys: [], aliases: {} };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { pinnedKeys: [], aliases: {} };
    const obj = parsed as { pinnedKeys?: unknown; aliases?: unknown };
    const pinnedKeys = Array.isArray(obj.pinnedKeys)
      ? obj.pinnedKeys
          .filter((item): item is string => typeof item === "string" && !item.includes("240."))
          .slice(0, 64)
      : [];
    const aliases: Record<string, string> = {};
    if (obj.aliases && typeof obj.aliases === "object") {
      for (const [k, v] of Object.entries(obj.aliases as Record<string, unknown>)) {
        if (
          typeof v === "string" &&
          !k.includes("240.") &&
          !CONTROL_PATTERN.test(v) &&
          Array.from(v.trim()).length <= MAX_ALIAS_LEN
        ) {
          const clean = v.trim();
          if (clean) aliases[k] = clean;
        }
      }
    }
    return { pinnedKeys, aliases };
  } catch {
    return { pinnedKeys: [], aliases: {} };
  }
}

/** 安全保存置顶与别名偏好（失败静默降级至内存态，绝不影响真实设备状态）。 */
export function saveDeviceCenterPrefs(prefs: DeviceCenterPrefs): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const cleanAliases: Record<string, string> = {};
    for (const [k, v] of Object.entries(prefs.aliases)) {
      if (!k.includes("240.") && !CONTROL_PATTERN.test(v)) {
        const clean = Array.from(v.trim()).slice(0, MAX_ALIAS_LEN).join("");
        if (clean) cleanAliases[k] = clean;
      }
    }
    const cleanPinned = Array.from(
      new Set(prefs.pinnedKeys.filter((item) => !item.includes("240.")))
    ).slice(0, 64);
    window.localStorage.setItem(
      CENTER_PREFS_KEY,
      JSON.stringify({ pinnedKeys: cleanPinned, aliases: cleanAliases })
    );
  } catch {
    /* 隐私模式或存储受限时忽略持久化异常 */
  }
}

/** 构建本地设备稳定别名键（仅含类型、型号与接口号，不含 240.x 或原生句柄）。 */
function localAliasKey(device: Pick<UsbDevice, "vidPid" | "busid">): string {
  return `local:${device.vidPid || "unknown"}:${device.busid || "offline"}`;
}

/** 构造统一设备中心输入参数。 */
export interface BuildUnifiedDevicesInput {
  localDevices: UsbDevice[];
  remoteSource: string;
  remoteDevices: UsbDevice[];
  favorites: SavedDevice[];
  sessions: TransferSession[];
  ports: PortRecord[];
  computers: Computer[];
  prefs: DeviceCenterPrefs;
  query: string;
  scope: UnifiedScope;
  snapshotAtMs?: number;
  nowMs?: number;
}

/**
 * 合并本机、当前已查远程、收藏及已接入设备为按电脑分组的视图模型。
 * 严格使用 formatPeerHostLabel 屏蔽 240.x.y.z，不触发任何网络扫描或自动接入。
 */
export function buildUnifiedDevices({
  localDevices,
  remoteSource,
  remoteDevices,
  favorites,
  sessions,
  ports,
  computers,
  prefs,
  query,
  scope,
  snapshotAtMs = 0,
  nowMs = 0
}: BuildUnifiedDevicesInput): UnifiedDeviceGroup[] {
  const pinnedSet = new Set(prefs.pinnedKeys);
  const groupMap = new Map<string, UnifiedDeviceGroup>();
  const matchedFavKeys = new Set<string>();
  const matchedRemoteBusids = new Set<string>();

  /** 获取或创建电脑分组容器。 */
  function ensureGroup(groupKey: string, groupLabel: string, groupPath: "local" | "lan" | "relay") {
    let group = groupMap.get(groupKey);
    if (!group) {
      group = { groupKey, groupLabel, groupPath, items: [] };
      groupMap.set(groupKey, group);
    }
    return group;
  }

  /** 按电脑 host 解析稳定分组键、安全展示名及路径类别。 */
  function resolveHostGroup(host: string, knownPath?: "direct" | "relay"): {
    groupKey: string;
    groupLabel: string;
    groupPath: "lan" | "relay";
  } {
    const matchedComp = computers.find((c) => c.host === host);
    const label = formatPeerHostLabel(host, computers) || "未知电脑";
    const isRelay = knownPath === "relay" || isRelayRefHost(host) || Boolean(matchedComp?.relay);
    const groupKey = matchedComp ? `peer:${matchedComp.peer}` : isRelay ? `relay:${label}` : `host:${host}`;
    return { groupKey, groupLabel: label, groupPath: isRelay ? "relay" : "lan" };
  }

  /* 1. 本机 USB 设备 */
  if (localDevices.length > 0) {
    const localGroup = ensureGroup("local", "本机", "local");
    for (const dev of localDevices) {
      const aliasKey = localAliasKey(dev);
      const customAlias = prefs.aliases[aliasKey]?.trim() ?? "";
      const presentation = getDeviceStatusPresentation(dev);
      localGroup.items.push({
        uid: `local:${dev.id}`,
        groupKey: "local",
        kind: "local",
        displayName: customAlias || dev.name,
        originalName: dev.name,
        host: "",
        hostLabel: "本机",
        busid: dev.busid,
        vidPid: dev.vidPid,
        statusLabel: presentation.label,
        statusTone: presentation.tone,
        pinned: pinnedSet.has(aliasKey),
        aliasKey,
        canBatchConnect: false,
        canBatchDisconnect: false,
        localDevice: dev
      });
    }
  }

  /* 2. 已接入端口与传输会话（结合收藏状态与路径指标） */
  for (const port of ports) {
    const isExternal = port.host === null;
    const session = !isExternal
      ? sessions.find(
          (item) =>
            item.port === port.port && item.host === port.host && item.busid === port.busid
        )
      : undefined;
    const matchedFav = session
      ? favorites.find((fav) => fav.key === session.key)
      : !isExternal
        ? favorites.find((fav) => fav.host === port.host && fav.busid === port.busid)
        : undefined;
    if (matchedFav) matchedFavKeys.add(matchedFav.key);

    const hostValue = port.host ?? "";
    const groupMeta = isExternal
      ? { groupKey: "external", groupLabel: "外部工具连接", groupPath: "lan" as const }
      : resolveHostGroup(hostValue, session?.path);
    const group = ensureGroup(groupMeta.groupKey, groupMeta.groupLabel, groupMeta.groupPath);

    const aliasKey = matchedFav?.key ?? session?.key ?? `port:${port.port}:${port.busid}`;
    const customAlias = prefs.aliases[aliasKey]?.trim() ?? "";
    const origName = session?.name ?? matchedFav?.name ?? `接口 ${port.busid}`;
    const pathLabel =
      session?.path === "relay" ? "中继" : session?.path === "direct" ? "直连" : undefined;

    group.items.push({
      uid: `port:${port.port}:${port.busid}`,
      groupKey: groupMeta.groupKey,
      kind: "connected",
      displayName: customAlias || origName,
      originalName: origName,
      host: hostValue,
      hostLabel: groupMeta.groupLabel,
      busid: port.busid,
      vidPid: session?.vidPid ?? matchedFav?.vidPid ?? "",
      port: port.port,
      statusLabel: isExternal ? "外部工具接入" : "已接入",
      statusTone: isExternal ? "neutral" : "ok",
      pathLabel,
      automationLabel:
        matchedFav && hasFavoriteAutomationFields(matchedFav)
          ? formatAutomationLabel(matchedFav.automation)
          : undefined,
      automationTone:
        matchedFav && hasFavoriteAutomationFields(matchedFav)
          ? automationTone(matchedFav.automation)
          : undefined,
      reason: matchedFav?.reason,
      pinned: pinnedSet.has(aliasKey),
      aliasKey,
      canBatchConnect: false,
      canBatchDisconnect: !isExternal,
      connectedPort: !isExternal ? (port as ImportedPort) : undefined,
      externalPort: isExternal,
      favorite: matchedFav,
      session
    });
  }

  /* 3. 未处于当前已接入列表中的收藏设备 */
  for (const fav of favorites) {
    if (matchedFavKeys.has(fav.key)) continue;
    const isConnectedBySession = sessions.some((s) => s.key === fav.key);
    if (remoteSource && fav.host === remoteSource && fav.busid) {
      matchedRemoteBusids.add(`${fav.busid}|${fav.vidPid}`);
    }
    const groupMeta = resolveHostGroup(fav.host);
    const group = ensureGroup(groupMeta.groupKey, groupMeta.groupLabel, groupMeta.groupPath);
    const customAlias = prefs.aliases[fav.key]?.trim() ?? "";
    const hasV8 = hasFavoriteAutomationFields(fav);
    const liveRetry =
      hasV8 && snapshotAtMs > 0
        ? resolveLiveRetryInMs(fav.retryInMs, snapshotAtMs, nowMs)
        : fav.retryInMs ?? null;

    group.items.push({
      uid: `fav:${fav.key}`,
      groupKey: groupMeta.groupKey,
      kind: isConnectedBySession ? "connected" : "favorite",
      displayName: customAlias || fav.name,
      originalName: fav.name,
      host: fav.host,
      hostLabel: groupMeta.groupLabel,
      busid: fav.busid,
      vidPid: fav.vidPid,
      statusLabel: isConnectedBySession
        ? "已接入"
        : fav.state === "recovering"
          ? "正在恢复"
          : fav.state === "manual"
            ? "需手动接入"
            : "已收藏",
      statusTone: isConnectedBySession
        ? "ok"
        : fav.state === "recovering"
          ? "accent"
          : fav.state === "manual"
            ? "warn"
            : "neutral",
      pathLabel:
        hasV8 ? (fav.allowRelay ? "允许中继" : "仅限局域网") : isRelayRefHost(fav.host) ? "中继" : undefined,
      automationLabel: hasV8 ? formatAutomationLabel(fav.automation) : undefined,
      automationTone: hasV8 ? automationTone(fav.automation) : undefined,
      reason: hasV8 ? fav.reason : undefined,
      retryInMs: liveRetry,
      canCancelAutomation: hasV8 ? canCancelAutomation(fav.automation) : false,
      pinned: pinnedSet.has(fav.key),
      aliasKey: fav.key,
      canBatchConnect: !isConnectedBySession,
      canBatchDisconnect: false,
      favorite: fav
    });
  }

  /* 4. 当前已查找远程主机上尚未被收藏匹配的其他设备 */
  if (remoteSource && remoteDevices.length > 0) {
    const groupMeta = resolveHostGroup(remoteSource);
    const group = ensureGroup(groupMeta.groupKey, groupMeta.groupLabel, groupMeta.groupPath);
    for (const dev of remoteDevices) {
      if (matchedRemoteBusids.has(`${dev.busid}|${dev.vidPid}`)) continue;
      const aliasKey = `remote:${groupMeta.groupKey}:${dev.vidPid || "unknown"}:${dev.busid || "none"}`;
      const customAlias = prefs.aliases[aliasKey]?.trim() ?? "";
      const presentation = getDeviceStatusPresentation(dev);
      const canConnect = dev.state === "remote" && dev.allowed && !dev.forced;
      group.items.push({
        uid: `remote:${remoteSource}:${dev.id}`,
        groupKey: groupMeta.groupKey,
        kind: "remote",
        displayName: customAlias || dev.name,
        originalName: dev.name,
        host: remoteSource,
        hostLabel: groupMeta.groupLabel,
        busid: dev.busid,
        vidPid: dev.vidPid,
        statusLabel: presentation.label,
        statusTone: presentation.tone,
        pathLabel: groupMeta.groupPath === "relay" ? "中继" : "局域网",
        pinned: pinnedSet.has(aliasKey),
        aliasKey,
        canBatchConnect: canConnect,
        canBatchDisconnect: false,
        remoteDevice: dev
      });
    }
  }

  /* 应用筛选范围、搜索关键词与置顶排序 */
  const normQuery = query.trim().toLowerCase();
  const result: UnifiedDeviceGroup[] = [];
  for (const group of groupMap.values()) {
    const filtered = group.items
      .filter((item) => {
        if (scope === "local" && item.kind !== "local") return false;
        if (scope === "remote" && item.kind !== "remote") return false;
        if (scope === "favorite" && !item.favorite) return false;
        if (scope === "connected" && item.kind !== "connected") return false;
        if (normQuery) {
          const hay = [
            item.displayName,
            item.originalName,
            item.vidPid,
            item.busid,
            item.hostLabel,
            item.statusLabel,
            item.automationLabel ?? "",
            item.reason ?? ""
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(normQuery)) return false;
        }
        return true;
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned));

    if (filtered.length > 0) {
      result.push({ ...group, items: filtered });
    }
  }

  /* 本机分组优先，其次含置顶项的分组 */
  return result.sort((a, b) => {
    const aPinned = a.items.some((i) => i.pinned) ? 1 : 0;
    const bPinned = b.items.some((i) => i.pinned) ? 1 : 0;
    if (aPinned !== bPinned) return bPinned - aPinned;
    if (a.groupKey === "local") return -1;
    if (b.groupKey === "local") return 1;
    return 0;
  });
}

/** 追加或去重更新一条内存消息通知（按时间新到旧，最多保留 50 条）。 */
export function appendNotification(
  list: ReadonlyArray<NotificationEntry>,
  entry: NotificationEntry
): NotificationEntry[] {
  const withoutDup = list.filter((item) => item.id !== entry.id);
  return [entry, ...withoutDup]
    .sort((a, b) => b.timeMs - a.timeMs)
    .slice(0, MAX_NOTIFICATIONS);
}

/**
 * 汇总当前活动会话中的直连与中继实时速率、累计流量与延迟指标。
 * 严格区分 directRttUs / relayRttUs / usbP95Us，绝不把 null 平均为 0。
 */
export function summarizeRelayTraffic(
  sessions: ReadonlyArray<TransferSession>
): RelayTrafficSummary {
  let relayCount = 0;
  let directCount = 0;
  let relayUpBps = 0;
  let relayDownBps = 0;
  let relayUpBytes = 0;
  let relayDownBytes = 0;
  const relayRtts: number[] = [];
  const directRtts: number[] = [];
  const usbP95s: number[] = [];

  for (const s of sessions) {
    const isRelay = s.path === "relay" || isRelayRefHost(s.host);
    if (isRelay) {
      relayCount += 1;
      relayUpBps += Math.max(0, Number.isFinite(s.upBps) ? s.upBps : 0);
      relayDownBps += Math.max(0, Number.isFinite(s.downBps) ? s.downBps : 0);
      relayUpBytes += Math.max(0, Number.isFinite(s.upBytes) ? s.upBytes : 0);
      relayDownBytes += Math.max(0, Number.isFinite(s.downBytes) ? s.downBytes : 0);
      if (typeof s.rttUs === "number" && Number.isFinite(s.rttUs) && s.rttUs >= 0) {
        relayRtts.push(s.rttUs);
      }
    } else {
      directCount += 1;
      if (typeof s.rttUs === "number" && Number.isFinite(s.rttUs) && s.rttUs >= 0) {
        directRtts.push(s.rttUs);
      }
    }
    if (typeof s.usbP95Us === "number" && Number.isFinite(s.usbP95Us) && s.usbP95Us >= 0) {
      usbP95s.push(s.usbP95Us);
    }
  }

  const maxOrNull = (arr: number[]) => (arr.length > 0 ? Math.max(...arr) : null);
  return {
    relayCount,
    directCount,
    relayUpBps,
    relayDownBps,
    relayUpBytes,
    relayDownBytes,
    relayRttUs: maxOrNull(relayRtts),
    directRttUs: maxOrNull(directRtts),
    usbP95Us: maxOrNull(usbP95s)
  };
}

/** 将未知或缺失的签名字段归一化为 UpdateSignatureStatus（缺省视同 missing，绝不当作 valid）。 */
function normalizeUpdateSignature(raw?: string): UpdateSignatureStatus {
  if (raw === "valid" || raw === "invalid" || raw === "missing" || raw === "unconfigured") {
    return raw;
  }
  return "missing";
}

/**
 * 构造下载目录本地更新检查的诚实展示摘要：
 * - verified 仅代表同名 SHA-256 摘要匹配；
 * - 只有 verified === true 且 signature === "valid" 才显示「发布签名已验证」并保留说明 notes；
 * - invalid / missing / unconfigured / 缺省 / 摘要失败均视为未验证并清空说明，避免误导安装。
 */
export function buildLocalUpdateNotice(
  info: LocalUpdateInfo,
  currentVersion: string
): LocalUpdateNotice {
  const hasNewer = compareSemver(info.version, currentVersion) > 0;
  const signature = normalizeUpdateSignature(info.signature);
  const scopeNote = "仅只读检查本机下载目录，不联网下载，不自动安装，由你手动决定是否处理。";

  if (signature === "invalid") {
    return {
      hasNewer,
      version: info.version,
      filename: info.filename,
      signature,
      signatureVerified: false,
      integrityText: info.verified
        ? "摘要匹配，但发布签名校验失败，请勿安装。"
        : "摘要校验未通过，且发布签名校验失败，请勿安装。",
      tone: "danger",
      scopeNote,
      notes: ""
    };
  }

  if (!info.verified) {
    const reasonText =
      signature === "valid"
        ? "摘要校验未通过（与发布签名状态不一致），请勿安装。"
        : signature === "unconfigured"
          ? "摘要校验未通过，且当前构建未配置发布公钥，请勿安装。"
          : "摘要校验未通过，且缺少发布签名，请勿安装。";
    return {
      hasNewer,
      version: info.version,
      filename: info.filename,
      signature,
      signatureVerified: false,
      integrityText: reasonText,
      tone: "danger",
      scopeNote,
      notes: ""
    };
  }

  if (signature === "valid") {
    return {
      hasNewer,
      version: info.version,
      filename: info.filename,
      signature,
      signatureVerified: true,
      integrityText: "摘要匹配，发布签名已验证。",
      tone: hasNewer ? "ok" : "warn",
      scopeNote,
      notes: info.notes
    };
  }

  if (signature === "unconfigured") {
    return {
      hasNewer,
      version: info.version,
      filename: info.filename,
      signature,
      signatureVerified: false,
      integrityText: "摘要匹配，但当前构建未配置发布公钥，无法确认发布者（未验证签名，请勿仅凭摘要安装）。",
      tone: "warn",
      scopeNote,
      notes: ""
    };
  }

  return {
    hasNewer,
    version: info.version,
    filename: info.filename,
    signature,
    signatureVerified: false,
    integrityText: "摘要匹配，但未找到发布签名（未验证签名，安装前请自行核对来源）。",
    tone: "warn",
    scopeNote,
    notes: ""
  };
}

/** 映射 0.8.0 新增 IPC 错误码到安全可读的恢复指引。 */
export function describeV8Error(
  reason: unknown,
  context: "automation" | "cancel" | "relay_test" | "update"
): ErrorGuidance {
  const base = describeControlError(reason);
  let codeRaw = "";
  let msgRaw = "";
  if (reason instanceof ControlPlaneError) {
    codeRaw = String(reason.code).toUpperCase();
    msgRaw = reason.message.toUpperCase();
  } else if (reason && typeof reason === "object") {
    const obj = reason as { code?: unknown; message?: unknown };
    codeRaw = typeof obj.code === "string" ? obj.code.toUpperCase() : "";
    msgRaw = typeof obj.message === "string" ? obj.message.toUpperCase() : "";
  }
  const combined = `${codeRaw} ${msgRaw}`;

  if (combined.includes("SECURITY_UNAVAILABLE")) {
    return {
      ...base,
      title: context === "relay_test" ? "中继尚未配置或受保护存储不可用" : "安全状态未就绪",
      actionHint:
        context === "relay_test"
          ? "请先保存自建中继地址和访问密钥并确认中继配置有效，再执行连通性测试。"
          : "请前往「安全管理」核对安全监听、端口隔离和中继配置状态。",
      code: "SECURITY_UNAVAILABLE"
    };
  }
  if (combined.includes("PAIR_REQUIRED")) {
    return {
      ...base,
      title: "需要先完成配对",
      actionHint: "自动化不会自动申请配对，请手动完成配对或通过新邀请重新配对后再试。",
      code: "PAIR_REQUIRED"
    };
  }
  if (combined.includes("PERMISSION_DENIED")) {
    return {
      ...base,
      title: "缺少设备访问授权",
      actionHint: "自动接入仅适用于对方已设为「始终允许」的设备，请手动核对授权后重试。",
      code: "PERMISSION_DENIED"
    };
  }
  if (combined.includes("DRIVER_BUSY")) {
    return {
      ...base,
      title: "设备或操作正被占用",
      actionHint: "请等待当前操作或占用程序释放后再试。",
      code: "DRIVER_BUSY"
    };
  }
  if (combined.includes("DEVICE_GONE")) {
    return {
      ...base,
      title: "收藏设备已失效或身份变化",
      actionHint: "请重新查找并核对设备身份后更新收藏。",
      code: "DEVICE_GONE"
    };
  }
  if (combined.includes("UNSUPPORTED")) {
    return {
      ...base,
      title: context === "update" ? "当前版本暂不支持本地更新检查" : "当前设备或端暂不支持该功能",
      actionHint:
        context === "update"
          ? "请直接从可信发布渠道查看新版本。"
          : "自动接入仅限已识别且可区分的串口和手柄；同型号多台缺少独立标识或其他设备请保留手动接入。",
      code: "UNSUPPORTED"
    };
  }
  if (combined.includes("TRANSPORT_UNAVAILABLE")) {
    return {
      ...base,
      title: context === "relay_test" ? "中继连通性测试失败" : "网络连接暂不可用",
      actionHint:
        context === "relay_test"
          ? "无法连接到自建中继或认证握手未通过，请核对中继地址、端口、访问密钥及网络状态。"
          : "请检查双方网络及自建中继运行状态后再试。",
      code: "TRANSPORT_UNAVAILABLE"
    };
  }
  return base;
}

/** 格式化消息通知时间戳（HH:mm:ss）。 */
export function formatNotificationTime(timeMs: number): string {
  const d = new Date(timeMs);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
