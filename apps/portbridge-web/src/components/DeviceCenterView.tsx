/**
 * LendUSB 0.5.0 设备收藏、实时连接质量与常用地址视图组件集。
 * 遵循简洁易懂与三档字号原则，所有写操作回调交由上层 App 经 Agent 执行，不填假监控数据。
 */
import type { ReactNode } from "react";
import type { SavedDevice, TransferSession } from "../services/desktopV5";
import { hasFavoriteAutomationFields, type FavoriteAutomationPrefs } from "../services/desktopV8";
import {
  automationTone,
  canCancelAutomation,
  formatAutomationLabel,
  formatRetryCountdown,
  resolveLiveRetryInMs
} from "../utils/automationUx";
import { getDeviceRiskHints } from "../utils/liveUx";
import {
  describeNetworkQuality,
  formatBps,
  formatBytes,
  formatDuration,
  formatRttMs,
  formatSavedStateLabel,
  formatUsbP95,
  savedStateTone,
  toRiskProbeFromSaved,
  type FavoriteHostSummary
} from "../utils/deviceCenterUx";
import "../styles/deviceCenter.css";

/** 已接入设备行内监控条属性（已收藏仅作只读展示，取消收藏统一收口至收藏列表）。 */
export interface PortTelemetryStripProps {
  session: TransferSession;
  favorite: SavedDevice | undefined;
  expanded: boolean;
  disabled: boolean;
  onToggleExpand: () => void;
  onFavorite: () => void;
}

/** 渲染已接入设备行内实时速率/加密/中断摘要及按需展开的传输详情。 */
export function PortTelemetryStrip({
  session,
  favorite,
  expanded,
  disabled,
  onToggleExpand,
  onFavorite
}: PortTelemetryStripProps) {
  const isFav = Boolean(favorite);
  const isRelay = session.path === "relay";
  const pathLabel = session.path === "relay" ? "中继" : session.path === "direct" ? "直连" : "";
  const quality = describeNetworkQuality(session.rttUs);
  return (
    <>
      <div className="pbc-telemetry-strip">
        <div className="pbc-telemetry-summary">
          <span>↑ {formatBps(session.upBps)}</span>
          <span className="pbc-telemetry-sep" aria-hidden="true">·</span>
          <span>↓ {formatBps(session.downBps)}</span>
          <span className="pbc-telemetry-sep" aria-hidden="true">·</span>
          <span>已连 {formatDuration(session.elapsedMs)}</span>
          <span className="pbc-telemetry-sep" aria-hidden="true">·</span>
          <span>{session.encrypted ? "加密" : "未加密"}</span>
          {pathLabel && (
            <>
              <span className="pbc-telemetry-sep" aria-hidden="true">·</span>
              <span>{pathLabel}</span>
            </>
          )}
          <span className="pbc-telemetry-sep" aria-hidden="true">·</span>
          <span className={quality.tone === "warn" ? "pbc-telemetry-warn" : undefined}>
            {quality.label}
          </span>
          {session.interruptions > 0 && (
            <>
              <span className="pbc-telemetry-sep" aria-hidden="true">·</span>
              <span className="pbc-telemetry-warn">中断 {session.interruptions} 次</span>
            </>
          )}
        </div>
        <div className="pbc-telemetry-actions">
          <button
            type="button"
            className="pbc-link-btn"
            aria-expanded={expanded}
            onClick={onToggleExpand}
          >
            {expanded ? "收起" : "详情"}
          </button>
          {isFav ? (
            <span className="pbc-fav-tag">已收藏</span>
          ) : (
            <button
              type="button"
              className="pbc-link-btn"
              disabled={disabled}
              onClick={onFavorite}
            >
              收藏
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="pbc-telemetry-detail-wrap">
          <div className="pbc-telemetry-detail" role="region" aria-label="连接传输详情">
            <div className="pbc-metric-item">
              <span className="pbc-metric-label">上行速率</span>
              <span className="pbc-metric-value">{formatBps(session.upBps)}</span>
            </div>
            <div className="pbc-metric-item">
              <span className="pbc-metric-label">下行速率</span>
              <span className="pbc-metric-value">{formatBps(session.downBps)}</span>
            </div>
            <div className="pbc-metric-item">
              <span className="pbc-metric-label">上行累计</span>
              <span className="pbc-metric-value">{formatBytes(session.upBytes)}</span>
            </div>
            <div className="pbc-metric-item">
              <span className="pbc-metric-label">下行累计</span>
              <span className="pbc-metric-value">{formatBytes(session.downBytes)}</span>
            </div>
            <div className="pbc-metric-item">
              <span className="pbc-metric-label">连接时长</span>
              <span className="pbc-metric-value">{formatDuration(session.elapsedMs)}</span>
            </div>
            <div className="pbc-metric-item">
              <span className="pbc-metric-label">异常中断</span>
              <span className="pbc-metric-value">{session.interruptions} 次</span>
            </div>
            <div className="pbc-metric-item">
              <span className="pbc-metric-label">传输加密</span>
              <span className="pbc-metric-value">{session.encrypted ? "TLS 加密" : "未加密"}</span>
            </div>
            {pathLabel && (
              <div className="pbc-metric-item">
                <span className="pbc-metric-label">连接路径</span>
                <span className="pbc-metric-value">{pathLabel}</span>
              </div>
            )}
            <div className="pbc-metric-item">
              <span className="pbc-metric-label">{isRelay ? "到中继 RTT" : "TCP RTT"}</span>
              <span className="pbc-metric-value">{formatRttMs(session.rttUs)}</span>
            </div>
            <div className="pbc-metric-item">
              <span className="pbc-metric-label">USB P95</span>
              <span className="pbc-metric-value">{formatUsbP95(session.usbP95Us)}</span>
            </div>
          </div>
          {isRelay && (
            <p className="pbc-telemetry-tip">
              中继模式下该延迟仅反映本机到中继这一段，不代表端到端延迟。
            </p>
          )}
          {quality.tip && <p className="pbc-telemetry-tip">{quality.tip}</p>}
        </div>
      )}
    </>
  );
}

