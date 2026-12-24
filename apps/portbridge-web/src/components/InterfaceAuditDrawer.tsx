/**
 * 自定义接口级安全审计 Sheet 抽屉
 * 遵循整机独占红线与诚实二态决策（allow / isolate），移除虚假“仅限只读”。
 * 支持焦点进入、Tab 焦点陷阱、Esc 关闭与关闭后恢复原焦点。
 */
import { useEffect, useRef, useState } from "react";
import type {
  DeviceRecord,
  InterfaceAuditDecision,
  InterfaceAuditSubmission,
  UsbInterfaceDescriptor
} from "../types/controlPlane";
import {
  computeInterfaceAllowMask,
  formatAllowMaskHex,
  hasUnisolatedHighRiskInterface
} from "../utils/policy";
import { CloseIcon } from "./Icons";

interface InterfaceAuditDrawerProps {
  device: DeviceRecord | null;
  auditor: string;
  isSaving: boolean;
  onClose: () => void;
  onSave: (submission: InterfaceAuditSubmission) => void;
}

/**
 * 渲染焦点受限的接口级审计 Sheet 弹窗
 */
export function InterfaceAuditDrawer({
  device,
  auditor,
  isSaving,
  onClose,
  onSave
}: InterfaceAuditDrawerProps) {
  const [draft, setDraft] = useState<UsbInterfaceDescriptor[]>([]);
  const [highRiskAck, setHighRiskAck] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (device && device.interfaces) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setDraft(device.interfaces.map((item) => ({ ...item })));
      setHighRiskAck(false);
      const timer = window.setTimeout(() => {
        panelRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
      }, 0);
      return () => {
        window.clearTimeout(timer);
        prevFocusRef.current?.focus();
      };
    }
    return undefined;
  }, [device]);

  useEffect(() => {
    if (!device) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const focusables = panelRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [device, onClose]);

  if (!device || !device.interfaces) {
    return null;
  }

  const hasRiskAllowed = hasUnisolatedHighRiskInterface(draft);
  const allowMask = computeInterfaceAllowMask(draft);
  const allowMaskHex = formatAllowMaskHex(allowMask);
  const allowedCount = draft.filter((item) => item.decision === "allow").length;
  const staleWarning = Boolean(
    device.auditedDescriptorHash && device.auditedDescriptorHash !== device.descriptorHash
  );

  /** 更新单接口二态决策；高风险状态变化时重置确认勾选 */
  const updateDecision = (index: number, decision: InterfaceAuditDecision) => {
    const next = draft.map((item, idx) => (idx === index ? { ...item, decision } : item));
    setDraft(next);
    setHighRiskAck(false);
  };

  /** 更新单接口审核备注 */
  const updateNote = (index: number, note: string) => {
    setDraft(draft.map((item, idx) => (idx === index ? { ...item, note } : item)));
  };

  /** 校验高风险门禁后提交审计结论 */
  const handleSubmit = () => {
    if (isSaving || (hasRiskAllowed && !highRiskAck)) {
      return;
    }
    onSave({
      deviceId: device.id,
      descriptorHash: device.descriptorHash,
      interfaces: draft,
      allowMask,
      allowMaskHex,
      highRiskAcknowledged: highRiskAck,
      auditor
    });
  };

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="audit-drawer-title"
      onClick={(event) => {
        if (event.target === event.currentTarget && !isSaving) {
          onClose();
        }
      }}
    >
      <div className="drawer-panel" ref={panelRef}>
        <div className="drawer-head">
          <div>
            <h3 id="audit-drawer-title">接口级安全审计</h3>
            <p className="inspector-desc">
              {device.name} · <span className="mono">{device.vidPid}</span> · 指纹{" "}
              <span className="mono">{device.descriptorHash}</span>
            </p>
          </div>
          <button
            className="btn-icon"
            type="button"
            aria-label="关闭审计抽屉"
            disabled={isSaving}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="drawer-body">
          <div className="notice-box notice-info">
            复合设备遵循整机独占原则，不会拆给多个客户端。首版仅提供「允许 / 隔离阻止」二态（不做虚假协议级只读过滤），且{" "}
            <span className="mono">interface_allow_mask</span> 仅在 SDK 模式生效；透明模式始终整机透传。描述符指纹变更后旧审计自动失效。
          </div>

          {staleWarning ? (
            <div className="notice-box notice-warn">
              检测到设备描述符指纹已从 <span className="mono">{device.auditedDescriptorHash}</span> 变更为{" "}
              <span className="mono">{device.descriptorHash}</span>，旧审计已作废，请重新确认。
            </div>
          ) : null}

          {hasRiskAllowed ? (
            <div className="notice-box notice-danger">
              存在未隔离的高风险接口（例如 Mass Storage），保存前必须确认风险知情。
            </div>
          ) : null}

          {draft.map((iface, idx) => {
            const riskTone =
              iface.risk === "high"
                ? "status-danger"
                : iface.risk === "medium"
                  ? "status-warn"
                  : "status-ok";
            const riskLabel =
              iface.risk === "high" ? "高风险" : iface.risk === "medium" ? "中风险" : "低风险";

            return (
              <div className="audit-iface-row" key={iface.bInterfaceNumber}>
                <div className="audit-iface-top">
                  <strong>
                    IF#{iface.bInterfaceNumber} · {iface.name}
                  </strong>
                  <span className={`status-cell ${riskTone}`}>{riskLabel}</span>
                </div>
                <div className="audit-iface-meta">
                  <span>
                    类代码：<span className="mono">{iface.classCode}</span>
                  </span>
                  <span>
                    驱动：<span className="mono">{iface.boundDriver}</span>
                  </span>
                </div>
                <div className="audit-iface-meta">
                  <span>
                    端点：<span className="mono">{iface.endpoints}</span>
                  </span>
                </div>
                <div className="segmented" role="group" aria-label={`接口 ${iface.bInterfaceNumber} 决策`}>
                  {(
                    [
                      ["allow", "允许"],
                      ["isolate", "隔离阻止"]
                    ] as const
                  ).map(([dec, label]) => (
                    <button
                      key={dec}
                      type="button"
                      className="seg-option"
                      aria-pressed={iface.decision === dec}
                      onClick={() => updateDecision(idx, dec)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <input
                  className="field-input"
                  type="text"
                  value={iface.note}
                  placeholder="填写该接口审核备注"
                  aria-label={`接口 ${iface.bInterfaceNumber} 审核备注`}
                  onChange={(event) => updateNote(idx, event.target.value)}
                />
              </div>
            );
          })}
        </div>

        <div className="drawer-foot">
          {hasRiskAllowed ? (
            <label className="check-row">
              <input
                type="checkbox"
                checked={highRiskAck}
                onChange={(event) => setHighRiskAck(event.target.checked)}
              />
              <span>我已知悉放行高风险接口可能导致数据损坏，并保留整机独占与不重放 OUT 策略。</span>
            </label>
          ) : null}

          <div className="drawer-foot-row">
            <span className="inspector-desc">
              允许接口 <strong>{allowedCount}/{draft.length}</strong> ·{" "}
              <span className="mono">allow_mask={allowMaskHex}</span>
            </span>
            <div style={{ display: "flex", gap: "8px" }}>
              <button className="btn btn-secondary" type="button" disabled={isSaving} onClick={onClose}>
                取消
              </button>
              <button
                className="btn btn-primary"
                type="button"
                disabled={isSaving || (hasRiskAllowed && !highRiskAck)}
                onClick={handleSubmit}
              >
                {isSaving ? "保存中" : "保存审计结论"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
