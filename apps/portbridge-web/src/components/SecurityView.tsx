/**
 * LendUSB 0.4.0 Windows 安全共享 UI 组件集。
 * 包含全局待处理提示条（SecurityAttentionBanner）、接入页配对引导（PairAssistantPanel）
 * 以及包含「可信电脑 / 连接记录 / 设置」三个子视图的安全管理页（SecurityView）。
 * 所有临时 6 位配对码仅由父级内存状态传入展示，绝不持久化或写入日志。
 */
import { useState, type ReactNode } from "react";
import type { AccessPolicy, DeviceAccess, SecurityStatus } from "../services/desktopV4";
import type { UsbDevice } from "../services/desktopAgent";
import type { OpenPairingCode } from "../services/useSecurity";
import { getDeviceRiskHints } from "../utils/liveUx";
import {
  formatCountdown,
  formatFingerprint,
  formatPolicyLabel,
  formatSecurityEventAction,
  formatSecurityEventTime,
  getActivePairingHosts,
  getActivePendingItems,
  getEffectiveCodeExpiresAt,
  isValidPairingCode,
  resolveDeadlineRemaining,
  resolveSecurityDeviceName,
  resolveSecurityDeviceSubLabel,
  toRiskProbeDevice
} from "../utils/securityUx";
import { getServiceExitSummary, type ServiceExitPolicy } from "../utils/serviceUx";
import { CheckIcon, CopyIcon } from "./Icons";
import "../styles/security.css";

/** 安全管理页内部三个子视图枚举。 */
export type SecuritySection = "peers" | "events" | "settings";

/** 全局待处理提示条属性。 */
export interface SecurityAttentionBannerProps {
  pairingCount: number;
  pendingCount: number;
  /** 等待授权或前台操作锁定期间禁用跳转按钮。 */
  disabled?: boolean;
  onOpen: () => void;
}

/** 主界面醒目的待处理提示条，避免用户遗漏配对或设备接入审批请求。 */
export function SecurityAttentionBanner({
  pairingCount,
  pendingCount,
  disabled = false,
  onOpen
}: SecurityAttentionBannerProps) {
  const total = pairingCount + pendingCount;
  if (total <= 0) return null;

  const parts: string[] = [];
  if (pairingCount > 0) parts.push(`${pairingCount} 个配对申请`);
  if (pendingCount > 0) parts.push(`${pendingCount} 个设备接入审批`);

  return (
    <div className="pbs-attention-bar" role="alert" aria-label="有待处理的安全请求">
      <div className="pbs-attention-text">
        <span className="pbs-attention-title">待处理：{parts.join("，")}</span>
        <span className="pbs-attention-sub">
          请核对来源电脑与设备信息后再处理。未操作不会自动放行。
        </span>
      </div>
      <button
        type="button"
        className="btn btn-primary pbs-btn-compact"
        disabled={disabled}
        onClick={onOpen}
      >
        前往处理
      </button>
    </div>
  );
}

/** 接入页 B 端配对、自动等待授权、旧版审批、拒绝、暂停与升级引导模式。 */
export type PairAssistantMode =
  | "pair_required"
  | "relay_pair_required"
  | "waiting_approval"
  | "approval_required"
  | "approval_expired"
  | "access_denied"
  | "sharing_paused"
  | "security_unavailable"
  | "legacy_peer"
  | "ready_info";

/** PairAssistantPanel 属性定义（严禁传入或渲染审批票据 ticket）。 */
export interface PairAssistantPanelProps {
  host: string;
  /** 0.7.0 可选脱敏展示名，避免在配对或等待审批面板中裸露 240.x.y.z 内部引用。 */
  hostLabel?: string;
  mode: PairAssistantMode;
  requested: boolean;
  busy: boolean;
  errorText: string;
  /** 配对申请已发送等就地正向反馈文案。 */
  noticeText?: string;
  /** 可选脱敏诊断编号（例如 PAIR_REQUIRED · sec-pair），避免再重复显示顶部红框。 */
  diagCode?: string;
  /** 0.4.1 自动等待授权时的设备显示名、状态与剩余秒数。 */
  deviceLabel?: string;
  waitStatus?: "waiting" | "resuming" | "cancelling";
  /** 当前页面是否仍保留远端设备列表（保留时不展示冗余「重新查找」）。 */
  hasDeviceList?: boolean;
  /** 等待面板所在页面语境，默认接入页，本页重接时传 ports。 */
  context?: "connect" | "ports";
  /** 可选对端平台，用于区分旧版 Linux (< 0.6.0) 与旧版 Windows (< 0.4.0) 升级提示。 */
  peerPlatform?: "WINDOWS" | "LINUX" | "MACOS";
  /** macOS SDK 验证模式下精简 ready_info 提示。 */
  sdkOnly?: boolean;
  remainingSec?: number;
  onCancelWait?: () => void;
  onRequestPair: (host: string) => void;
  onSubmitCode: (host: string, code: string) => void;
  onRecheck: (host: string) => void;
  onClearHost?: () => void;
  onOpenSecurity?: () => void;
}

