/**
 * 静默刷新与异常状态提示条组件。
 * 仅用于列表变更或异常提示，message 为空时不渲染以节省桌面空间。
 */
import "../styles/desktopV2.css";

/** SyncStatusBar 必需属性定义。 */
export interface SyncStatusBarProps {
  message: string;
  stale: boolean;
  onRefresh: () => void;
  disabled: boolean;
}

/** 渲染单行轻量状态条；当 message 为空或全空白时直接隐藏。 */
export function SyncStatusBar({
  message,
  stale,
  onRefresh,
  disabled
}: SyncStatusBarProps) {
  const trimmed = message.trim();
  if (!trimmed) {
    return null;
  }

  return (
    <div
      className={`pbv2-sync-bar ${stale ? "pbv2-sync-stale" : "pbv2-sync-info"}`}
      role={stale ? "alert" : "status"}
    >
      <span className="pbv2-sync-message">{trimmed}</span>
      <button
        type="button"
        className="pbv2-btn"
        disabled={disabled}
        onClick={onRefresh}
      >
        刷新
      </button>
    </div>
  );
}
