/**
 * LendUSB 0.7.0 远程电脑与自建中继视图组件集。
 * 包含「我的电脑」（别名、星标收藏、主动探测、查找设备、撤销信任）、
 * 「中继服务与跨网邀请」配置面板以及接入页「通过邀请配对」面板。
 * 安全红线：绝不将 240.x.y.z 内部引用当作地址展示，访问密钥与邀请码仅驻留内存并在提交后立即清空。
 */
import { useEffect, useRef, useState } from "react";
import type { Computer, RelayInvite, RelayStatus } from "../services/desktopV7";
import type { PeerProbeEntry } from "../services/useRelay";
import {
  formatComputerDisplayName,
  formatConnectionPathLabel,
  formatProbePeerMeta,
  formatShortPeerId,
  isRelayRefHost,
  sortComputers,
  validatePeerAlias,
  validateRelayEndpoint,
  validateRelayInvite,
  validateRelayKey
} from "../utils/relayUx";
import { resolveDeadlineRemaining } from "../utils/securityUx";
import type { RelayTrafficSummary } from "../utils/automationUx";
import { formatBps, formatBytes, formatRttMs, formatUsbP95 } from "../utils/deviceCenterUx";
import { CheckIcon, CopyIcon } from "./Icons";
import "../styles/relay.css";
import "../styles/automation.css";

/** 「我的电脑」列表组件属性。 */
export interface MyComputersSectionProps {
  computers: Computer[];
  probes: Record<string, PeerProbeEntry>;
  disabled: boolean;
  errorText?: string;
  noticeText?: string;
  onLookup: (computer: Computer) => void;
  onProbe: (computer: Computer) => void;
  onToggleFavorite: (computer: Computer) => void;
  onRename: (computer: Computer, alias: string) => void;
  onRevoke: (computer: Computer) => void;
}

/**
 * 渲染已配对电脑列表（局域网与跨网中继统一管理）。
 * 在线状态严格来自主动探测结果，未检测保持「未检测」，失败提示不代表已撤销授权。
 */
