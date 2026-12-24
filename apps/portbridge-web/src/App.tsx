/**
 * PortBridge 正式桌面入口。
 * 本机 Agent 是设备和虚拟端口的唯一数据源，浏览器环境下不模拟任何硬件能力。
 * 全局维护单请求同步锁，所有写操作须经结构化风险确认弹窗，失败后清空旧快照并给出可执行恢复指引。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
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
import { APP_VERSION, desktopV3, type RecoveryItem } from "./services/desktopV3";
import { useRecovery } from "./services/useRecovery";
import { RecentDevicesList } from "./components/RecentDevicesList";
import { SyncStatusBar } from "./components/SyncStatusBar";
import { Diagnostics, Discovery } from "./services/DesktopProbes";
import { matchesDevice, readMemory, rememberDevice, renameDevice, writeMemory, type DeviceMemory } from "./services/deviceMemory";
import { keepSelection } from "./services/liveSync";
import { useLiveSnapshots } from "./services/useLiveSnapshots";
import { desktopAgent, type ImportedPort, type PortRecord, type UsbDevice } from "./services/desktopAgent";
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

/** 正式桌面端四项核心导航页面定义，切换页面时不跨页复用已选设备。 */
const pages = {
  share: "共享本机设备",
  connect: "接入远程设备",
  ports: "已接入设备",
  status: "运行状态"
} as const;
type Page = keyof typeof pages;
const PAGE_ORDER: Page[] = ["share", "connect", "ports", "status"];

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
  execute: () => Promise<string>;
}

/** 按当前平台解释缺失的接入工具，不把工具存在当成驱动已加载。 */
function clientHint(status: TauriAgentIpcStatus): string {
  if (status.platform === "WINDOWS") {
    return "请在这台电脑安装 usbip-win2 和虚拟 USB 驱动，重启后刷新。仅安装 usbipd-win 可以共享，无法接入。";
  }
  if (status.platform === "LINUX") {
    return "请安装 usbip 工具并加载 vhci-hcd 模块，然后刷新。";
  }
  return "当前系统暂不支持原生 USB 接入。";
}

