/**
 * LendUSB 双机共享与远程接入主视图
 * 从本机 Agent 实时快照渲染设备列表与操作摘要，提供检索筛选、五级状态语义、
 * 私网地址即时校验、最近主机快捷填入、情境风险提醒与局域网地址一键复制。
 * 预留 0.2.0 局域网发现（discoverySlot）、最近设备（recentSlot）与本地别名展示扩展点，
 * 所有写操作均交由上层 App 经原生确认框与 Agent 执行，本组件不做本地乐观更新或类别拦截。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import type { UsbDevice } from "../services/desktopAgent";
import type { TauriAgentIpcStatus } from "../services/tauriClient";
import {
  filterAndSortLiveDevices,
  getDeviceActionLabel,
  getDeviceRiskHints,
  getDeviceStatusPresentation,
  validatePrivateIpv4,
  type LiveDeviceFilter
} from "../utils/liveUx";
import { CheckIcon, CloseIcon, CopyIcon, SearchIcon, UsbDeviceGlyph } from "./Icons";

import { PeerVersion } from "./ReleaseInfo";
import { APP_VERSION } from "../services/desktopV3";
import { getServiceExitSummary, type ServiceExitPolicy } from "../utils/serviceUx";

/** source 仅在响应与最近一次查询地址一致时存在，防止修改地址后误接入。 */
export interface QuickStartViewProps {
  role: "share" | "connect";
  devices: UsbDevice[] | null;
  selectedId: string;
  disabled: boolean;
  status: TauriAgentIpcStatus;
  address: string;
  source: string;
  peerVersion?: string | null;
  /** 0.6.0 可选对端平台标识，用于在查找后展示旧版 Linux 不兼容提醒。 */
  peerPlatform?: "WINDOWS" | "LINUX" | "MACOS";
  /** 0.6.0 macOS SDK 验证模式：仅发现/配对/枚举，隐藏透明接入按钮。 */
  sdkOnly?: boolean;
  noClient: string;
  onSelect: (id: string) => void;
  onRequest: (device: UsbDevice) => void;
  onAddress: (value: string) => void;
  onSearch: () => void;
  recentHosts?: string[];
  onPickRecentHost?: (host: string) => void;
  onRemoveRecentHost?: (host: string) => void;
  lastSyncedAt?: string;
  copiedValue?: string;
  onCopyText?: (value: string, label?: string) => void;
  focusInputRef?: RefObject<HTMLInputElement | null>;
  /** 0.2.0 局域网自动发现组件插槽，挂载在接入页地址输入框下方 */
  discoverySlot?: ReactNode;
  /** 最近使用设备区域。父组件只传入尚未在设备历史中出现的主机。 */
  recentSlot?: ReactNode;
  /** 可选本地别名解析器（仅用于展示，不改变真实设备身份与 VID:PID 展示） */
  getDeviceDisplayAlias?: (device: UsbDevice) => string;
  /** 接入页已选定远端来源时的一键更换电脑回调，清空当前查找并回到候选列表 */
  onClearSource?: () => void;
  /** 静默轮询异常且旧列表已清空时展示温和恢复占位，不冒充空列表 */
  staleSync?: boolean;
  /** 0.4 Windows 安全共享启用标志，控制版本差异与加密提示文案 */
  requireSecurity?: boolean;
  /** guarded=false 时仅禁用本机新建共享（available），仍保留停止共享与接入能力 */
  disableStartShare?: boolean;
  /** 禁用新建本机共享时的原因提示 */
  disableStartShareReason?: string;
  /** 接入页安全引导与配对面板插槽 */
  securityHintSlot?: ReactNode;
  /** 0.5.0 接入页收藏常用地址快捷查找插槽 */
  favoriteHostsSlot?: ReactNode;
  /** 0.7.0 接入页「我的电脑」与「通过邀请配对」插槽 */
  computersSlot?: ReactNode;
  relayJoinSlot?: ReactNode;
  /** 0.7.0 中继引用来源展示名（禁止将 240.x.y.z 填入地址框或直接展示） */
  sourceLabel?: string;
  isRelaySource?: boolean;
  /** 0.4.1 当前处于等待对方授权流程的设备 ID 与状态 */
  approvalWaitDeviceId?: string;
  approvalWaitStatus?: "waiting" | "resuming" | "cancelling" | null;
  /** 0.9.0 后台系统服务退出语义，确保各页退出说明一致且未确认运行时不承诺。 */
  serviceExitPolicy?: ServiceExitPolicy;
}

