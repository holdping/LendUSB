/**
 * 设备工作台视图（Inset 分组表格 + 键盘导航 + 右侧检查器）
 * 当筛选条件隐藏当前选中设备时，自动对齐到筛选结果首项或展示空态提示。
 */
import { useMemo, useState } from "react";
import type {
  AccessMode,
  DeviceCategory,
  DevicePrimaryActionKind,
  DeviceRecord,
  Platform,
  PolicyMatrix
} from "../types/controlPlane";
import {
  CATEGORY_LABELS,
  PLATFORM_CAPABILITIES,
  getDeviceStatusBadge,
  isDevicePolicyBlocked,
  resolveEffectiveMode
} from "../utils/policy";
import { DeviceInspector } from "./DeviceInspector";
import { DeviceGlyph, SearchIcon } from "./Icons";

interface DevicesViewProps {
  devices: DeviceRecord[];
  selectedDeviceId: string;
  platform: Platform;
  policies: PolicyMatrix;
  recoveryHold: boolean;
  diagDeviceId: string;
  isBusy: boolean;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onSelectDevice: (id: string) => void;
  onModeChange: (deviceId: string, mode: AccessMode) => void;
  onPrimaryAction: (device: DeviceRecord, action: DevicePrimaryActionKind) => void;
  onOpenAuditDrawer: (device: DeviceRecord) => void;
  onJumpDiagnostics: (deviceId: string) => void;
}

type ScopeFilter = "all" | "local" | "remote" | "claimed" | "blocked";

