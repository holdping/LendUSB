/**
 * 设备工作台右侧检查器面板
 * 使用集中式 resolveDevicePrimaryAction 决定主操作，杜绝空按钮与非法状态切换。
 */
import type {
  AccessMode,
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
  resolveDevicePrimaryAction,
  resolveEffectiveMode
} from "../utils/policy";

interface DeviceInspectorProps {
  device: DeviceRecord;
  platform: Platform;
  policies: PolicyMatrix;
  recoveryHold: boolean;
  isRecoveryTarget: boolean;
  isBusy: boolean;
  onModeChange: (deviceId: string, mode: AccessMode) => void;
  onPrimaryAction: (device: DeviceRecord, action: DevicePrimaryActionKind) => void;
  onOpenAuditDrawer: (device: DeviceRecord) => void;
  onJumpDiagnostics: (deviceId: string) => void;
}

/** 渲染单个设备的硬件信息、模式切换与租约控制按钮 */
export function DeviceInspector({
  device,
  platform,
  policies,
  recoveryHold,
  isRecoveryTarget,
  isBusy,
  onModeChange,
  onPrimaryAction,
  onOpenAuditDrawer,
  onJumpDiagnostics
}: DeviceInspectorProps) {
  const osMeta = PLATFORM_CAPABILITIES[platform];
  const effectiveMode = resolveEffectiveMode(platform, device.preferredMode);
  const blocked = isDevicePolicyBlocked(device, policies);
  const badge = getDeviceStatusBadge(
    device,
    policies,
    osMeta.hostName,
    recoveryHold && isRecoveryTarget
  );
  const plan = resolveDevicePrimaryAction(device, policies, osMeta.hostName, isBusy);
  const hasInterfaces = Boolean(device.interfaces && device.interfaces.length > 0);
  const allowMaskWarning =
    device.category === "composite" && effectiveMode === "TRANSPARENT" && !blocked;

  const btnClass =
    plan.tone === "danger"
      ? "btn btn-danger"
      : plan.tone === "secondary"
        ? "btn btn-secondary"
        : "btn btn-primary";

  return (
    <aside className="inspector" aria-label="设备详情与操作">
      <div className="inspector-head">
        <div className="inspector-title-row">
          <h2 className="inspector-title">{device.name}</h2>
          <span className={`status-cell status-${badge.tone}`}>{badge.text}</span>
        </div>
        <p className="inspector-desc">
          {device.vendor} · {CATEGORY_LABELS[device.category]}
        </p>
      </div>

      {device.protocolState === "OFFLINE" ? (
        <div className="notice-box notice-warn">{device.note}</div>
      ) : recoveryHold && isRecoveryTarget ? (
        <div className="notice-box notice-warn">
          会话已进入断连待人工确认状态，请前往诊断视图重新发起 CLAIM 或安全释放租约。
        </div>
      ) : blocked ? (
        <div className="notice-box notice-danger">{device.note}</div>
      ) : allowMaskWarning ? (
        <div className="notice-box notice-warn">
          透明模式忽略 interface_allow_mask 并按整机透传；如需应用接口白名单，请切换至 SDK 模式。
        </div>
      ) : !osMeta.transparentAvailable ? (
        <div className="notice-box notice-info">{osMeta.transparentReason}</div>
      ) : null}

      <div className="inspector-section">
        <h3 className="section-label">硬件与租约信息</h3>
        <div className="kv-grid">
          <div className="kv-item">
            <span className="kv-k">VID:PID</span>
            <span className="kv-v mono" title={device.vidPid}>{device.vidPid}</span>
          </div>
          <div className="kv-item">
            <span className="kv-k">BusID</span>
            <span className="kv-v mono" title={device.busId}>{device.busId}</span>
          </div>
          <div className="kv-item">
            <span className="kv-k">所属节点</span>
            <span className="kv-v" title={device.nodeName}>{device.nodeName}</span>
          </div>
          <div className="kv-item">
            <span className="kv-k">USB 速率</span>
            <span className="kv-v" title={device.speedLabel}>{device.speedLabel}</span>
          </div>
          <div className="kv-item">
            <span className="kv-k">驱动状态</span>
            <span className="kv-v mono" title={device.driverState}>{device.driverState}</span>
          </div>
          <div className="kv-item">
            <span className="kv-k">独占持有者</span>
            <span className="kv-v" title={device.owner || "空闲"}>{device.owner || "空闲"}</span>
          </div>
          <div className="kv-item">
            <span className="kv-k">租约策略</span>
            <span className="kv-v" title={device.ttlLabel}>{device.ttlLabel}</span>
          </div>
          <div className="kv-item">
            <span className="kv-k">白名单掩码</span>
            <span className="kv-v mono" title={device.allowMaskHex || "整机默认"}>
              {device.allowMaskHex || (device.category === "composite" ? "0x00000000" : "整机默认")}
            </span>
          </div>
        </div>
      </div>

      <div className="inspector-section">
        <h3 className="section-label">接入模式</h3>
        <div className="segmented" role="group" aria-label="选择设备接入模式" style={{ width: "100%" }}>
          <button
            type="button"
            className="seg-option"
            style={{ flex: 1 }}
            aria-pressed={effectiveMode === "TRANSPARENT"}
            disabled={!osMeta.transparentAvailable || isBusy}
            onClick={() => onModeChange(device.id, "TRANSPARENT")}
          >
            透明模式
          </button>
          <button
            type="button"
            className="seg-option"
            style={{ flex: 1 }}
            aria-pressed={effectiveMode === "SDK"}
            disabled={isBusy}
            onClick={() => onModeChange(device.id, "SDK")}
          >
            SDK 模式
          </button>
        </div>
        <p className="inspector-desc">
          {effectiveMode === "TRANSPARENT"
            ? "以虚拟 USB 出现在操作系统设备树中（整机透传）。"
            : "通过用户态 API 安全访问，无需系统级虚拟总线驱动。"}
        </p>
      </div>

      <div className="inspector-section">
        <h3 className="section-label">端点摘要</h3>
        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
          {device.endpoints.map((ep) => (
            <div className="ep-row" key={ep.addr}>
              <span className="mono">{ep.addr}</span>
              <span style={{ color: "var(--text-secondary)" }}>
                {ep.type} · {ep.maxPacketBytes} B
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="inspector-actions">
        <button
          type="button"
          className={btnClass}
          disabled={plan.disabled}
          onClick={() => {
            if (plan.kind !== "none") {
              onPrimaryAction(device, plan.kind);
            }
          }}
        >
          {plan.label}
        </button>

        {hasInterfaces && plan.kind !== "audit_drawer" && device.protocolState !== "OFFLINE" ? (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={isBusy}
            onClick={() => onOpenAuditDrawer(device)}
          >
            查看或修改接口审计
          </button>
        ) : null}

        <button
          type="button"
          className="link-btn"
          onClick={() => onJumpDiagnostics(device.id)}
        >
          在诊断视图中查看该设备协议流
        </button>
      </div>
    </aside>
  );
}