/** 渲染共享本机设备与接入远程设备两条主路径的工作区 */
export function QuickStartView({
  role,
  devices,
  selectedId,
  disabled,
  status,
  address,
  source,
  peerVersion,
  peerPlatform,
  sdkOnly = false,
  noClient,
  onSelect,
  onRequest,
  onAddress,
  onSearch,
  recentHosts = [],
  onPickRecentHost,
  onRemoveRecentHost,
  lastSyncedAt = "",
  copiedValue = "",
  onCopyText,
  focusInputRef,
  discoverySlot,
  recentSlot,
  getDeviceDisplayAlias,
  onClearSource,
  staleSync = false,
  requireSecurity = false,
  disableStartShare = false,
  disableStartShareReason = "",
  securityHintSlot,
  favoriteHostsSlot,
  computersSlot,
  relayJoinSlot,
  sourceLabel = "",
  isRelaySource = false,
  approvalWaitDeviceId = "",
  approvalWaitStatus = null,
  serviceExitPolicy = "desktop"
}: QuickStartViewProps) {
  const activeSourceLabel = sourceLabel || source;
  const local = role === "share";
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LiveDeviceFilter>("all");
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);

  /* 切换角色或远端主机来源时重置局部筛选，防止旧关键词隐藏新列表 */
  useEffect(() => {
    setQuery("");
    setFilter("all");
  }, [role, source]);

  const canShare = local ? status.hostTool : true;
  const selected = devices?.find((device) => device.id === selectedId);
  const selectedAlias = selected && getDeviceDisplayAlias ? getDeviceDisplayAlias(selected).trim() : "";
  const isWaitTarget = (device: UsbDevice | undefined) =>
    Boolean(!local && approvalWaitStatus && device && device.id === approvalWaitDeviceId);
  const getWaitPresentation = (wait: "waiting" | "resuming" | "cancelling") =>
    wait === "resuming"
      ? { label: "正在接入", tone: "accent" as const }
      : wait === "cancelling"
        ? { label: "取消中", tone: "neutral" as const }
        : { label: "等待同意", tone: "warn" as const };
  const selectedIsWaiting = isWaitTarget(selected) && approvalWaitStatus !== null;
  const baseLabel = !local && sdkOnly ? "" : getDeviceActionLabel(selected, canShare);
  const label = selectedIsWaiting && approvalWaitStatus
    ? approvalWaitStatus === "resuming"
      ? "正在接入…"
      : approvalWaitStatus === "cancelling"
        ? "取消中…"
        : "等待同意"
    : baseLabel;
  const selectedPresentation = selected
    ? selectedIsWaiting && approvalWaitStatus
      ? getWaitPresentation(approvalWaitStatus)
      : !local && sdkOnly && selected.state === "remote" && selected.allowed && !selected.forced
        ? { label: "可核对", tone: "neutral" as const }
        : getDeviceStatusPresentation(selected)
    : null;
  const riskHints = useMemo(
    () => (selected ? getDeviceRiskHints(selected, role) : []),
    [selected, role]
  );

  const addressCheck = useMemo(
    () => validatePrivateIpv4(address, status.addresses),
    [address, status.addresses]
  );
  const hasAddressError = Boolean(address.trim() && !addressCheck.valid);

  const onlineCount = useMemo(
    () => (devices ? devices.filter((d) => d.state !== "offline").length : 0),
    [devices]
  );
  const activeShareCount = useMemo(
    () => (devices ? devices.filter((d) => d.state === "shared" || d.state === "attached").length : 0),
    [devices]
  );
  const offlineCount = useMemo(
    () => (devices ? devices.filter((d) => d.state === "offline").length : 0),
    [devices]
  );

  const ordered = useMemo(
    () => filterAndSortLiveDevices(devices ?? [], query, filter, canShare),
    [devices, query, filter, canShare]
  );

  /** 支持设备列表使用上下方向键及 Home/End 快捷导航并同步焦点 */
  const handleRowKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let targetIndex = -1;
    if (event.key === "ArrowDown") {
      targetIndex = Math.min(index + 1, ordered.length - 1);
    } else if (event.key === "ArrowUp") {
      targetIndex = Math.max(index - 1, 0);
    } else if (event.key === "Home") {
      targetIndex = 0;
    } else if (event.key === "End") {
      targetIndex = ordered.length - 1;
    }
    if (targetIndex >= 0 && targetIndex !== index) {
      event.preventDefault();
      const targetDevice = ordered[targetIndex];
      if (targetDevice) {
        onSelect(targetDevice.id);
        rowRefs.current[targetIndex]?.focus();
      }
    }
  };

  const showShareFilterBar = local && devices && devices.length > 0;
  const showConnectFilterBar = !local && devices && devices.length > 1;
  const isDestructiveAction = selected?.state === "offline" || selected?.state === "shared";
  const hasConnectExtSlots = Boolean(discoverySlot || recentSlot || computersSlot || relayJoinSlot);

  return (
    <div className="quickstart-layout">
      <section className="quickstart-flow" aria-label="USB 设备选择">
        <div className="quickstart-section">
          <div className="quickstart-section-heading">
            <div>
              <h3>{local ? "选择插在这台电脑上的设备" : "查找共享电脑"}</h3>
              <p>
                {local
                  ? "插拔设备后列表会自动更新。同名设备可按接口编号与 VID:PID 区分。"
                  : "选择同一局域网的电脑，或输入共享电脑的 IPv4 地址。"}
              </p>
            </div>
            {devices && (
              <div className="quickstart-meta-stack">
                <span className="quickstart-count">
                  {onlineCount} 台在线
                  {local && activeShareCount > 0 ? ` · ${activeShareCount} 台共享中` : ""}
                </span>
                {lastSyncedAt && <span className="quickstart-sync-time">同步于 {lastSyncedAt}</span>}
              </div>
            )}
          </div>

          {!local && (
            <>
              {isRelaySource && source ? (
                <div className="pbr7-source-bar" role="status" aria-label="当前中继来源电脑">
                  <div className="pbr7-source-info">
                    <strong>{activeSourceLabel}</strong>
                    <span>通过自建中继安全连接</span>
                  </div>
                  {onClearSource && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={disabled}
                      onClick={onClearSource}
                    >
                      更换电脑
                    </button>
                  )}
                </div>
              ) : (
                <form
                  className="live-search"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (addressCheck.valid && !disabled) onSearch();
                  }}
                >
                  <input
                    ref={focusInputRef}
                    type="text"
                    aria-label="共享电脑的局域网 IPv4 地址"
                    aria-invalid={hasAddressError}
                    aria-describedby={hasAddressError ? "connect-address-hint" : undefined}
                    required
                    autoComplete="off"
                    inputMode="decimal"
                    placeholder="例如 192.168.1.20"
                    className="field-input mono"
                    value={address}
                    maxLength={32}
                    disabled={disabled}
                    onChange={(event) => onAddress(event.currentTarget.value)}
                  />
                  <button
                    className="btn btn-primary"
                    type="submit"
                    disabled={disabled || !addressCheck.valid}
                  >
                    查找设备
                  </button>
                  {source && onClearSource && (
                    <button
                      className="btn btn-secondary"
                      type="button"
                      disabled={disabled}
                      onClick={onClearSource}
                    >
                      更换电脑
                    </button>
                  )}
                </form>
              )}

              {source && !isRelaySource && (
                <div className="field-hint" role="status">
                  对方 LendUSB{" "}
                  <PeerVersion
                    local={status.appVersion ?? APP_VERSION}
                    remote={peerVersion}
                    remotePlatform={peerPlatform}
                    requireSecurity={requireSecurity}
                  />
                </div>
              )}
              {securityHintSlot}
              {!isRelaySource && hasAddressError && (
                <div id="connect-address-hint" className="field-hint field-hint-danger" role="status">
                  {addressCheck.message}
                </div>
              )}

              {!source && favoriteHostsSlot}

              {/* 已接入设备的主机由历史面板展示，此处只保留其余成功查找记录。 */}
              {!source && recentHosts.length > 0 && (
                <div className="recent-hosts" aria-label="最近查找的主机">
                  <span className="recent-hosts-label">最近使用</span>
                  <div className="recent-hosts-list">
                    {recentHosts.map((host) => (
                      <span className="recent-host-chip" key={host}>
                        <button
                          type="button"
                          className="recent-host-pick mono"
                          disabled={disabled}
                          onClick={() => {
                            if (onPickRecentHost) {
                              onPickRecentHost(host);
                            } else {
                              onAddress(host);
                            }
                          }}
                        >
                          {host}
                        </button>
                        {onRemoveRecentHost && (
                          <button
                            type="button"
                            className="recent-host-remove"
                            aria-label={`移除历史主机 ${host}`}
                            disabled={disabled}
                            onClick={() => onRemoveRecentHost(host)}
                          >
                            <CloseIcon />
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {!local && sdkOnly && (
            <div className="notice-box notice-info" role="note">
              <strong className="notice-title">SDK 验证模式</strong>
              <span>当前系统仅支持局域网发现、配对、枚举已配对主机远程设备与环境诊断，不支持透明挂载、驱动配置与自动恢复。</span>
            </div>
          )}

          {!local && !sdkOnly && noClient && (
            <div className="notice-box notice-warn">{noClient} 仍可查找共享设备。</div>
          )}

          {local && !status.hostTool && (
            <div className="notice-box notice-warn">
              {status.platform === "WINDOWS"
                ? "请安装 usbipd-win 并启动服务，然后刷新。"
                : status.platform === "LINUX"
                  ? status.roleSetup
                    ? "请前往「运行状态」通过系统授权配置共享角色，并确认 USB 总线与 usbipd 服务就绪。当前只能查看状态。"
                    : "请安装 usbip 工具，加载 usbip-host 并启动 usbipd。当前只能查看设备。"
                  : "当前系统暂不支持本机 USB 共享。"}
            </div>
          )}

          {(showShareFilterBar || showConnectFilterBar) && (
            <div className="live-toolbar">
              <div className="search-wrap live-filter-search">
                <SearchIcon />
                <input
                  ref={local ? focusInputRef : undefined}
                  type="search"
                  className="search-input"
                  value={query}
                  placeholder="搜索设备名、VID:PID 或接口编号"
                  aria-label="筛选 USB 设备"
                  disabled={disabled}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                />
              </div>

              {showShareFilterBar && (
                <div className="segmented" role="group" aria-label="按状态筛选本机设备">
                  <button
                    type="button"
                    className="seg-option"
                    aria-pressed={filter === "all"}
                    onClick={() => setFilter("all")}
                  >
                    全部
                  </button>
                  <button
                    type="button"
                    className="seg-option"
                    aria-pressed={filter === "active"}
                    onClick={() => setFilter("active")}
                  >
                    共享中{activeShareCount > 0 ? ` (${activeShareCount})` : ""}
                  </button>
                  <button
                    type="button"
                    className="seg-option"
                    aria-pressed={filter === "ready"}
                    onClick={() => setFilter("ready")}
                  >
                    可共享
                  </button>
                  {offlineCount > 0 && (
                    <button
                      type="button"
                      className="seg-option"
                      aria-pressed={filter === "offline"}
                      onClick={() => setFilter("offline")}
                    >
                      离线登记 ({offlineCount})
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {local && devices && !devices.some((d) => d.state !== "offline") && (
            <div className="quickstart-empty" role="status">
              <strong>没有检测到在线 USB 设备</strong>
              <span>请检查设备连接和系统驱动，然后点“刷新”。</span>
            </div>
          )}

          {devices === null && staleSync && (
            <div className="quickstart-empty" role="status">
              <strong>正在重新读取设备状态</strong>
              <span>上次自动同步未收到完整响应，为避免展示过期信息已暂清列表，请稍候或点击上方「刷新」核对。</span>
            </div>
          )}

          {!local && !source && devices === null && !staleSync && !hasConnectExtSlots && (
            <div className="quickstart-empty connect-guide" role="note">
              <strong>{sdkOnly ? "SDK 验证模式三步操作" : "如何接入另一台电脑的 USB 设备"}</strong>
              <ol className="connect-steps">
                <li>发现或输入共享电脑的局域网 IPv4 地址。</li>
                <li>{sdkOnly ? "向可信电脑申请配对并输入 6 位临时配对码。" : "配对可信电脑并在对方确认设备授权。"}</li>
                <li>{sdkOnly ? "枚举已配对主机的设备信息，用于 SDK 对接核对。" : "接入设备并在「已接入设备」页监控或断开。"}</li>
              </ol>
            </div>
          )}

          {!local && devices?.length === 0 && (
            <div className="quickstart-empty" role="status">
              <strong>{activeSourceLabel} 没有可接入的设备</strong>
              <span>请确认设备已插好、已开启共享，并且没有被其他电脑占用。</span>
              {onClearSource && (
                <button
                  type="button"
                  className="link-btn"
                  disabled={disabled}
                  onClick={onClearSource}
                >
                  {isRelaySource ? "返回我的电脑并更换其他电脑" : "返回局域网发现并更换其他电脑"}
                </button>
              )}
            </div>
          )}

          {devices && devices.length > 0 && ordered.length === 0 && (
            <div className="quickstart-empty" role="status">
              <strong>没有匹配当前筛选条件的设备</strong>
              <span>当前筛选隐藏了 {devices.length} 台设备。</span>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
              >
                清除搜索与筛选条件
              </button>
            </div>
          )}
        </div>

        {/* 0.7.0 我的电脑与跨网邀请配对插槽 */}
        {!local && computersSlot && (
          <div className="v2-slot-section">{computersSlot}</div>
        )}
        {!local && relayJoinSlot && (
          <div className="v2-slot-section">{relayJoinSlot}</div>
        )}
        {/* 0.2.0 局域网自动发现与最近使用扩展插槽：采用无嵌套发丝分割区块 */}
        {!local && discoverySlot && (
          <div className="v2-slot-section">{discoverySlot}</div>
        )}
        {!local && recentSlot && (
          <div className="v2-slot-section">{recentSlot}</div>
        )}

        {ordered.length > 0 && (
          <div className="live-list" role="group" aria-label="选择 USB 设备">
            {ordered.map((device, index) => {
            const presentation =
              isWaitTarget(device) && approvalWaitStatus
                ? getWaitPresentation(approvalWaitStatus)
                : !local && sdkOnly && device.state === "remote" && device.allowed && !device.forced
                  ? { label: "可核对", tone: "neutral" as const }
                  : getDeviceStatusPresentation(device);
              const alias = getDeviceDisplayAlias ? getDeviceDisplayAlias(device).trim() : "";
              const displayTitle = alias || device.name;
              return (
                <button
                  key={device.id}
                  ref={(el) => {
                    rowRefs.current[index] = el;
                  }}
                  type="button"
                  aria-pressed={device.id === selectedId}
                  disabled={disabled}
                  className="live-row"
                  onClick={() => onSelect(device.id)}
                  onKeyDown={(event) => handleRowKeyDown(event, index)}
                >
                  <span className="device-glyph">
                    <UsbDeviceGlyph name={device.name} />
                  </span>
                  <span className="quickstart-device-main">
                    <strong>{displayTitle}</strong>
                    <span className="quickstart-device-meta">
                      {alias && alias !== device.name && (
                        <span className="device-alias-orig">{device.name} · </span>
                      )}
                      <span className="mono">{device.vidPid || "未知型号"}</span>
                      {" · "}
                      {device.busid ? "接口 " + device.busid : "离线记录"}
                      {device.state === "attached" && device.client ? ` · 由 ${device.client} 使用` : ""}
                    </span>
                  </span>
                  <span className={`status-cell status-${presentation.tone}`}>
                    {presentation.label}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <aside className="quickstart-summary" aria-label="确认操作">
        {/* 标题与设备信息保持为一组，和左栏标题、说明使用相同的行间距。 */}
        <div className="summary-head-block">
          <div className="summary-title-row">
            <h3>{selected ? selectedAlias || selected.name : "操作提示"}</h3>
            {selectedPresentation && (
              <span className={`status-cell status-${selectedPresentation.tone}`}>
                {selectedPresentation.label}
              </span>
            )}
          </div>
          {selected && selectedAlias && selectedAlias !== selected.name && (
            <p className="device-alias-orig">设备原名：{selected.name}</p>
          )}
          {selected && (
            <p className="mono">
              {selected.vidPid || "未知型号"}
              {selected.busid ? ` · 接口 ${selected.busid}` : " · 离线登记"}
            </p>
          )}
        </div>

        {!selected && (
          <p>
            {local
              ? "在左侧选择一台本机 USB 设备，即可查看操作说明并开始或停止共享。"
              : source
                ? "在左侧选择一台远端共享设备，核对接口编号后即可接入到本机。"
                : "先在插有设备的电脑上开启共享，再从局域网发现、最近使用或地址栏查找设备。"}
          </p>
        )}

        {selected?.state === "attached" && (
          <p>
            设备正由 <strong>{selected.client || "接入端"}</strong> 使用。请先在接入端「已接入设备」中断开，再回到此处停止共享。
          </p>
        )}
        {selected?.state === "offline" && (
          <p>设备已拔出，但系统仍保留共享登记。取消后下次插入如需共享请重新开启。</p>
        )}
        {selected?.forced && (
          <p>设备处于强制绑定状态，请使用系统 USB/IP 工具检查驱动后再刷新。</p>
        )}
        {selected?.state === "unavailable" && (
          <p>系统尚未就绪该设备的驱动，请等待驱动加载完成后刷新。</p>
        )}
        {selected && !local && sdkOnly && (
          <p>
            已核对远端设备 {selected.vidPid || "未知型号"}（接口 {selected.busid || "未知"}）。macOS 当前为 SDK 验证模式，不执行透明挂载。
          </p>
        )}
        {selected &&
          !( !local && sdkOnly ) &&
          !label &&
          !selected.forced &&
          !["attached", "unavailable"].includes(selected.state) &&
          !(local && !status.hostTool) && (
            <p>设备信息不完整，请在共享电脑上检查连接状态并刷新。</p>
          )}
        {selected?.state === "available" && label && (
          <p>共享的是整台设备。另一台电脑接入后，本机将暂时无法使用它的所有功能。</p>
        )}
        {selected?.state === "shared" && label && (
          <p>设备当前正在等待局域网内接入。若不再需要共享，可立即停止共享以恢复本机使用。</p>
        )}
        {selected?.state === "remote" && label && (
          <p>接入会把整台设备交给本机使用。请核对接口编号，并确认来源主机可信。</p>
        )}

        {selected && riskHints.length > 0 && (selected.state === "available" || selected.state === "remote") && (
          <div className="risk-checklist" aria-label="操作前安全检查">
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
        )}

        {local && disableStartShare && selected?.state === "available" && (
          <div className="notice-box notice-warn" role="alert">
            <span>{disableStartShareReason || "当前端口隔离未就绪，不能新建本机共享。"}</span>
          </div>
        )}

        {label && selected && (
          <button
            type="button"
            className={`btn quickstart-start ${isDestructiveAction ? "btn-danger" : "btn-primary"}`}
            disabled={
              disabled ||
              (local && disableStartShare && selected.state === "available") ||
              (!local && (!source || Boolean(noClient)))
            }
            onClick={() => onRequest(selected)}
          >
            {label}
          </button>
        )}

        {local ? (
          <>
            <div className="live-address">
              <div className="live-address-head">
                <strong>本机局域网地址</strong>
                {status.addresses.length > 1 && (
                  <span className="live-address-tip">选同网段地址</span>
                )}
              </div>
              {status.addresses.length ? (
                <div className="live-ip-list">
                  {status.addresses.map((ip) => {
                    const isCopied = copiedValue === ip;
                    return (
                      <div className="live-ip-row" key={ip}>
                        <span className="mono">{ip}</span>
                        {onCopyText && (
                          <button
                            type="button"
                            className={`btn-copy ${isCopied ? "is-copied" : ""}`}
                            aria-label={`复制局域网地址 ${ip}`}
                            onClick={() => onCopyText(ip, `地址 ${ip}`)}
                          >
                            {isCopied ? <CheckIcon /> : <CopyIcon />}
                            <span>{isCopied ? "已复制" : "复制"}</span>
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <span>未找到私网 IPv4，请检查网络连接。</span>
              )}
            </div>
            <p>共享后，可在另一台电脑的“接入远程设备”中通过局域网发现或地址查找。</p>
          </>
        ) : source ? (
          <p>
            {sdkOnly
              ? `当前枚举结果来自 ${activeSourceLabel}，仅供 SDK 对接核对设备信息。`
              : `当前设备来自 ${activeSourceLabel}。接入后可在“已接入设备”中查看虚拟端口并随时断开。`}
          </p>
        ) : null}

        <div className="notice-box notice-warn">
          {!local && sdkOnly
            ? "macOS 当前为 SDK 验证模式：仅支持发现、配对、枚举设备与诊断；不会自动退回明文。"
            : requireSecurity
              ? local
                ? getServiceExitSummary(serviceExitPolicy, "share")
                : "默认强制加密与按设备授权，不会自动退回明文；请仅向可信电脑申请配对并核对设备信息。"
              : local
                ? "仅限可信局域网。原生 USB/IP 未加密，能访问本机 TCP 3240 端口的电脑也可能接入。"
                : "仅限可信局域网。原生 USB/IP 未加密，能访问共享电脑 TCP 3240 端口的电脑也可能接入；请仅接入来源可信的设备。"}
        </div>
      </aside>
    </div>
  );
}