/** 渲染支持筛选与方向键导航的设备清单与检查器 */
export function DevicesView({
  devices,
  selectedDeviceId,
  platform,
  policies,
  recoveryHold,
  diagDeviceId,
  isBusy,
  searchInputRef,
  onSelectDevice,
  onModeChange,
  onPrimaryAction,
  onOpenAuditDrawer,
  onJumpDiagnostics
}: DevicesViewProps) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<ScopeFilter>("all");
  const [category, setCategory] = useState<"all" | DeviceCategory>("all");

  const osMeta = PLATFORM_CAPABILITIES[platform];

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return devices.filter((dev) => {
      const blocked = isDevicePolicyBlocked(dev, policies);
      if (scope === "local" && dev.origin !== "local") return false;
      if (scope === "remote" && dev.origin !== "remote") return false;
      if (scope === "claimed" && dev.protocolState !== "ACTIVE" && dev.protocolState !== "RESERVED") return false;
      if (scope === "blocked" && !blocked) return false;
      if (category !== "all" && dev.category !== category) return false;
      if (q) {
        const hay = `${dev.name} ${dev.vidPid} ${dev.busId} ${dev.nodeName} ${CATEGORY_LABELS[dev.category]}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [devices, policies, query, scope, category]);

  /* 仅从当前可见列表中选取右侧检查器目标，避免误操作被筛选隐藏的设备 */
  const activeDevice = filtered.find((d) => d.id === selectedDeviceId) || filtered[0] || null;
  const claimedCount = devices.filter((d) => d.protocolState === "ACTIVE" || d.protocolState === "RESERVED").length;
  const blockedCount = devices.filter((d) => isDevicePolicyBlocked(d, policies)).length;

  /** 支持在表格行间使用上下方向键快速切换设备 */
  const handleRowKeyDown = (event: React.KeyboardEvent<HTMLTableRowElement>, index: number, devId: string) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelectDevice(devId);
      return;
    }
    if (event.key === "ArrowDown" && index < filtered.length - 1) {
      event.preventDefault();
      const next = filtered[index + 1];
      onSelectDevice(next.id);
      const nextRow = event.currentTarget.nextElementSibling as HTMLElement | null;
      nextRow?.focus();
    } else if (event.key === "ArrowUp" && index > 0) {
      event.preventDefault();
      const prev = filtered[index - 1];
      onSelectDevice(prev.id);
      const prevRow = event.currentTarget.previousElementSibling as HTMLElement | null;
      prevRow?.focus();
    }
  };

  return (
    <div className="devices-layout">
      <div className="devices-list-col">
        <div className="filter-bar">
          <div className="search-wrap">
            <SearchIcon />
            <input
              ref={searchInputRef}
              className="search-input"
              type="search"
              value={query}
              placeholder="搜索设备名、VID:PID 或 BusID"
              aria-label="搜索设备"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>

          <div className="segmented" role="group" aria-label="按范围筛选">
            {(
              [
                ["all", "全部"],
                ["local", "本机"],
                ["remote", "远程"],
                ["claimed", "已独占"],
                ["blocked", "受限"]
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="seg-option"
                aria-pressed={scope === key}
                onClick={() => setScope(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            className="select-input"
            value={category}
            aria-label="按设备类别筛选"
            onChange={(event) => setCategory(event.target.value as "all" | DeviceCategory)}
          >
            <option value="all">全部类别</option>
            <option value="uart">串口 UART</option>
            <option value="bulk">自定义 Bulk</option>
            <option value="printer">打印机</option>
            <option value="hid_boot">启动关键输入</option>
            <option value="storage">大容量存储</option>
            <option value="isoch">等时音视频</option>
            <option value="composite">复合设备</option>
          </select>
        </div>

        <div className="inset-card">
          <div className="table-wrap">
            <table className="data-table" aria-label="USB 设备清单">
              <thead>
                <tr>
                  <th>设备</th>
                  <th>VID:PID</th>
                  <th>BusID</th>
                  <th>状态</th>
                  <th>模式</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((dev, idx) => {
                  const badge = getDeviceStatusBadge(
                    dev,
                    policies,
                    osMeta.hostName,
                    recoveryHold && dev.id === diagDeviceId
                  );
                  const effMode = resolveEffectiveMode(platform, dev.preferredMode);
                  const isSel = activeDevice?.id === dev.id;
                  return (
                    <tr
                      key={dev.id}
                      className={isSel ? "is-selected" : ""}
                      aria-selected={isSel}
                      tabIndex={0}
                      onClick={() => onSelectDevice(dev.id)}
                      onKeyDown={(event) => handleRowKeyDown(event, idx, dev.id)}
                    >
                      <td>
                        <div className="device-cell">
                          <div className="device-glyph">
                            <DeviceGlyph category={dev.category} />
                          </div>
                          <div>
                            <div className="device-name">{dev.name}</div>
                            <div className="device-sub">
                              {CATEGORY_LABELS[dev.category]} · {dev.nodeName}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="mono">{dev.vidPid}</td>
                      <td className="mono">{dev.busId}</td>
                      <td>
                        <span className={`status-cell status-${badge.tone}`}>{badge.text}</span>
                      </td>
                      <td>{effMode === "TRANSPARENT" ? "透明模式" : "SDK 模式"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {filtered.length === 0 ? (
            <div style={{ padding: "36px 20px", textAlign: "center", color: "var(--text-secondary)" }}>
              没有匹配当前筛选条件的 USB 设备。
            </div>
          ) : null}
        </div>

        <div className="list-summary">
          <span>
            显示 {filtered.length} / {devices.length} 台 · 已独占 {claimedCount} · 受限 {blockedCount}
          </span>
          <span>{osMeta.note}</span>
        </div>
      </div>

      {activeDevice ? (
        <DeviceInspector
          device={activeDevice}
          platform={platform}
          policies={policies}
          recoveryHold={recoveryHold}
          isRecoveryTarget={activeDevice.id === diagDeviceId}
          isBusy={isBusy}
          onModeChange={onModeChange}
          onPrimaryAction={onPrimaryAction}
          onOpenAuditDrawer={onOpenAuditDrawer}
          onJumpDiagnostics={onJumpDiagnostics}
        />
      ) : (
        <aside className="inspector" aria-label="设备详情与操作">
          <div style={{ padding: "24px 8px", textAlign: "center", color: "var(--text-secondary)" }}>
            调整筛选条件后选择设备查看详情。
          </div>
        </aside>
      )}
    </div>
  );
}
