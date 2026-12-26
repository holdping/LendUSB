/**
 * LendUSB 0.8.0 统一设备中心视图组件。
 * 集中展示本机、当前已查远程、收藏及已接入设备，按电脑分组，
 * 支持搜索、范围筛选、置顶、本地别名、自动化停止入口与逐项受控批量接入/断开。
 * 所有写操作均由上层 App 经确认弹窗与 Agent 回读执行，绝不跳过风险提示或伪造成功。
 */
import { useState } from "react";
import type { ImportedPort, UsbDevice } from "../services/desktopAgent";
import type { SavedDevice } from "../services/desktopV5";
import {
  formatRetryCountdown,
  type BatchOutcomeItem,
  type UnifiedDeviceGroup,
  type UnifiedDeviceItem,
  type UnifiedScope
} from "../utils/automationUx";
import { formatBps } from "../utils/deviceCenterUx";
import "../styles/automation.css";

/** 统一设备中心组件属性。 */
export interface UnifiedDeviceCenterProps {
  groups: UnifiedDeviceGroup[];
  /** 某一路数据源（例如本机 USB 总线或某个已选主机）读取失败时的非阻塞提示，不影响其他健康来源展示。 */
  sourceWarnings?: string[];
  query: string;
  scope: UnifiedScope;
  selectedBatchUids: string[];
  batchResults: BatchOutcomeItem[];
  disabled: boolean;
  clientToolReady: boolean;
  hostToolReady: boolean;
  unreadCount: number;
  /** 顶栏已提供通知入口时可设为 false 避免重复按钮。 */
  showNotificationsButton?: boolean;
  onQueryChange: (value: string) => void;
  onScopeChange: (next: UnifiedScope) => void;
  onTogglePin: (aliasKey: string) => void;
  onRename: (aliasKey: string, alias: string) => void;
  onToggleBatchSelect: (uid: string) => void;
  onBatchConnect: () => void;
  onBatchDisconnect: () => void;
  onOpenNotifications: () => void;
  onShareAction: (device: UsbDevice) => void;
  onConnectFavorite: (fav: SavedDevice) => void;
  onConnectRemote: (host: string, device: UsbDevice) => void;
  onDisconnectPort: (port: ImportedPort) => void;
  onCancelAutomation: (fav: SavedDevice) => void;
  onOpenSecurity: () => void;
  onOpenLookup: (host?: string) => void;
  onClearBatchResults: () => void;
}

const SCOPE_OPTIONS: ReadonlyArray<{ key: UnifiedScope; label: string }> = [
  { key: "all", label: "全部" },
  { key: "local", label: "本机" },
  { key: "remote", label: "远程" },
  { key: "favorite", label: "收藏" },
  { key: "connected", label: "已接入" }
];

const BATCH_STATUS_LABELS: Record<BatchOutcomeItem["status"], string> = {
  ok: "已完成",
  pending_approval: "等待审批",
  skipped: "已跳过",
  failed: "失败"
};

