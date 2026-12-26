/**
 * LendUSB 0.9.0 后台系统服务管理与无人值守自动共享面板组件。
 * 挂载于「运行状态」页，严格回读 SERVICE_STATUS 快照；停止、重启与开启自动共享
 * 均交由上层 App 经 ConfirmAction 二次确认后调用对应 IPC。
 * 旧版 Agent 不支持 0.9 命令（legacyUnsupported=true）时静默返回空，避免误报。
 */
import type {
  ServiceControlAction,
  ServiceRuleItem,
  ServiceSnapshot
} from "../services/desktopV9";
import type { Platform } from "../types/controlPlane";
import {
  formatServiceDeviceState,
  getServiceInstallGuide,
  getServiceRunStateMeta
} from "../utils/serviceUx";
import { CheckIcon, CopyIcon } from "./Icons";
import "../styles/service.css";

/** ServicePanel 组件属性定义。 */
export interface ServicePanelProps {
  platform: Platform | string;
  snapshot: ServiceSnapshot | null;
  legacyUnsupported: boolean;
  loading: boolean;
  busy: boolean;
  disabled: boolean;
  errorText: string;
  noticeText: string;
  copiedCommand: boolean;
  onRefresh: () => void;
  onCopyCommand: (command: string) => void;
  onRequestControl: (action: ServiceControlAction) => void;
  onRequestEnableRule: (item: ServiceRuleItem) => void;
  onDisableRule: (item: ServiceRuleItem) => void;
}

