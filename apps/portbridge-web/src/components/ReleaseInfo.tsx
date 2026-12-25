/**
 * LendUSB 0.3.0 版本展示与断连恢复提示组件集。
 * 所有版本差异提示仅作信息告知，绝不阻断手动查找、连接或人工确认流程；
 * 恢复列表仅引导用户重新查找来源主机，绝不执行静默重连或自动写入。
 */
import type { RecoveryItem } from "../services/desktopV3";
import { isLegacyPeerForPlatform } from "../utils/platformUx";
import { isAtLeastV04 } from "../utils/securityUx";
import "../styles/release.css";

/** 规范化版本号（去除首尾空白及可选前导 v/V）。 */
function normalizeVersion(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/^v/i, "");
}

/** 版本比较结果。 */
export interface PeerVersionComparison {
  kind: "same" | "diff" | "unknown";
  localNorm: string;
  remoteNorm: string;
}

/** 比较本机与对端版本号；对端缺失时返回 unknown，避免武断报错。 */
export function comparePeerVersion(local: string, remote?: string | null): PeerVersionComparison {
  const localNorm = normalizeVersion(local);
  const remoteNorm = normalizeVersion(remote);
  if (!remoteNorm) {
    return { kind: "unknown", localNorm, remoteNorm: "" };
  }
  if (localNorm && localNorm === remoteNorm) {
    return { kind: "same", localNorm, remoteNorm };
  }
  return { kind: "diff", localNorm, remoteNorm };
}

/** AppVersion 组件属性。 */
export interface AppVersionProps {
  version: string;
  compact?: boolean;
}

/** 置于品牌名右侧的紧凑本机版本文字；空版本不渲染。 */
export function AppVersion({ version, compact = false }: AppVersionProps) {
  const clean = normalizeVersion(version);
  if (!clean) {
    return null;
  }
  return (
    <span
      className={`pbr-app-version${compact ? " pbr-app-version-compact" : ""}`}
      aria-label={`当前版本 ${clean}`}
    >
      v{clean}
    </span>
  );
}

/** PeerVersion 组件属性。 */
export interface PeerVersionProps {
  local: string;
  remote?: string | null;
  /** 可选对端平台标识，用于识别旧版 Linux (< 0.6.0) 不兼容提示。 */
  remotePlatform?: "WINDOWS" | "LINUX" | "MACOS";
  compact?: boolean;
  /** 安全加密模式启用时为 true，对不兼容旧版仅提示升级且不退回明文。 */
  requireSecurity?: boolean;
}

/** 展示对端版本及差异提醒；安全模式下对旧版 Windows(<0.4) 或旧版 Linux(<0.6) 提示升级。 */
export function PeerVersion({
  local,
  remote,
  remotePlatform,
  compact = false,
  requireSecurity
}: PeerVersionProps) {
  const result = comparePeerVersion(local, remote);
  const compactClass = compact ? " pbr-peer-compact" : "";
  const securityMode = requireSecurity ?? isAtLeastV04(local);

  if (result.kind === "unknown") {
    return (
      <span className={`pbr-peer-version pbr-peer-unknown${compactClass}`}>
        <span>未提供版本</span>
        {requireSecurity && <span>请升级对端至兼容版本，不会自动退回明文</span>}
      </span>
    );
  }

  if (result.kind === "same") {
    return (
      <span className={`pbr-peer-version pbr-peer-same${compactClass}`}>
        <span className="pbr-mono">v{result.remoteNorm}</span>
      </span>
    );
  }

  const legacyPeer = isLegacyPeerForPlatform(
    result.localNorm,
    { appVersion: result.remoteNorm, platform: remotePlatform },
    securityMode
  );
  const minVer = remotePlatform === "LINUX" ? "0.6.0" : "0.4.0";

  return (
    <span className={`pbr-peer-version pbr-peer-diff${compactClass}`}>
      <span>版本不同</span>
      <span>
        本机 <span className="pbr-mono">{result.localNorm || "未知"}</span>，对端{" "}
        <span className="pbr-mono">{result.remoteNorm}</span>
      </span>
      <span>
        {legacyPeer
          ? `旧版不兼容，需升级至 ${minVer} 以上，不会自动退回明文`
          : securityMode
            ? "仍可配对和接入"
            : "仍可查找和接入"}
      </span>
    </span>
  );
}