export function MyComputersSection({
  computers,
  probes,
  disabled,
  errorText = "",
  noticeText = "",
  onLookup,
  onProbe,
  onToggleFavorite,
  onRename,
  onRevoke
}: MyComputersSectionProps) {
  const [editingPeer, setEditingPeer] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState("");
  const [aliasError, setAliasError] = useState("");

  if (computers.length === 0) return null;

  const sorted = sortComputers(computers);

  /** 进入某台电脑的别名内联编辑状态。 */
  function startRename(computer: Computer) {
    setEditingPeer(computer.peer);
    setAliasDraft(computer.alias);
    setAliasError("");
  }

  /** 提交别名校验并回传上层写入，空串代表清除自定义别名。 */
  function submitRename(computer: Computer) {
    const check = validatePeerAlias(aliasDraft);
    if (!check.valid) {
      setAliasError(check.message || "别名格式无效。");
      return;
    }
    setAliasError("");
    setEditingPeer(null);
    onRename(computer, check.normalized);
  }

  return (
    <section className="pbr7-section" aria-label="我的电脑">
      <div className="pbr7-head">
        <h3 className="pbr7-title">我的电脑</h3>
        <p className="pbr7-sub">已配对的局域网与跨网电脑；点「查找设备」只读取列表，不会自动接入。</p>
      </div>

      {errorText && (
        <p className="pbr7-feedback-error" role="alert">
          {errorText}
        </p>
      )}
      {!errorText && noticeText && (
        <p className="pbr7-feedback-ok" role="status">
          {noticeText}
        </p>
      )}

      <div className="pbr7-list" role="list">
        {sorted.map((computer) => {
          const displayName = formatComputerDisplayName(computer);
          const isRelayRef = isRelayRefHost(computer.host);
          const probe = probes[computer.peer];
          const probeState = probe?.state ?? "idle";
          const isEditing = editingPeer === computer.peer;
          const probeMeta =
            probeState === "online" && probe?.result
              ? formatProbePeerMeta(probe.result.platform, probe.result.appVersion)
              : "";
          const probePathLabel =
            probeState === "online" && probe?.result
              ? formatConnectionPathLabel(probe.result.path)
              : "";
          const safeSubtitleHost =
            !isRelayRef && computer.alias.trim() && computer.host ? computer.host : "";

          return (
            <div className="pbr7-row" role="listitem" key={computer.peer}>
              <div className="pbr7-row-identity">
                <button
                  type="button"
                  className={`pbr7-star-btn${computer.favorite ? " is-favorite" : ""}`}
                  aria-pressed={computer.favorite}
                  aria-label={computer.favorite ? `取消收藏 ${displayName}` : `收藏 ${displayName}`}
                  title={computer.favorite ? "取消收藏" : "星标收藏"}
                  disabled={disabled}
                  onClick={() => onToggleFavorite(computer)}
                >
                  {computer.favorite ? "★" : "☆"}
                </button>

                <div className="pbr7-row-main">
                <div className="pbr7-row-title-line">
                  <strong className="pbr7-computer-name">{displayName}</strong>
                  <span className="pbr7-meta" title={computer.peer}>
                    指纹 {formatShortPeerId(computer.peer)}
                  </span>
                  {computer.relay && <span className="pbr7-meta">已开通中继</span>}
                </div>

                {safeSubtitleHost && <div className="pbr7-meta">{safeSubtitleHost}</div>}

                <div className="pbr7-meta">
                  {probeState === "idle" && <span>状态：未检测</span>}
                  {probeState === "probing" && <span>正在探测连通性…</span>}
                  {probeState === "online" && probe?.result && (
                    <>
                      <span className="pbr7-meta-ok">在线</span>
                      {probePathLabel && (
                        <>
                          <span className="pbr7-meta-sep" aria-hidden="true">
                            ·
                          </span>
                          <span>{probePathLabel}</span>
                        </>
                      )}
                      <span className="pbr7-meta-sep" aria-hidden="true">
                        ·
                      </span>
                      <span>{Math.max(0, Math.round(probe.result.latencyMs))} ms</span>
                      {probeMeta && (
                        <>
                          <span className="pbr7-meta-sep" aria-hidden="true">
                            ·
                          </span>
                          <span>{probeMeta}</span>
                        </>
                      )}
                    </>
                  )}
                  {probeState === "error" && (
                    <span className="pbr7-meta-warn">
                      {probe?.errorText || "探测失败（不代表已撤销授权）"}
                    </span>
                  )}
                </div>

                {isEditing && (
                  <form
                    className="pbr7-rename-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      submitRename(computer);
                    }}
                  >
                    <input
                      type="text"
                      className="pbr7-input"
                      aria-label={`编辑 ${displayName} 的别名`}
                      placeholder="留空可清除别名，最多 40 字符"
                      maxLength={40}
                      value={aliasDraft}
                      disabled={disabled}
                      onChange={(event) => {
                        setAliasDraft(event.currentTarget.value);
                        if (aliasError) setAliasError("");
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          setEditingPeer(null);
                          setAliasError("");
                        }
                      }}
                    />
                    <button
                      type="submit"
                      className="btn btn-primary pbr7-btn-compact"
                      disabled={disabled}
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary pbr7-btn-compact"
                      disabled={disabled}
                      onClick={() => {
                        setEditingPeer(null);
                        setAliasError("");
                      }}
                    >
                      取消
                    </button>
                    {aliasError && (
                      <span className="pbr7-feedback-error" role="alert">
                        {aliasError}
                      </span>
                    )}
                  </form>
                )}
                </div>
              </div>

              <div className="pbr7-row-actions">
                <button
                  type="button"
                  className="btn btn-primary pbr7-btn-compact"
                  disabled={disabled}
                  onClick={() => onLookup(computer)}
                >
                  查找设备
                </button>
                <button
                  type="button"
                  className="btn btn-secondary pbr7-btn-compact"
                  disabled={disabled || probeState === "probing"}
                  onClick={() => onProbe(computer)}
                >
                  {probeState === "probing" ? "探测中…" : "探测"}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary pbr7-btn-compact"
                  disabled={disabled}
                  onClick={() => startRename(computer)}
                >
                  重命名
                </button>
                <button
                  type="button"
                  className="pbr7-danger-btn"
                  disabled={disabled}
                  onClick={() => onRevoke(computer)}
                >
                  撤销信任
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** 「中继服务与跨网邀请」配置面板属性（挂载于「安全管理 → 设置」）。 */
export interface RelaySettingsPanelProps {
  status: RelayStatus | null;
  activeInvite: RelayInvite | null;
  /** 邀请倒计时归零或后端回报过期后用于展示明确过期重发提示。 */
  inviteExpired?: boolean;
  nowMs: number;
  busy: boolean;
  disabled: boolean;
  copiedInvite?: boolean;
  errorText: string;
  noticeText: string;
  onConfigure: (endpoint: string, key: string) => void | Promise<boolean>;
  onDisable: () => void;
  onCreateInvite: () => void;
  onCancelInvite: () => void;
  onCopyInvite: (invite: string) => void;
  /** 0.8.0 可选独立中继连通性测试与分离流量/延迟统计。 */
  relayTestSupported?: boolean;
  relayTesting?: boolean;
  relayTestLatencyMs?: number | null;
  relayTestError?: string;
  relayTraffic?: RelayTrafficSummary;
  onTestRelay?: () => void;
}

/**
 * 渲染自建中继配置与 120 秒跨网一次性邀请面板。
 * 访问密钥输入框使用 password 且提交后立刻清空内存，状态快照绝不回显密钥。
 */
export function RelaySettingsPanel({
  status,
  activeInvite,
  inviteExpired = false,
  nowMs,
  busy,
  disabled,
  copiedInvite = false,
  errorText,
  noticeText,
  onConfigure,
  onDisable,
  onCreateInvite,
  onCancelInvite,
  onCopyInvite,
  relayTestSupported = false,
  relayTesting = false,
  relayTestLatencyMs = null,
  relayTestError = "",
  relayTraffic,
  onTestRelay
}: RelaySettingsPanelProps) {
  const [endpointDraft, setEndpointDraft] = useState(status?.endpoint ?? "");
  const [keyDraft, setKeyDraft] = useState("");
  const [localError, setLocalError] = useState("");
  const syncedEndpointRef = useRef(status?.endpoint ?? "");

  /* 远端快照首次载入或停用清空时同步地址输入框，保留用户正在编辑的草稿。 */
  useEffect(() => {
    const next = status?.endpoint ?? "";
    if (next !== syncedEndpointRef.current) {
      syncedEndpointRef.current = next;
      setEndpointDraft(next);
    }
  }, [status?.endpoint]);

  const effectiveInviteExpiresAt =
    activeInvite?.expiresAtMs ?? status?.inviteExpiresAtMs ?? null;
  const inviteRemaining = resolveDeadlineRemaining(effectiveInviteExpiresAt, nowMs);
  const hasLiveInvite = inviteRemaining !== null && inviteRemaining > 0;
  const canCreateInvite = Boolean(status?.registered && !busy && !disabled);

  /** 校验并在提交时立刻清空内存中的访问密钥输入值。 */
  async function handleSubmitConfig(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const epCheck = validateRelayEndpoint(endpointDraft);
    if (!epCheck.valid) {
      setLocalError(epCheck.message || "请输入有效的域名或 IPv4 加端口。");
      return;
    }
    const keyCheck = validateRelayKey(keyDraft);
    if (!keyCheck.valid) {
      setLocalError(keyCheck.message || "请输入 64 位小写十六进制访问密钥。");
      return;
    }
    const submittedKey = keyCheck.normalized;
    setLocalError("");
    setKeyDraft("");
    await onConfigure(epCheck.normalized, submittedKey);
  }

  return (
    <section className="pbr7-settings-card" aria-label="中继服务与跨网邀请">
      <div className="pbr7-head">
        <h2 className="pbr7-title">中继服务与跨网邀请</h2>
        <p className="pbr7-sub">
          局域网使用无需配置中继。异地使用时，请为两端填写相同的自建中继地址和访问密钥；跨网配对后仍需独立的设备审批。
        </p>
      </div>

      <div className="pbr7-status-line">
        <div>
          <strong>当前地址</strong>：{status?.endpoint || "未配置"}
          <span className="pbr7-meta-sep" aria-hidden="true">
            ·
          </span>
          <strong>登记状态</strong>：
          <span
            className={
              status?.registered
                ? "pbr7-meta-ok"
                : status?.endpoint
                  ? "pbr7-meta-warn"
                  : undefined
            }
          >
            {status?.registered ? "已登记" : status?.endpoint ? "等待登记" : "未配置"}
          </span>
        </div>
        {status?.endpoint && (
          <div className="pbr7-row-actions">
            {relayTestSupported && onTestRelay && (
              <button
                type="button"
                className="btn btn-secondary pbr7-btn-compact"
                disabled={busy || disabled || relayTesting}
                onClick={onTestRelay}
              >
                {relayTesting ? "测试中…" : "测试连通性"}
              </button>
            )}
            <button
              type="button"
              className="pbr7-danger-btn"
              disabled={busy || disabled}
              onClick={() => {
                setKeyDraft("");
                setLocalError("");
                onDisable();
              }}
            >
              停用中继
            </button>
          </div>
        )}
      </div>

      {relayTestLatencyMs !== null && !relayTestError && (
        <p className="pbr7-feedback-ok" role="status">
          中继认证握手成功，耗时 {relayTestLatencyMs} ms（未生成邀请）。
        </p>
      )}
      {relayTestError && (
        <p className="pbr7-feedback-error" role="alert">
          {relayTestError}
        </p>
      )}

      {relayTraffic && (relayTraffic.relayCount > 0 || relayTraffic.directCount > 0) && (
        <div className="pba-relay-metrics" role="region" aria-label="中继与直连流量延迟对照">
          <div className="pba-metric">
            <span className="pba-metric-label">中继实时速率</span>
            <span className="pba-metric-value">
              ↑ {formatBps(relayTraffic.relayUpBps)} · ↓ {formatBps(relayTraffic.relayDownBps)}
            </span>
          </div>
          <div className="pba-metric">
            <span className="pba-metric-label">中继累计流量</span>
            <span className="pba-metric-value">
              ↑ {formatBytes(relayTraffic.relayUpBytes)} · ↓ {formatBytes(relayTraffic.relayDownBytes)}
            </span>
          </div>
          <div className="pba-metric">
            <span className="pba-metric-label">活动路径</span>
            <span className="pba-metric-value">
              中继 {relayTraffic.relayCount} · 直连 {relayTraffic.directCount}
            </span>
          </div>
          <div className="pba-metric">
            <span className="pba-metric-label">直连 RTT</span>
            <span className="pba-metric-value">{formatRttMs(relayTraffic.directRttUs)}</span>
          </div>
          <div className="pba-metric">
            <span className="pba-metric-label">到中继 RTT</span>
            <span className="pba-metric-value">{formatRttMs(relayTraffic.relayRttUs)}</span>
          </div>
          <div className="pba-metric">
            <span className="pba-metric-label">USB P95</span>
            <span className="pba-metric-value">{formatUsbP95(relayTraffic.usbP95Us)}</span>
          </div>
        </div>
      )}

      <form className="pbr7-form" onSubmit={(event) => void handleSubmitConfig(event)}>
        <div className="pbr7-field-grid">
          <div className="pbr7-field">
            <label className="pbr7-label" htmlFor="pbr7-relay-endpoint">
              中继地址（域名或 IPv4:端口）
            </label>
            <input
              id="pbr7-relay-endpoint"
              type="text"
              className="pbr7-input pbr7-input-mono"
              autoComplete="off"
              placeholder="relay.example.com:43242"
              value={endpointDraft}
              disabled={busy || disabled}
              onChange={(event) => {
                setEndpointDraft(event.currentTarget.value);
                if (localError) setLocalError("");
              }}
            />
          </div>
          <div className="pbr7-field">
            <label className="pbr7-label" htmlFor="pbr7-relay-key">
              访问密钥（64 位小写十六进制）
            </label>
            <input
              id="pbr7-relay-key"
              type="password"
              className="pbr7-input pbr7-input-mono"
              autoComplete="new-password"
              placeholder="由本机 Agent 保存，提交后清空输入框"
              maxLength={64}
              value={keyDraft}
              disabled={busy || disabled}
              onChange={(event) => {
                setKeyDraft(event.currentTarget.value);
                if (localError) setLocalError("");
              }}
            />
          </div>
        </div>
        <div className="pbr7-form-actions">
          <button
            type="submit"
            className="btn btn-primary pbr7-btn-compact"
            disabled={busy || disabled || !endpointDraft.trim() || !keyDraft.trim()}
          >
            保存并启用中继
          </button>
        </div>
      </form>

      {(localError || errorText) && (
        <p className="pbr7-feedback-error" role="alert">
          {localError || errorText}
        </p>
      )}
      {!localError && !errorText && noticeText && (
        <p className="pbr7-feedback-ok" role="status">
          {noticeText}
        </p>
      )}

      <div className="pbr7-invite-block">
        <div className="pbr7-head-line">
          <strong className="pbr7-computer-name">限时跨网邀请</strong>
          {hasLiveInvite && inviteRemaining !== null && (
            <span
              className={`pbr7-countdown${inviteRemaining <= 15 ? " pbr7-countdown-urgent" : ""}`}
              role="timer"
            >
              剩余 {inviteRemaining} 秒
            </span>
          )}
          {!hasLiveInvite && inviteExpired && (
            <span className="pbr7-meta pbr7-meta-warn" role="status">
              已过期
            </span>
          )}
        </div>
        <p className="pbr7-sub">
          邀请单次有效且仅驻留内存；重新生成会替换旧邀请。请通过可信渠道发送给另一台电脑。
        </p>

        {!hasLiveInvite && inviteExpired && (
          <p className="pbr7-meta pbr7-meta-warn" role="status">
            上次生成的跨网邀请已过期，原文已从内存清除，请重新生成邀请。
          </p>
        )}

        {hasLiveInvite && activeInvite && (
          <div className="pbr7-invite-box" role="status" aria-label="当前有效跨网邀请">
            <span className="pbr7-invite-value">{activeInvite.invite}</span>
            <button
              type="button"
              className={`btn-copy${copiedInvite ? " is-copied" : ""}`}
              aria-label="复制跨网邀请"
              onClick={() => onCopyInvite(activeInvite.invite)}
            >
              {copiedInvite ? <CheckIcon /> : <CopyIcon />}
              <span>{copiedInvite ? "已复制" : "复制"}</span>
            </button>
          </div>
        )}

        {hasLiveInvite && !activeInvite && (
          <p className="pbr7-meta">
            当前存在未过期邀请；刷新页面不保留邀请原文，如需发送请重新生成。
          </p>
        )}

        <div className="pbr7-form-actions">
          <button
            type="button"
            className="btn btn-primary pbr7-btn-compact"
            disabled={!canCreateInvite}
            onClick={onCreateInvite}
          >
            {hasLiveInvite ? "重新生成邀请" : "生成跨网邀请"}
          </button>
          {hasLiveInvite && (
            <button
              type="button"
              className="pbr7-danger-btn"
              disabled={busy || disabled}
              onClick={onCancelInvite}
            >
              取消邀请
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

/** 接入页「通过邀请配对」面板属性。 */
export interface RelayJoinPanelProps {
  busy: boolean;
  disabled: boolean;
  errorText: string;
  noticeText: string;
  onJoin: (invite: string) => void | Promise<unknown>;
}

/**
 * 渲染一次性邀请粘贴配对入口（仅完成配对，绝不自动接入设备）。
 * 输入值在提交瞬间立刻从组件内存清空，不写入任何浏览器存储或 URL。
 */
export function RelayJoinPanel({
  busy,
  disabled,
  errorText,
  noticeText,
  onJoin
}: RelayJoinPanelProps) {
  const [inviteDraft, setInviteDraft] = useState("");
  const [localError, setLocalError] = useState("");

  const check = validateRelayInvite(inviteDraft);

  /** 提交邀请并在调用前立即清除本地内存中的输入值。 */
  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!check.valid) {
      setLocalError(check.message || "请输入完整的 LU7- 一次性邀请码。");
      return;
    }
    const submitted = check.normalized;
    setLocalError("");
    setInviteDraft("");
    await onJoin(submitted);
  }

  return (
    <section className="pbr7-section" aria-label="通过邀请配对">
      <div className="pbr7-head">
        <h3 className="pbr7-title">通过邀请配对</h3>
        <p className="pbr7-sub">
          粘贴对方生成的 LU7- 一次性邀请码即可完成跨网配对。配对后需在「我的电脑」单独查找设备，不会自动接入。
        </p>
      </div>
      <form className="pbr7-join-row" onSubmit={(event) => void handleSubmit(event)}>
        <input
          type="password"
          className="pbr7-input pbr7-input-mono"
          aria-label="粘贴跨网邀请码"
          autoComplete="off"
          placeholder="LU7-..."
          value={inviteDraft}
          disabled={busy || disabled}
          onChange={(event) => {
            setInviteDraft(event.currentTarget.value);
            if (localError) setLocalError("");
          }}
        />
        <button
          type="submit"
          className="btn btn-secondary pbr7-btn-compact"
          disabled={busy || disabled || !inviteDraft.trim()}
        >
          完成配对
        </button>
      </form>
      {(localError || errorText) && (
        <p className="pbr7-feedback-error" role="alert">
          {localError || errorText}
        </p>
      )}
      {!localError && !errorText && noticeText && (
        <p className="pbr7-feedback-ok" role="status">
          {noticeText}
        </p>
      )}
    </section>
  );
}
