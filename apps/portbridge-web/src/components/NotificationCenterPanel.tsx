/**
 * LendUSB 0.8.0 消息通知中心弹窗组件。
 * 汇总配对/接入申请、设备上线、异常中断、自动接入状态、中继状态与批量操作结果，
 * 支持一键「定位设备」跳转至对应页面。仅驻留内存，绝不记录密钥、邀请码或 240.x.y.z。
 */
import { useEffect, useRef } from "react";
import {
  formatNotificationTime,
  type NotificationEntry,
  type NotificationKind
} from "../utils/automationUx";
import { CloseIcon } from "./Icons";
import "../styles/automation.css";

/** 消息通知中心组件属性。 */
export interface NotificationCenterPanelProps {
  open: boolean;
  items: NotificationEntry[];
  onClose: () => void;
  onLocate: (item: NotificationEntry) => void;
  onMarkAllRead: () => void;
  onClear: () => void;
}

const KIND_LABELS: Record<NotificationKind, string> = {
  approval: "授权申请",
  online: "设备上线",
  disconnect: "异常中断",
  automation: "自动接入",
  relay: "中继状态",
  batch: "批量操作"
};

/** 渲染消息通知中心原生模态弹窗，支持 Esc 关闭与定位跳转。 */
export function NotificationCenterPanel({
  open,
  items,
  onClose,
  onLocate,
  onMarkAllRead,
  onClear
}: NotificationCenterPanelProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el || typeof el.showModal !== "function") return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className="pba-notif-dialog"
      aria-labelledby="pba-notif-title"
      onKeyDown={(event) => {
        /* 阻止数字键、Ctrl/Cmd+K/R 及 F5 穿透到底层切页或触发后台刷新扫描。 */
        event.stopPropagation();
        if (
          event.key === "F5" ||
          ((event.ctrlKey || event.metaKey) && ["k", "r"].includes(event.key.toLowerCase()))
        ) {
          event.preventDefault();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="pba-notif-body">
        <div className="pba-notif-head">
          <h2 id="pba-notif-title" className="pba-title">
            消息通知
          </h2>
          <div className="pba-notif-actions">
            {items.length > 0 && (
              <>
                <button
                  type="button"
                  className="btn btn-secondary pba-btn-compact"
                  onClick={onMarkAllRead}
                >
                  全部已读
                </button>
                <button
                  type="button"
                  className="pbc-link-btn"
                  onClick={onClear}
                >
                  清空
                </button>
              </>
            )}
            <button
              type="button"
              className="btn-icon"
              aria-label="关闭消息通知"
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          </div>
        </div>

        {items.length === 0 ? (
          <p className="pba-sub">暂无通知。配对申请、异常中断、自动接入状态和批量结果会汇总在这里。</p>
        ) : (
          <div className="pba-notif-list" role="list">
            {items.map((item) => (
              <div
                key={item.id}
                role="listitem"
                className={`pba-notif-row${item.read ? "" : " is-unread"}`}
              >
                <div className="pba-notif-main">
                  <div className="pba-row-title-line">
                    <strong>{item.title}</strong>
                    <span className="pba-meta">{KIND_LABELS[item.kind]}</span>
                    <span className="pba-meta">{formatNotificationTime(item.timeMs)}</span>
                  </div>
                  <span className="pba-meta">{item.detail}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary pba-btn-compact"
                  onClick={() => onLocate(item)}
                >
                  定位设备
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </dialog>
  );
}