/** 恢复状态文案与提示信息。 */
export function getRecoveryStateMeta(state: RecoveryItem["state"]): {
  label: string;
  hint: string;
} {
  switch (state) {
    case "checking":
      return { label: "复查中", hint: "正在只读核对共享电脑当前设备列表。" };
    case "offline":
      return { label: "无法访问", hint: "暂时联系不到共享电脑，请检查网络与对方程序状态。" };
    case "missing":
      return { label: "未共享", hint: "设备当前未处于共享状态，请先在对方电脑重新开启。" };
    case "changed":
      return { label: "身份或接口变化", hint: "设备型号或接口编号已变化，请重新核对后再操作。" };
    case "ready":
      return { label: "可重新核对", hint: "已重新看到共享记录，可点击重新查找并人工确认。" };
  }
}

/** RecoveryPanel 组件属性。 */
export interface RecoveryPanelProps {
  items: RecoveryItem[];
  disabled: boolean;
  /** 可选历史设备名或本地别名解析器，仅供辅助辨认，不当作当前设备身份。 */
  getDeviceLabel?: (item: RecoveryItem) => string | undefined;
  /** 0.7.0 可选主机展示标签格式化器，防止正文与无障碍标签暴露 240.x.y.z 内部引用。 */
  formatHostLabel?: (host: string) => string;
  onRetry: (host: string) => void;
  onDismiss: (item: RecoveryItem) => void;
}

/** 渲染非空断连恢复提示列表；「重新查找」仅引导查找来源主机，不替用户重连。 */
export function RecoveryPanel({
  items,
  disabled,
  getDeviceLabel,
  formatHostLabel = (host) => host,
  onRetry,
  onDismiss
}: RecoveryPanelProps) {
  if (items.length === 0) {
    return null;
  }

  return (
    <section className="pbr-recovery" role="status" aria-label="连接中断待核对">
      <div className="pbr-recovery-head">
        <h3 className="pbr-recovery-title">连接中断待核对</h3>
        <p className="pbr-recovery-sub">
          以下已接入设备意外丢失；请重新查找并人工确认，不会替你重连。
        </p>
      </div>

      <div className="pbr-recovery-list">
        {items.map((item) => {
          const meta = getRecoveryStateMeta(item.state);
          const key = `${item.host}|${item.busid}|${item.port}`;
          const displayHost = formatHostLabel(item.host);
          const historyLabel = getDeviceLabel?.(item)?.trim() ?? "";
          /** changed 状态强调该名称仅为旧记录参考，避免被误认为当前设备身份。 */
          const historyPrefix = item.state === "changed" ? "上次接入（仅作参考）" : "最近记录";
          return (
            <div className="pbr-recovery-row" key={key}>
              <div className="pbr-recovery-main">
                {historyLabel && (
                  <div className="pbr-recovery-history">
                    <span className="pbr-recovery-history-prefix">{historyPrefix}：</span>
                    <span className="pbr-recovery-history-name">{historyLabel}</span>
                  </div>
                )}
                <div className="pbr-recovery-target">
                  <span className="pbr-mono pbr-recovery-token">{displayHost}</span>
                  <span aria-hidden="true">·</span>
                  <span className="pbr-recovery-token">
                    接口 <span className="pbr-mono">{item.busid}</span>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="pbr-recovery-token">
                    端口 <span className="pbr-mono">{item.port}</span>
                  </span>
                </div>
                <div className="pbr-recovery-sub" title={meta.hint}>
                  <span className={`pbr-recovery-state pbr-recovery-state-${item.state}`}>
                    {meta.label}
                  </span>{" "}
                  <span>{meta.hint}</span>
                </div>
              </div>

              <div className="pbr-recovery-actions">
                <button
                  type="button"
                  className="pbr-btn pbr-btn-primary"
                  disabled={disabled}
                  aria-label={`重新查找 ${displayHost}（接口 ${item.busid}，端口 ${item.port}）`}
                  onClick={() => onRetry(item.host)}
                >
                  重新查找
                </button>
                <button
                  type="button"
                  className="pbr-btn-quiet"
                  disabled={disabled}
                  aria-label={`忽略 ${displayHost}（接口 ${item.busid}，端口 ${item.port}）的恢复提示`}
                  onClick={() => onDismiss(item)}
                >
                  忽略
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