/** 收藏设备区块属性。 */
export interface FavoritesSectionProps {
  favorites: SavedDevice[];
  occupiedKeys: string[];
  conflictKeys: string[];
  waitingKey: string;
  waitingStatus: "waiting" | "resuming" | "cancelling" | null;
  disabled: boolean;
  /** 本机接入工具是否就绪；为 false 时禁用收藏接入但保留取消收藏能力。 */
  clientToolReady?: boolean;
  onOpenDiagnostics?: () => void;
  errorText?: string;
  approvalSlot?: ReactNode;
  onConnect: (fav: SavedDevice) => void;
  onToggleAutoRecover: (fav: SavedDevice, next: boolean) => void;
  onRemove: (fav: SavedDevice) => void;
  /** 0.8.0 四开关自动接入更新与停止当前尝试回调（仅在快照携带新字段时启用）。 */
  onUpdateAutomation?: (prefs: FavoriteAutomationPrefs, fav: SavedDevice) => void;
  onCancelAutomation?: (fav: SavedDevice) => void;
  /** 0.8.0 用于平滑插值重试剩余毫秒数的快照时间与当前时钟。 */
  snapshotAtMs?: number;
  nowMs?: number;
  /** 0.7.0 可选主机显示标签格式化器，防止裸露 240.x.y.z 内部引用。 */
  formatHostLabel?: (host: string) => string;
}