/** 按当前平台解释缺失的共享工具。 */
function hostHint(status: TauriAgentIpcStatus): string {
  if (status.platform === "WINDOWS") {
    return "请安装 usbipd-win 并确认其系统服务正在运行，需要时以管理员身份打开 PortBridge。";
  }
  if (status.platform === "LINUX") {
    return "请安装 usbip 工具，加载 usbip-host 内核模块并启动 usbipd 服务。";
  }
  return "当前系统暂不支持本机 USB 共享。";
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
  const source = page === "connect" && devices !== null && address.trim() === queryHost ? queryHost : "";
  const [recentHosts, setRecentHosts] = useState<string[]>(() => loadRecentHosts());
  const [memory, setMemory] = useState(() => readMemory());
  const [sync, setSync] = useState({message: "", stale: false});
  const [selected, setSelected] = useState("");
  const [pending, setPending] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState("");
  const [errorGuidance, setErrorGuidance] = useState<ErrorGuidance | null>(null);
  const [notice, setNotice] = useState("");
  const [lastSyncedAt, setLastSyncedAt] = useState("");
  const [copiedValue, setCopiedValue] = useState("");

  const locked = useRef(false);
  const copyTimer = useRef<number | null>(null);
  const focusInputRef = useRef<HTMLInputElement | null>(null);
  const desktop = isTauriEnvironment();
  const appVersion = status?.appVersion ?? APP_VERSION;
  const recovery = useRecovery(Boolean(status?.connected && status.resident), Boolean(busy || pending));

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

  /** 复制局域网地址或诊断编号到剪贴板，并展示 2 秒瞬态反馈。 */
  const handleCopyText = useCallback((value: string) => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard.writeText(value).then(() => {
      setCopiedValue(value);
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

  /* 刷新只跟踪用户打开的列表。弹窗或前台操作进行时旧结果立即失效。 */
  const canPoll = Boolean(desktop && status && !busy && !pending && !errorGuidance &&
    (page !== "share" || status.hostTool || status.platform === "LINUX") &&
    (page !== "ports" || status.clientTool) && (page !== "connect" || queryHost === address.trim()));
  useLiveSnapshots(page, queryHost, canPoll, snapshot => {
    if (locked.current) return;
    let message = sync.stale ? "已恢复读取，列表已更新。" : "";
    if (snapshot.kind === "status") {
      setStatus(snapshot.info);
    } else if (snapshot.kind === "ports") {
      if (ports && ports.some(old => !snapshot.list.some(p =>
        p.port === old.port && p.host === old.host && p.busid === old.busid))) {
        message = "有设备已断开或端口归属已改变，请核对当前连接。";
      }
      updatePorts(snapshot.list);
    } else {
      const id = keepSelection(selected, devices, snapshot.list);
      if (id !== selected) {
        setSelected("");
        message = "所选设备已移除或状态发生变化，请重新选择。";
      }
      if (snapshot.kind === "share") updateLocalDevices(snapshot.list);
      else setDevices(snapshot.list);
    }
    setLastSyncedAt(formatSyncTime(new Date()));
    if (message) {
      setNotice("");
      setSync({message, stale: false});
    }
  }, reason => {
    if (locked.current) return;
    setSelected("");
    setDevices(null);
    setPorts(null);
    if (page === "ports") setPortCount(0);
    if (page === "share") setSharedCount(0);
    if (page === "status") setStatus(info => info && {...info, connected: false});
    setNotice("");
    setLastSyncedAt("");
    setSync({message: describeControlError(reason).title + " 正在重试读取。", stale: true});
  });

  /** 在 React 重渲染之前同步上锁，避免同一事件循环重复发送请求。 */
  const perform = useCallback(async (label: string, task: () => Promise<string>) => {
    if (locked.current || !desktop) return;
    locked.current = true;
    setSync({message: "", stale: false});
    setBusy(label);
    setErrorGuidance(null);
    setNotice("");
    try {
      setNotice(await task());
    } catch (reason) {
      setDevices(null);
      setPorts(null);
      setLastSyncedAt("");
      setSharedCount(0);
      setPortCount(0);
      setSelected("");
      setErrorGuidance(describeControlError(reason));
    } finally {
      locked.current = false;
      setBusy("");
    }
  }, [desktop]);

  /** 地址改变必须清空旧列表。只有手动查找或刷新已查找的主机才发起远程请求。 */
  const load = useCallback((next: Page, host = "") => {
    if (locked.current) return;
    setPage(next);
    setSelected("");
    setDevices(null);
    setPorts(null);
    setQueryHost(next === "connect" ? host : "");
    setPeerVersion(null);
    void perform("正在读取设备与系统状态…", async () => {
      setStatus(null);
      const info = await getTauriAgentStatus();
      if (!info?.connected || info.protocolVersion !== 1) {
        throw new Error("Agent unavailable");
      }
      document.documentElement.classList.toggle("is-tauri-macos", info.platform === "MACOS");
      setStatus(info);
      if (next === "share" && (info.hostTool || info.platform === "LINUX")) {
        updateLocalDevices(await desktopAgent.local());
      } else if (next === "ports" && info.clientTool) {
        updatePorts(await desktopAgent.ports());
      } else if (next === "connect" && host) {
        /* 版本探测独立失败时继续显示 USB/IP 列表。只对用户已选择的目标发起请求。 */
        const [list, version] = await Promise.all([
          desktopAgent.remote(host), desktopV3.peerVersion(host).catch(() => null)
        ]);
        setPeerVersion(version);
        setDevices(list);
        setRecentHosts(saveRecentHost(host));
        setLastSyncedAt(formatSyncTime(new Date()));
      } else {
        setLastSyncedAt(formatSyncTime(new Date()));
      }
      return "";
    });
  }, [perform, updateLocalDevices, updatePorts]);

  useEffect(() => {
    /* 延迟到挂载完成，开发模式下的重复挂载不会同时启动两次探测。 */
    if (!desktop) return;
    const timer = window.setTimeout(() => load("share"), 0);
    return () => window.clearTimeout(timer);
  }, [desktop, load]);

  /** 全局桌面快捷键：弹窗打开或焦点在输入框内时自动屏蔽，避免干扰输入。 */
  useEffect(() => {
    if (!desktop) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (pending) return;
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
          load(page, queryHost);
        }
        return;
      }

      if (inEditable || event.ctrlKey || event.metaKey || event.altKey) return;
      const num = Number(event.key);
      if (num >= 1 && num <= PAGE_ORDER.length) {
        const nextPage = PAGE_ORDER[num - 1];
        if (nextPage && nextPage !== page && !locked.current) {
          event.preventDefault();
          load(nextPage);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [desktop, pending, page, queryHost, load]);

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
      setPending({
        label: "接入到本机",
        tone: "primary",
        meta: [...baseMeta, { label: "共享来源主机", value: source, mono: true }],
        riskHints: getDeviceRiskHints(device, "connect"),
        warning:
          "请仅接入来源可信的设备。接入后本机会加载对应驱动并接收整台设备输入，远端电脑将暂时无法使用它。原生 USB/IP 传输未加密。",
        execute: async () => {
          const imported = await desktopAgent.connect(source, device.id);
          updatePorts(imported);
          saveMemory(rememberDevice(memory, source, device));
          setDevices(null);
          setQueryHost("");
          setSelected("");
          setPage("ports");
          return `${displayLabel} 已接入本机，可在下方核对虚拟端口。`;
        }
      });
    } else if (page === "share" && device.state === "available" && device.allowed) {
      setPending({
        label: "开始共享",
        tone: "primary",
        meta: baseMeta,
        riskHints: getDeviceRiskHints(device, "share"),
        warning:
          "共享按整台设备进行，远端接入后本机将暂时无法使用该设备。能访问本机 TCP 3240 的局域网电脑都可能接入，直到你主动停止共享。",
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
    const meta: ConfirmationMetaItem[] = [
      ...(remembered
        ? [
            {
              label: "最近记录设备",
              value: remembered.alias ? `${remembered.alias}（${remembered.name}）` : remembered.name
            }
          ]
        : []),
      { label: "共享来源主机", value: port.host, mono: true },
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
        updatePorts(await desktopAgent.disconnect(port));
        return `已确认断开端口 ${port.port}（${port.host} · ${port.busid}）。`;
      }
    });
  }

  if (!desktop) {
    return (
      <main className="live-browser">
        <div className="brand-mark">
          <BrandIcon />
        </div>
        <h1>请打开 PortBridge 桌面版</h1>
        <p>浏览器无法使用本地 USB 驱动。请在电脑上启动 PortBridge，再选择共享或接入。</p>
      </main>
    );
  }

  const noClient = status && !status.clientTool ? clientHint(status) : "";
  const noHost = status && !status.hostTool ? hostHint(status) : "";
  const envNeedsAttention = Boolean(status && (!status.hostTool || !status.clientTool));
  const disabled = Boolean(busy || pending);

  /** 编辑地址即失效所有旧设备信息，避免把旧列表和新地址一起提交。 */
  function editAddress(value: string) {
    setAddress(value);
    setDevices(null);
    setQueryHost("");
    setSelected("");
    setErrorGuidance(null);
    setNotice("");
    setSync({message: "", stale: false});
  }

  /** 候选和历史地址均按当前网卡再校验，只读取远程列表，不能重放接入。 */
  function findHost(host: string) {
    if (locked.current || pending) return;
    const check = validatePrivateIpv4(host, status?.addresses);
    editAddress(check.normalized);
    if (check.valid) load("connect", check.normalized);
  }

  /** 删除同一主机的最后一条设备历史时同时删除被隐藏的最近地址。 */
  function forgetDevice(entry: DeviceMemory) {
    const next = memory.filter(item => item !== entry);
    if (!next.some(item => item.host === entry.host)) {
      setRecentHosts(removeRecentHost(entry.host));
    }
    saveMemory(next);
  }

  const syncBar = syncStatusSlot ?? (sync.message && (
    <SyncStatusBar message={sync.message} stale={sync.stale} disabled={disabled}
      onRefresh={() => load(page, queryHost)} />
  ));

  return (
    <div className="app-shell live-app">
      <aside className="sidebar" aria-label="主导航">
        <div className="brand">
          <div className="brand-mark">
            <BrandIcon />
          </div>
          <div>
            <div className="brand-title">PortBridge<AppVersion version={appVersion} compact /></div>
            <div className="brand-sub">局域网 USB 共享</div>
          </div>
        </div>

        <nav className="nav-list">
          {PAGE_ORDER.map((key) => {
            const badgeCount =
              key === "share" ? sharedCount : key === "ports" ? portCount : 0;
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
                <span>{pages[key]}</span>
                {badgeCount > 0 && (
                  <span className="nav-badge" aria-label={`${badgeCount} 项活跃`}>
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
            {status?.trayActive ? "关闭窗口后在托盘运行" : status ? `${status.platform} · IPC v${status.protocolVersion}` : "请点击右上角刷新重试"}
          </span>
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
              onClick={() => load(page, queryHost)}
            >
              <RefreshIcon />
              <span>刷新</span>
            </button>
          </div>
        </header>

        {/* 0.2.0 静默刷新与断网状态条独立承载区，不阻塞主内容滚动与导航 */}
        {syncBar && <div className="v2-sync-slot">{syncBar}</div>}

        <div className="quickstart-page" aria-busy={Boolean(busy)}>
          {errorGuidance && (
            <div className="notice-box notice-danger error-banner" role="alert">
              <div className="error-banner-body">
                <strong className="notice-title">{errorGuidance.title}</strong>
                <span>{errorGuidance.actionHint}</span>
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
                  onClick={() => load(page, queryHost)}
                >
                  立即刷新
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
                <span>{notice}</span>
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
            onRetry={findHost} onDismiss={recovery.dismiss} />
          {recovery.error && <p className="field-hint field-hint-danger" role="status">{recovery.error}</p>}

          {(page === "share" || page === "connect") && status && (
            <QuickStartView
              role={page}
              devices={devices}
              selectedId={selected}
              disabled={disabled}
              status={status}
              address={address}
              source={source}
              peerVersion={peerVersion}
              noClient={noClient}
              recentHosts={recentHosts.filter(host => !memory.some(entry => entry.host === host))}
              lastSyncedAt={lastSyncedAt}
              copiedValue={copiedValue}
              focusInputRef={focusInputRef}
              staleSync={sync.stale}
              onClearSource={page === "connect" ? () => editAddress("") : undefined}
              discoverySlot={page === "connect" && (!queryHost || Boolean(errorGuidance) || sync.stale) ?
                discoverySlot ?? <Discovery localVersion={appVersion} disabled={disabled} pick={findHost} /> : undefined}
              recentSlot={page === "connect" && (!queryHost || Boolean(errorGuidance) || sync.stale) ?
                recentSlot ?? (memory.length > 0 && <RecentDevicesList entries={memory} disabled={disabled}
                  onFillHost={findHost} onRename={(entry, alias) => saveMemory(renameDevice(memory, entry, alias))}
                  onForget={forgetDevice} />) : undefined}
              getDeviceDisplayAlias={resolveDeviceAlias}
              onCopyText={handleCopyText}
              onSelect={setSelected}
              onRequest={requestDevice}
              onPickRecentHost={findHost}
              onRemoveRecentHost={(host) => setRecentHosts(removeRecentHost(host))}
              onAddress={editAddress}
              onSearch={() => findHost(address)}
            />
          )}

          {page === "ports" && status && (
            <section className="surface-section">
              <div className="section-head">
                <h2>连接到本机的 USB 设备</h2>
                <p>断开前请先关闭正在使用设备的程序，存储设备请先安全卸载卷。</p>
              </div>
              {noClient && <div className="notice-box notice-warn">{noClient}</div>}
              {ports === null && sync.stale && (
                <div className="quickstart-empty" role="status">
                  <strong>正在重新读取已接入端口</strong>
                  <span>上次自动同步未收到完整响应，请稍候或点击上方「刷新」核对当前连接。</span>
                </div>
              )}
              {ports?.length === 0 && (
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
              {ports && ports.length > 0 && (
                <div className="policy-list">
                  {ports.map((port) => {
                    const remembered = port.host !== null ? findPortMemory(port) : undefined;
                    return (
                      <div className="policy-row" key={port.port}>
                        <div className="port-row-main">
                          <div className="port-row-title">
                            <strong className="mono">
                              {port.host ?? "外部连接"} · {port.busid}
                            </strong>
                            <span className={`status-cell ${port.host === null ? "status-neutral" : "status-ok"}`}>
                              {port.host === null ? "外部工具接入" : "已接入"}
                            </span>
                          </div>
                          <div className="policy-desc">
                            本机虚拟端口 {port.port}
                            {remembered
                              ? ` · 最近记录：${remembered.alias ? `${remembered.alias}（${remembered.name}）` : remembered.name}`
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
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {page === "status" && status && (
            <div className="status-stack">
              {diagnosticsSlot ?? <Diagnostics disabled={disabled} />}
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
                      : noClient}
                  </p>
                </section>
              </div>

              <section className="surface-section">
                <div className="section-head">
                  <h2>本机环境详情</h2>
                  <p>检测到工具只表示找到了对应程序，驱动加载与权限以实际执行结果为准。</p>
                </div>

                <div className="policy-list">
                  <div className="policy-row">
                    <strong>PortBridge v{appVersion}</strong>
                    <span>{status.trayActive ? "关窗后在托盘运行。右键托盘图标可退出，已有 USB 连接会保留。" : "关闭窗口后退出应用。"}</span>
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

                  {status.note && (
                    <div className="policy-row">
                      <strong>系统备注</strong>
                      <span>{status.note}</span>
                    </div>
                  )}
                </div>

                <div className="notice-box notice-warn">
                  仅在可信局域网使用。关闭 PortBridge 窗口不会自动停止共享或断开已接入的设备；快捷操作支持键盘 1–4 切页、Ctrl/Cmd + K 聚焦输入、F5 刷新。
                </div>
              </section>
            </div>
          )}
        </div>
      </main>

      {pending && (
        <ConfirmAction
          action={pending}
          finish={(yes) => {
            setPending(null);
            if (yes) void perform("正在执行并核对系统状态…", pending.execute);
          }}
        />
      )}
    </div>
  );
}