/** 渲染后台系统服务状态、平台安装指引、启停重启控制及自动共享规则/候选列表。 */
export function ServicePanel({
  platform,
  snapshot,
  legacyUnsupported,
  loading,
  busy,
  disabled,
  errorText,
  noticeText,
  copiedCommand,
  onRefresh,
  onCopyCommand,
  onRequestControl,
  onRequestEnableRule,
  onDisableRule
}: ServicePanelProps) {
  if (legacyUnsupported) {
    return null;
  }

  const installGuide = getServiceInstallGuide(platform);
  const controlsDisabled = disabled || busy;

  return (
    <section className="surface-section pbsv-panel" aria-label="后台系统服务与无人值守">
      <div className="pbsv-head">
        <div className="pbsv-head-text">
          <h2 className="pbsv-title">后台系统服务与无人值守</h2>
          <p className="pbsv-sub">
            开机系统服务与「安全管理 → 设置」中的登录后托盘启动相互独立。开启服务模式后，退出桌面不会中断共享，但仍不会替你自动批准新连接。
          </p>
        </div>
        <div className="pbsv-actions">
          <button
            type="button"
            className="btn btn-secondary pbsv-btn-compact"
            disabled={controlsDisabled || loading}
            onClick={onRefresh}
          >
            {loading ? "读取中…" : "刷新服务状态"}
          </button>
        </div>
      </div>

      {noticeText && (
        <div className="notice-box notice-success" role="status">
          <span>{noticeText}</span>
        </div>
      )}

      {errorText && (
        <div className="notice-box notice-danger" role="alert">
          <span>{errorText}</span>
        </div>
      )}

      {!snapshot && !errorText && (
        <p className="pbsv-empty" role="status">
          {loading ? "正在读取后台系统服务状态…" : "暂未获取到后台系统服务状态，可点击「刷新服务状态」重试。"}
        </p>
      )}

      {snapshot && !snapshot.supported && (
        <div className="notice-box notice-info" role="note">
          <span>
            {snapshot.reason || "当前平台暂不支持后台系统服务，继续使用桌面模式即可。"}
          </span>
        </div>
      )}

      {snapshot && snapshot.supported && (() => {
        const meta = getServiceRunStateMeta(snapshot);
        return (
          <>
            <div className="pbsv-meta-line" aria-label="系统服务当前状态">
              <div className="pbsv-meta-items">
                {meta.isStandalone ? (
                  <>
                    <span>
                      <strong>运行状态</strong>：
                      <span className="pbr7-meta-ok">{meta.runLabel}</span>
                    </span>
                    <span>
                      <strong>开机服务</strong>：{meta.installLabel}
                    </span>
                  </>
                ) : (
                  <>
                    <span>
                      <strong>{snapshot.installed ? "安装状态" : "开机服务"}</strong>：{meta.installLabel}
                    </span>
                    <span>
                      <strong>运行状态</strong>：
                      <span className={meta.runTone === "ok" ? "pbr7-meta-ok" : "pbr7-meta-warn"}>
                        {meta.runLabel}
                      </span>
                    </span>
                    <span>
                      <strong>运行模式</strong>：{meta.modeLabel}
                    </span>
                    <span>
                      <strong>开机启动</strong>：{snapshot.autoStart ? "已开启" : "未开启"}
                    </span>
                  </>
                )}
                {snapshot.version && (
                  <span>
                    <strong>服务版本</strong>：v{snapshot.version}
                  </span>
                )}
              </div>

              {meta.showControls && (
                <div className="pbsv-actions">
                  {!snapshot.running ? (
                    <button
                      type="button"
                      className="btn btn-primary pbsv-btn-compact"
                      disabled={controlsDisabled}
                      onClick={() => onRequestControl("start")}
                    >
                      启动服务
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary pbsv-btn-compact"
                        disabled={controlsDisabled}
                        onClick={() => onRequestControl("restart")}
                      >
                        重启服务
                      </button>
                      <button
                        type="button"
                        className="pbsv-danger-btn"
                        disabled={controlsDisabled}
                        onClick={() => onRequestControl("stop")}
                      >
                        停止服务
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {snapshot.reason && (
              <p className="pbsv-row-reason" role="status">
                {snapshot.reason}
              </p>
            )}

            {meta.showInstallGuide && (
              <div className="pbsv-install-box" role="note" aria-label="系统服务安装指引">
                <strong>尚未启用后台系统服务（当前保持桌面模式，默认无变化）</strong>
                <span className="pbsv-sub">{installGuide.summary}</span>
                {installGuide.command && (
                  <div className="pbsv-cmd-row">
                    <code className="pbsv-cmd-code">{installGuide.command}</code>
                    <button
                      type="button"
                      className={`btn-copy${copiedCommand ? " is-copied" : ""}`}
                      aria-label="复制系统服务安装命令"
                      onClick={() => onCopyCommand(installGuide.command)}
                    >
                      {copiedCommand ? <CheckIcon /> : <CopyIcon />}
                      <span>{copiedCommand ? "已复制" : "复制命令"}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {meta.alertDetail && (
              <div className="notice-box notice-warn" role="alert">
                <span>{meta.alertDetail}</span>
              </div>
            )}

            {meta.showRules && (
              <>
                <div className="pbsv-group" aria-label="已配置的自动共享规则">
                  <div className="pbsv-group-head">
                    <h3 className="pbsv-group-title">已配置的自动共享规则</h3>
                    <span className="pbsv-sub">
                      关闭规则仅取消无人值守自动共享；自动共享不会自动批准新连接。
                    </span>
                  </div>
                  {snapshot.rules.length === 0 ? (
                    <p className="pbsv-empty">
                      {snapshot.running
                        ? "暂无已配置的自动共享规则，可从下方候选设备中按需开启。"
                        : "服务未确认运行，暂无法读取已配置的规则（空列表不代表规则已删除）。"}
                    </p>
                  ) : (
                    <div className="pbsv-list" role="list">
                      {snapshot.rules.map((item) => {
                        const stateMeta = formatServiceDeviceState(item.state);
                        return (
                          <div className="pbsv-row" role="listitem" key={item.id}>
                            <div className="pbsv-row-main">
                              <div className="pbsv-row-title-line">
                                <span className="pbsv-device-name">{item.name}</span>
                                <span className={`status-cell status-${stateMeta.tone}`}>
                                  {stateMeta.label}
                                </span>
                              </div>
                              <span className="pbsv-row-meta">
                                <span className="mono">{item.vidPid || "未知型号"}</span>
                                <span> · 接口 </span>
                                <span className="mono">{item.busid || "离线"}</span>
                              </span>
                              {item.reason && <p className="pbsv-row-reason">{item.reason}</p>}
                            </div>
                            <div className="pbsv-actions">
                              <button
                                type="button"
                                className="pbsv-danger-btn"
                                disabled={controlsDisabled || !snapshot.running}
                                onClick={() => onDisableRule(item)}
                              >
                                关闭自动共享
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="pbsv-group" aria-label="可开启自动共享的设备候选">
                  <div className="pbsv-group-head">
                    <h3 className="pbsv-group-title">无人值守自动共享候选</h3>
                    <span className="pbsv-sub">
                      开启后可能立即共享该设备；授权策略仍在「安全管理」中按电脑独立控制。
                    </span>
                  </div>
                  {snapshot.candidates.length === 0 ? (
                    <p className="pbsv-empty">
                      {snapshot.running
                        ? "当前没有新增可选择的设备候选。"
                        : "服务未确认运行，暂无法读取候选设备。"}
                    </p>
                  ) : (
                    <div className="pbsv-list" role="list">
                      {snapshot.candidates.map((item) => {
                        const stateMeta = formatServiceDeviceState(item.state);
                        const blocked = item.state === "blocked";
                        return (
                          <div className="pbsv-row" role="listitem" key={item.id}>
                            <div className="pbsv-row-main">
                              <div className="pbsv-row-title-line">
                                <span className="pbsv-device-name">{item.name}</span>
                                <span className={`status-cell status-${stateMeta.tone}`}>
                                  {stateMeta.label}
                                </span>
                              </div>
                              <span className="pbsv-row-meta">
                                <span className="mono">{item.vidPid || "未知型号"}</span>
                                <span> · 接口 </span>
                                <span className="mono">{item.busid || "离线"}</span>
                              </span>
                              {item.reason && <p className="pbsv-row-reason">{item.reason}</p>}
                            </div>
                            <div className="pbsv-actions">
                              <button
                                type="button"
                                className="btn btn-primary pbsv-btn-compact"
                                disabled={controlsDisabled || !snapshot.running || blocked}
                                onClick={() => onRequestEnableRule(item)}
                              >
                                开启自动共享
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        );
      })()}
    </section>
  );
}