/** 渲染「收藏的设备」区块，支持原设备解析接入与受控自动接入四开关（兼容旧版）。 */
export function FavoritesSection({
  favorites,
  occupiedKeys,
  conflictKeys,
  waitingKey,
  waitingStatus,
  disabled,
  clientToolReady = true,
  onOpenDiagnostics,
  errorText = "",
  approvalSlot,
  onConnect,
  onToggleAutoRecover,
  onRemove,
  onUpdateAutomation,
  onCancelAutomation,
  snapshotAtMs = 0,
  nowMs = 0,
  formatHostLabel = (host) => host
}: FavoritesSectionProps) {
  if (favorites.length === 0) return null;
  const hasAnyV8 = favorites.some((fav) => hasFavoriteAutomationFields(fav));

  return (
    <section className="surface-section pbc-favorites-section" aria-label="收藏的设备">
      <div className="section-head">
        <h2>收藏的设备</h2>
        <p>
          {hasAnyV8
            ? "收藏跨重启保留。自动接入需双方升级并设为「始终允许」，且本机显式开启对应开关：启动后接入仅在下次桌面应用启动时触发；上线后接入需先观察设备不可用再上线；取消自动仅停止本轮尝试并保留开关；主动断开会停止本轮。自动仅限已识别且可区分的串口和手柄，同型号多台缺少独立标识或键鼠、网卡、存储等高风险设备请手动接入。"
            : "收藏跨重启保留；完全退出重启和主动断开不会自动接入。自动恢复首批限已识别的串口和 Xbox 360 手柄，且需双方 0.5、对端「始终允许」、本机开启并发生真实异常断线；请勿对键鼠、网卡或存储等高风险设备开启。"}
        </p>
      </div>

      {!clientToolReady && (
        <div className="notice-box notice-warn pbc-inline-alert-row" role="alert">
          <span>本机接入工具未就绪，暂不能接入收藏设备；仍可取消收藏。</span>
          {onOpenDiagnostics && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={disabled}
              onClick={onOpenDiagnostics}
            >
              打开诊断
            </button>
          )}
        </div>
      )}

      {errorText && (
        <div className="notice-box notice-danger" role="alert">
          <span>{errorText}</span>
        </div>
      )}

      {approvalSlot}

      <div className="policy-list">
        {favorites.map((fav) => {
          const isOccupied = fav.state === "connected" || occupiedKeys.includes(fav.key);
          const hasConflict = conflictKeys.includes(fav.key);
          const isRisky = getDeviceRiskHints(toRiskProbeFromSaved(fav), "connect").length > 0;
          const isWaitingThis = Boolean(waitingStatus && waitingKey === fav.key);
          const actionLabel = isWaitingThis
            ? waitingStatus === "resuming"
              ? "正在接入…"
              : waitingStatus === "cancelling"
                ? "取消中…"
                : "等待同意"
            : "接入";
          const hasV8 = hasFavoriteAutomationFields(fav);
          const showSwitch = !hasV8 && (fav.autoEligible || fav.autoRecover);
          const tone = savedStateTone(fav.state);
          const liveRetryMs =
            hasV8 && snapshotAtMs > 0
              ? resolveLiveRetryInMs(fav.retryInMs, snapshotAtMs, nowMs)
              : hasV8
                ? fav.retryInMs ?? null
                : null;
          const retryLabel = hasV8 ? formatRetryCountdown(liveRetryMs) : "";
          const canStopAuto = hasV8 && canCancelAutomation(fav.automation) && Boolean(onCancelAutomation);
          /** 构造四开关更新载荷，确保未修改开关保持 Agent 最新返回值。 */
          const updateField = (patch: Partial<Omit<FavoriteAutomationPrefs, "key">>) => {
            if (!hasV8 || !onUpdateAutomation) return;
            onUpdateAutomation(
              {
                key: fav.key,
                onStartup: patch.onStartup ?? fav.onStartup,
                onOnline: patch.onOnline ?? fav.onOnline,
                autoRecover: patch.autoRecover ?? fav.autoRecover,
                allowRelay: patch.allowRelay ?? fav.allowRelay
              },
              fav
            );
          };

          return (
            <div className="policy-row" key={fav.key}>
              <div className="pbc-fav-main">
                <div className="port-row-title">
                  <strong>{fav.name}</strong>
                  <span className={`status-cell status-${tone}`}>
                    {formatSavedStateLabel(fav.state)}
                  </span>
                </div>
                <div className="policy-desc reconnect-meta">
                  <span className="mono">{formatHostLabel(fav.host)}</span>
                  <span> · 接口 </span>
                  <span className="mono">{fav.busid || "未知"}</span>
                  {fav.vidPid && (
                    <>
                      <span> · </span>
                      <span className="mono">{fav.vidPid}</span>
                    </>
                  )}
                </div>
                {!fav.autoEligible ? (
                  <p className="pbc-fav-note">
                    {isRisky
                      ? "仅支持手动接入（当前设备类型不支持自动接入，且存储/键鼠/网卡等高风险设备不适用），仍可收藏。"
                      : hasV8
                        ? "仅支持手动接入（自动接入仅限已识别且可区分的串口和手柄，同型号多台缺少独立标识需手动核对），仍可收藏。"
                        : "仅支持手动接入（首批自动恢复限已识别的串口和 Xbox 360 手柄），仍可收藏。"}
                  </p>
                ) : (
                  isRisky && (
                    <p className="pbc-fav-warn">
                      高风险设备（如键鼠、网卡或存储），请勿开启断网自动恢复。
                    </p>
                  )
                )}
                {hasConflict && (
                  <p className="pbc-fav-warn">
                    同接口存在不同设备记录，请核对型号与物理设备后再接入。
                  </p>
                )}
                {hasV8 && (
                  <div className="pba-auto-box" aria-label={`${fav.name} 自动接入设置`}>
                    <div className="pba-auto-head">
                      <span className={`status-cell status-${automationTone(fav.automation)}`}>
                        自动：{formatAutomationLabel(fav.automation)}
                      </span>
                      {retryLabel && <span>{retryLabel}</span>}
                      <span>{fav.allowRelay ? "允许使用中继" : "仅限局域网"}</span>
                    </div>
                    {fav.reason && <p className="pba-reason">{fav.reason}</p>}
                    <div className="pba-auto-switches">
                      <label className={`pba-switch-item${!fav.autoEligible && !fav.onStartup ? " is-disabled" : ""}`}>
                        <input
                          type="checkbox"
                          checked={fav.onStartup}
                          disabled={disabled || !onUpdateAutomation || (!fav.autoEligible && !fav.onStartup)}
                          onChange={(event) => updateField({ onStartup: event.currentTarget.checked })}
                        />
                        <span>启动后接入</span>
                      </label>
                      <label className={`pba-switch-item${!fav.autoEligible && !fav.onOnline ? " is-disabled" : ""}`}>
                        <input
                          type="checkbox"
                          checked={fav.onOnline}
                          disabled={disabled || !onUpdateAutomation || (!fav.autoEligible && !fav.onOnline)}
                          onChange={(event) => updateField({ onOnline: event.currentTarget.checked })}
                        />
                        <span>上线后接入</span>
                      </label>
                      <label className={`pba-switch-item${!fav.autoEligible && !fav.autoRecover ? " is-disabled" : ""}`}>
                        <input
                          type="checkbox"
                          checked={fav.autoRecover}
                          disabled={disabled || !onUpdateAutomation || (!fav.autoEligible && !fav.autoRecover)}
                          onChange={(event) => updateField({ autoRecover: event.currentTarget.checked })}
                        />
                        <span>断线后恢复</span>
                      </label>
                      <label className={`pba-switch-item${!fav.autoEligible && !fav.allowRelay ? " is-disabled" : ""}`}>
                        <input
                          type="checkbox"
                          checked={fav.allowRelay}
                          disabled={disabled || !onUpdateAutomation || (!fav.autoEligible && !fav.allowRelay)}
                          onChange={(event) => updateField({ allowRelay: event.currentTarget.checked })}
                        />
                        <span>允许使用中继</span>
                      </label>
                    </div>
                  </div>
                )}
              </div>

              <div className="pbc-fav-controls">
                {canStopAuto && (
                  <button
                    type="button"
                    className="btn btn-secondary pba-btn-compact"
                    disabled={disabled}
                    onClick={() => onCancelAutomation?.(fav)}
                  >
                    停止自动
                  </button>
                )}
                {!hasV8 && (showSwitch ? (
                  <label
                    className="pbc-switch"
                    title={
                      fav.autoEligible
                        ? "仅在真实异常断线后尝试恢复"
                        : "当前设备不支持自动恢复，可取消勾选关闭历史偏好"
                    }
                  >
                    <input
                      type="checkbox"
                      className="pbc-switch-input"
                      checked={fav.autoRecover}
                      disabled={disabled}
                      onChange={(event) => onToggleAutoRecover(fav, event.currentTarget.checked)}
                    />
                    <span>{fav.autoEligible ? "自动恢复" : "关闭自动恢复"}</span>
                  </label>
                ) : (
                  <span className="pbc-readonly-hint">仅支持手动接入</span>
                ))}
                {!isOccupied && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={disabled || !clientToolReady}
                    onClick={() => onConnect(fav)}
                  >
                    {actionLabel}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={disabled}
                  onClick={() => onRemove(fav)}
                >
                  取消收藏
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** 接入页收藏常用地址栏属性。 */
export interface FavoriteHostsBarProps {
  items: FavoriteHostSummary[];
  disabled: boolean;
  onPickHost: (host: string) => void;
  /** 0.7.0 可选主机显示标签格式化器，避免直接显示 240.x.y.z 内部引用。 */
  formatHostLabel?: (host: string) => string;
}

/** 渲染接入页的收藏常用地址，点击仅查找共享电脑，绝不自动接入。 */
export function FavoriteHostsBar({
  items,
  disabled,
  onPickHost,
  formatHostLabel = (host) => host
}: FavoriteHostsBarProps) {
  if (items.length === 0) return null;
  return (
    <div className="pbc-fav-hosts" aria-label="收藏的常用地址">
      <span className="pbc-fav-hosts-label">收藏地址</span>
      <div className="pbc-fav-hosts-list">
        {items.map((item) => (
          <button
            key={item.host}
            type="button"
            className="pbc-fav-host-btn"
            disabled={disabled}
            title={`${item.label}${item.count > 1 ? ` 等 ${item.count} 台设备` : ""}`}
            onClick={() => onPickHost(item.host)}
          >
            <span className="mono">{formatHostLabel(item.host)}</span>
            <span>{item.count > 1 ? `${item.count} 台收藏` : item.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