/** 渲染按电脑分组的统一设备中心主工作区。 */
export function UnifiedDeviceCenter({
  groups,
  sourceWarnings = [],
  query,
  scope,
  selectedBatchUids,
  batchResults,
  disabled,
  clientToolReady,
  hostToolReady,
  unreadCount,
  showNotificationsButton = true,
  onQueryChange,
  onScopeChange,
  onTogglePin,
  onRename,
  onToggleBatchSelect,
  onBatchConnect,
  onBatchDisconnect,
  onOpenNotifications,
  onShareAction,
  onConnectFavorite,
  onConnectRemote,
  onDisconnectPort,
  onCancelAutomation,
  onOpenSecurity,
  onOpenLookup,
  onClearBatchResults
}: UnifiedDeviceCenterProps) {
  const [editingUid, setEditingUid] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState("");

  const flatItems = groups.flatMap((g) => g.items);
  const selectedSet = new Set(selectedBatchUids);
  const selectedConnectCount = flatItems.filter(
    (item) => selectedSet.has(item.uid) && item.canBatchConnect
  ).length;
  const selectedDisconnectCount = flatItems.filter(
    (item) => selectedSet.has(item.uid) && item.canBatchDisconnect
  ).length;

  /** 开始编辑单条设备的本地显示别名。 */
  function startEdit(item: UnifiedDeviceItem) {
    setEditingUid(item.uid);
    setAliasDraft(item.displayName === item.originalName ? "" : item.displayName);
  }

  return (
    <section className="surface-section pba-stack" aria-label="统一设备中心">
      <div className="pba-center-head">
        <div className="pba-center-title-wrap">
          <h2 className="pba-title">统一设备中心</h2>
          <p className="pba-sub">
            集中查看本机、远程、收藏与已接入设备；批量操作会逐项弹出确认并保留风险提示，不会跳过授权。
          </p>
        </div>
        <div className="pba-batch-actions">
          {showNotificationsButton && (
            <button
              type="button"
              className="btn btn-secondary pba-btn-compact"
              onClick={onOpenNotifications}
            >
              {unreadCount > 0 ? `通知 (${unreadCount})` : "通知"}
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary pba-btn-compact"
            disabled={disabled}
            onClick={() => onOpenLookup()}
          >
            查找远程设备
          </button>
          <button
            type="button"
            className="btn btn-secondary pba-btn-compact"
            disabled={disabled}
            onClick={onOpenSecurity}
          >
            授权管理
          </button>
        </div>
      </div>

      <div className="pba-toolbar">
        <input
          type="search"
          className="pba-search-input"
          aria-label="搜索设备、型号、接口或电脑"
          placeholder="搜索设备名、别名、VID:PID、接口或电脑"
          value={query}
          onChange={(event) => onQueryChange(event.currentTarget.value)}
        />
        <div className="segmented" role="group" aria-label="按设备范围筛选">
          {SCOPE_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              className="seg-option"
              aria-pressed={scope === opt.key}
              onClick={() => onScopeChange(opt.key)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {(selectedConnectCount > 0 || selectedDisconnectCount > 0) && (
        <div className="pba-batch-bar" role="region" aria-label="批量操作栏">
          <span>
            已选 {selectedConnectCount + selectedDisconnectCount} 项（批量操作将逐项确认并汇报结果）
          </span>
          <div className="pba-batch-actions">
            {selectedConnectCount > 0 && (
              <button
                type="button"
                className="btn btn-primary pba-btn-compact"
                disabled={disabled || !clientToolReady}
                onClick={onBatchConnect}
              >
                批量接入 ({selectedConnectCount})
              </button>
            )}
            {selectedDisconnectCount > 0 && (
              <button
                type="button"
                className="btn btn-danger pba-btn-compact"
                disabled={disabled}
                onClick={onBatchDisconnect}
              >
                批量断开 ({selectedDisconnectCount})
              </button>
            )}
          </div>
        </div>
      )}

      {batchResults.length > 0 && (
        <div className="pba-batch-results" role="status" aria-label="批量操作结果">
          <div className="pba-batch-result-head">
            <strong>最近批量操作结果</strong>
            <button
              type="button"
              className="pbc-link-btn"
              onClick={onClearBatchResults}
            >
              清除摘要
            </button>
          </div>
          {batchResults.map((res) => (
            <div className="pba-batch-result-row" key={res.uid}>
              <span>
                <strong>{res.label}</strong>：{BATCH_STATUS_LABELS[res.status]}
              </span>
              <span className="pba-meta">{res.detail}</span>
            </div>
          ))}
        </div>
      )}

      {sourceWarnings.length > 0 && (
        <div className="notice-box notice-warn" role="alert" aria-label="部分设备来源读取失败">
          {sourceWarnings.map((text, idx) => (
            <div key={idx}>{text}</div>
          ))}
        </div>
      )}

      {groups.length === 0 ? (
        <div className="quickstart-empty" role="status">
          <strong>{query.trim() ? "没有匹配的设备" : "当前还没有可展示的设备"}</strong>
          <span>
            {query.trim()
              ? "请尝试缩短关键词或切换筛选范围。"
              : "请先在共享电脑插入并开启 USB 设备共享，再前往「接入远程设备」查找；不会自动开启共享或扫描未知电脑。"}
          </span>
        </div>
      ) : (
        groups.map((group) => (
          <div className="pba-group" key={group.groupKey}>
            <div className="pba-group-head">
              <h3 className="pba-group-title">{group.groupLabel}</h3>
              <span className="pba-group-meta">
                {group.groupPath === "local"
                  ? "本机 USB"
                  : group.groupPath === "relay"
                    ? "中继连接"
                    : "局域网"}
                {" · "}
                {group.items.length} 台
              </span>
            </div>

            <div>
              {group.items.map((item) => {
                const retryText = formatRetryCountdown(item.retryInMs);
                const selectable = item.canBatchConnect || item.canBatchDisconnect;
                const isEditing = editingUid === item.uid;
                const groupHost = item.host;
                return (
                  <div className="pba-row" key={item.uid}>
                    <div className="pba-row-left">
                      {selectable && (
                        <input
                          type="checkbox"
                          className="pba-row-check"
                          aria-label={`勾选 ${item.displayName} 用于批量操作`}
                          checked={selectedSet.has(item.uid)}
                          disabled={disabled}
                          onChange={() => onToggleBatchSelect(item.uid)}
                        />
                      )}
                      <div className="pba-row-main">
                        <div className="pba-row-title-line">
                          <span className="pba-device-name">{item.displayName}</span>
                          <span className={`status-cell status-${item.statusTone}`}>
                            {item.statusLabel}
                          </span>
                          {item.automationLabel && (
                            <span className={`status-cell status-${item.automationTone ?? "neutral"}`}>
                              自动：{item.automationLabel}
                            </span>
                          )}
                          {item.pathLabel && <span className="pba-meta">{item.pathLabel}</span>}
                          {item.pinned && <span className="pba-meta">已置顶</span>}
                        </div>
                        <div className="pba-meta">
                          {item.displayName !== item.originalName && `${item.originalName} · `}
                          {item.vidPid || "未知型号"} · 接口 {item.busid || "未知"}
                          {typeof item.port === "number" ? ` · 端口 ${item.port}` : ""}
                          {item.session
                            ? ` · ↑ ${formatBps(item.session.upBps)} ↓ ${formatBps(item.session.downBps)}`
                            : ""}
                        </div>
                        {(item.reason || retryText) && (
                          <p className="pba-reason">
                            {[item.reason, retryText].filter(Boolean).join(" · ")}
                          </p>
                        )}
                        {isEditing && (
                          <form
                            className="pba-rename-form"
                            onSubmit={(event) => {
                              event.preventDefault();
                              onRename(item.aliasKey, aliasDraft.trim());
                              setEditingUid(null);
                            }}
                          >
                            <input
                              type="text"
                              className="pba-rename-input"
                              aria-label={`设置 ${item.originalName} 的显示别名`}
                              placeholder="留空恢复原名，最多 40 字符"
                              maxLength={40}
                              value={aliasDraft}
                              onChange={(event) => setAliasDraft(event.currentTarget.value)}
                            />
                            <button type="submit" className="btn btn-primary pba-btn-compact">
                              保存
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary pba-btn-compact"
                              onClick={() => setEditingUid(null)}
                            >
                              取消
                            </button>
                          </form>
                        )}
                      </div>
                    </div>

                    <div className="pba-row-actions">
                      <button
                        type="button"
                        className={`pba-pin-btn${item.pinned ? " is-pinned" : ""}`}
                        aria-pressed={item.pinned}
                        disabled={disabled}
                        onClick={() => onTogglePin(item.aliasKey)}
                      >
                        {item.pinned ? "取消置顶" : "置顶"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary pba-btn-compact"
                        disabled={disabled}
                        onClick={() => startEdit(item)}
                      >
                        别名
                      </button>
                      {item.canCancelAutomation && item.favorite && (
                        <button
                          type="button"
                          className="btn btn-secondary pba-btn-compact"
                          disabled={disabled}
                          onClick={() => onCancelAutomation(item.favorite!)}
                        >
                          停止自动
                        </button>
                      )}
                      {item.kind === "local" && item.localDevice && hostToolReady && !item.localDevice.forced && (
                        <button
                          type="button"
                          className={`btn pba-btn-compact ${
                            item.localDevice.state === "shared" || item.localDevice.state === "offline"
                              ? "btn-danger"
                              : "btn-primary"
                          }`}
                          disabled={disabled || (!item.localDevice.allowed && item.localDevice.state === "available")}
                          onClick={() => onShareAction(item.localDevice!)}
                        >
                          {item.localDevice.state === "shared"
                            ? "停止共享"
                            : item.localDevice.state === "offline"
                              ? "取消离线共享"
                              : "开始共享"}
                        </button>
                      )}
                      {item.kind === "connected" && item.connectedPort && (
                        <button
                          type="button"
                          className="btn btn-danger pba-btn-compact"
                          disabled={disabled}
                          onClick={() => onDisconnectPort(item.connectedPort!)}
                        >
                          断开
                        </button>
                      )}
                      {item.kind === "favorite" && item.favorite && (
                        <button
                          type="button"
                          className="btn btn-primary pba-btn-compact"
                          disabled={disabled || !clientToolReady}
                          onClick={() => onConnectFavorite(item.favorite!)}
                        >
                          接入
                        </button>
                      )}
                      {item.kind === "remote" && item.remoteDevice && item.canBatchConnect && (
                        <button
                          type="button"
                          className="btn btn-primary pba-btn-compact"
                          disabled={disabled || !clientToolReady}
                          onClick={() => onConnectRemote(groupHost, item.remoteDevice!)}
                        >
                          接入
                        </button>
                      )}
                      {item.kind === "favorite" && groupHost && (
                        <button
                          type="button"
                          className="pbc-link-btn"
                          disabled={disabled}
                          onClick={() => onOpenLookup(groupHost)}
                        >
                          查找
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))
      )}
    </section>
  );
}