/** 接入页针对配对、自动等待授权、拒绝、暂停、旧版升级与安全服务异常的就地引导面板。 */
export function PairAssistantPanel({
  host,
  hostLabel = "",
  mode,
  requested,
  busy,
  errorText,
  noticeText = "",
  diagCode = "",
  deviceLabel = "",
  waitStatus = "waiting",
  hasDeviceList = false,
  context = "connect",
  peerPlatform,
  sdkOnly = false,
  remainingSec = 120,
  onCancelWait,
  onRequestPair,
  onSubmitCode,
  onRecheck,
  onClearHost,
  onOpenSecurity
}: PairAssistantPanelProps) {
  const [code, setCode] = useState("");
  const [showCodeForm, setShowCodeForm] = useState(requested);
  const displayHost = hostLabel || host;
  const codeFormOpen = requested || showCodeForm;
  const codeValid = isValidPairingCode(code.trim());

  if (mode === "ready_info") {
    return (
      <p className="pbs-inline-note" role="status">
        {sdkOnly
          ? "已启用加密验证；macOS 仅用于配对与枚举核对。"
          : "已启用强制加密与按设备授权。首次接入未授权设备时需在共享电脑同意。"}
      </p>
    );
  }

  if (mode === "legacy_peer") {
    const isOldLinux = peerPlatform === "LINUX";
    return (
      <section className="pbs-pair-panel pbs-pair-panel-warn" role="alert" aria-label="对端版本过低">
        <div className="pbs-pair-head">
          <h4 className="pbs-pair-title">
            {isOldLinux ? "对方 Linux 版本不支持加密安全共享" : "对方版本不支持 0.4 安全共享"}
          </h4>
          <p className="pbs-pair-desc">
            {isOldLinux
              ? `请先将 ${displayHost || "共享电脑"} 的 LendUSB 升级至 0.6.0 或以上版本后再配对接入；旧版 Linux 不支持加密互通，本机不会自动退回明文。`
              : `请先将 ${displayHost || "共享电脑"} 的 LendUSB 升级至 0.4.0 或以上版本后再配对接入；本机不会自动退回明文。`}
          </p>
        </div>
        <div className="pbs-pair-actions">
          {host && (
            <button
              type="button"
              className="btn btn-secondary pbs-btn-compact"
              disabled={busy}
              onClick={() => onRecheck(host)}
            >
              重新核对版本
            </button>
          )}
          {onClearHost && (
            <button
              type="button"
              className="btn btn-secondary pbs-btn-compact"
              disabled={busy}
              onClick={onClearHost}
            >
              更换电脑
            </button>
          )}
        </div>
      </section>
    );
  }

  if (mode === "waiting_approval") {
    const isResuming = waitStatus === "resuming";
    const isCancelling = waitStatus === "cancelling";
    return (
      <section className="pbs-pair-panel pbs-pair-panel-warn" role="status" aria-label="等待对方同意后自动接入">
        <div className="pbs-pair-head">
          <h4 className="pbs-pair-title">
            {isResuming
              ? "对方已同意，正在接入…"
              : isCancelling
                ? "正在取消接入申请…"
                : `等待对方同意接入${deviceLabel ? `：${deviceLabel}` : ""}`}
          </h4>
          <p className="pbs-pair-desc">
            {isResuming
              ? `正在建立加密隧道并回读 ${displayHost} 的接入端口，请稍候。`
              : context === "ports"
                ? `等待 ${displayHost} 在「安全管理」中同意，剩余 ${remainingSec} 秒。同意后将自动接入本机。`
                : `已保留当前设备列表。对方（${displayHost}）在「安全管理」同意后会自动接入本机，无需重新扫描；最长等待 ${remainingSec} 秒。`}
          </p>
        </div>
        {onCancelWait && (
          <div className="pbs-pair-actions">
            <button
              type="button"
              className="btn btn-secondary pbs-btn-compact"
              disabled={waitStatus !== "waiting"}
              onClick={onCancelWait}
            >
              {isCancelling ? "取消中…" : "取消"}
            </button>
          </div>
        )}
      </section>
    );
  }

  if (mode === "approval_required") {
    return (
      <section className="pbs-pair-panel pbs-pair-panel-warn" role="status" aria-label="等待对方同意接入">
        <div className="pbs-pair-head">
          <h4 className="pbs-pair-title">等待对方同意接入（旧版主机）</h4>
          <p className="pbs-pair-desc">
            接入申请已发送到 {displayHost}。请等待对方在「安全管理」中同意后直接点击右侧「接入到本机」，无需重新扫描或查找。建议将两端更新至 0.4.1 以支持同意后自动接入。
          </p>
        </div>
        {errorText && <p className="pbs-error-text">{errorText}</p>}
        {diagCode && <p className="pbs-inline-note pbs-mono">{diagCode}</p>}
        <div className="pbs-pair-actions">
          {onClearHost && (
            <button
              type="button"
              className="btn btn-secondary pbs-btn-compact"
              disabled={busy}
              onClick={onClearHost}
            >
              更换电脑
            </button>
          )}
        </div>
      </section>
    );
  }

  if (mode === "approval_expired") {
    return (
      <section className="pbs-pair-panel pbs-pair-panel-warn" role="alert" aria-label="授权等待已超时">
        <div className="pbs-pair-head">
          <h4 className="pbs-pair-title">授权等待已超时</h4>
          <p className="pbs-pair-desc">
            {errorText || "本次接入申请已超过 120 秒或已失效。请确认共享电脑在线后重新手动点击「接入到本机」，本机不会自动重放请求。"}
          </p>
          {diagCode && <p className="pbs-inline-note pbs-mono">{diagCode}</p>}
        </div>
        <div className="pbs-pair-actions">
          {host && !hasDeviceList && (
            <button
              type="button"
              className="btn btn-secondary pbs-btn-compact"
              disabled={busy}
              onClick={() => onRecheck(host)}
            >
              重新查找
            </button>
          )}
          {onClearHost && (
            <button
              type="button"
              className="btn btn-secondary pbs-btn-compact"
              disabled={busy}
              onClick={onClearHost}
            >
              更换电脑
            </button>
          )}
        </div>
      </section>
    );
  }

  if (mode === "access_denied") {
    return (
      <section className="pbs-pair-panel pbs-pair-panel-danger" role="alert" aria-label="对方已拒绝访问">
        <div className="pbs-pair-head">
          <h4 className="pbs-pair-title">对方已拒绝访问</h4>
          <p className="pbs-pair-desc">
            {errorText || "共享电脑已拒绝此设备的访问或该地址证书已变更；如需使用请联系共享电脑在「安全管理」核对授权后再手动重试。"}
          </p>
          {diagCode && <p className="pbs-inline-note pbs-mono">{diagCode}</p>}
        </div>
        <div className="pbs-pair-actions">
          {host && !hasDeviceList && (
            <button
              type="button"
              className="btn btn-secondary pbs-btn-compact"
              disabled={busy}
              onClick={() => onRecheck(host)}
            >
              重新查找
            </button>
          )}
          {onClearHost && (
            <button
              type="button"
              className="btn btn-secondary pbs-btn-compact"
              disabled={busy}
              onClick={onClearHost}
            >
              更换电脑
            </button>
          )}
        </div>
      </section>
    );
  }

  if (mode === "sharing_paused") {
    return (
      <section className="pbs-pair-panel pbs-pair-panel-warn" role="alert" aria-label="对方已暂停安全共享">
        <div className="pbs-pair-head">
          <h4 className="pbs-pair-title">对方已暂停安全共享</h4>
          <p className="pbs-pair-desc">
            {displayHost || "共享电脑"} 当前已暂停接受新的加密连接。请在对方恢复安全共享后再手动查找或接入；本机不会自动重放请求。
          </p>
          {diagCode && <p className="pbs-inline-note pbs-mono">{diagCode}</p>}
        </div>
        <div className="pbs-pair-actions">
          {host && (
            <button
              type="button"
              className="btn btn-secondary pbs-btn-compact"
              disabled={busy}
              onClick={() => onRecheck(host)}
            >
              重新查找
            </button>
          )}
          {onClearHost && (
            <button
              type="button"
              className="btn btn-secondary pbs-btn-compact"
              disabled={busy}
              onClick={onClearHost}
            >
              更换电脑
            </button>
          )}
        </div>
      </section>
    );
  }

  if (mode === "security_unavailable") {
    return (
      <section className="pbs-pair-panel pbs-pair-panel-danger" role="alert" aria-label="安全共享暂不可用">
        <div className="pbs-pair-head">
          <h4 className="pbs-pair-title">安全共享暂不可用</h4>
          <p className="pbs-pair-desc">
            {errorText || "安全监听或端口隔离未就绪，请检查本机与共享电脑状态；本机不会自动退回明文。"}
          </p>
          {diagCode && <p className="pbs-inline-note pbs-mono">{diagCode}</p>}
        </div>
        <div className="pbs-pair-actions">
          {onOpenSecurity && (
            <button
              type="button"
              className="btn btn-primary pbs-btn-compact"
              disabled={busy}
              onClick={onOpenSecurity}
            >
              打开安全管理
            </button>
          )}
          {host && (
            <button
              type="button"
              className="btn btn-secondary pbs-btn-compact"
              disabled={busy}
              onClick={() => onRecheck(host)}
            >
              重新查找
            </button>
          )}
        </div>
      </section>
    );
  }

  if (mode === "relay_pair_required") {
    return (
      <section className="pbs-pair-panel pbs-pair-panel-warn" role="alert" aria-label="中继电脑需要重新配对">
        <div className="pbs-pair-head">
          <h4 className="pbs-pair-title">
            {displayHost || "该中继电脑"} 已失效或被对方撤销信任
          </h4>
          <p className="pbs-pair-desc">
            请由对方重新生成 LU7- 跨网邀请，并在下方「通过邀请配对」完成重新配对；不会自动退回明文。
          </p>
          {diagCode && <p className="pbs-inline-note pbs-mono">{diagCode}</p>}
        </div>
        {onClearHost && (
          <div className="pbs-pair-actions">
            <button
              type="button"
              className="btn btn-secondary pbs-btn-compact"
              disabled={busy}
              onClick={onClearHost}
            >
              更换电脑
            </button>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="pbs-pair-panel" aria-label="配对共享电脑">
      <div className="pbs-pair-head">
        <h4 className="pbs-pair-title">与 {displayHost || "共享电脑"} 配对后才能查找和接入</h4>
        <p className="pbs-pair-desc">
          点击「申请配对」，然后在共享电脑「安全管理」中点击同意，将对方临时显示的 6 位配对码填入下方；本机不会自动退回明文。
        </p>
      </div>

      <div className="pbs-pair-actions">
        <button
          type="button"
          className={`btn pbs-btn-compact ${codeFormOpen ? "btn-secondary" : "btn-primary"}`}
          disabled={busy || !host}
          onClick={() => {
            setShowCodeForm(true);
            onRequestPair(host);
          }}
        >
          {requested ? "重新申请配对" : "申请配对"}
        </button>
        {!codeFormOpen && (
          <button
            type="button"
            className="btn btn-secondary pbs-btn-compact"
            disabled={busy}
            onClick={() => setShowCodeForm(true)}
          >
            我已拿到 6 位配对码
          </button>
        )}
      </div>

      {codeFormOpen && (
        <form
          className="pbs-pair-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!codeValid || busy || !host) return;
            const submitted = code.trim();
            setCode("");
            onSubmitCode(host, submitted);
          }}
        >
          <input
            type="text"
            className="pbs-code-input"
            aria-label="输入对方显示的 6 位配对码"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="6 位配对码"
            maxLength={6}
            value={code}
            disabled={busy}
            onChange={(event) => {
              const digits = event.currentTarget.value.replace(/\D/g, "").slice(0, 6);
              setCode(digits);
            }}
          />
          <button
            type="submit"
            className="btn btn-primary pbs-btn-compact"
            disabled={busy || !codeValid || !host}
          >
            验证并配对
          </button>
        </form>
      )}

      {noticeText && <p className="pbs-notice-text" role="status">{noticeText}</p>}
      {errorText && <p className="pbs-error-text" role="alert">{errorText}</p>}
      {diagCode && <p className="pbs-inline-note pbs-mono">{diagCode}</p>}
    </section>
  );
}

/** 安全管理视图属性定义。 */
export interface SecurityViewProps {
  status: SecurityStatus | null;
  localDevices: UsbDevice[] | null;
  section: SecuritySection;
  onSectionChange: (next: SecuritySection) => void;
  openCodes: Record<string, OpenPairingCode>;
  nowMs: number;
  busy: boolean;
  errorText: string;
  noticeText: string;
  copiedFingerprint: boolean;
  onRefresh: () => void;
  onOpenPairing: (host: string) => void;
  onCancelPairing: (host: string) => void;
  onClearOpenCode: (host: string) => void;
  onApprovePending: (item: DeviceAccess, policy: "once" | "always") => void;
  onDenyPending: (item: DeviceAccess) => void;
  onSetPolicy: (peer: string, id: string, policy: AccessPolicy, deviceLabel: string) => void;
  onRequestRevoke: (peer: string, hostLabel: string) => void;
  onRequestDisconnect: (item: DeviceAccess, deviceLabel: string) => void;
  onTogglePause: (nextPaused: boolean) => void;
  onToggleAutostart: (nextEnabled: boolean) => void;
  onCopyFingerprint: (fingerprint: string) => void;
  /** 0.7.0 可选主机展示标签映射函数，避免在可信电脑、审批与记录中裸露 240.x.y.z。 */
  formatHostLabel?: (host: string) => string;
  /** 0.7.0 挂载于「安全管理 → 设置」的中继服务与跨网邀请面板插槽。 */
  relaySettingsSlot?: ReactNode;
  /** 0.9.0 后台系统服务退出语义，与侧栏及共享页保持一致。 */
  serviceExitPolicy?: ServiceExitPolicy;
}

/** 渲染「安全管理」主视图（可信电脑 / 连接记录 / 设置）。 */
export function SecurityView({
  status,
  localDevices,
  section,
  onSectionChange,
  openCodes,
  nowMs,
  busy,
  errorText,
  noticeText,
  copiedFingerprint,
  onRefresh,
  onOpenPairing,
  onCancelPairing,
  onClearOpenCode,
  onApprovePending,
  onDenyPending,
  onSetPolicy,
  onRequestRevoke,
  onRequestDisconnect,
  onTogglePause,
  onToggleAutostart,
  onCopyFingerprint,
  formatHostLabel = (host) => host,
  relaySettingsSlot,
  serviceExitPolicy = "desktop"
}: SecurityViewProps) {
  if (!status) {
    return (
      <section className="pbs-section" aria-label="安全管理">
        <div className="pbs-section-head">
          <h2 className="pbs-section-title">安全管理</h2>
          <button type="button" className="btn btn-secondary pbs-btn-compact" disabled={busy} onClick={onRefresh}>
            重新读取
          </button>
        </div>
        {errorText ? (
          <div className="notice-box notice-danger" role="alert">
            <span>{errorText}</span>
          </div>
        ) : (
          <p className="pbs-empty" role="status">正在读取安全共享状态…</p>
        )}
      </section>
    );
  }

  /* 后端 events 已按新到旧返回，界面不再反转顺序。 */
  const recentEvents = status.events;
  const backendCodeHost = "codeHost" in status ? status.codeHost ?? null : undefined;

  /* 展示层保留后端当前列表（便于短暂窗口内呈现已过期禁用态），但待办计数严格只计未过期项。 */
  const displayedPairingHosts = Array.from(
    new Set([
      ...status.pairing,
      ...(status.codeHost && "codeExpiresAtMs" in status && typeof status.codeExpiresAtMs === "number"
        ? [status.codeHost]
        : Object.entries(openCodes)
            .filter(([host, item]) => item.expiresAt > nowMs && (backendCodeHost === undefined || backendCodeHost === host))
            .map(([host]) => host))
    ])
  );
  const activePairingHosts = getActivePairingHosts(status, openCodes, nowMs);
  const activePendingItems = getActivePendingItems(status, nowMs);
  /* 与 Agent 的 SET_POLICY 校验保持一致。allowed 表示能否发起共享，已共享时通常为 false。 */
  const sharedIds = new Set(
    localDevices?.filter((device) =>
      !device.forced && (device.state === "shared" || device.state === "attached")
    ).map((device) => device.id)
  );
  const urgentCount = activePairingHosts.length + activePendingItems.length;
  const hasPairingRows = displayedPairingHosts.length > 0;
  const hasPendingRows = status.pending.length > 0;
  const urgentSubtitle = hasPendingRows
    ? "请核对来源电脑和设备。批准「仅本次」后，对方有 60 秒完成接入。0.4.1 及以上版本自动继续本次接入，旧版需手动重试。"
    : "请核对来源电脑后再操作，到期后需重新发起。";
  const currentActiveCodeHost =
    "codeExpiresAtMs" in status
      ? (status.codeHost && (resolveDeadlineRemaining(status.codeExpiresAtMs, nowMs) ?? 0) > 0
          ? status.codeHost
          : null)
      : backendCodeHost !== undefined
        ? backendCodeHost
        : Object.entries(openCodes).find(([, item]) => item.expiresAt > nowMs)?.[0] ?? null;

  /** 按剩余秒数生成语义化倒计时样式类名。 */
  function countdownClass(remaining: number): string {
    if (remaining <= 0) return "pbs-countdown pbs-countdown-expired";
    if (remaining <= 15) return "pbs-countdown pbs-countdown-urgent";
    return "pbs-countdown";
  }

  return (
    <div className="pbs-stack">
      <div className="pbs-top-bar">
        <div className="segmented" role="group" aria-label="安全管理子视图">
          <button
            type="button"
            className="seg-option"
            aria-pressed={section === "peers"}
            onClick={() => onSectionChange("peers")}
          >
            可信电脑{urgentCount > 0 ? ` (${urgentCount})` : ""}
          </button>
          <button
            type="button"
            className="seg-option"
            aria-pressed={section === "events"}
            onClick={() => onSectionChange("events")}
          >
            连接记录
          </button>
          <button
            type="button"
            className="seg-option"
            aria-pressed={section === "settings"}
            onClick={() => onSectionChange("settings")}
          >
            设置
          </button>
        </div>

        <button
          type="button"
          className="btn btn-secondary pbs-btn-compact"
          disabled={busy}
          onClick={onRefresh}
        >
          刷新安全状态
        </button>
      </div>

      <div className="pbs-summary-strip" aria-label="安全共享当前状态">
        <div className="pbs-summary-meta">
          <span>
            <strong>加密监听</strong>：{status.listening ? "已开启" : "未开启"}
          </span>
          <span>
            <strong>端口隔离</strong>：{status.guarded ? "已就绪" : "未就绪"}
          </span>
          <span>
            <strong>安全共享</strong>：{status.paused ? "已暂停" : "运行中"}
          </span>
        </div>
        {section !== "settings" && (
          <div className="pbs-row-actions">
            <button
              type="button"
              className={`btn pbs-btn-compact ${status.paused ? "btn-primary" : "btn-secondary"}`}
              disabled={busy}
              onClick={() => onTogglePause(!status.paused)}
            >
              {status.paused ? "恢复安全共享" : "暂停安全共享"}
            </button>
          </div>
        )}
      </div>

      {!status.guarded && (
        <div className="notice-box notice-warn" role="alert">
          <strong className="notice-title">端口隔离未就绪，不能新建本机共享</strong>
          <span>
            为避免绕过加密保护，当前已禁止新建本机共享；仍可接入远端设备或撤销现有授权。
          </span>
        </div>
      )}

      {errorText && (
        <div className="notice-box notice-danger" role="alert">
          <span>{errorText}</span>
        </div>
      )}

      {!errorText && noticeText && (
        <div className="notice-box notice-success" role="status">
          <span>{noticeText}</span>
        </div>
      )}

      {section === "peers" && (
        <>
          {(hasPairingRows || hasPendingRows) && (
            <section className="pbs-section pbs-section-urgent" aria-label="待处理的配对与接入审批">
              <div className="pbs-section-head">
                <h2 className="pbs-section-title">待处理请求</h2>
                <p className="pbs-section-sub">{urgentSubtitle}</p>
              </div>

              <div className="pbs-list">
                {displayedPairingHosts.map((host) => {
                  const openItem = openCodes[host];
                  const codeExpiresAt = getEffectiveCodeExpiresAt(status, host, openCodes);
                  const codeRemaining = resolveDeadlineRemaining(codeExpiresAt, nowMs);
                  const reqRemaining = resolveDeadlineRemaining(status.pairingExpiresAtMs?.[host], nowMs);
                  const hasActiveCode = Boolean(codeRemaining !== null && codeRemaining > 0);
                  const hasCodeRecord = codeRemaining !== null;
                  const showLocalCodeValue = Boolean(
                    hasActiveCode &&
                    openItem &&
                    (backendCodeHost === undefined || backendCodeHost === host)
                  );
                  const codeExpired = Boolean(hasCodeRecord && codeRemaining === 0);
                  const reqExpired = Boolean(!hasCodeRecord && reqRemaining === 0);
                  const blockedByOtherCode = Boolean(currentActiveCodeHost && currentActiveCodeHost !== host);
                  /* Agent 在 PAIR_OPEN 后已移除原申请，临时码过期时不可重新生成，需移除后由对方重新发起。 */
                  const openDisabled = busy || blockedByOtherCode || reqExpired || codeExpired;
                  return (
                    <div className="pbs-row" key={`pair-${host}`}>
                      <div className="pbs-row-main">
                        <div className="pbs-row-title-line">
                          <span className="pbs-row-title">{hasCodeRecord ? "配对临时码" : "配对申请"}</span>
                          <span className="pbs-mono">{host}</span>
                          {hasCodeRecord && codeRemaining !== null && (
                            <span className={countdownClass(codeRemaining)} role="timer">
                              {codeRemaining > 0 ? `临时码剩余 ${formatCountdown(codeRemaining)}` : "临时码已过期"}
                            </span>
                          )}
                          {!hasCodeRecord && reqRemaining !== null && (
                            <span className={countdownClass(reqRemaining)} role="timer">
                              {reqRemaining > 0 ? `申请剩余 ${formatCountdown(reqRemaining)}` : "申请已过期"}
                            </span>
                          )}
                        </div>
                        <span className="pbs-row-meta">
                          {reqExpired
                            ? "该配对申请已过期，请对方重新发起配对申请。"
                            : codeExpired
                              ? "临时配对码已过期，请移除后由对方重新发起配对申请。"
                              : blockedByOtherCode
                                ? `请先取消当前 ${currentActiveCodeHost} 的配对码，再为该电脑生成新码。`
                                : "请确认这台电脑属于你或可信同事后再操作。"}
                        </span>
                        {showLocalCodeValue && openItem && codeRemaining !== null && (
                          <div className="pbs-temp-code-box" role="status" aria-label={`临时配对码 ${openItem.code}`}>
                            <div className="pbs-temp-code-group">
                              <span className="pbs-temp-code-value">{openItem.code}</span>
                              <span className="pbs-temp-code-hint">
                                仅在当前界面临时显示，到期自动清除。
                              </span>
                            </div>
                            <button
                              type="button"
                              className="btn btn-secondary pbs-btn-compact"
                              onClick={() => onClearOpenCode(host)}
                            >
                              隐藏配对码
                            </button>
                          </div>
                        )}
                        {hasActiveCode && !showLocalCodeValue && codeRemaining !== null && (
                          <div className="pbs-temp-code-box" role="status">
                            <div className="pbs-temp-code-group">
                              <span className="pbs-temp-code-hint">
                                刷新页面不会保留码值；如需重新查看请点击「重新生成」。
                              </span>
                            </div>
                          </div>
                        )}
                      </div>
                      <div className="pbs-row-actions">
                        <button
                          type="button"
                          className={`btn pbs-btn-compact ${hasActiveCode || blockedByOtherCode || reqExpired || codeExpired ? "btn-secondary" : "btn-primary"}`}
                          disabled={openDisabled}
                          onClick={() => onOpenPairing(host)}
                        >
                          {hasActiveCode ? "重新生成" : blockedByOtherCode ? "先取消旧码" : codeExpired ? "已过期" : "同意并显示配对码"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger pbs-btn-compact"
                          disabled={busy}
                          onClick={() => onCancelPairing(host)}
                        >
                          {reqExpired || codeExpired ? "移除" : "拒绝"}
                        </button>
                      </div>
                    </div>
                  );
                })}

                {status.pending.map((item) => {
                  const devLabel = resolveSecurityDeviceName(item.id, item.name, item.busid, localDevices);
                  const riskHints = getDeviceRiskHints(toRiskProbeDevice(item, localDevices), "share");
                  const pendingRemaining = resolveDeadlineRemaining(item.expiresAtMs, nowMs);
                  const pendingExpired = pendingRemaining === 0;
                  return (
                    <div className="pbs-row" key={`pending-${item.peer}-${item.id}`}>
                      <div className="pbs-row-main">
                        <div className="pbs-row-title-line">
                          <span className="pbs-row-title">接入审批：{devLabel}</span>
                          <span className="pbs-mono">{formatHostLabel(item.host)}</span>
                          {pendingRemaining !== null && (
                            <span className={countdownClass(pendingRemaining)} role="timer">
                              {pendingRemaining > 0 ? `剩余 ${formatCountdown(pendingRemaining)}` : "已过期"}
                            </span>
                          )}
                        </div>
                        <span className="pbs-row-meta">
                          接口 <span className="pbs-mono">{item.busid || "未知"}</span> · 指纹{" "}
                          <span className="pbs-mono" title={item.peer}>
                            {formatFingerprint(item.peer)}
                          </span>
                          {pendingExpired ? " · 已过期，请对方重新发起。" : ""}
                        </span>
                        {riskHints.map((hint) => (
                          <div
                            key={hint.title}
                            className={`notice-box ${hint.severity === "warn" ? "notice-warn" : "notice-info"}`}
                          >
                            <strong className="notice-title">{hint.title}</strong>
                            <span>{hint.detail}</span>
                          </div>
                        ))}
                      </div>
                      <div className="pbs-row-actions">
                        <button
                          type="button"
                          className="btn btn-primary pbs-btn-compact"
                          disabled={busy || pendingExpired}
                          onClick={() => onApprovePending(item, "once")}
                        >
                          仅本次
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary pbs-btn-compact"
                          disabled={busy || pendingExpired}
                          onClick={() => onApprovePending(item, "always")}
                        >
                          始终允许
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger pbs-btn-compact"
                          disabled={busy || pendingExpired}
                          onClick={() => onDenyPending(item)}
                        >
                          拒绝
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          <section className="pbs-section" aria-label="正在使用">
            <div className="pbs-section-head">
              <h2 className="pbs-section-title">正在使用</h2>
              <p className="pbs-section-sub">当前通过加密隧道连接本机设备的电脑。</p>
            </div>
            {status.active.length === 0 ? (
              <p className="pbs-empty">当前没有远端电脑在使用本机共享设备。</p>
            ) : (
              <div className="pbs-list">
                {status.active.map((item) => {
                  const devLabel = resolveSecurityDeviceName(item.id, item.name, item.busid, localDevices);
                  return (
                    <div className="pbs-row" key={`active-${item.peer}-${item.id}`}>
                      <div className="pbs-row-main">
                        <div className="pbs-row-title-line">
                          <span className="pbs-row-title">{devLabel}</span>
                          <span className="pbs-mono">{formatHostLabel(item.host)}</span>
                        </div>
                        <span className="pbs-row-meta">
                          接口 <span className="pbs-mono">{item.busid || "未知"}</span> · 指纹{" "}
                          <span className="pbs-mono" title={item.peer}>
                            {formatFingerprint(item.peer)}
                          </span>
                        </span>
                      </div>
                      <div className="pbs-row-actions">
                        <button
                          type="button"
                          className="btn btn-danger pbs-btn-compact"
                          disabled={busy}
                          onClick={() => onRequestDisconnect(item, devLabel)}
                        >
                          断开
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="pbs-section" aria-label="已信任电脑">
            <div className="pbs-section-head">
              <h2 className="pbs-section-title">已信任电脑</h2>
              <p className="pbs-section-sub">默认每次询问。可为每台电脑单独设置各共享设备的权限。</p>
            </div>
            {status.peers.length === 0 ? (
              <p className="pbs-empty">
                尚未配对任何电脑。在另一台电脑打开「接入远程设备」并申请配对即可开始。
              </p>
            ) : (
              <div className="pbs-list">
                {status.peers.map((peerItem) => {
                  /* 默认策略不会写入快照。先列出可授权设备，再保留离线设备已有的规则供收回。 */
                  const deviceIds = [...new Set([...sharedIds, ...Object.keys(peerItem.policies)])];
                  const peerHostDisplay = peerItem.host ? formatHostLabel(peerItem.host) : "未知地址";
                  return (
                    <div className="pbs-row" key={peerItem.peer}>
                      <div className="pbs-row-main">
                        <div className="pbs-row-title-line">
                          <span className="pbs-row-title pbs-mono">{peerHostDisplay}</span>
                          <span className="pbs-row-meta pbs-mono" title={peerItem.peer}>
                            指纹 {formatFingerprint(peerItem.peer)}
                          </span>
                        </div>

                        {deviceIds.length === 0 ? (
                          <span className="pbs-row-meta">暂无可授权的设备。请先在「共享本机设备」中开始共享。</span>
                        ) : (
                          <div className="pbs-peer-policies">
                            {deviceIds.map((deviceId) => {
                              const policy = peerItem.policies[deviceId] ?? "ask";
                              const devLabel = resolveSecurityDeviceName(deviceId, undefined, undefined, localDevices);
                              const devSubLabel = resolveSecurityDeviceSubLabel(deviceId, localDevices);
                              const onceRemaining =
                                policy === "once"
                                  ? resolveDeadlineRemaining(peerItem.onceExpiresAtMs?.[deviceId], nowMs)
                                  : null;
                              return (
                                <div className="pbs-policy-item" key={`${peerItem.peer}-${deviceId}`}>
                                  <div className="pbs-policy-device">
                                    <span>{devLabel}</span>
                                    <span className="pbs-policy-id" title={deviceId}>
                                      {devSubLabel}
                                      {!sharedIds.has(deviceId) && " · 当前不可新增授权"}
                                    </span>
                                  </div>
                                  <div className="pbs-policy-controls">
                                    {onceRemaining !== null && (
                                      <span className={countdownClass(onceRemaining)} role="timer">
                                        {onceRemaining > 0
                                          ? `已批准 · 剩余 ${formatCountdown(onceRemaining)}`
                                          : "单次许可已过期"}
                                      </span>
                                    )}
                                    <select
                                      className="pbs-select"
                                      aria-label={`设置 ${peerItem.host ? peerHostDisplay : formatFingerprint(peerItem.peer)} 对 ${devLabel}（${devSubLabel}）的授权策略`}
                                      value={policy}
                                      disabled={busy}
                                      onChange={(event) =>
                                        onSetPolicy(
                                          peerItem.peer,
                                          deviceId,
                                          event.currentTarget.value as AccessPolicy,
                                          devLabel
                                        )
                                      }
                                    >
                                      <option value="ask">{formatPolicyLabel("ask")}</option>
                                      {policy === "once" && (
                                        <option value="once">{onceRemaining === null ? formatPolicyLabel("once") : "仅本次"}</option>
                                      )}
                                      <option value="always" disabled={!sharedIds.has(deviceId)}>
                                        {formatPolicyLabel("always")}
                                      </option>
                                      <option value="deny">{formatPolicyLabel("deny")}</option>
                                    </select>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="pbs-row-actions">
                        <button
                          type="button"
                          className="btn btn-danger pbs-btn-compact"
                          disabled={busy}
                          onClick={() => onRequestRevoke(peerItem.peer, peerItem.host ? peerHostDisplay : formatFingerprint(peerItem.peer))}
                        >
                          撤销信任
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {section === "events" && (
        <section className="pbs-section" aria-label="连接记录">
          <div className="pbs-section-head">
            <h2 className="pbs-section-title">连接记录</h2>
            <p className="pbs-section-sub">仅展示脱敏后的配对、授权与连接活动记录，不含配对码。</p>
          </div>
          {recentEvents.length === 0 ? (
            <p className="pbs-empty">暂无连接记录。</p>
          ) : (
            <div className="pbs-list" role="list">
              {recentEvents.map((ev, index) => (
                <div className="pbs-event-row" role="listitem" key={`${ev.time}-${ev.action}-${ev.host}-${index}`}>
                  <span className="pbs-event-time">{formatSecurityEventTime(ev.time)}</span>
                  <span className="pbs-event-action">{formatSecurityEventAction(ev.action)}</span>
                  <span className="pbs-event-target">
                    {[ev.host ? formatHostLabel(ev.host) : "本机", ev.busid ? `接口 ${ev.busid}` : ""].filter(Boolean).join(" · ")}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {section === "settings" && (
        <>
          {relaySettingsSlot}
          <section className="pbs-section" aria-label="安全设置">
          <div className="pbs-section-head">
            <h2 className="pbs-section-title">设置</h2>
            <p className="pbs-section-sub">管理安全共享暂停状态、开机自启与本机证书指纹。</p>
          </div>

          <div className="pbs-list">
            <div className="pbs-setting-row">
              <div className="pbs-setting-main">
                <strong className="pbs-row-title">安全共享开关</strong>
                <span className="pbs-row-meta">
                  当前：{status.paused ? "已暂停" : "运行中"}。暂停会结束当前加密会话，但不会撤销已有系统绑定，并阻止新的加密连接。
                </span>
              </div>
              <button
                type="button"
                className={`btn pbs-btn-compact ${status.paused ? "btn-primary" : "btn-secondary"}`}
                disabled={busy}
                onClick={() => onTogglePause(!status.paused)}
              >
                {status.paused ? "恢复安全共享" : "暂停安全共享"}
              </button>
            </div>

            <div className="pbs-setting-row">
              <div className="pbs-setting-main">
                <strong className="pbs-row-title">登录自启</strong>
                <span className="pbs-row-meta">
                  登录后自动启动 LendUSB 常驻托盘服务，便于随时接收配对与审批提示。
                </span>
              </div>
              <label className="pbs-switch-label">
                <input
                  type="checkbox"
                  role="switch"
                  className="pbs-switch-input"
                  checked={status.autostart}
                  disabled={busy}
                  onChange={(event) => onToggleAutostart(event.currentTarget.checked)}
                />
                <span>{status.autostart ? "已开启" : "已关闭"}</span>
              </label>
            </div>

            <div className="pbs-setting-row">
              <div className="pbs-setting-main">
                <strong className="pbs-row-title">本机证书指纹</strong>
                <span className="pbs-row-meta pbs-mono" title={status.fingerprint}>
                  {formatFingerprint(status.fingerprint)}
                </span>
              </div>
              <button
                type="button"
                className={`btn-copy ${copiedFingerprint ? "is-copied" : ""}`}
                aria-label="复制本机证书指纹"
                onClick={() => onCopyFingerprint(status.fingerprint)}
              >
                {copiedFingerprint ? <CheckIcon /> : <CopyIcon />}
                <span>{copiedFingerprint ? "已复制" : "复制"}</span>
              </button>
            </div>

            <div className="pbs-setting-row">
              <div className="pbs-setting-main">
                <strong className="pbs-row-title">端口隔离与监听</strong>
                <span className="pbs-row-meta">
                  加密监听：{status.listening ? "已开启" : "未开启"} · 端口隔离：{status.guarded ? "已就绪" : "未就绪"}。
                  {!status.guarded
                    ? " 当前不能新建本机共享，仍可接入远端设备或撤销现有授权。"
                    : ""}
                </span>
              </div>
            </div>
          </div>

          <div className="notice-box notice-info">
            <strong className="notice-title">退出说明</strong>
            <span>{getServiceExitSummary(serviceExitPolicy, "security")}</span>
          </div>
        </section>
        </>
      )}
    </div>
  );
}
