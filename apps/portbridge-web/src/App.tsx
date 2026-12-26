/**
 * LendUSB 正式桌面入口。
 * 本机 Agent 是设备和虚拟端口的唯一数据源，浏览器环境下不模拟任何硬件能力。
 * 全局维护单请求同步锁，所有写操作须经结构化风险确认弹窗，失败后清空旧快照并给出可执行恢复指引。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  BrandIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  LiveNavIcon,
  RefreshIcon,
  ThemeIcon
} from "./components/Icons";
import { QuickStartView } from "./components/QuickStartView";
import { AppVersion, RecoveryPanel } from "./components/ReleaseInfo";
import { About } from "./components/About";
import {
  PairAssistantPanel,
  SecurityAttentionBanner,
  SecurityView,
  type SecuritySection
} from "./components/SecurityView";
import {
  FavoriteHostsBar,
  FavoritesSection,
  PortTelemetryStrip
} from "./components/DeviceCenterView";
import { LinuxRoleSetupPanel } from "./components/LinuxRoleSetupPanel";
import { ServicePanel } from "./components/ServicePanel";
import {
  MyComputersSection,
  RelayJoinPanel,
  RelaySettingsPanel
} from "./components/RelayViews";
import { UnifiedDeviceCenter } from "./components/UnifiedDeviceCenter";
import { NotificationCenterPanel } from "./components/NotificationCenterPanel";
import { APP_VERSION, desktopV3, type RecoveryItem } from "./services/desktopV3";
import type { LanHost } from "./services/desktopV2";
import type { DeviceAccess } from "./services/desktopV4";
import { desktopV5, type SavedDevice, type TrayDeviceAction } from "./services/desktopV5";
import { desktopV6 } from "./services/desktopV6";
import type { Computer } from "./services/desktopV7";
import { hasFavoriteAutomationFields, type FavoriteAutomationPrefs } from "./services/desktopV8";
import { useRecovery } from "./services/useRecovery";
import { useSecurity } from "./services/useSecurity";
import { useApprovalWait } from "./services/useApprovalWait";
import { useDeviceCenter } from "./services/useDeviceCenter";
import { useRelay } from "./services/useRelay";
import { useServiceStatus } from "./services/useServiceStatus";
import type { ServiceControlAction, ServiceRuleItem } from "./services/desktopV9";
import {
  reconnectCandidates,
  recordConnected,
  recordDisconnected,
  type ReconnectEntry
} from "./services/reconnect";
import { RecentDevicesList } from "./components/RecentDevicesList";
import { SyncStatusBar } from "./components/SyncStatusBar";
import { Diagnostics, Discovery } from "./services/DesktopProbes";
import { matchesDevice, readMemory, rememberDevice, renameDevice, writeMemory, type DeviceMemory } from "./services/deviceMemory";
import { keepSelection } from "./services/liveSync";
import { useLiveSnapshots } from "./services/useLiveSnapshots";
import { desktopAgent, isClaimTicket, type ImportedPort, type PortRecord, type UsbDevice } from "./services/desktopAgent";
import { getTauriAgentStatus, isTauriEnvironment, type TauriAgentIpcStatus } from "./services/tauriClient";
import {
  describeControlError,
  formatSyncTime,
  getDeviceRiskHints,
  loadRecentHosts,
  loadThemePreference,
  removeRecentHost,
  saveRecentHost,
  saveThemePreference,
  validatePrivateIpv4,
  type DeviceRiskHint,
  type ErrorGuidance
} from "./utils/liveUx";
import {
  describeSecurityError,
  getActivePairingHosts,
  getActivePendingItems,
  getPendingActionCount,
  isSecurityEnabled,
  type SecurityErrorInfo
} from "./utils/securityUx";
import {
  describeConfigureRoleError,
  getVisiblePagesForPlatform,
  isLegacyPeerForPlatform,
  isRoleSetupAvailable,
  isSdkOnlyMode
} from "./utils/platformUx";
import {
  FAVORITE_KEY_PATTERN,
  collectFavoriteHosts,
  dedupeReconnectEntries,
  describeV5Error,
  findFavoriteConflictKeys,
  findSessionForPort,
  isDeviceCenterEnabled
} from "./utils/deviceCenterUx";
import {
  formatComputerDisplayName,
  formatPeerHostLabel,
  isRelayRefHost,
  maskRelayRefs
} from "./utils/relayUx";
import {
  appendNotification,
  buildUnifiedDevices,
  formatAutomationLabel,
  loadDeviceCenterPrefs,
  saveDeviceCenterPrefs,
  summarizeRelayTraffic,
  type BatchOutcomeItem,
  type NotificationEntry,
  type UnifiedDeviceItem,
  type UnifiedScope
} from "./utils/automationUx";
import {
  describeServiceError,
  getServiceExitPolicy,
  getServiceExitSummary,
  isServiceUnavailableError
} from "./utils/serviceUx";

/** 正式桌面端核心导航页面定义，安全管理仅在 Windows 0.4 及以上版本可见。 */
const pages = {
  share: "共享本机设备",
  connect: "接入远程设备",
  ports: "已接入设备",
  security: "安全管理",
  status: "运行状态"
} as const;
/** 窄屏底栏简短标签，避免 390px 下 5 项导航孤字折行。 */
const shortPages = {
  share: "共享",
  connect: "接入",
  ports: "已接入",
  security: "安全",
  status: "状态"
} as const;
type Page = keyof typeof pages;

/** 结构化操作确认元数据，确保用户在确认前能清晰核对设备与风险等级。 */
interface ConfirmationMetaItem {
  label: string;
  value: string;
  mono?: boolean;
}

interface Confirmation {
  label: string;
  tone: "primary" | "danger";
  meta: ConfirmationMetaItem[];
  warning: string;
  riskHints: DeviceRiskHint[];
  /** 旧版主机 CLAIM 返回 APPROVAL_REQUIRED 时保留当前设备列表与选择。 */
  preserveListOnApproval?: boolean;
  /** 从快捷项确认接入时保留目标，失败提示只跟随本次选择。 */
  reconnect?: ReconnectEntry;
  /** 从收藏项接入失败时保留当前已接入列表与收藏列表。 */
  preservePortsOnFailure?: boolean;
  /** 显式指定目标主机（防止从 ports 页确认接入时误将远端拒绝当作本地权限错误）。 */
  hostHint?: string;
  execute: () => Promise<string>;
}

/** 仅重接或收藏错误关联原条目，确需重新识别设备时才显示来源电脑的查找入口。 */
type DesktopError = ErrorGuidance & {
  reconnect?: ReconnectEntry;
  lookupHost?: string;
  favoriteKey?: string;
};

/** 先判断审批语义。本机超时也使用 DEVICE_GONE，但原设备可能仍然在线。 */
function reconnectGuidance(error: SecurityErrorInfo, reconnect: ReconnectEntry): DesktopError {
  if (error.kind === "APPROVAL_REQUIRED") {
    return { ...error, reconnect, actionHint: "请等共享电脑同意后，再点原设备旁的「重新接入」。无需重新查找。" };
  }
  if (error.kind === "PAIR_REQUIRED") {
    return { ...error, reconnect, lookupHost: reconnect.host };
  }
  if (error.kind === "OTHER" && error.code === "DEVICE_GONE") {
    return {
      ...error,
      reconnect,
      lookupHost: reconnect.host,
      title: "无法确认原设备，已停止重新接入",
      actionHint: "请确认对方仍在共享，再到「接入远程设备」重新查找并核对设备。"
    };
  }
  return { ...error, reconnect };
}

/** 按当前平台解释缺失的接入工具，不把工具存在当成驱动已加载，不引导 root 启动。 */
function clientHint(status: TauriAgentIpcStatus): string {
  if (status.platform === "WINDOWS") {
    return "请在这台电脑安装 usbip-win2 和虚拟 USB 驱动，重启后刷新。仅安装 usbipd-win 可以共享，无法接入。";
  }
  if (status.platform === "LINUX") {
    return status.roleSetup
      ? "请前往「运行状态」通过系统授权配置「接入远程设备」角色（普通用户直接运行桌面即可），完成后刷新。"
      : "请通过系统安装包配置 usbip 工具与 vhci-hcd 模块，然后刷新。";
  }
  return "macOS 当前为 SDK 验证模式，不支持透明挂载。";
}

/** 按当前平台解释缺失的共享工具，不引导提权启动桌面。 */
function hostHint(status: TauriAgentIpcStatus): string {
  if (status.platform === "WINDOWS") {
    return "请安装 usbipd-win 并确认其系统服务正在运行，需要时以管理员身份打开 LendUSB。";
  }
  if (status.platform === "LINUX") {
    return status.roleSetup
      ? "请前往「运行状态」通过系统授权配置「共享本机设备」角色（普通用户直接运行桌面即可），完成后刷新。"
      : "请通过系统安装包配置 usbip 工具、usbip-host 模块与服务，然后刷新。";
  }
  return "macOS 当前为 SDK 验证模式，不支持本机 USB 共享。";
}

/**
 * 原生模态确认对话框：自动管理焦点、Esc 取消与点击遮罩取消。
 * 初始焦点落在「取消」按钮上，防止回车误触高危写操作。
 */
function ConfirmAction({ action, finish }: { action: Confirmation; finish: (yes: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);

  return (
    <dialog
      className="modal-dialog live-dialog"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        finish(false);
      }}
      onClick={(event) => {
        if (event.target === dialog.current) {
          finish(false);
        }
      }}
      aria-labelledby="confirm-title"
    >
      <div className="modal-head">
        <h3 id="confirm-title">确认{action.label}</h3>
        <button
          type="button"
          className="btn-icon"
          aria-label="取消并关闭对话框"
          onClick={() => finish(false)}
        >
          <CloseIcon />
        </button>
      </div>
      <div className="modal-body">
        <div className="confirm-meta-grid">
          {action.meta.map((item) => (
            <div className="confirm-meta-item" key={item.label}>
              <span className="kv-k">{item.label}</span>
              <strong className={item.mono ? "mono" : undefined}>{item.value}</strong>
            </div>
          ))}
        </div>

        {action.riskHints.length > 0 && (
          <div className="confirm-risk-list">
            {action.riskHints.map((hint) => (
              <div
                key={hint.title}
                className={`notice-box ${hint.severity === "warn" ? "notice-warn" : "notice-info"}`}
              >
                <strong className="notice-title">{hint.title}</strong>
                <span>{hint.detail}</span>
              </div>
            ))}
          </div>
        )}

        <p className="confirm-warning">{action.warning}</p>
      </div>
      <div className="modal-foot">
        <button type="button" autoFocus className="btn btn-secondary" onClick={() => finish(false)}>
          取消
        </button>
        <button
          type="button"
          className={`btn ${action.tone === "danger" ? "btn-danger" : "btn-primary"}`}
          onClick={() => finish(true)}
        >
          {action.label}
        </button>
      </div>
    </dialog>
  );
}

/** 0.2.0 可选扩展插槽契约，用于零侵入挂载独立展示组件而不破坏无参调用。 */
export interface AppExtensionSlots {
  syncStatusSlot?: ReactNode;
  discoverySlot?: ReactNode;
  recentSlot?: ReactNode;
  diagnosticsSlot?: ReactNode;
  getDeviceDisplayAlias?: (device: UsbDevice) => string;
}

