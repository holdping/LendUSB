/**
 * 运行状态页本机一键环境诊断面板。
 * 逐项展示 network / host / client / access 等只读探测结果，
 * 任一角色缺失或报错都不妨碍其余检查项正常呈现。
 */
import type { DiagnosticCheck } from "../services/desktopV2";
import "../styles/desktopV2.css";
import "../styles/deviceCenter.css";

/** DiagnosticsPanel 属性定义（0.5 导出脱敏报告为可选扩展，兼容既有调用）。 */
export interface DiagnosticsPanelProps {
  checks: DiagnosticCheck[] | null;
  busy: boolean;
  disabled: boolean;
  errorText: string;
  onRun: () => void;
  onExportReport?: () => void;
  exporting?: boolean;
  reportNotice?: string;
  reportError?: string;
}

/** 将诊断三态映射为中文可读标签，避免将 warn/error 误示为正常。 */
function stateLabel(state: DiagnosticCheck["state"]): string {
  if (state === "ok") return "正常";
  if (state === "warn") return "待处理";
  return "异常";
}

/** 渲染本机一键环境诊断面板。 */
export function DiagnosticsPanel({
  checks,
  busy,
  disabled,
  errorText,
  onRun,
  onExportReport,
  exporting = false,
  reportNotice = "",
  reportError = ""
}: DiagnosticsPanelProps) {
  return (
    <section className="pbv2-diag-panel" aria-label="本机环境诊断">
      <div className="pbv2-head">
        <div className="pbv2-title-group">
          <h2 className="pbv2-title-lg">本机环境诊断</h2>
          <p className="pbv2-sub">只读检查网络、共享与接入工具、驱动与服务状态及系统权限，不修改系统配置。</p>
        </div>
        <div className="pbc-diag-actions">
          {onExportReport && (
            <button
              type="button"
              className="pbv2-btn"
              disabled={disabled || exporting}
              onClick={onExportReport}
            >
              {exporting ? "正在导出…" : "导出脱敏报告"}
            </button>
          )}
          <button
            type="button"
            className="pbv2-btn pbv2-btn-primary"
            disabled={disabled || busy}
            onClick={onRun}
          >
            {busy ? "正在诊断…" : "一键诊断"}
          </button>
        </div>
      </div>

      {reportNotice.trim() && (
        <p className="pbc-report-notice" role="status">
          {reportNotice}
        </p>
      )}

      {reportError.trim() && (
        <div className="pbv2-alert" role="alert">
          <span>{reportError}</span>
        </div>
      )}

      {errorText.trim() && (
        <div className="pbv2-alert" role="alert">
          <span>{errorText}</span>
        </div>
      )}

      {!errorText.trim() && busy && checks === null && (
        <p className="pbv2-empty" role="status">
          正在执行本机只读探测…
        </p>
      )}

      {!errorText.trim() && !busy && checks === null && (
        <p className="pbv2-empty">
          点击一键诊断，只读检查网络、工具、驱动与服务状态及系统权限。
        </p>
      )}

      {checks !== null && checks.length === 0 && !busy && !errorText.trim() && (
        <p className="pbv2-empty" role="status">
          未返回诊断条目，请稍后重试。
        </p>
      )}

      {checks !== null && checks.length > 0 && (
        <div className="pbv2-diag-list" role="list" aria-label="诊断结果明细">
          {checks.map((item) => (
            <div className="pbv2-diag-row" role="listitem" key={item.id}>
              <div className="pbv2-diag-main">
                <span className="pbv2-diag-label">{item.label}</span>
                <span className="pbv2-diag-detail">{item.detail}</span>
              </div>
              <span className={`pbv2-diag-state pbv2-diag-state-${item.state}`}>
                {stateLabel(item.state)}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