/** 仅在桌面版启用本地 Agent。当前视图与导航徽标均以系统回读结果为准。 */
export function App({
  syncStatusSlot,
  discoverySlot,
  recentSlot,
  diagnosticsSlot,
  getDeviceDisplayAlias
}: AppExtensionSlots = {}) {
  const [page, setPage] = useState<Page>("share");
  const [theme, setTheme] = useState<"light" | "dark">(() => loadThemePreference());
  const [status, setStatus] = useState<TauriAgentIpcStatus | null>(null);
  const [devices, setDevices] = useState<UsbDevice[] | null>(null);
  const [ports, setPorts] = useState<PortRecord[] | null>(null);
  const [sharedCount, setSharedCount] = useState<number>(0);
  const [portCount, setPortCount] = useState<number>(0);
  const [address, setAddress] = useState("");
  /* 已提交的查找地址可用于手动刷新。只有成功取得当前列表才允许作为设备来源。 */
  const [queryHost, setQueryHost] = useState("");
  const [peerVersion, setPeerVersion] = useState<string | null>(null);
  const [peerPlatform, setPeerPlatform] = useState<LanHost["platform"] | undefined>(undefined);
  /* 0.7.0 仅在内存承载从「我的电脑」选中的 240.x.y.z 内部引用，绝不写入地址输入框或 localStorage。 */
  const [selectedComputerRef, setSelectedComputerRef] = useState<{
    peer: string;
    host: string;
    displayLabel: string;
  } | null>(null);
  const isRelaySource = Boolean(
    page === "connect" &&
      selectedComputerRef &&
      queryHost === selectedComputerRef.host &&
      isRelayRefHost(selectedComputerRef.host)
  );
  const source =
    page === "connect" && devices !== null && (isRelaySource || address.trim() === queryHost)
      ? queryHost
      : "";
  const [recentHosts, setRecentHosts] = useState<string[]>(() => loadRecentHosts());
  const [memory, setMemory] = useState(() => readMemory());
  /* 仅保存当前窗口内成功接入后手动断开的快捷重接条目，严禁持久化或从历史推断身份。 */
  const [reconnectEntries, setReconnectEntries] = useState<ReconnectEntry[]>([]);
  const [expandedSessionKeys, setExpandedSessionKeys] = useState<string[]>([]);
  const [waitingFavKey, setWaitingFavKey] = useState("");
  /* 0.8.0 统一设备中心视图切换、本地显示偏好、批量队列与消息通知状态。 */
  const [portsViewMode, setPortsViewMode] = useState<"ports" | "center">("ports");
  const [centerLocalDevices, setCenterLocalDevices] = useState<UsbDevice[]>([]);
  const [centerSourceErrors, setCenterSourceErrors] = useState<{
    local?: string;
    remote?: string;
    ports?: string;
  }>({});
  /* 仅保留用户已在「接入远程设备」中明确查找过的来源主机及其只读设备列表，后台绝不扫描未知电脑。 */
  const [lastRemoteSnapshot, setLastRemoteSnapshot] = useState<{
    host: string;
    devices: UsbDevice[];
  } | null>(null);
  const [centerPrefs, setCenterPrefs] = useState(() => loadDeviceCenterPrefs());
  const [centerQuery, setCenterQuery] = useState("");
  const [centerScope, setCenterScope] = useState<UnifiedScope>("all");
  const [selectedBatchUids, setSelectedBatchUids] = useState<string[]>([]);
  const [batchResults, setBatchResults] = useState<BatchOutcomeItem[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationEntry[]>([]);
  const [roleBusy, setRoleBusy] = useState(false);
  const [roleError, setRoleError] = useState("");
  const [roleNotice, setRoleNotice] = useState("");
  const [diagRefreshToken, setDiagRefreshToken] = useState(0);
  const [sync, setSync] = useState({message: "", stale: false});
  const [selected, setSelected] = useState("");
  const [pending, setPending] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState("");
  const [errorGuidance, setErrorGuidance] = useState<DesktopError | null>(null);
  const [securityError, setSecurityError] = useState<SecurityErrorInfo | null>(null);
  const [securityActionHost, setSecurityActionHost] = useState("");
  const [pairRequestedHost, setPairRequestedHost] = useState("");
  const [securitySection, setSecuritySection] = useState<SecuritySection>("peers");
  const [notice, setNotice] = useState("");
  const [lastSyncedAt, setLastSyncedAt] = useState("");
  const [copiedValue, setCopiedValue] = useState("");

  const locked = useRef(false);
  const copyTimer = useRef<number | null>(null);
  const focusInputRef = useRef<HTMLInputElement | null>(null);
  const lastReadErrorCtxRef = useRef<{ readOnly?: boolean; source?: "local" | "ports" | "remote" } | null>(null);
  const batchQueueRef = useRef<Array<{ kind: "connect" | "disconnect"; item: UnifiedDeviceItem; index: number; total: number }>>([]);
  const batchActiveRef = useRef(false);
  const prevAutoStateRef = useRef<Record<string, string>>({});
  const centerPollInFlightRef = useRef(false);
  const pushNotification = useCallback((entry: Omit<NotificationEntry, "read">) => {
    setNotifications((prev) => appendNotification(prev, { ...entry, read: false }));
  }, []);
  const desktop = isTauriEnvironment();
  const appVersion = status?.appVersion ?? APP_VERSION;
  const securityEnabled = isSecurityEnabled(status, APP_VERSION);
  const deviceCenterEnabled = isDeviceCenterEnabled(status, APP_VERSION);
  const sdkOnlyMode = isSdkOnlyMode(status);
  const roleSetupEnabled = isRoleSetupAvailable(status);
  const visiblePages = getVisiblePagesForPlatform(status, APP_VERSION) as Page[];
  const approvalWait = useApprovalWait();
  const waitingApproval = Boolean(approvalWait.waitState);
  const memoryRef = useRef(memory);
  memoryRef.current = memory;
  const recovery = useRecovery(
    Boolean(status?.connected && status.resident && !sdkOnlyMode),
    Boolean(busy || pending || waitingApproval)
  );
  const security = useSecurity(securityEnabled, Boolean(status?.connected));
  const relay = useRelay(securityEnabled, Boolean(status?.connected));
  const service = useServiceStatus(desktop);
  const serviceExitPolicy = getServiceExitPolicy(service.snapshot);
  const formatHostLabel = useCallback(
    (host: string) => formatPeerHostLabel(host, relay.computers),
    [relay.computers]
  );
  const sourceLabel = source ? formatHostLabel(source) : "";
  const deviceCenter = useDeviceCenter({
    enabled: deviceCenterEnabled,
    connected: Boolean(status?.connected),
    paused: Boolean(busy || pending || waitingApproval),
    fastPoll: page === "ports"
  });
  const deviceCenterEnabledRef = useRef(deviceCenterEnabled);
  deviceCenterEnabledRef.current = deviceCenterEnabled;
  const statusRef = useRef(status);
  statusRef.current = status;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const waitingApprovalRef = useRef(waitingApproval);
  waitingApprovalRef.current = waitingApproval;
  const activePairingCount = getActivePairingHosts(security.status, security.openCodes, security.nowMs).length;
  const activePendingCount = getActivePendingItems(security.status, security.nowMs).length;
  const pendingSecurityCount = getPendingActionCount(security.status, security.nowMs, security.openCodes);
  const shareGuardedBlocked = Boolean(securityEnabled && security.status && !security.status.guarded);

  /** 安全管理被停用或进入 macOS SDK 模式时自动离开不可见页面，防止停留空页。 */
  useEffect(() => {
    if (!status) return;
    if (!visiblePages.includes(page)) {
      setPage(visiblePages[0] ?? "connect");
    }
  }, [status, visiblePages, page]);

  /** 最近设备的修改只写本机存储。即使保存失败，也不重复执行设备操作。 */
  function saveMemory(next: DeviceMemory[]) {
    setMemory(next);
    if (!writeMemory(next)) {
      setSync({message: "本机历史记录保存失败，本次更改仅在当前窗口有效。", stale: false});
    }
  }

  useEffect(() => {
    if (sync.stale || !sync.message) return;
    const timer = window.setTimeout(() => setSync({message: "", stale: false}), 5000);
    return () => window.clearTimeout(timer);
  }, [sync]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    saveThemePreference(theme);
  }, [theme]);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current);
      }
    };
  }, []);

  /** 复制局域网地址、邀请码或诊断编号到剪贴板，支持自定义 token 避免把敏感值留在 state。 */
  const handleCopyText = useCallback((value: string, tokenKey?: string) => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard.writeText(value).then(() => {
      setCopiedValue(tokenKey ?? value);
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current);
      }
      copyTimer.current = window.setTimeout(() => setCopiedValue(""), 2000);
    }).catch(() => {
      /* 剪贴板不可用时静默忽略，地址本身仍支持手动选中 */
    });
  }, []);

  /** 同步更新本机正在共享/使用中的设备数量徽标。 */
  const updateLocalDevices = useCallback((list: UsbDevice[]) => {
    setDevices(list);
    setSharedCount(list.filter((d) => d.state === "shared" || d.state === "attached").length);
    setLastSyncedAt(formatSyncTime(new Date()));
  }, []);

  /** 同步更新已接入虚拟端口数量徽标。 */
  const updatePorts = useCallback((list: PortRecord[]) => {
    setPorts(list);
    setPortCount(list.length);
    setLastSyncedAt(formatSyncTime(new Date()));
  }, []);

  /* 0.8.0 刷新覆盖当前页热插拔（目标 2s）：安全页同步本地清单但不干扰用户选择与轮询焦点。 */
  const canPoll = Boolean(desktop && status && !busy && !pending && !waitingApproval && !errorGuidance &&
    (page === "security"
      ? (status.hostTool || status.platform === "LINUX")
      : (page !== "share" || status.hostTool || status.platform === "LINUX") &&
        (page !== "ports" || status.clientTool) &&
        (page !== "connect" || isRelaySource || queryHost === address.trim())));
  useLiveSnapshots(page, queryHost, canPoll, snapshot => {
    if (locked.current) return;
    let message = sync.stale ? "已恢复读取，列表已更新。" : "";
    if (snapshot.kind === "status") {
      setStatus(snapshot.info);
    } else if (snapshot.kind === "security") {
      setDevices(snapshot.list);
      setSharedCount(snapshot.list.filter((d) => d.state === "shared" || d.state === "attached").length);
    } else if (snapshot.kind === "ports") {
      if (ports && ports.some(old => !snapshot.list.some(p =>
        p.port === old.port && p.host === old.host && p.busid === old.busid))) {
        message = "有设备已断开或端口归属已改变，请核对当前连接。";
      }
      updatePorts(snapshot.list);
      setCenterSourceErrors((prev) => (prev.ports ? { ...prev, ports: undefined } : prev));
    } else {
      const id = keepSelection(selected, devices, snapshot.list);
      if (id !== selected) {
        setSelected("");
        message = "所选设备已移除或状态发生变化，请重新选择。";
      }
      if (snapshot.kind === "share") {
        updateLocalDevices(snapshot.list);
        setCenterLocalDevices(snapshot.list);
      } else {
        setDevices(snapshot.list);
        if (queryHost) {
          setLastRemoteSnapshot({ host: queryHost, devices: snapshot.list });
        }
      }
    }
    setLastSyncedAt(formatSyncTime(new Date()));
    if (message) {
      setNotice("");
      setSync({message, stale: false});
    }
  }, reason => {
    if (locked.current) return;
    if (page === "security") return;
    const readSource = page === "share" ? "local" : page === "ports" ? "ports" : "remote";
    const readGuidance = describeControlError(reason, { readOnly: true, source: readSource });
    if (page === "ports" && portsViewMode === "center") {
      setCenterSourceErrors((prev) => ({
        ...prev,
        ports: `无法读取已接入端口：${readGuidance.title}。${readGuidance.actionHint}`
      }));
      return;
    }
    setSelected("");
    setDevices(null);
    setPorts(null);
    if (page === "ports") setPortCount(0);
    if (page === "share") setSharedCount(0);
    if (page === "status") setStatus(info => info && {...info, connected: false});
    setNotice("");
    setLastSyncedAt("");
    setSync({message: readGuidance.title + " 正在重试读取。", stale: true});
  });

  /** 在 React 重渲染之前同步上锁，避免同一事件循环重复发送请求。 */
  const perform = useCallback(async (
    label: string,
    task: () => Promise<string>,
    hostHint = "",
    options?: Pick<Confirmation, "preserveListOnApproval" | "reconnect" | "preservePortsOnFailure">
  ) => {
    if (locked.current || !desktop) return;
    locked.current = true;
    setSync({message: "", stale: false});
    setBusy(label);
    setErrorGuidance(null);
    setSecurityError(null);
    setNotice("");
    try {
      setNotice(await task());
      setSecurityActionHost("");
    } catch (reason) {
      const readCtx = lastReadErrorCtxRef.current;
      lastReadErrorCtxRef.current = null;
      const secErr = describeSecurityError(reason, {
        remote: Boolean(hostHint),
        readOnly: readCtx?.readOnly,
        source: readCtx?.source
      });
      const keepList = Boolean(
        options?.preserveListOnApproval &&
          (secErr.kind === "APPROVAL_REQUIRED" ||
            secErr.kind === "ACCESS_DENIED" ||
            secErr.kind === "APPROVAL_EXPIRED")
      );
      const isAgentGone = reason instanceof Error && reason.message === "Agent unavailable";
      const reconnect = isAgentGone ? undefined : options?.reconnect;
      const keepPorts = Boolean(options?.preservePortsOnFailure && !isAgentGone);
      if (!keepList && !reconnect && !keepPorts) {
        setDevices(null);
        setPorts(null);
        setLastSyncedAt("");
        setSharedCount(0);
        setPortCount(0);
        setSelected("");
      }
      setErrorGuidance(reconnect ? reconnectGuidance(secErr, reconnect) : secErr);
      if (secErr.kind !== "OTHER") {
        setSecurityError(secErr);
        setSecurityActionHost(hostHint);
      } else {
        setSecurityError(null);
        setSecurityActionHost("");
        if (isAgentGone) {
          setStatus(null);
        } else if (
          !readCtx?.readOnly &&
          reason &&
          typeof reason === "object" &&
          "code" in reason &&
          (reason as { code?: unknown }).code === "TRANSPORT_UNAVAILABLE" &&
          hostHint === ""
        ) {
          /* 仅在 Agent 状态探测或非只读链路故障时标记未连接，避免 USB 总线枚举失败误报断连。 */
          setStatus((prev) => (prev ? { ...prev, connected: false } : null));
        }
      }
    } finally {
      lastReadErrorCtxRef.current = null;
      locked.current = false;
      setBusy("");
    }
  }, [desktop]);

  /** 地址改变必须清空旧列表。只有手动查找或刷新已查找的主机才发起远程请求。 */
  const load = useCallback((next: Page, host = "", hostPlatform?: LanHost["platform"]) => {
    if (locked.current || waitingApproval) return;
    setPage(next);
    setSelected("");
    setDevices(null);
    setPorts(null);
    setQueryHost(next === "connect" ? host : "");
    setPeerVersion(null);
    if (next !== "connect" || !isRelayRefHost(host)) {
      setSelectedComputerRef(null);
    }
    if (next === "connect") {
      setPeerPlatform(hostPlatform);
    } else {
      setPeerPlatform(undefined);
      setSecurityError(null);
      setSecurityActionHost("");
    }
    if (next !== "status") {
      setRoleNotice("");
      setRoleError("");
    }
    void perform("正在读取设备与系统状态…", async () => {
      let info: TauriAgentIpcStatus | null;
      try {
        info = await getTauriAgentStatus();
      } catch (err) {
        /* 仅在握手失败时清空会话状态，正常切页不闪烁清空安全轮询与临时配对码。 */
        setStatus(null);
        if (isServiceUnavailableError(err)) {
          /* 冷启动服务不可达时仍走本机 SERVICE_STATUS，并直达「运行状态」提供刷新与启动入口。 */
          void service.refresh();
          if (next === "status" || next === "share") {
            setPage("status");
          }
        }
        throw err;
      }
      if (!info?.connected || info.protocolVersion !== 1) {
        setStatus(null);
        throw new Error("Agent unavailable");
      }
      document.documentElement.classList.toggle("is-tauri-macos", info.platform === "MACOS");
      setStatus(info);
      const effectiveNext: Page =
        isSdkOnlyMode(info) && (next === "share" || next === "ports") ? "connect" : next;
      if (effectiveNext !== next) {
        setPage(effectiveNext);
      }
      if (effectiveNext === "share" && (info.hostTool || info.platform === "LINUX")) {
        try {
          const localList = await desktopAgent.local();
          updateLocalDevices(localList);
          setCenterLocalDevices(localList);
          setCenterSourceErrors((prev) => (prev.local ? { ...prev, local: undefined } : prev));
        } catch (err) {
          lastReadErrorCtxRef.current = { readOnly: true, source: "local" };
          throw err;
        }
      } else if (effectiveNext === "ports" && info.clientTool) {
        try {
          updatePorts(await desktopAgent.ports());
          setCenterSourceErrors((prev) => (prev.ports ? { ...prev, ports: undefined } : prev));
        } catch (err) {
          lastReadErrorCtxRef.current = { readOnly: true, source: "ports" };
          throw err;
        }
        if (info.hostTool || info.platform === "LINUX") {
          void desktopAgent.local().then((list) => {
            setCenterLocalDevices(list);
            setCenterSourceErrors((prev) => (prev.local ? { ...prev, local: undefined } : prev));
          }).catch((err) => {
            const guidance = describeControlError(err, { readOnly: true, source: "local" });
            setCenterLocalDevices([]);
            setCenterSourceErrors((prev) => ({
              ...prev,
              local: `无法读取本机 USB 设备列表：${guidance.title} ${guidance.actionHint}`
            }));
          });
        }
        if (isDeviceCenterEnabled(info, APP_VERSION)) {
          await deviceCenter.refresh();
        }
      } else if (effectiveNext === "security") {
        if (info.hostTool || info.platform === "LINUX") {
          updateLocalDevices(await desktopAgent.local().catch(() => []));
        }
        await security.refresh();
        void relay.refresh();
      } else if (effectiveNext === "connect" && host) {
        if (isRelayRefHost(host)) {
          /* 240.x.y.z 内部引用严禁传给 PEER_VERSION 或持久化到 recentHosts。 */
          try {
            const remoteList = await desktopAgent.remote(host);
            setPeerVersion(null);
            setDevices(remoteList);
            setLastRemoteSnapshot({ host, devices: remoteList });
            setLastSyncedAt(formatSyncTime(new Date()));
          } catch (err) {
            lastReadErrorCtxRef.current = { readOnly: true, source: "remote" };
            throw err;
          }
        } else {
          /* 版本探测独立失败时继续显示 USB/IP 列表或安全配对提示。 */
          const [remoteRes, versionRes] = await Promise.allSettled([
            desktopAgent.remote(host),
            desktopV3.peerVersion(host)
          ]);
          const version = versionRes.status === "fulfilled" ? versionRes.value : null;
          setPeerVersion(version);
          if (remoteRes.status === "rejected") {
            lastReadErrorCtxRef.current = { readOnly: true, source: "remote" };
            throw remoteRes.reason;
          }
          setDevices(remoteRes.value);
          setLastRemoteSnapshot({ host, devices: remoteRes.value });
          setRecentHosts(saveRecentHost(host));
          setLastSyncedAt(formatSyncTime(new Date()));
        }
      } else {
        setLastSyncedAt(formatSyncTime(new Date()));
        if (effectiveNext === "status") {
          void service.refresh();
        }
      }
      return "";
    }, next === "connect" ? host : "");
  }, [perform, updateLocalDevices, updatePorts, security.refresh, relay.refresh, service.refresh, deviceCenter.refresh, waitingApproval]);

  const initialized = useRef(false);
  useEffect(() => {
    /* 延迟到挂载完成且仅首次执行，防止依赖变动将用户强制跳回共享页。 */
    if (!desktop || initialized.current) return;
    const timer = window.setTimeout(() => {
      if (initialized.current) return;
      initialized.current = true;
      load("share");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [desktop, load]);

  /** 全局桌面快捷键：弹窗打开、等待授权或焦点在输入框内时自动屏蔽，避免干扰输入或中断等待。 */
  useEffect(() => {
    if (!desktop) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (pending || waitingApproval || notifOpen || document.querySelector("dialog[open]")) return;
      const target = event.target as HTMLElement | null;
      const inEditable = Boolean(
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
      );

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        focusInputRef.current?.focus();
        return;
      }

      if (event.key === "F5") {
        event.preventDefault();
        if (!locked.current) {
          load(page, queryHost, page === "connect" ? peerPlatform : undefined);
        }
        return;
      }

      if (inEditable || event.ctrlKey || event.metaKey || event.altKey) return;
      const num = Number(event.key);
      if (num >= 1 && num <= visiblePages.length) {
        const nextPage = visiblePages[num - 1];
        if (nextPage && nextPage !== page && !locked.current) {
          event.preventDefault();
          load(nextPage);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [desktop, pending, waitingApproval, notifOpen, page, queryHost, peerPlatform, visiblePages, load]);

  /** 根据当前页面解析设备对应的本地展示别名（仅用于辨认，不替代真实设备身份）。 */
  function resolveDeviceAlias(device: UsbDevice): string {
    if (getDeviceDisplayAlias) {
      return getDeviceDisplayAlias(device).trim();
    }
    if (page === "connect" && source) {
      return memory.find((entry) => matchesDevice(entry, source, device))?.alias ?? "";
    }
    return "";
  }

  /**
   * 共用接入与等待授权执行器，服务「接入远程设备」与「已接入设备」本页快捷重接。
   * 仅依赖真实回读端口判定成功，不在失败后自动重试或重复发送 CLAIM。
   */
  async function executeClaim(
    targetHost: string,
    device: UsbDevice,
    displayLabel: string,
    reconnect?: ReconnectEntry,
    favoriteKey = ""
  ): Promise<string> {
    /** 即时许可和等待批准都用相同的端口回读登记，不能把待审批票据当成接入结果。 */
    function finish(imported: PortRecord[]) {
      updatePorts(imported);
      /* 240.x.y.z 内部引用严禁写入 localStorage 设备历史。 */
      if (!isRelayRefHost(targetHost)) {
        saveMemory(rememberDevice(memoryRef.current, targetHost, device));
      }
      if (securityEnabled) {
        setReconnectEntries((prev) => recordConnected(prev, targetHost, device, imported));
      }
      if (deviceCenterEnabledRef.current) {
        void deviceCenter.refresh();
      }
      setWaitingFavKey("");
      if (!reconnect && !favoriteKey) {
        setDevices(null);
        setQueryHost("");
        setSelectedComputerRef(null);
        setSelected("");
        setPage("ports");
      }
      return `${displayLabel} 已接入本机，可在下方核对虚拟端口。`;
    }
    const result = await desktopAgent.connect(targetHost, device.id);
    if (Array.isArray(result)) return finish(result);
    if (isClaimTicket(result)) {
      setWaitingFavKey(favoriteKey);
      /* 保留当前列表与上下文，进入单飞轮询等待对方在安全管理同意后自动接入。 */
      const started = approvalWait.startWait({
        host: targetHost,
        id: device.id,
        ticket: result.ticket,
        deviceLabel: displayLabel,
        onApproved: (imported) => {
          setSecurityError(null);
          setErrorGuidance(null);
          setNotice(finish(imported));
        },
        onFailed: (reason) => {
          setWaitingFavKey("");
          const secErr = describeSecurityError(reason, { remote: true });
          setSecurityError(secErr);
          setSecurityActionHost(targetHost);
          setErrorGuidance(
            reconnect
              ? reconnectGuidance(secErr, reconnect)
              : favoriteKey
                ? { ...secErr, favoriteKey }
                : secErr
          );
        },
        onCancelled: (warning) => {
          setWaitingFavKey("");
          if (warning) {
            setSync({ message: warning, stale: false });
          } else {
            setNotice(
              reconnect || favoriteKey
                ? `已取消 ${displayLabel} 的重新接入申请，快捷项已保留。`
                : "已取消本次接入申请，可继续选择设备或更换电脑。"
            );
          }
        }
      });
      if (!started) {
        setWaitingFavKey("");
        throw new Error("已有正在等待授权的接入申请。");
      }
      return "";
    }
    throw new Error("未收到有效的接入响应，请刷新核对当前已接入设备。");
  }

  /** 确认时锁定枚举结果与主机，写入成功后仅采用 Agent 已核实的返回值。 */
  function requestDevice(device: UsbDevice) {
    if (page === "share" && !status?.hostTool) return;
    const alias = resolveDeviceAlias(device);
    const hasDistinctAlias = Boolean(alias && alias !== device.name);
    const baseMeta: ConfirmationMetaItem[] = hasDistinctAlias
      ? [
          { label: "设备别名", value: alias },
          { label: "设备原名", value: device.name },
          { label: "型号 (VID:PID)", value: device.vidPid || "未知型号", mono: true },
          { label: "接口编号", value: device.busid || "离线登记", mono: true }
        ]
      : [
          { label: "设备名称", value: device.name },
          { label: "型号 (VID:PID)", value: device.vidPid || "未知型号", mono: true },
          { label: "接口编号", value: device.busid || "离线登记", mono: true }
        ];

    if (page === "connect" && source && device.state === "remote" && device.allowed && status?.clientTool) {
      const displayLabel = hasDistinctAlias ? `${alias}（${device.name}）` : device.name;
      const targetHost = source;
      const targetDisplay = formatHostLabel(targetHost);
      setPending({
        label: "接入到本机",
        tone: "primary",
        meta: [...baseMeta, { label: "共享来源主机", value: targetDisplay, mono: !isRelayRefHost(targetHost) }],
        riskHints: getDeviceRiskHints(device, "connect"),
        preserveListOnApproval: true,
        hostHint: targetHost,
        warning: securityEnabled
          ? "请仅接入来源可信的设备。接入后本机会加载对应驱动并接收整台设备输入，远端电脑将暂时无法使用它。当前默认通过加密隧道传输。"
          : "请仅接入来源可信的设备。接入后本机会加载对应驱动并接收整台设备输入，远端电脑将暂时无法使用它。原生 USB/IP 传输未加密。",
        execute: () => executeClaim(targetHost, device, displayLabel)
      });
    } else if (page === "share" && device.state === "available" && device.allowed) {
      if (shareGuardedBlocked) return;
      setPending({
        label: "开始共享",
        tone: "primary",
        meta: baseMeta,
        riskHints: getDeviceRiskHints(device, "share"),
        warning: securityEnabled
          ? "共享按整台设备进行，远端接入后本机将暂时无法使用该设备。当前默认强制加密并按电脑与设备单独授权；暂停共享不会撤销已有系统绑定。"
          : "共享按整台设备进行，远端接入后本机将暂时无法使用该设备。能访问本机 TCP 3240 的局域网电脑都可能接入，直到你主动停止共享。",
        execute: async () => {
          updateLocalDevices(await desktopAgent.share(device.id));
          return "已确认开始共享。在另一台电脑打开「接入远程设备」，选择本机地址或手动输入查找。";
        }
      });
    } else if (page === "share" && !device.forced && ["shared", "offline"].includes(device.state)) {
      const isOffline = device.state === "offline";
      setPending({
        label: isOffline ? "取消离线共享" : "停止共享",
        tone: "danger",
        meta: baseMeta,
        riskHints: [],
        warning: isOffline
          ? "将清除这条已拔出设备的系统共享登记。再次插入该设备后如需共享，请重新开启。"
          : "将停止共享并移除共享登记，请先确认其他电脑已停止使用该设备。",
        execute: async () => {
          updateLocalDevices(await desktopAgent.stop(device.id));
          setSelected("");
          return isOffline ? "已清除该设备的离线共享登记。" : "已确认停止共享，设备已恢复本机可用。";
        }
      });
    }
  }

  /** 按来源主机与接口编号查找最近一次接入记录，仅作断开前或恢复核对时的辅助辨认提示。 */
  function findPortMemory(port: Pick<ImportedPort, "host" | "busid">): DeviceMemory | undefined {
    return memory.find((entry) => entry.host === port.host && entry.busid === port.busid);
  }

  /** 为断连恢复面板解析历史设备名称或本地别名，无匹配时返回 undefined，不串用其他接口。 */
  function getRecoveryDeviceLabel(item: RecoveryItem): string | undefined {
    const remembered = findPortMemory(item);
    if (!remembered) return undefined;
    return remembered.alias ? `${remembered.alias}（${remembered.name}）` : remembered.name;
  }

  /** 指定完整端口归属三元组，避免驱动复用端口后误断开。 */
  function requestDisconnect(port: ImportedPort) {
    const remembered = findPortMemory(port);
    const displayHost = formatHostLabel(port.host);
    const meta: ConfirmationMetaItem[] = [
      ...(remembered
        ? [
            {
              label: "最近记录设备",
              value: remembered.alias ? `${remembered.alias}（${remembered.name}）` : remembered.name
            }
          ]
        : []),
      { label: "共享来源主机", value: displayHost, mono: !isRelayRefHost(port.host) },
      { label: "远端接口编号", value: port.busid, mono: true },
      { label: "本机虚拟端口", value: `端口 ${port.port}`, mono: true }
    ];
    setPending({
      label: "断开连接",
      tone: "danger",
      meta,
      riskHints: [],
      warning:
        "断开前请先关闭正在使用该设备的程序；若为存储设备请先安全卸载卷以避免数据损坏。断开后共享电脑仍会保留共享登记。",
      execute: async () => {
        const nextPorts = await desktopAgent.disconnect(port);
        updatePorts(nextPorts);
        if (securityEnabled) {
          setReconnectEntries((prev) => recordDisconnected(prev, port, nextPorts));
        }
        if (deviceCenterEnabledRef.current) {
          void deviceCenter.refresh();
        }
        return `已确认断开端口 ${port.port}（${displayHost} · ${port.busid}）。`;
      }
    });
  }

  /** 显式更新收藏或断网自动恢复偏好，提供简短反馈并在移除时清除该项残留错误。 */
  async function handleSaveFavorite(
    key: string,
    enabledFlag: boolean,
    autoRecover: boolean,
    feedback: string
  ) {
    const next = await deviceCenter.saveFavorite(key, enabledFlag, autoRecover);
    if (!next) return;
    if (!enabledFlag && errorGuidance?.favoriteKey === key) {
      setErrorGuidance(null);
      setSecurityError(null);
      setSecurityActionHost("");
    }
    if (!enabledFlag) {
      deviceCenter.clearActionError();
    }
    setNotice(feedback);
  }

  /** 移除收藏：若已开启断网自动恢复，必须弹窗确认并写明会连带关闭且不主动断开当前连接。 */
  function requestRemoveFavorite(fav: SavedDevice) {
    if (disabled || deviceCenter.saving) return;
    if (!fav.autoRecover) {
      void handleSaveFavorite(fav.key, false, false, `已取消收藏 ${fav.name}。`);
      return;
    }
    setPending({
      label: "取消收藏",
      tone: "danger",
      meta: [
        { label: "设备名称", value: fav.name },
        { label: "共享来源主机", value: formatHostLabel(fav.host), mono: !isRelayRefHost(fav.host) },
        { label: "接口编号", value: fav.busid || "未知", mono: true },
        { label: "型号 (VID:PID)", value: fav.vidPid || "未知型号", mono: true }
      ],
      riskHints: [],
      preservePortsOnFailure: true,
      warning: "取消收藏将连带关闭该设备的断网自动恢复策略；不会主动断开当前已建立的连接。",
      execute: async () => {
        const next = await deviceCenter.saveFavorite(fav.key, false, false);
        if (!next) return "";
        if (errorGuidance?.favoriteKey === fav.key) {
          setErrorGuidance(null);
          setSecurityError(null);
          setSecurityActionHost("");
        }
        return `已取消收藏 ${fav.name} 并关闭断网自动恢复，当前连接不受影响。`;
      }
    });
  }

  /**
   * 从收藏列表或动态托盘发起接入：必须先经 desktopV5.resolve(key) 核验最新 host + device，
   * 绝不只凭旧 IP 或接口号猜身份；托盘触发无论设备类型一律先经确认弹窗。
   */
  async function requestFavoriteConnect(
    fav: SavedDevice,
    options?: { fromTray?: boolean }
  ) {
    if (
      !deviceCenterEnabledRef.current ||
      locked.current ||
      pendingRef.current ||
      waitingApprovalRef.current ||
      !statusRef.current?.clientTool
    ) {
      return;
    }
    locked.current = true;
    setBusy("正在核验收藏设备身份…");
    setErrorGuidance(null);
    setSecurityError(null);
    setNotice("");
    let resolved: { host: string; device: UsbDevice };
    try {
      resolved = await desktopV5.resolve(fav.key);
    } catch (reason) {
      const guidance = describeV5Error(reason, { remote: true, context: "resolve" });
      setErrorGuidance({
        ...guidance,
        favoriteKey: fav.key,
        lookupHost: guidance.code === "DEVICE_GONE" ? fav.host : undefined
      });
      locked.current = false;
      setBusy("");
      return;
    }
    locked.current = false;
    setBusy("");

    const { host: targetHost, device } = resolved;
    if (!targetHost || !device?.id || device.state !== "remote" || !device.allowed || device.forced) {
      setErrorGuidance({
        title: "当前无法直接接入该收藏设备",
        actionHint: "设备状态已变更或暂不可用，请点击「重新查找设备」核对后再接入。",
        code: "DEVICE_GONE",
        detailId: null,
        retryable: false,
        favoriteKey: fav.key,
        lookupHost: fav.host
      });
      return;
    }

    const alias = memoryRef.current.find((item) => matchesDevice(item, targetHost, device))?.alias ?? "";
    const hasDistinctAlias = Boolean(alias && alias !== device.name);
    const displayLabel = hasDistinctAlias ? `${alias}（${device.name}）` : device.name;
    const riskHints = getDeviceRiskHints(device, "connect");
    /* 托盘触发无论普通串口还是高风险设备都必须先确认，核对来源/名称/接口后再发送 CLAIM。 */
    if (!options?.fromTray && riskHints.length === 0) {
      void perform(
        "正在接入收藏设备并核对系统状态…",
        () => executeClaim(targetHost, device, displayLabel, undefined, fav.key),
        targetHost,
        { preservePortsOnFailure: true }
      );
      return;
    }
    const baseMeta: ConfirmationMetaItem[] = hasDistinctAlias
      ? [
          { label: "设备别名", value: alias },
          { label: "设备原名", value: device.name },
          { label: "型号 (VID:PID)", value: device.vidPid || "未知型号", mono: true },
          { label: "接口编号", value: device.busid || "未知", mono: true }
        ]
      : [
          { label: "设备名称", value: device.name },
          { label: "型号 (VID:PID)", value: device.vidPid || "未知型号", mono: true },
          { label: "接口编号", value: device.busid || "未知", mono: true }
        ];
    setPending({
      label: "接入到本机",
      tone: "primary",
      meta: [
        ...baseMeta,
        { label: "共享来源主机", value: formatHostLabel(targetHost), mono: !isRelayRefHost(targetHost) }
      ],
      riskHints,
      preservePortsOnFailure: true,
      hostHint: targetHost,
      warning: options?.fromTray
        ? "你正在从系统托盘接入远程设备。请核对上方来源主机、设备名称与接口编号；确认前不会发起接入。当前默认通过加密隧道传输。"
        : "请仅接入来源可信的设备。接入后本机会加载对应驱动并接收整台设备输入，远端电脑将暂时无法使用它。当前默认通过加密隧道传输。",
      execute: () => executeClaim(targetHost, device, displayLabel, undefined, fav.key)
    });
  }

  /** 动态 Windows 托盘事件处理器：未停留端口页也可触发，严格校验最新状态并复用确认路径。 */
  const trayHandlerRef = useRef<(payload: TrayDeviceAction) => Promise<void>>(async () => undefined);
  trayHandlerRef.current = async (payload: TrayDeviceAction) => {
    if (
      !payload ||
      typeof payload.key !== "string" ||
      !FAVORITE_KEY_PATTERN.test(payload.key) ||
      (payload.action !== "connect" && payload.action !== "disconnect")
    ) {
      return;
    }
    if (
      locked.current ||
      pendingRef.current ||
      waitingApprovalRef.current ||
      !statusRef.current?.connected
    ) {
      setSync({
        message: "当前窗口正在执行操作或已打开确认弹窗，请完成后再从托盘操作。",
        stale: false
      });
      return;
    }
    locked.current = true;
    setBusy("正在同步托盘设备状态…");
    let latestCenter: Awaited<ReturnType<typeof deviceCenter.refresh>> = null;
    let latestPorts: PortRecord[] = [];
    try {
      const [centerSnap, portsSnap] = await Promise.all([
        deviceCenter.refresh(),
        desktopAgent.ports()
      ]);
      latestCenter = centerSnap;
      latestPorts = portsSnap;
      updatePorts(portsSnap);
    } catch (reason) {
      setErrorGuidance(describeV5Error(reason, { context: "center" }));
      locked.current = false;
      setBusy("");
      return;
    }
    locked.current = false;
    setBusy("");

    if (!latestCenter) {
      setSync({ message: "未能读取最新设备中心状态，请刷新后重试。", stale: false });
      return;
    }
    setPage("ports");
    if (payload.action === "connect") {
      if (!statusRef.current?.clientTool) {
        setSync({
          message: "本机接入工具未就绪，无法从托盘接入设备；请点「打开诊断」前往运行状态排查。",
          stale: false
        });
        return;
      }
      if (latestCenter.sessions.some((item) => item.key === payload.key)) {
        setNotice("该设备已处于接入状态，无需重复接入。");
        return;
      }
      const fav = latestCenter.favorites.find((item) => item.key === payload.key);
      if (!fav) {
        setSync({ message: "未在收藏列表中找到该设备，请先核对收藏状态。", stale: false });
        return;
      }
      await requestFavoriteConnect(fav, { fromTray: true });
    } else {
      const session = latestCenter.sessions.find((item) => item.key === payload.key);
      const matchedPort = session
        ? latestPorts.find(
            (item): item is ImportedPort =>
              item.host !== null &&
              item.host === session.host &&
              item.busid === session.busid &&
              item.port === session.port
          )
        : undefined;
      if (!matchedPort) {
        setSync({ message: "该设备当前未处于已接入状态或由外部工具接入。", stale: false });
        return;
      }
      requestDisconnect(matchedPort);
    }
  };

  /** Linux 角色安装/修复入口：先经确认框明示最终角色与系统授权，成功仅在面板内反馈并重查 STATUS 与 DIAGNOSE。 */
  function requestConfigureRoles(selection: { share: boolean; connect: boolean }) {
    if (!roleSetupEnabled || locked.current || pending || waitingApproval || roleBusy) return;
    if (!selection.share && !selection.connect) {
      setRoleError("请至少选择「共享本机设备」或「接入远程设备」中的一项。");
      return;
    }
    const finalLabels: string[] = [];
    if (selection.share) finalLabels.push("共享本机设备（主机角色）");
    if (selection.connect) finalLabels.push("接入远程设备（客户端角色）");
    const removedLabels: string[] = [];
    if (status?.hostTool && !selection.share) removedLabels.push("共享本机设备");
    if (status?.clientTool && !selection.connect) removedLabels.push("接入远程设备");
    setPending({
      label: "授权并配置角色",
      tone: "primary",
      meta: [
        { label: "配置后最终角色", value: finalLabels.join("、") },
        ...(removedLabels.length > 0
          ? [{ label: "将移除角色", value: removedLabels.join("、") }]
          : []),
        { label: "执行方式", value: "系统授权（polkit）" }
      ],
      riskHints: [],
      warning:
        removedLabels.length > 0
          ? "所选即为配置后的最终角色，确认后将移除未勾选的已就绪角色并通过系统授权执行；普通用户直接运行桌面即可。取消或失败不会伪造已启用状态。"
          : "所选即为配置后的最终角色，将通过系统授权以安装或修复对应 Linux USB/IP 组件；普通用户直接运行桌面即可。取消或失败不会伪造已启用状态。",
      execute: async () => {
        setRoleBusy(true);
        setRoleError("");
        setRoleNotice("");
        try {
          await desktopV6.configureRoles(selection);
          const refreshed = await getTauriAgentStatus();
          if (refreshed?.connected) {
            setStatus(refreshed);
          }
          setDiagRefreshToken((n) => n + 1);
          setRoleNotice("已完成角色配置并重新探测本机状态与诊断。");
          return "";
        } catch (reason) {
          const guidance = describeConfigureRoleError(reason);
          setRoleError(`${guidance.title}。${guidance.actionHint}`);
          return "";
        } finally {
          setRoleBusy(false);
        }
      }
    });
  }

  /** 仅在 Windows 0.5+ / Linux 0.6+ 常驻主窗口订阅 portbridge-device 托盘事件，不支持事件插件的 mock 环境安全降级。 */
  useEffect(() => {
    if (!deviceCenterEnabled || !isTauriEnvironment()) return;
    const internals = (
      window as unknown as { __TAURI_INTERNALS__?: { transformCallback?: unknown } }
    ).__TAURI_INTERNALS__;
    if (typeof internals?.transformCallback !== "function") return;
    let disposed = false;
    let unlistenFn: (() => Promise<void> | void) | undefined;
    void listen<TrayDeviceAction>("portbridge-device", (event) => {
      if (disposed) return;
      void trayHandlerRef.current(event.payload);
    })
      .then((fn) => {
        if (disposed) {
          void Promise.resolve(fn()).catch(() => undefined);
        } else {
          unlistenFn = fn;
        }
      })
      .catch(() => {
        /* 测试 mock 或受限环境未注册 event 插件时静默降级 */
      });
    return () => {
      disposed = true;
      if (unlistenFn) {
        void Promise.resolve(unlistenFn()).catch(() => undefined);
      }
    };
  }, [deviceCenterEnabled]);

  /**
   * 在「已接入设备」本页发起快捷重接：
   * 普通设备（如串口）无二次确认直接发送一次 CLAIM；高风险设备保留风险确认框。
   */
  function requestReconnect(entry: ReconnectEntry) {
    if (!securityEnabled || locked.current || pending || waitingApproval || !status?.clientTool) return;
    const alias = memory.find((item) => matchesDevice(item, entry.host, entry.device))?.alias ?? "";
    const hasDistinctAlias = Boolean(alias && alias !== entry.device.name);
    const displayLabel = hasDistinctAlias ? `${alias}（${entry.device.name}）` : entry.device.name;
    const riskHints = getDeviceRiskHints(entry.device, "connect");
    if (riskHints.length === 0) {
      void perform(
        "正在重新接入设备并核对系统状态…",
        () => executeClaim(entry.host, entry.device, displayLabel, entry),
        entry.host,
        { reconnect: entry }
      );
      return;
    }
    const baseMeta: ConfirmationMetaItem[] = hasDistinctAlias
      ? [
          { label: "设备别名", value: alias },
          { label: "设备原名", value: entry.device.name },
          { label: "型号 (VID:PID)", value: entry.device.vidPid || "未知型号", mono: true },
          { label: "接口编号", value: entry.device.busid || "未知", mono: true }
        ]
      : [
          { label: "设备名称", value: entry.device.name },
          { label: "型号 (VID:PID)", value: entry.device.vidPid || "未知型号", mono: true },
          { label: "接口编号", value: entry.device.busid || "未知", mono: true }
        ];
    setPending({
      label: "接入到本机",
      tone: "primary",
      meta: [
        ...baseMeta,
        { label: "共享来源主机", value: formatHostLabel(entry.host), mono: !isRelayRefHost(entry.host) }
      ],
      riskHints,
      reconnect: entry,
      hostHint: entry.host,
      warning:
        "请仅接入来源可信的设备。接入后本机会加载对应驱动并接收整台设备输入，远端电脑将暂时无法使用它。当前默认通过加密隧道传输。",
      execute: () => executeClaim(entry.host, entry.device, displayLabel, entry)
    });
  }

  /** 移除本窗口内指定的快捷重接项，不影响远端共享或本机历史别名。 */
  function removeReconnectEntry(target: ReconnectEntry) {
    setReconnectEntries(prev => prev.filter(entry => entry !== target));
    /* 移除当前失败项后恢复静默刷新，保留其他设备的错误及其处理入口。 */
    if (errorGuidance?.reconnect === target) {
      setErrorGuidance(null);
      setSecurityError(null);
      setSecurityActionHost("");
    }
  }

  if (!desktop) {
    return (
      <main className="live-browser">
        <div className="brand-mark">
          <BrandIcon />
        </div>
        <h1>请打开 LendUSB 桌面版</h1>
        <p>浏览器无法使用本地 USB 驱动。请在电脑上启动 LendUSB，再选择共享或接入。</p>
        <About />
      </main>
    );
  }

  const noClient = status && !status.clientTool ? clientHint(status) : "";
  const noHost = status && !status.hostTool ? hostHint(status) : "";
  const envNeedsAttention = Boolean(
    status && !sdkOnlyMode && (!status.hostTool || !status.clientTool)
  );
  const disabled = Boolean(busy || pending || waitingApproval);

  /** 编辑地址即失效所有旧设备信息与配对临时错误，避免把旧列表和新地址一起提交。 */
  function editAddress(value: string) {
    if (waitingApproval) return;
    setAddress(value);
    setDevices(null);
    setQueryHost("");
    setSelectedComputerRef(null);
    setLastRemoteSnapshot(null);
    setPeerVersion(null);
    setPeerPlatform(undefined);
    setSelected("");
    setErrorGuidance(null);
    setSecurityError(null);
    setSecurityActionHost("");
    setNotice("");
    setSync({message: "", stale: false});
    security.clearFeedback();
  }

  /** 切换选中其他设备时清除上一台设备残留的错误与提示，避免误导当前选择。 */
  function handleSelectDevice(id: string) {
    if (id !== selected) {
      setErrorGuidance(null);
      setSecurityError(null);
      setSecurityActionHost("");
      setNotice("");
      security.clearFeedback();
    }
    setSelected(id);
  }

  /** 跳转到安全管理页并优先打开待处理子视图。 */
  function openSecurityCenter(nextSection: SecuritySection = "peers") {
    setSecuritySection(nextSection);
    load("security");
  }

  /** 停用或改配中继完成后清理可能已失效的中继列表缓存，并回读最新端口与设备中心。 */
  async function syncAfterRelayChange() {
    if (selectedComputerRef) {
      setSelectedComputerRef(null);
      setQueryHost("");
      setDevices(null);
      setSelected("");
    }
    setLastRemoteSnapshot((prev) => (prev && isRelayRefHost(prev.host) ? null : prev));
    if (status?.clientTool) {
      try {
        updatePorts(await desktopAgent.ports());
      } catch {
        /* 端口刷新失败留待下次轮询或手动刷新核对 */
      }
      if (deviceCenterEnabledRef.current) {
        void deviceCenter.refresh();
      }
    }
  }

  /** 统计当前通过中继连接（240.x.y.z 引用或 path=relay）的已接入设备数量，避免切到安全页后因 ports 清空而漏计。 */
  function countActiveRelayPorts(): number {
    const keys = new Set<string>();
    for (const item of ports ?? []) {
      if (item.host !== null && isRelayRefHost(item.host)) {
        keys.add(`${item.host}|${item.busid}|${item.port}`);
      }
    }
    for (const session of deviceCenter.center?.sessions ?? []) {
      if (isRelayRefHost(session.host) || session.path === "relay") {
        keys.add(`${session.host}|${session.busid}|${session.port}`);
      }
    }
    return keys.size;
  }

  /** 停用中继前明确确认：将断开当前中继设备、取消未过期邀请并清除旧配置。 */
  function requestDisableRelay() {
    const relayPortCount = countActiveRelayPorts();
    const hasInvite = Boolean(
      relay.activeInvite ||
        (typeof relay.status?.inviteExpiresAtMs === "number" &&
          relay.status.inviteExpiresAtMs > relay.nowMs)
    );
    setPending({
      label: "停用中继",
      tone: "danger",
      meta: [
        { label: "当前中继地址", value: relay.status?.endpoint || "已配置", mono: true },
        { label: "当前中继设备", value: relayPortCount > 0 ? `${relayPortCount} 台已接入` : "无已接入设备" },
        { label: "当前限时邀请", value: hasInvite ? "有未过期邀请（将一并取消）" : "无" }
      ],
      riskHints: [],
      warning:
        "停用将断开当前通过中继连接的设备、取消未过期邀请并清除旧中继配置，局域网已配对设备不受影响。确认继续？",
      execute: async () => {
        const ok = await relay.disable();
        if (ok) {
          await syncAfterRelayChange();
        }
        return "";
      }
    });
  }

  /** 配置或改配中继：已有配置时强制二次确认且绝不在确认框或状态中回显访问密钥。 */
  function requestConfigureRelay(endpoint: string, key: string) {
    const prevEndpoint = relay.status?.endpoint;
    if (!prevEndpoint) {
      void relay.configure(endpoint, key);
      return;
    }
    const relayPortCount = countActiveRelayPorts();
    const hasInvite = Boolean(
      relay.activeInvite ||
        (typeof relay.status?.inviteExpiresAtMs === "number" &&
          relay.status.inviteExpiresAtMs > relay.nowMs)
    );
    setPending({
      label: "替换中继配置",
      tone: "danger",
      meta: [
        { label: "原中继地址", value: prevEndpoint, mono: true },
        { label: "新中继地址", value: endpoint, mono: true },
        { label: "访问密钥", value: "已输入（已清空输入框，不予显示）" },
        { label: "当前中继设备", value: relayPortCount > 0 ? `${relayPortCount} 台已接入` : "无已接入设备" },
        { label: "当前限时邀请", value: hasInvite ? "有未过期邀请（将一并取消）" : "无" }
      ],
      riskHints: [],
      warning:
        "改配中继将断开当前通过中继连接的设备、取消未过期邀请并清除旧中继配置，随后使用新地址与新密钥重新登记。确认继续？",
      execute: async () => {
        const ok = await relay.configure(endpoint, key);
        if (ok) {
          await syncAfterRelayChange();
        }
        return "";
      }
    });
  }

  /** 刷新后台系统服务快照并在服务状态翻转时同步 Agent 连接态。 */
  const refreshServiceAndSync = useCallback(async () => {
    const next = await service.refresh();
    if (!next) return;
    const wasConnected = Boolean(statusRef.current?.connected);
    if ((next.running && !wasConnected) || (next.managed && !next.running && wasConnected)) {
      try {
        const refreshed = await getTauriAgentStatus();
        if (refreshed?.connected && refreshed.protocolVersion === 1) {
          document.documentElement.classList.toggle("is-tauri-macos", refreshed.platform === "MACOS");
          setStatus(refreshed);
          setErrorGuidance(null);
          setLastSyncedAt(formatSyncTime(new Date()));
        } else {
          setStatus((prev) => (prev ? { ...prev, connected: false } : null));
        }
      } catch {
        setStatus((prev) => (prev ? { ...prev, connected: false } : null));
      }
    }
  }, [service.refresh]);

  /** 执行服务控制后立刻重新握手 Agent 状态，确保侧栏绿灯与冷启动页面实时同步。 */
  const controlServiceAndSync = useCallback(async (action: ServiceControlAction) => {
    const ok = await service.control(action);
    if (!ok) return;
    try {
      const refreshed = await getTauriAgentStatus();
      if (refreshed?.connected && refreshed.protocolVersion === 1) {
        document.documentElement.classList.toggle("is-tauri-macos", refreshed.platform === "MACOS");
        setStatus(refreshed);
        if (action !== "stop") {
          setErrorGuidance(null);
        }
        setLastSyncedAt(formatSyncTime(new Date()));
      } else {
        setStatus((prev) => (prev ? { ...prev, connected: false } : null));
      }
    } catch (err) {
      setStatus((prev) => (prev ? { ...prev, connected: false } : null));
      if (action === "start") {
        setErrorGuidance(describeServiceError(err, "status"));
      }
    }
  }, [service.control]);

  /** 控制后台系统服务：启动直接执行，停止与重启必须经明确风险确认并回读快照。 */
  function requestServiceControl(action: ServiceControlAction) {
    if (disabled || service.busy || !service.snapshot?.installed) return;
    if (action === "start") {
      void controlServiceAndSync("start");
      return;
    }
    const isRestart = action === "restart";
    setPending({
      label: isRestart ? "重启服务" : "停止服务",
      tone: "danger",
      meta: [
        { label: "服务版本", value: service.snapshot.version ? `v${service.snapshot.version}` : "未知", mono: true },
        { label: "自动共享规则", value: `${service.snapshot.rules.length} 条` },
        {
          label: "运行模式",
          value: service.snapshot.managed ? "服务模式" : "桌面模式"
        }
      ],
      riskHints: [],
      preservePortsOnFailure: true,
      warning: isRestart
        ? "重启后台系统服务会短暂中断当前共享与连接，随后按已配置规则恢复可用设备。确认继续？"
        : "停止后台系统服务将中断当前通过该服务建立的共享与连接；确认后服务停止期间仍可在「运行状态」页查看或重启。",
      execute: async () => {
        await controlServiceAndSync(action);
        return "";
      }
    });
  }

  /** 开启无人值守自动共享前明确确认（提示可能立即共享，且不会自动批准新连接）。 */
  function requestEnableUnattended(item: ServiceRuleItem) {
    if (disabled || service.busy || !service.snapshot?.running || item.state === "blocked") return;
    setPending({
      label: "开启自动共享",
      tone: "primary",
      meta: [
        { label: "设备名称", value: item.name },
        { label: "型号 (VID:PID)", value: item.vidPid || "未知型号", mono: true },
        { label: "接口编号", value: item.busid || "未知", mono: true }
      ],
      riskHints: [],
      preservePortsOnFailure: true,
      warning:
        "开启后可能立即共享该设备，并在设备或服务重启后按规则自动共享。仍需在「安全管理」中按电脑授权，自动共享不会自动批准新连接。",
      execute: async () => {
        await service.setUnattended(item.id, true, item.name);
        return "";
      }
    });
  }

  /** 关闭自动共享规则（仅取消规则，不修改电脑配对与授权）。 */
  function handleDisableUnattended(item: ServiceRuleItem) {
    if (disabled || service.busy || !service.snapshot?.running) return;
    void service.setUnattended(item.id, false, item.name);
  }

  /** 二次确认撤销可信电脑；失败与成功统一由 security 状态单点反馈，杜绝吞错伪报成功。 */
  function requestRevokePeer(peer: string, hostLabel: string) {
    setPending({
      label: "撤销信任",
      tone: "danger",
      meta: [
        { label: "对方电脑", value: hostLabel, mono: !isRelayRefHost(hostLabel) },
        { label: "证书指纹", value: peer, mono: true }
      ],
      riskHints: [],
      warning: "撤销后对方将无法再访问本机共享设备，并断开该电脑当前已建立的加密连接。如需再次使用须重新配对。",
      execute: async () => {
        const ok = await security.revokePeer(peer, hostLabel);
        if (ok) {
          void relay.refresh();
          if (selectedComputerRef?.peer === peer) {
            setSelectedComputerRef(null);
            setQueryHost("");
            setDevices(null);
            setSelected("");
            setLastRemoteSnapshot((prev) =>
              prev && prev.host === selectedComputerRef.host ? null : prev
            );
          }
        }
        return "";
      }
    });
  }

  /** 二次确认断开某台远端电脑正在使用的共享设备；失败与成功统一由 security 状态单点反馈。 */
  function requestDisconnectSecuritySession(item: DeviceAccess, deviceLabel: string) {
    const displayHost = formatHostLabel(item.host);
    setPending({
      label: "断开连接",
      tone: "danger",
      meta: [
        { label: "设备名称", value: deviceLabel },
        { label: "使用电脑", value: displayHost, mono: !isRelayRefHost(item.host) },
        { label: "接口编号", value: item.busid || "未知", mono: true }
      ],
      riskHints: [],
      warning: "将断开该电脑对本机设备的加密连接；若对方正在写入存储设备，请先提示其安全卸载卷。",
      execute: async () => {
        await security.disconnectSession(item.peer, item.id, deviceLabel);
        return "";
      }
    });
  }

  /** 计算接入页需要渲染的安全配对、等待审批、拒绝、暂停或旧版升级引导插槽。 */
  const connectSecurityHost = securityActionHost || queryHost || source || address.trim();
  const connectSecurityHostLabel = connectSecurityHost ? formatHostLabel(connectSecurityHost) : "";
  const connectSecurityErrorText = security.actionError
    ? `${security.actionError.title}：${security.actionError.actionHint}`
    : securityError
      ? securityError.actionHint
      : "";
  const isLegacySource = Boolean(
    securityEnabled &&
      page === "connect" &&
      (source || queryHost || securityActionHost) &&
      isLegacyPeerForPlatform(
        appVersion,
        { appVersion: peerVersion, platform: peerPlatform },
        true
      )
  );
  /** 已有列表且表单已提供「更换电脑」时，不再向内联状态面板重复传 onClearHost。 */
  const panelClearHost = source ? undefined : () => editAddress("");
  /* 等待入口跟随发起操作的列表，首次接入和重新接入共用同一份倒计时和取消逻辑。 */
  const approvalPanel = waitingApproval && approvalWait.waitState && (
    <PairAssistantPanel
      host={approvalWait.waitState.host}
      hostLabel={formatHostLabel(approvalWait.waitState.host)}
      mode="waiting_approval"
      context={page === "ports" ? "ports" : "connect"}
      requested={false}
      busy={false}
      errorText=""
      deviceLabel={approvalWait.waitState.deviceLabel}
      waitStatus={approvalWait.waitState.status}
      remainingSec={approvalWait.waitState.remainingSec}
      onCancelWait={() => void approvalWait.cancelWait()}
      onRequestPair={() => undefined}
      onSubmitCode={() => undefined}
      onRecheck={() => undefined}
    />
  );
  const connectSecuritySlot = (() => {
    if (!securityEnabled || page !== "connect") return undefined;
    if (approvalPanel) return approvalPanel;
    if (isLegacySource) {
      return (
        <PairAssistantPanel
          host={source || queryHost || securityActionHost}
          hostLabel={formatHostLabel(source || queryHost || securityActionHost)}
          mode="legacy_peer"
          peerPlatform={peerPlatform}
          requested={false}
          busy={disabled || security.busy}
          errorText=""
          onRequestPair={() => undefined}
          onSubmitCode={() => undefined}
          onRecheck={(host) => load("connect", host, peerPlatform)}
          onClearHost={() => editAddress("")}
        />
      );
    }
    if (securityError && (securityError.kind === "PAIR_REQUIRED" || securityError.kind === "PAIR_CODE_INVALID" || securityError.kind === "PAIR_EXPIRED")) {
      if (isRelayRefHost(connectSecurityHost)) {
        /* 240.x.y.z 内部引用严禁发起局域网 PAIR_REQUEST 或输入 6 位码，必须重新通过 LU7- 邀请配对。 */
        return (
          <PairAssistantPanel
            host={connectSecurityHost}
            hostLabel={connectSecurityHostLabel}
            mode="relay_pair_required"
            requested={false}
            busy={disabled || security.busy}
            errorText=""
            diagCode={[securityError.code, securityError.detailId].filter(Boolean).join(" · ")}
            onRequestPair={() => undefined}
            onSubmitCode={() => undefined}
            onRecheck={() => undefined}
            onClearHost={() => editAddress("")}
          />
        );
      }
      return (
        <PairAssistantPanel
          host={connectSecurityHost}
          hostLabel={connectSecurityHostLabel}
          mode="pair_required"
          requested={Boolean(pairRequestedHost && pairRequestedHost === connectSecurityHost)}
          busy={disabled || security.busy}
          errorText={security.actionError ? `${security.actionError.title}：${security.actionError.actionHint}` : ""}
          noticeText={pairRequestedHost && pairRequestedHost === connectSecurityHost ? security.notice : ""}
          diagCode={[securityError.code, securityError.detailId].filter(Boolean).join(" · ")}
          onRequestPair={(host) => {
            if (isRelayRefHost(host)) return;
            void security.requestPair(host).then((ok) => {
              if (ok) setPairRequestedHost(host);
            });
          }}
          onSubmitCode={(host, code) => {
            if (isRelayRefHost(host)) return;
            void security.submitPairCode(host, code).then((ok) => {
              if (ok) {
                setPairRequestedHost("");
                setSecurityError(null);
                setErrorGuidance(null);
                load("connect", host);
              }
            });
          }}
          onRecheck={(host) => load("connect", host)}
          onClearHost={() => editAddress("")}
        />
      );
    }
    if (securityError && securityError.kind === "APPROVAL_REQUIRED") {
      return (
        <PairAssistantPanel
          host={connectSecurityHost}
          hostLabel={connectSecurityHostLabel}
          mode="approval_required"
          requested={false}
          busy={disabled || security.busy}
          errorText=""
          diagCode={[securityError.code, securityError.detailId].filter(Boolean).join(" · ")}
          onRequestPair={() => undefined}
          onSubmitCode={() => undefined}
          onRecheck={(host) => load("connect", host)}
          onClearHost={panelClearHost}
        />
      );
    }
    if (securityError && securityError.kind === "APPROVAL_EXPIRED") {
      return (
        <PairAssistantPanel
          host={connectSecurityHost}
          hostLabel={connectSecurityHostLabel}
          mode="approval_expired"
          requested={false}
          busy={disabled || security.busy}
          hasDeviceList={devices !== null}
          errorText={connectSecurityErrorText}
          diagCode={[securityError.code, securityError.detailId].filter(Boolean).join(" · ")}
          onRequestPair={() => undefined}
          onSubmitCode={() => undefined}
          onRecheck={(host) => load("connect", host)}
          onClearHost={panelClearHost}
        />
      );
    }
    if (securityError && securityError.kind === "ACCESS_DENIED") {
      return (
        <PairAssistantPanel
          host={connectSecurityHost}
          hostLabel={connectSecurityHostLabel}
          mode="access_denied"
          requested={false}
          busy={disabled || security.busy}
          hasDeviceList={devices !== null}
          errorText={connectSecurityErrorText}
          diagCode={[securityError.code, securityError.detailId].filter(Boolean).join(" · ")}
          onRequestPair={() => undefined}
          onSubmitCode={() => undefined}
          onRecheck={(host) => load("connect", host)}
          onClearHost={panelClearHost}
        />
      );
    }
    if (securityError && securityError.kind === "SHARING_PAUSED") {
      return (
        <PairAssistantPanel
          host={connectSecurityHost}
          hostLabel={connectSecurityHostLabel}
          mode="sharing_paused"
          requested={false}
          busy={disabled || security.busy}
          errorText={connectSecurityErrorText}
          diagCode={[securityError.code, securityError.detailId].filter(Boolean).join(" · ")}
          onRequestPair={() => undefined}
          onSubmitCode={() => undefined}
          onRecheck={(host) => load("connect", host)}
          onClearHost={panelClearHost}
        />
      );
    }
    if (securityError && (securityError.kind === "SECURITY_UNAVAILABLE" || securityError.kind === "GUARD_UNAVAILABLE")) {
      return (
        <PairAssistantPanel
          host={connectSecurityHost}
          hostLabel={connectSecurityHostLabel}
          mode="security_unavailable"
          requested={false}
          busy={disabled || security.busy}
          errorText={securityError.actionHint}
          diagCode={[securityError.code, securityError.detailId].filter(Boolean).join(" · ")}
          onRequestPair={() => undefined}
          onSubmitCode={() => undefined}
          onRecheck={(host) => load("connect", host)}
          onOpenSecurity={() => openSecurityCenter("settings")}
        />
      );
    }
    if (source) {
      return (
        <PairAssistantPanel
          host={source}
          hostLabel={sourceLabel}
          mode="ready_info"
          sdkOnly={sdkOnlyMode}
          requested={false}
          busy={false}
          errorText=""
          onRequestPair={() => undefined}
          onSubmitCode={() => undefined}
          onRecheck={() => undefined}
        />
      );
    }
    return undefined;
  })();

  /** 候选和历史地址均按当前网卡再校验，只读取远程列表，不能重放接入。 */
  function findHost(host: string, platform?: LanHost["platform"]) {
    if (locked.current || pending || waitingApproval) return;
    const check = validatePrivateIpv4(host, status?.addresses);
    editAddress(check.normalized);
    if (check.valid) load("connect", check.normalized, platform);
  }

  /** 从「我的电脑」发起查找；240.x.y.z 内部引用仅保存在独立内存态，绝不填入地址框或落盘。 */
  function lookupFromComputer(computer: Computer) {
    if (locked.current || pending || waitingApproval) return;
    if (isRelayRefHost(computer.host)) {
      setAddress("");
      setDevices(null);
      setPeerVersion(null);
      setPeerPlatform(undefined);
      setSelected("");
      setErrorGuidance(null);
      setSecurityError(null);
      setSecurityActionHost("");
      setNotice("");
      setSync({ message: "", stale: false });
      security.clearFeedback();
      setSelectedComputerRef({
        peer: computer.peer,
        host: computer.host,
        displayLabel: formatComputerDisplayName(computer)
      });
      load("connect", computer.host);
      return;
    }
    findHost(computer.host);
  }

  /** 重新查找原来源：兼容中继 240.x.y.z 内部引用与局域网私网 IPv4。 */
  function retryLookupHost(host: string) {
    if (locked.current || pending || waitingApproval) return;
    if (isRelayRefHost(host)) {
      const matched = relay.computers.find((item) => item.host === host);
      if (matched) {
        lookupFromComputer(matched);
      } else {
        setAddress("");
        setSelectedComputerRef({
          peer: "",
          host,
          displayLabel: formatHostLabel(host)
        });
        load("connect", host);
      }
      return;
    }
    findHost(host);
  }

  /** 删除同一主机的最后一条设备历史时同时删除被隐藏的最近地址。 */
  function forgetDevice(entry: DeviceMemory) {
    const next = memory.filter(item => item !== entry);
    if (!next.some(item => item.host === entry.host)) {
      setRecentHosts(removeRecentHost(entry.host));
    }
    saveMemory(next);
  }

  const keepConnectListOnError = Boolean(
    devices !== null &&
      securityError &&
      (securityError.kind === "APPROVAL_REQUIRED" ||
        securityError.kind === "ACCESS_DENIED" ||
        securityError.kind === "APPROVAL_EXPIRED")
  );
  const showConnectDiscoverySlots = Boolean(
    page === "connect" &&
      !waitingApproval &&
      !keepConnectListOnError &&
      (!queryHost || Boolean(errorGuidance) || sync.stale)
  );
  /* 仅 Windows 0.4 安全共享模式且拿到真实端口回读时展示本页快捷重接项，不计入已接入徽标。 */
  const favorites = deviceCenterEnabled ? deviceCenter.center?.favorites ?? [] : [];
  const sessions = deviceCenterEnabled ? deviceCenter.center?.sessions ?? [] : [];
  const favoriteHostItems = deviceCenterEnabled ? collectFavoriteHosts(favorites) : [];
  const occupiedFavoriteKeys = favorites
    .filter(
      (fav) =>
        sessions.some((item) => item.key === fav.key) ||
        (ports ?? []).some((item) => item.host === fav.host && item.busid === fav.busid)
    )
    .map((fav) => fav.key);
  const baseReconnectItems = securityEnabled ? reconnectCandidates(reconnectEntries, ports) : [];
  const reconnectItems = deviceCenterEnabled
    ? dedupeReconnectEntries(baseReconnectItems, favorites)
    : baseReconnectItems;
  const favoriteConflictKeys = deviceCenterEnabled
    ? findFavoriteConflictKeys(favorites, baseReconnectItems)
    : [];
  const toggleSessionExpand = (key: string) => {
    setExpandedSessionKeys((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    );
  };
  const showApprovalInFavorites = Boolean(
    waitingApproval && waitingFavKey && deviceCenterEnabled && favorites.length > 0
  );
  const showApprovalInReconnect = Boolean(
    !showApprovalInFavorites && securityEnabled && reconnectItems.length > 0
  );
  /* 身份失效时可由用户主动查找原电脑，不按旧接口自动选择替代设备。 */
  const lookupHost = errorGuidance?.lookupHost;

  const syncBar = syncStatusSlot ?? (sync.message && (
    <SyncStatusBar message={maskRelayRefs(sync.message, relay.computers)} stale={sync.stale} disabled={disabled}
      onRefresh={() => load(page, queryHost, page === "connect" ? peerPlatform : undefined)} />
  ));

  /** 监听待审批请求、断连恢复项与 0.8 自动化状态变化，汇总到内存消息通知中心。 */
  useEffect(() => {
    if (!security.status) return;
    for (const host of getActivePairingHosts(security.status, security.openCodes, security.nowMs)) {
      pushNotification({
        id: `pair:${host}`,
        timeMs: Date.now(),
        kind: "approval",
        title: "待处理配对申请",
        detail: `${formatHostLabel(host)} 正在请求配对，请核对后操作。`,
        targetPage: "security",
        targetHost: host
      });
    }
    for (const item of getActivePendingItems(security.status, security.nowMs)) {
      pushNotification({
        id: `pending:${item.peer}:${item.id}`,
        timeMs: Date.now(),
        kind: "approval",
        title: "待处理设备接入审批",
        detail: `${formatHostLabel(item.host)} 请求接入 ${item.name || item.busid}`,
        targetPage: "security",
        targetHost: item.host
      });
    }
  }, [security.status, security.openCodes, security.nowMs, formatHostLabel, pushNotification]);

  useEffect(() => {
    for (const item of recovery.items) {
      pushNotification({
        id: `recovery:${item.host}:${item.busid}:${item.port}:${item.state}`,
        timeMs: Date.now(),
        kind: "disconnect",
        title: "连接中断待核对",
        detail: `${formatHostLabel(item.host)} · 接口 ${item.busid} · 端口 ${item.port}`,
        targetPage: "ports",
        targetHost: item.host
      });
    }
  }, [recovery.items, formatHostLabel, pushNotification]);

  useEffect(() => {
    const list = deviceCenter.center?.favorites ?? [];
    for (const fav of list) {
      if (!hasFavoriteAutomationFields(fav)) continue;
      const sig = `${fav.automation}|${fav.reason ?? ""}`;
      if (prevAutoStateRef.current[fav.key] === sig) continue;
      const hadPrev = fav.key in prevAutoStateRef.current;
      prevAutoStateRef.current[fav.key] = sig;
      if (!hadPrev && fav.automation === "off") continue;
      if (fav.automation === "off") continue;
      pushNotification({
        id: `auto:${fav.key}:${fav.automation}:${fav.reason ?? ""}`,
        timeMs: Date.now(),
        kind: fav.automation === "connected" ? "online" : "automation",
        title: `自动接入：${formatAutomationLabel(fav.automation)}`,
        detail: `${fav.name}${fav.reason ? ` · ${fav.reason}` : ""}`,
        targetPage: "ports",
        targetKey: fav.key
      });
    }
  }, [deviceCenter.center, pushNotification]);

  /** 推进逐项批量队列：每项都复用真实确认弹窗与风险提示，绝不跳过授权或盲目并发。 */
  const advanceBatchQueue = useCallback(() => {
    const nextEntry = batchQueueRef.current.shift();
    if (!nextEntry) {
      batchActiveRef.current = false;
      return;
    }
    batchActiveRef.current = true;
    const { kind, item, index, total } = nextEntry;
    const progressText = `（第 ${index + 1}/${total} 项）`;
    const recordOutcome = (statusKind: BatchOutcomeItem["status"], detail: string) => {
      const outcome: BatchOutcomeItem = {
        uid: item.uid,
        label: item.displayName,
        status: statusKind,
        detail
      };
      setBatchResults((prev) => [outcome, ...prev.filter((row) => row.uid !== item.uid)]);
      pushNotification({
        id: `batch:${item.uid}:${Date.now()}`,
        timeMs: Date.now(),
        kind: "batch",
        title: `批量${kind === "connect" ? "接入" : "断开"}：${item.displayName}`,
        detail,
        targetPage: "ports"
      });
    };

    if (kind === "disconnect" && item.connectedPort) {
      const port = item.connectedPort;
      const displayHost = formatHostLabel(port.host);
      setPending({
        label: `断开连接 ${progressText}`,
        tone: "danger",
        meta: [
          { label: "设备名称", value: item.displayName },
          { label: "共享来源主机", value: displayHost, mono: !isRelayRefHost(port.host) },
          { label: "接口与端口", value: `${port.busid} · 端口 ${port.port}`, mono: true }
        ],
        riskHints: [],
        preservePortsOnFailure: true,
        warning: "断开前请确认已关闭占用程序并安全卸载存储卷；取消将跳过本项并继续下一项。",
        execute: async () => {
          try {
            const nextPorts = await desktopAgent.disconnect(port);
            updatePorts(nextPorts);
            if (deviceCenterEnabledRef.current) void deviceCenter.refresh();
            recordOutcome("ok", "已断开并回读端口");
          } catch (reason) {
            recordOutcome("failed", describeControlError(reason).title);
          } finally {
            window.setTimeout(advanceBatchQueue, 0);
          }
          return "";
        }
      });
      return;
    }

    if (kind === "connect") {
      void (async () => {
        let targetHost = item.host;
        let device = item.remoteDevice;
        if (item.favorite) {
          try {
            const resolved = await desktopV5.resolve(item.favorite.key);
            targetHost = resolved.host;
            device = resolved.device;
          } catch (reason) {
            recordOutcome("failed", describeV5Error(reason, { remote: true, context: "resolve" }).title);
            advanceBatchQueue();
            return;
          }
        }
        if (!targetHost || !device || device.state !== "remote" || !device.allowed || device.forced) {
          recordOutcome("skipped", "当前设备不可接入或身份状态已变化");
          advanceBatchQueue();
          return;
        }
        const displayHost = formatHostLabel(targetHost);
        setPending({
          label: `接入到本机 ${progressText}`,
          tone: "primary",
          meta: [
            { label: "设备名称", value: item.displayName },
            { label: "共享来源主机", value: displayHost, mono: !isRelayRefHost(targetHost) },
            { label: "接口与型号", value: `${device.busid || "未知"} · ${device.vidPid || "未知"}`, mono: true }
          ],
          riskHints: getDeviceRiskHints(device, "connect"),
          preservePortsOnFailure: true,
          hostHint: targetHost,
          warning: "批量接入仍逐项核对风险与授权；取消将跳过本项并继续下一项。",
          execute: async () => {
            try {
              const result = await desktopAgent.connect(targetHost, device!.id);
              if (Array.isArray(result)) {
                updatePorts(result);
                if (deviceCenterEnabledRef.current) void deviceCenter.refresh();
                recordOutcome("ok", "已接入并回读端口");
              } else if (isClaimTicket(result)) {
                recordOutcome("pending_approval", "已发送接入申请，等待对方在安全管理同意");
              } else {
                recordOutcome("failed", "未收到有效的接入响应");
              }
            } catch (reason) {
              recordOutcome("failed", describeSecurityError(reason, { remote: true }).title);
            } finally {
              window.setTimeout(advanceBatchQueue, 0);
            }
            return "";
          }
        });
      })();
    } else {
      recordOutcome("skipped", "不支持的批量操作项");
      advanceBatchQueue();
    }
  }, [formatHostLabel, updatePorts, deviceCenter.refresh, pushNotification]);

  /** 启动逐项批量接入或断开流程。 */
  function startBatchOperation(kind: "connect" | "disconnect", items: UnifiedDeviceItem[]) {
    if (disabled || batchActiveRef.current || items.length === 0) return;
    setSelectedBatchUids([]);
    setBatchResults([]);
    batchQueueRef.current = items.map((item, index) => ({
      kind,
      item,
      index,
      total: items.length
    }));
    advanceBatchQueue();
  }

  /** 更新统一设备中心本地置顶或别名偏好（绝不存 240.x.y.z）。 */
  function updateCenterPrefs(next: typeof centerPrefs) {
    setCenterPrefs(next);
    saveDeviceCenterPrefs(next);
  }

  /** 在统一设备中心中触发本机设备共享或停止共享，复用现有风险确认弹窗。 */
  function requestCenterShareAction(device: UsbDevice) {
    if (!status?.hostTool || device.forced) return;
    const isStop = device.state === "shared" || device.state === "offline";
    if (!isStop && shareGuardedBlocked) return;
    setPending({
      label: device.state === "offline" ? "取消离线共享" : isStop ? "停止共享" : "开始共享",
      tone: isStop ? "danger" : "primary",
      meta: [
        { label: "设备名称", value: device.name },
        { label: "型号 (VID:PID)", value: device.vidPid || "未知型号", mono: true },
        { label: "接口编号", value: device.busid || "离线登记", mono: true }
      ],
      riskHints: isStop ? [] : getDeviceRiskHints(device, "share"),
      preservePortsOnFailure: true,
      warning: isStop
        ? "将停止共享并移除共享登记，请确认对方已停止使用。"
        : "共享按整台设备进行，远端接入后本机将暂时无法使用。",
      execute: async () => {
        const list = isStop ? await desktopAgent.stop(device.id) : await desktopAgent.share(device.id);
        setCenterLocalDevices(list);
        setSharedCount(list.filter((d) => d.state === "shared" || d.state === "attached").length);
        return isStop ? "已停止共享。" : "已开始共享。";
      }
    });
  }

  /** 从消息通知定位到对应页面与目标主机。 */
  function locateNotification(item: NotificationEntry) {
    setNotifOpen(false);
    setNotifications((prev) => prev.map((n) => (n.id === item.id ? { ...n, read: true } : n)));
    if (item.targetPage === "ports") {
      load("ports");
      return;
    }
    if (item.targetPage === "security") {
      openSecurityCenter("peers");
      return;
    }
    if (item.targetPage === "connect" && item.targetHost) {
      retryLookupHost(item.targetHost);
      return;
    }
    load(item.targetPage);
  }

  /** 统一设备中心打开时独立按 1000ms 单飞只读轮询本机与已明确选中的远程主机（离开/隐藏/弹窗即停）。 */
  const explicitRemoteHost = lastRemoteSnapshot?.host ?? "";
  useEffect(() => {
    const activeCenterPoll = Boolean(
      desktop &&
        status?.connected &&
        deviceCenterEnabled &&
        page === "ports" &&
        portsViewMode === "center" &&
        !busy &&
        !pending &&
        !waitingApproval &&
        !errorGuidance
    );
    if (!activeCenterPoll) {
      centerPollInFlightRef.current = false;
      return;
    }
    let alive = true;
    let timer: number | undefined;
    const canLocal = Boolean(status?.hostTool || status?.platform === "LINUX");

    async function pollCenterLists() {
      if (!alive || document.hidden || locked.current || centerPollInFlightRef.current) return;
      centerPollInFlightRef.current = true;
      try {
        const tasks: Promise<void>[] = [];
        if (canLocal) {
          tasks.push(
            desktopAgent.local().then((list) => {
              if (alive && !locked.current) {
                setCenterLocalDevices(list);
                setSharedCount(
                  list.filter((d) => d.state === "shared" || d.state === "attached").length
                );
                setCenterSourceErrors((prev) => (prev.local ? { ...prev, local: undefined } : prev));
              }
            }).catch((reason) => {
              if (alive && !locked.current) {
                const guidance = describeControlError(reason, { readOnly: true, source: "local" });
                setCenterLocalDevices([]);
                setCenterSourceErrors((prev) => ({
                  ...prev,
                  local: `无法读取本机 USB 设备列表：${guidance.title} ${guidance.actionHint}`
                }));
              }
            })
          );
        }
        if (explicitRemoteHost) {
          tasks.push(
            desktopAgent.remote(explicitRemoteHost).then((list) => {
              if (alive && !locked.current) {
                setLastRemoteSnapshot((prev) =>
                  prev && prev.host === explicitRemoteHost ? { host: explicitRemoteHost, devices: list } : prev
                );
                setCenterSourceErrors((prev) => (prev.remote ? { ...prev, remote: undefined } : prev));
              }
            }).catch((reason) => {
              const secErr = describeSecurityError(reason, {
                remote: true,
                readOnly: true,
                source: "remote"
              });
              if (alive && !locked.current) {
                const label = formatHostLabel(explicitRemoteHost);
                setCenterSourceErrors((prev) => ({
                  ...prev,
                  remote: `无法读取远程主机「${label}」：${secErr.title}`
                }));
              }
              if (
                alive &&
                (secErr.kind === "PAIR_REQUIRED" || secErr.kind === "ACCESS_DENIED")
              ) {
                setLastRemoteSnapshot((prev) =>
                  prev && prev.host === explicitRemoteHost ? null : prev
                );
              }
            })
          );
        }
        await Promise.all(tasks);
      } finally {
        centerPollInFlightRef.current = false;
        if (alive && !document.hidden) {
          timer = window.setTimeout(() => void pollCenterLists(), 1000);
        }
      }
    }

    function resume() {
      window.clearTimeout(timer);
      if (alive && !document.hidden) {
        void pollCenterLists();
      }
    }

    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      alive = false;
      centerPollInFlightRef.current = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [
    desktop,
    status?.connected,
    status?.hostTool,
    status?.platform,
    deviceCenterEnabled,
    page,
    portsViewMode,
    busy,
    pending,
    waitingApproval,
    errorGuidance,
    explicitRemoteHost
  ]);

  const unreadNotifCount = notifications.filter((n) => !n.read).length;
  const relayTrafficSummary = summarizeRelayTraffic(sessions);
  const unifiedGroups = deviceCenterEnabled
    ? buildUnifiedDevices({
        localDevices: centerLocalDevices,
        remoteSource: source || (isRelaySource ? queryHost : explicitRemoteHost),
        remoteDevices: page === "connect" && devices ? devices : lastRemoteSnapshot?.devices ?? [],
        favorites,
        sessions,
        ports: ports ?? [],
        computers: relay.computers,
        prefs: centerPrefs,
        query: centerQuery,
        scope: centerScope,
        snapshotAtMs: deviceCenter.snapshotAtMs,
        nowMs: deviceCenter.nowMs
      })
    : [];

  return (
    <div className="app-shell live-app">
      <aside className="sidebar" aria-label="主导航">
        <div className="brand">
          <div className="brand-mark">
            <BrandIcon />
          </div>
          <div>
            <div className="brand-title">LendUSB<AppVersion version={appVersion} compact /></div>
            <div className="brand-sub">局域网 USB 共享</div>
          </div>
        </div>

        <nav className="nav-list">
          {visiblePages.map((key) => {
            const badgeCount =
              key === "share"
                ? sharedCount
                : key === "ports"
                  ? portCount
                  : key === "security"
                    ? pendingSecurityCount
                    : 0;
            const showStatusDot = key === "status" && envNeedsAttention;
            return (
              <button
                type="button"
                key={key}
                className="nav-item"
                disabled={disabled}
                aria-current={key === page ? "page" : undefined}
                onClick={() => load(key)}
              >
                <LiveNavIcon page={key} />
                <span className="nav-label-full">{pages[key]}</span>
                <span className="nav-label-short">{shortPages[key]}</span>
                {badgeCount > 0 && (
                  <span
                    className={`nav-badge${key === "security" ? " pbs-nav-badge-alert" : ""}`}
                    aria-label={key === "security" ? `${badgeCount} 项待处理安全请求` : `${badgeCount} 项活跃`}
                  >
                    {badgeCount}
                  </span>
                )}
                {showStatusDot && (
                  <span className="nav-alert-dot" title="部分驱动或工具待配置" aria-label="环境待配置" />
                )}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-status-line">
            <span
              className={`status-dot ${status?.connected ? "is-ok" : busy ? "is-warn" : "is-danger"}`}
              aria-hidden="true"
            />
            <strong>{status?.connected ? "本地 Agent 已连接" : busy ? "正在探测…" : "未连接 Agent"}</strong>
          </div>
          <span className="sidebar-proto">
            {status?.trayActive
              ? "关闭窗口后在托盘运行"
              : status
                ? `${status.platform} · IPC v${status.protocolVersion}`
                : service.snapshot?.managed
                  ? "可在「运行状态」检查或启动服务"
                  : "请点击右上角刷新重试"}
          </span>
          {(securityEnabled || service.snapshot?.managed) && (
            <span className="sidebar-proto">
              {getServiceExitSummary(serviceExitPolicy, "sidebar")}
            </span>
          )}
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar" data-tauri-drag-region>
          <div className="topbar-left">
            <h1 className="page-title">{pages[page]}</h1>
            {!syncBar && lastSyncedAt && !busy && (
              <span className="topbar-sync" aria-label={`最近同步时间 ${lastSyncedAt}`}>
                已同步 {lastSyncedAt}
              </span>
            )}
          </div>
          <div className="topbar-right">
            <button
              type="button"
              className="btn btn-secondary"
              aria-label={`切换为${theme === "light" ? "深色" : "浅色"}主题`}
              onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            >
              <ThemeIcon theme={theme} />
              <span>{theme === "light" ? "深色" : "浅色"}</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={disabled}
              onClick={() => load(page, queryHost, page === "connect" ? peerPlatform : undefined)}
            >
              <RefreshIcon />
              <span>刷新</span>
            </button>
            {(deviceCenterEnabled || securityEnabled) && (
              <button
                type="button"
                className="btn btn-secondary"
                aria-label={`打开消息通知（${unreadNotifCount} 条未读）`}
                onClick={() => setNotifOpen(true)}
              >
                <span>{unreadNotifCount > 0 ? `通知 (${unreadNotifCount})` : "通知"}</span>
              </button>
            )}
            <About />
          </div>
        </header>

        {/* 0.2.0 静默刷新与断网状态条独立承载区，不阻塞主内容滚动与导航 */}
        {syncBar && <div className="v2-sync-slot">{syncBar}</div>}

        {/* 0.4.0 全局待处理配对与接入审批醒目提示条（非安全管理页显示，等待授权时禁用跳转，过期项自动剔除） */}
        {securityEnabled && page !== "security" && pendingSecurityCount > 0 && security.status && (
          <SecurityAttentionBanner
            pairingCount={activePairingCount}
            pendingCount={activePendingCount}
            disabled={disabled}
            onOpen={() => openSecurityCenter("peers")}
          />
        )}

        <div className="quickstart-page" aria-busy={Boolean(busy)}>
          {errorGuidance && !(page === "connect" && securityEnabled && (isLegacySource || (securityError && securityError.kind !== "OTHER"))) && (
            <div className="notice-box notice-danger error-banner" role="alert">
              <div className="error-banner-body">
                <strong className="notice-title">{maskRelayRefs(errorGuidance.title, relay.computers)}</strong>
                <span>{maskRelayRefs(errorGuidance.actionHint, relay.computers)}</span>
                {(errorGuidance.code || errorGuidance.detailId) && (
                  <span className="error-code-line mono">
                    {[errorGuidance.code, errorGuidance.detailId].filter(Boolean).join(" · ")}
                  </span>
                )}
              </div>
              <div className="error-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={disabled}
                  onClick={() =>
                    lookupHost
                      ? retryLookupHost(lookupHost)
                      : load(page, queryHost, page === "connect" ? peerPlatform : undefined)
                  }
                >
                  {lookupHost ? "重新查找设备" : "立即刷新"}
                </button>
                {errorGuidance.detailId && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() =>
                      handleCopyText(
                        `${errorGuidance.code ?? "ERROR"} · ${errorGuidance.detailId}`
                      )
                    }
                  >
                    {copiedValue.includes(errorGuidance.detailId) ? "已复制编号" : "复制诊断编号"}
                  </button>
                )}
              </div>
            </div>
          )}

          {busy && (
            <div className="notice-box notice-loading" role="status">
              <span className="loading-spinner" aria-hidden="true" />
              <span>{busy}</span>
            </div>
          )}

          {!busy && notice && (
            <div className="notice-box notice-success notice-dismissible" role="status">
              <div className="notice-success-text">
                <CheckIcon />
                <span>{maskRelayRefs(notice, relay.computers)}</span>
              </div>
              <button
                type="button"
                className="notice-close-btn"
                aria-label="关闭提示"
                onClick={() => setNotice("")}
              >
                <CloseIcon />
              </button>
            </div>
          )}

          <RecoveryPanel items={recovery.items} disabled={disabled || recovery.dismissing}
            getDeviceLabel={getRecoveryDeviceLabel}
            formatHostLabel={formatHostLabel}
            onRetry={retryLookupHost} onDismiss={recovery.dismiss} />
          {recovery.error && <p className="field-hint field-hint-danger" role="status">{recovery.error}</p>}

          {page === "share" && shareGuardedBlocked && (
            <div className="notice-box notice-warn" role="alert">
              <strong className="notice-title">端口隔离未就绪，不能新建本机共享</strong>
              <span>当前仍可停止已有共享、接入远端设备或前往「安全管理」撤销授权。</span>
            </div>
          )}

          {(page === "share" || page === "connect") && status && (
            <QuickStartView
              role={page}
              devices={devices}
              selectedId={selected}
              disabled={disabled}
              status={status}
              address={address}
              source={source}
              sourceLabel={sourceLabel}
              isRelaySource={isRelaySource}
              peerVersion={peerVersion}
              peerPlatform={peerPlatform}
              sdkOnly={sdkOnlyMode}
              noClient={noClient}
              recentHosts={recentHosts.filter(
                (host) =>
                  !memory.some((entry) => entry.host === host) &&
                  !favoriteHostItems.some((item) => item.host === host)
              )}
              favoriteHostsSlot={
                deviceCenterEnabled && favoriteHostItems.length > 0 ? (
                  <FavoriteHostsBar
                    items={favoriteHostItems}
                    disabled={disabled}
                    formatHostLabel={formatHostLabel}
                    onPickHost={retryLookupHost}
                  />
                ) : undefined
              }
              computersSlot={
                showConnectDiscoverySlots && relay.supported && relay.computers.length > 0 ? (
                  <MyComputersSection
                    computers={relay.computers}
                    probes={relay.probes}
                    disabled={disabled || relay.busy}
                    errorText={relay.computersError}
                    noticeText={relay.computersNotice}
                    onLookup={lookupFromComputer}
                    onProbe={(computer) => void relay.probePeer(computer.peer)}
                    onToggleFavorite={(computer) =>
                      void relay.updatePeer(computer, computer.alias, !computer.favorite)
                    }
                    onRename={(computer, alias) =>
                      void relay.updatePeer(computer, alias, computer.favorite)
                    }
                    onRevoke={(computer) =>
                      requestRevokePeer(computer.peer, formatComputerDisplayName(computer))
                    }
                  />
                ) : undefined
              }
              relayJoinSlot={
                showConnectDiscoverySlots && relay.supported ? (
                  <RelayJoinPanel
                    busy={relay.busy}
                    disabled={disabled}
                    errorText={relay.joinError}
                    noticeText={relay.joinNotice}
                    onJoin={(invite) => relay.join(invite)}
                  />
                ) : undefined
              }
              lastSyncedAt={lastSyncedAt}
              copiedValue={copiedValue}
              focusInputRef={focusInputRef}
              staleSync={sync.stale}
              requireSecurity={securityEnabled}
              serviceExitPolicy={serviceExitPolicy}
              disableStartShare={page === "share" && shareGuardedBlocked}
              disableStartShareReason="当前共享端口隔离未就绪，不能新建本机共享；仍可接入远端设备或撤销现有授权。"
              securityHintSlot={connectSecuritySlot}
              approvalWaitDeviceId={approvalWait.waitState?.id ?? ""}
              approvalWaitStatus={approvalWait.waitState?.status ?? null}
              onClearSource={page === "connect" ? () => editAddress("") : undefined}
              discoverySlot={showConnectDiscoverySlots ?
                discoverySlot ?? <Discovery localVersion={appVersion} requireSecurity={securityEnabled} disabled={disabled} pick={findHost} /> : undefined}
              recentSlot={showConnectDiscoverySlots ?
                recentSlot ?? (memory.length > 0 && <RecentDevicesList entries={memory} disabled={disabled}
                  onFillHost={findHost} onRename={(entry, alias) => saveMemory(renameDevice(memory, entry, alias))}
                  onForget={forgetDevice} />) : undefined}
              getDeviceDisplayAlias={resolveDeviceAlias}
              onCopyText={handleCopyText}
              onSelect={handleSelectDevice}
              onRequest={requestDevice}
              onPickRecentHost={findHost}
              onRemoveRecentHost={(host) => setRecentHosts(removeRecentHost(host))}
              onAddress={editAddress}
              onSearch={() => findHost(address)}
            />
          )}

          {page === "security" && securityEnabled && status && (
            <SecurityView
              status={security.status}
              localDevices={devices}
              section={securitySection}
              onSectionChange={setSecuritySection}
              openCodes={security.openCodes}
              nowMs={security.nowMs}
              busy={disabled || security.busy}
              errorText={
                security.actionError
                  ? `${security.actionError.title}：${security.actionError.actionHint}`
                  : security.pollError?.title || ""
              }
              noticeText={security.notice}
              copiedFingerprint={Boolean(security.status && copiedValue === security.status.fingerprint)}
              /* 策略行依赖本机共享清单。手动刷新与进入安全页一致，后台轮询仍只读取安全快照。 */
              onRefresh={() => load("security")}
              onOpenPairing={(host) => void security.openPairing(host)}
              onCancelPairing={(host) => void security.cancelPairing(host)}
              onClearOpenCode={security.clearOpenCode}
              onApprovePending={(item, policy) =>
                void security.setPolicy(item.peer, item.id, policy, item.name || item.busid)
              }
              onDenyPending={(item) =>
                void security.setPolicy(item.peer, item.id, "deny", item.name || item.busid)
              }
              onSetPolicy={(peer, id, policy, devLabel) =>
                void security.setPolicy(peer, id, policy, devLabel)
              }
              onRequestRevoke={requestRevokePeer}
              onRequestDisconnect={requestDisconnectSecuritySession}
              onTogglePause={(nextPaused) => void security.setPaused(nextPaused)}
              onToggleAutostart={(nextEnabled) => void security.setAutostart(nextEnabled)}
              onCopyFingerprint={handleCopyText}
              formatHostLabel={formatHostLabel}
              serviceExitPolicy={serviceExitPolicy}
              relaySettingsSlot={
                relay.supported ? (
                  <RelaySettingsPanel
                    status={relay.status}
                    activeInvite={relay.activeInvite}
                    inviteExpired={relay.inviteExpired}
                    nowMs={relay.nowMs}
                    busy={relay.busy}
                    disabled={disabled}
                    copiedInvite={Boolean(relay.activeInvite && copiedValue === "relay-invite")}
                    errorText={relay.settingsError}
                    noticeText={relay.settingsNotice}
                    onConfigure={(endpoint, key) => requestConfigureRelay(endpoint, key)}
                    onDisable={requestDisableRelay}
                    onCreateInvite={() => void relay.createInvite()}
                    onCancelInvite={() => void relay.cancelInvite()}
                    onCopyInvite={(invite) => handleCopyText(invite, "relay-invite")}
                    relayTestSupported={relay.relayTestSupported}
                    relayTesting={relay.relayTesting}
                    relayTestLatencyMs={relay.relayTestLatencyMs}
                    relayTestError={relay.relayTestError}
                    relayTraffic={relayTrafficSummary}
                    onTestRelay={() => void relay.testRelay()}
                  />
                ) : undefined
              }
            />
          )}

          {page === "ports" && status && (
            <>
              {deviceCenterEnabled && (
                <div className="pba-view-toggle">
                  <div className="segmented" role="group" aria-label="已接入设备视图切换">
                    <button
                      type="button"
                      className="seg-option"
                      aria-pressed={portsViewMode === "ports"}
                      onClick={() => setPortsViewMode("ports")}
                    >
                      已接入与收藏
                    </button>
                    <button
                      type="button"
                      className="seg-option"
                      aria-pressed={portsViewMode === "center"}
                      onClick={() => {
                        setPortsViewMode("center");
                      }}
                    >
                      统一设备中心
                    </button>
                  </div>
                </div>
              )}
              {deviceCenterEnabled && portsViewMode === "center" ? (
                <UnifiedDeviceCenter
                  groups={unifiedGroups}
                  sourceWarnings={Object.values(centerSourceErrors).filter((v): v is string => Boolean(v))}
                  query={centerQuery}
                  scope={centerScope}
                  selectedBatchUids={selectedBatchUids}
                  batchResults={batchResults}
                  disabled={disabled || deviceCenter.saving}
                  clientToolReady={Boolean(status.clientTool)}
                  hostToolReady={Boolean(status.hostTool)}
                  unreadCount={unreadNotifCount}
                  showNotificationsButton={false}
                  onQueryChange={setCenterQuery}
                  onScopeChange={setCenterScope}
                  onTogglePin={(aliasKey) => {
                    const exists = centerPrefs.pinnedKeys.includes(aliasKey);
                    updateCenterPrefs({
                      ...centerPrefs,
                      pinnedKeys: exists
                        ? centerPrefs.pinnedKeys.filter((k) => k !== aliasKey)
                        : [aliasKey, ...centerPrefs.pinnedKeys]
                    });
                  }}
                  onRename={(aliasKey, alias) => {
                    const nextAliases = { ...centerPrefs.aliases };
                    if (alias) nextAliases[aliasKey] = alias;
                    else delete nextAliases[aliasKey];
                    updateCenterPrefs({ ...centerPrefs, aliases: nextAliases });
                  }}
                  onToggleBatchSelect={(uid) => {
                    setSelectedBatchUids((prev) =>
                      prev.includes(uid) ? prev.filter((item) => item !== uid) : [...prev, uid]
                    );
                  }}
                  onBatchConnect={() => {
                    const items = unifiedGroups
                      .flatMap((g) => g.items)
                      .filter((i) => selectedBatchUids.includes(i.uid) && i.canBatchConnect);
                    startBatchOperation("connect", items);
                  }}
                  onBatchDisconnect={() => {
                    const items = unifiedGroups
                      .flatMap((g) => g.items)
                      .filter((i) => selectedBatchUids.includes(i.uid) && i.canBatchDisconnect);
                    startBatchOperation("disconnect", items);
                  }}
                  onOpenNotifications={() => setNotifOpen(true)}
                  onShareAction={requestCenterShareAction}
                  onConnectFavorite={(fav) => void requestFavoriteConnect(fav)}
                  onConnectRemote={(host, device) => {
                    const displayHost = formatHostLabel(host);
                    setPending({
                      label: "接入到本机",
                      tone: "primary",
                      meta: [
                        { label: "设备名称", value: device.name },
                        { label: "共享来源主机", value: displayHost, mono: !isRelayRefHost(host) },
                        { label: "接口编号", value: device.busid || "未知", mono: true }
                      ],
                      riskHints: getDeviceRiskHints(device, "connect"),
                      preservePortsOnFailure: true,
                      hostHint: host,
                      warning: "请仅接入来源可信的设备；接入后将通过加密隧道独占使用。",
                      execute: () => executeClaim(host, device, device.name)
                    });
                  }}
                  onDisconnectPort={requestDisconnect}
                  onCancelAutomation={(fav) => {
                    void deviceCenter.cancelAutomation(fav.key).then((next) => {
                      if (next) setNotice(`已停止 ${fav.name} 的本轮自动尝试，保留收藏与偏好。`);
                    });
                  }}
                  onOpenSecurity={() => openSecurityCenter("peers")}
                  onOpenLookup={(host) => {
                    if (host) retryLookupHost(host);
                    else load("connect");
                  }}
                  onClearBatchResults={() => setBatchResults([])}
                />
              ) : (
            <>
              <section className="surface-section">
                <div className="section-head">
                  <h2>连接到本机的 USB 设备</h2>
                  <p>断开前请先关闭正在使用设备的程序，存储设备请先安全卸载卷。</p>
                </div>
                {noClient && <div className="notice-box notice-warn">{noClient}</div>}
                {!showApprovalInFavorites && !showApprovalInReconnect && approvalPanel}
                {ports === null && sync.stale && (
                  <div className="quickstart-empty" role="status">
                    <strong>正在重新读取已接入端口</strong>
                    <span>上次自动同步未收到完整响应，请稍候或点击上方「刷新」核对当前连接。</span>
                  </div>
                )}
                {ports?.length === 0 && !(securityEnabled && reconnectItems.length > 0) && favorites.length === 0 && (
                  <div className="quickstart-empty" role="status">
                    <strong>当前尚未接入远程设备</strong>
                    <span>在另一台电脑开启共享后，可前往「接入远程设备」输入局域网地址查找并接入。</span>
                    <div>
                      <button
                        type="button"
                        className={`btn ${recovery.items.length > 0 ? "btn-secondary" : "btn-primary"}`}
                        disabled={disabled}
                        onClick={() => load("connect")}
                      >
                        前往接入远程设备
                      </button>
                    </div>
                  </div>
                )}
                {ports?.length === 0 && ((securityEnabled && reconnectItems.length > 0) || favorites.length > 0) && (
                  <div className="reconnect-empty-bar" role="status">
                    <span>当前没有已接入设备，可直接在下方重新接入或前往接入页查找其他电脑。</span>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={disabled}
                      onClick={() => load("connect")}
                    >
                      前往接入远程设备
                    </button>
                  </div>
                )}
                {ports && ports.length > 0 && (
                  <div className="policy-list">
                    {ports.map((port) => {
                      const remembered = port.host !== null ? findPortMemory(port) : undefined;
                      const session = deviceCenterEnabled ? findSessionForPort(port, sessions) : undefined;
                      const matchedFav = session ? favorites.find((item) => item.key === session.key) : undefined;
                      const topContent = (
                        <>
                          <div className="port-row-main">
                            <div className="port-row-title">
                              <strong className="mono">
                                {port.host === null ? "外部连接" : formatHostLabel(port.host)} · {port.busid}
                              </strong>
                              <span className={`status-cell ${port.host === null ? "status-neutral" : "status-ok"}`}>
                                {port.host === null ? "外部工具接入" : "已接入"}
                              </span>
                            </div>
                            <div className="policy-desc">
                              本机虚拟端口 {port.port}
                              {remembered
                                ? ` · 最近记录：${remembered.alias ? `${remembered.alias}（${remembered.name}）` : remembered.name}`
                                : session?.name
                                  ? ` · ${session.name}`
                                  : ""}
                            </div>
                          </div>
                          {port.host === null ? (
                            <span className="policy-desc">请使用原接入工具断开</span>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-danger"
                              disabled={disabled}
                              onClick={() => requestDisconnect(port)}
                            >
                              断开连接
                            </button>
                          )}
                        </>
                      );
                      if (session) {
                        return (
                          <div className="pbc-port-row" key={port.port}>
                            <div className="pbc-port-top">{topContent}</div>
                            <PortTelemetryStrip
                              session={session}
                              favorite={matchedFav}
                              expanded={expandedSessionKeys.includes(session.key)}
                              disabled={disabled || deviceCenter.saving}
                              onToggleExpand={() => toggleSessionExpand(session.key)}
                              onFavorite={() =>
                                void handleSaveFavorite(
                                  session.key,
                                  true,
                                  false,
                                  `已收藏 ${session.name || "该设备"}（默认关闭自动恢复）。`
                                )
                              }
                            />
                          </div>
                        );
                      }
                      return (
                        <div className="policy-row" key={port.port}>
                          {topContent}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {deviceCenterEnabled && favorites.length > 0 && (
                <FavoritesSection
                  favorites={favorites}
                  occupiedKeys={occupiedFavoriteKeys}
                  conflictKeys={favoriteConflictKeys}
                  waitingKey={waitingApproval ? waitingFavKey : ""}
                  waitingStatus={waitingApproval ? approvalWait.waitState?.status ?? null : null}
                  disabled={disabled || deviceCenter.saving}
                  clientToolReady={Boolean(status.clientTool)}
                  formatHostLabel={formatHostLabel}
                  onOpenDiagnostics={() => load("status")}
                  errorText={
                    deviceCenter.actionError
                      ? `${deviceCenter.actionError.title}：${deviceCenter.actionError.actionHint}`
                      : ""
                  }
                  approvalSlot={showApprovalInFavorites ? approvalPanel : undefined}
                  onConnect={(fav) => void requestFavoriteConnect(fav)}
                  onToggleAutoRecover={(fav, next) =>
                    void handleSaveFavorite(
                      fav.key,
                      true,
                      next,
                      next
                        ? `已开启 ${fav.name} 的断网自动恢复（仅异常断线时触发）。`
                        : `已关闭 ${fav.name} 的断网自动恢复。`
                    )
                  }
                  snapshotAtMs={deviceCenter.snapshotAtMs}
                  nowMs={deviceCenter.nowMs}
                  onUpdateAutomation={(prefs: FavoriteAutomationPrefs, fav) => {
                    void deviceCenter.setAutomation(prefs).then((next) => {
                      if (next) {
                        setNotice(`已保存 ${fav.name} 的自动接入设置（保存本身不会发起接入）。`);
                      }
                    });
                  }}
                  onCancelAutomation={(fav) => {
                    void deviceCenter.cancelAutomation(fav.key).then((next) => {
                      if (next) setNotice(`已停止 ${fav.name} 的本轮自动尝试，保留收藏与偏好。`);
                    });
                  }}
                  onRemove={requestRemoveFavorite}
                />
              )}

              {securityEnabled && reconnectItems.length > 0 && (
                <section className="surface-section reconnect-list-section" aria-label="可重新接入">
                  <div className="section-head">
                    <h2>可重新接入</h2>
                    <p>这些设备已断开。点「重新接入」可再次使用，退出应用后列表会清空。</p>
                  </div>
                  {showApprovalInReconnect && approvalPanel}
                  <div className="policy-list">
                    {reconnectItems.map((entry) => {
                      const alias = memory.find((item) => matchesDevice(item, entry.host, entry.device))?.alias ?? "";
                      const hasDistinctAlias = Boolean(alias && alias !== entry.device.name);
                      const isWaitingThis = Boolean(
                        waitingApproval &&
                          approvalWait.waitState?.host === entry.host &&
                          approvalWait.waitState?.id === entry.device.id
                      );
                      const actionLabel = isWaitingThis
                        ? approvalWait.waitState?.status === "resuming"
                          ? "正在接入…"
                          : approvalWait.waitState?.status === "cancelling"
                            ? "取消中…"
                            : "等待同意"
                        : "重新接入";
                      return (
                        <div className="policy-row" key={`${entry.host}-${entry.device.id}`}>
                          <div className="port-row-main">
                            <div className="port-row-title">
                              <strong>
                                {hasDistinctAlias ? `${alias}（${entry.device.name}）` : entry.device.name}
                              </strong>
                            </div>
                            <div className="policy-desc reconnect-meta">
                              <span className="mono">{formatHostLabel(entry.host)}</span>
                              <span> · 接口 </span>
                              <span className="mono">{entry.device.busid || "未知"}</span>
                              {entry.device.vidPid && (
                                <>
                                  <span> · </span>
                                  <span className="mono">{entry.device.vidPid}</span>
                                </>
                              )}
                            </div>
                          </div>
                          <div className="reconnect-row-actions">
                            <button
                              type="button"
                              className="btn btn-primary"
                              disabled={disabled || !status.clientTool}
                              onClick={() => requestReconnect(entry)}
                            >
                              {actionLabel}
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              disabled={disabled}
                              onClick={() => removeReconnectEntry(entry)}
                            >
                              移除
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
              )}
            </>
          )}

          {page === "status" &&
            (status ||
              (desktop &&
                !service.legacyUnsupported &&
                (service.snapshot || service.loading || service.errorText))) && (
            <div className="status-stack">
              {status &&
                (diagnosticsSlot ?? (
                  <Diagnostics
                    disabled={disabled}
                    canExportReport={deviceCenterEnabled}
                    refreshToken={diagRefreshToken}
                  />
                ))}
              <ServicePanel
                platform={status?.platform ?? ""}
                snapshot={service.snapshot}
                legacyUnsupported={service.legacyUnsupported}
                loading={service.loading}
                busy={service.busy}
                disabled={disabled}
                errorText={service.errorText}
                noticeText={service.noticeText}
                copiedCommand={Boolean(
                  copiedValue === ".\\lendusb.exe service install" ||
                    copiedValue === "lendusb service install"
                )}
                onRefresh={() => void refreshServiceAndSync()}
                onCopyCommand={(cmd) => handleCopyText(cmd)}
                onRequestControl={requestServiceControl}
                onRequestEnableRule={requestEnableUnattended}
                onDisableRule={handleDisableUnattended}
              />
              {status && roleSetupEnabled && (
                <LinuxRoleSetupPanel
                  hostTool={status.hostTool}
                  clientTool={status.clientTool}
                  busy={roleBusy}
                  disabled={disabled}
                  errorText={roleError}
                  noticeText={roleNotice}
                  onRequestConfigure={requestConfigureRoles}
                />
              )}
              {status && status.platform === "LINUX" && !roleSetupEnabled && (
                <section className="surface-section" aria-label="Linux 角色管理说明">
                  <div className="section-head">
                    <h2>Linux 角色状态</h2>
                    <p>当前未检测到角色管理组件，请通过安装包部署完整组件后配置。</p>
                  </div>
                </section>
              )}
              {status &&
                (sdkOnlyMode ? (
                  <section className="surface-section readiness-card">
                    <div className="readiness-head">
                      <h2>macOS SDK 验证模式</h2>
                      <span className="status-cell status-neutral">只读验证</span>
                    </div>
                    <p className="policy-desc">
                      当前支持局域网发现、配对授权、枚举已配对主机远程设备与环境诊断。透明挂载、驱动配置与断网自动恢复不在此平台提供。
                    </p>
                  </section>
                ) : (
                  <div className="readiness-grid">
                    <section className="surface-section readiness-card">
                      <div className="readiness-head">
                        <h2>作为共享电脑（主机）</h2>
                        <span className={`status-cell ${status.hostTool ? "status-ok" : "status-warn"}`}>
                          {status.hostTool ? "工具已就绪" : "待安装工具"}
                        </span>
                      </div>
                      <p className="policy-desc">
                        {status.hostTool
                          ? "已检测到本机共享工具，可前往「共享本机设备」开放 USB 外设。"
                          : roleSetupEnabled
                            ? "请在上方「Linux 角色安装与修复」中勾选并配置共享角色。"
                            : noHost}
                      </p>
                    </section>

                    <section className="surface-section readiness-card">
                      <div className="readiness-head">
                        <h2>作为接入电脑（客户端）</h2>
                        <span className={`status-cell ${status.clientTool ? "status-ok" : "status-warn"}`}>
                          {status.clientTool ? "工具已就绪" : "待安装工具"}
                        </span>
                      </div>
                      <p className="policy-desc">
                        {status.clientTool
                          ? "已检测到本机接入工具，可前往「接入远程设备」查找并挂载远端外设。"
                          : roleSetupEnabled
                            ? "请在上方「Linux 角色安装与修复」中勾选并配置接入角色。"
                            : noClient}
                      </p>
                    </section>
                  </div>
                ))}

              {status && (
                <section className="surface-section">
                  <div className="section-head">
                    <h2>本机环境详情</h2>
                    <p>检测到工具只表示找到了对应程序，驱动加载与权限以实际执行结果为准。</p>
                  </div>

                  <div className="policy-list">
                    <div className="policy-row">
                      <strong>LendUSB v{appVersion}</strong>
                      <span>
                        {status.trayActive
                          ? securityEnabled || service.snapshot?.managed
                            ? getServiceExitSummary(serviceExitPolicy, "status_detail")
                            : "关窗后在托盘运行。右键托盘图标可退出，已有 USB 连接会保留。"
                          : "关闭窗口后退出应用。"}
                      </span>
                    </div>
                    <div className="policy-row">
                      <strong>本地 Agent</strong>
                      <span className="mono">
                        {status.platform} · {status.resident ? "会话常驻" : "按需启动"} · IPC v{status.protocolVersion} · {status.endpoint}
                      </span>
                    </div>

                    <div className="policy-row policy-row-top">
                      <strong>局域网地址</strong>
                      <div className="status-ip-list">
                        {status.addresses.length ? (
                          status.addresses.map((ip) => {
                            const isCopied = copiedValue === ip;
                            return (
                              <div className="live-ip-row" key={ip}>
                                <span className="mono">{ip}</span>
                                <button
                                  type="button"
                                  className={`btn-copy ${isCopied ? "is-copied" : ""}`}
                                  aria-label={`复制局域网地址 ${ip}`}
                                  onClick={() => handleCopyText(ip)}
                                >
                                  {isCopied ? <CheckIcon /> : <CopyIcon />}
                                  <span>{isCopied ? "已复制" : "复制"}</span>
                                </button>
                              </div>
                            );
                          })
                        ) : (
                          <span>未检测到私网 IPv4</span>
                        )}
                      </div>
                    </div>

                    {sdkOnlyMode ? (
                      <div className="policy-row">
                        <strong>运行模式</strong>
                        <span className="status-cell status-neutral">
                          SDK 验证（不启用本机驱动与挂载）
                        </span>
                      </div>
                    ) : (
                      <>
                        <div className="policy-row">
                          <strong>共享工具</strong>
                          <span className={`status-cell ${status.hostTool ? "status-ok" : "status-warn"}`}>
                            {status.hostTool ? "已找到" : "未找到"}
                          </span>
                        </div>

                        <div className="policy-row">
                          <strong>接入工具</strong>
                          <span className={`status-cell ${status.clientTool ? "status-ok" : "status-warn"}`}>
                            {status.clientTool ? "已找到" : "未找到"}
                          </span>
                        </div>
                      </>
                    )}

                    {status.note && (
                      <div className="policy-row">
                        <strong>系统备注</strong>
                        <span>{status.note}</span>
                      </div>
                    )}
                  </div>

                  <div className="notice-box notice-warn">
                    {securityEnabled || service.snapshot?.managed
                      ? `${getServiceExitSummary(serviceExitPolicy, "status_notice")}；快捷操作支持键盘 1–${visiblePages.length} 切页、Ctrl/Cmd + K 聚焦输入、F5 刷新。`
                      : `仅在可信局域网使用。关闭 LendUSB 窗口不会自动停止共享或断开已接入的设备；快捷操作支持键盘 1–${visiblePages.length} 切页、Ctrl/Cmd + K 聚焦输入、F5 刷新。`}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </main>

      {pending && (
        <ConfirmAction
          action={pending}
          finish={(yes) => {
            const current = pending;
            setPending(null);
            if (yes) {
              void perform(
                "正在执行并核对系统状态…",
                current.execute,
                current.hostHint ?? (source || queryHost),
                {
                  preserveListOnApproval: current.preserveListOnApproval,
                  reconnect: current.reconnect,
                  preservePortsOnFailure: current.preservePortsOnFailure
                }
              );
            } else if (batchActiveRef.current) {
              const skippedEntry = current.label.includes("（第 ");
              if (skippedEntry) {
                const skipLabel = current.meta.find((m) => m.label === "设备名称")?.value ?? current.label;
                setBatchResults((prev) => [
                  {
                    uid: `skip-${Date.now()}-${prev.length}`,
                    label: skipLabel,
                    status: "skipped",
                    detail: "用户已取消本项"
                  },
                  ...prev
                ]);
                pushNotification({
                  id: `batch-skip:${skipLabel}:${Date.now()}`,
                  timeMs: Date.now(),
                  kind: "batch",
                  title: `批量操作已跳过：${skipLabel}`,
                  detail: "用户已取消本项",
                  targetPage: "ports"
                });
                window.setTimeout(advanceBatchQueue, 0);
              }
            }
          }}
        />
      )}

      <NotificationCenterPanel
        open={notifOpen}
        items={notifications}
        onClose={() => setNotifOpen(false)}
        onLocate={locateNotification}
        onMarkAllRead={() => setNotifications((prev) => prev.map((n) => ({ ...n, read: true })))}
        onClear={() => setNotifications([])}
      />
    </div>
  );
}
