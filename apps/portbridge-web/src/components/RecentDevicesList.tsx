/**
 * 最近使用的已确认设备列表组件。
 * 默认最多直接展示两项以保持接入页紧凑，按主机 + 接口编号 + 型号区分同型号设备；
 * 点击设备仅回调来源主机地址用于查找，支持 <= 32 字本地别名编辑与单条删除。
 */
import { useEffect, useState } from "react";
import type { DeviceMemory } from "../services/deviceMemory";
import "../styles/desktopV2.css";

/** 别名允许的最大 Unicode 字符数，与 deviceMemory.ts 清洗规则保持一致。 */
export const MAX_DEVICE_ALIAS_LENGTH = 32;

/** 默认直接可见的最近设备条目数量上限。 */
export const RECENT_VISIBLE_LIMIT = 2;

/** RecentDevicesList 必需属性定义。 */
export interface RecentDevicesListProps {
  entries: DeviceMemory[];
  disabled: boolean;
  onFillHost: (host: string) => void;
  onRename: (entry: DeviceMemory, alias: string) => void;
  onForget: (entry: DeviceMemory) => void;
}

/** 生成区分同型号不同接口及不同来源主机的稳定键名。 */
export function formatMemoryKey(entry: Pick<DeviceMemory, "host" | "busid" | "vidPid">): string {
  return `${entry.host}|${entry.busid}|${entry.vidPid}`;
}

/** 去除首尾空白并按 Unicode 字符数将别名限制在 32 字以内。 */
export function clampAlias(raw: string): string {
  return Array.from(raw.trim()).slice(0, MAX_DEVICE_ALIAS_LENGTH).join("");
}

/** 将最近设备列表拆分为默认可见区与折叠区。 */
export function splitRecentEntries(entries: DeviceMemory[]): {
  visible: DeviceMemory[];
  hidden: DeviceMemory[];
} {
  return {
    visible: entries.slice(0, RECENT_VISIBLE_LIMIT),
    hidden: entries.slice(RECENT_VISIBLE_LIMIT)
  };
}

/** 渲染紧凑的可折叠最近使用设备清单，支持内联重命名与单条删除。 */
export function RecentDevicesList({
  entries,
  disabled,
  onFillHost,
  onRename,
  onForget
}: RecentDevicesListProps) {
  const [expanded, setExpanded] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftAlias, setDraftAlias] = useState("");

  /* 父层禁用操作或删除条目后自动收起失效的内联编辑态。 */
  useEffect(() => {
    if (disabled) {
      setEditingKey(null);
      return;
    }
    if (editingKey && !entries.some((item) => formatMemoryKey(item) === editingKey)) {
      setEditingKey(null);
    }
  }, [disabled, editingKey, entries]);

  if (entries.length === 0) {
    return null;
  }

  const { visible, hidden } = splitRecentEntries(entries);
  const displayed = expanded ? entries : visible;

  /** 进入指定条目的别名编辑态。 */
  const startEdit = (entry: DeviceMemory) => {
    setEditingKey(formatMemoryKey(entry));
    setDraftAlias(entry.alias);
  };

  /** 提交清洗后的别名并关闭编辑态（空字符串表示还原设备原名）。 */
  const submitEdit = (entry: DeviceMemory) => {
    onRename(entry, clampAlias(draftAlias));
    setEditingKey(null);
  };

  return (
    <section className="pbv2-section" aria-label="最近使用的设备">
      <div className="pbv2-head">
        <h4 className="pbv2-title">最近使用的设备</h4>
        <span className="pbv2-note">点选仅查找来源主机</span>
      </div>

      <div className="pbv2-recent-list">
        {displayed.map((entry) => {
          const key = formatMemoryKey(entry);
          const displayName = entry.alias || entry.name;
          const isEditing = editingKey === key;

          return (
            <div className="pbv2-recent-row" key={key}>
              {isEditing ? (
                <form
                  className="pbv2-rename-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    submitEdit(entry);
                  }}
                >
                  <input
                    type="text"
                    className="pbv2-rename-input"
                    value={draftAlias}
                    maxLength={MAX_DEVICE_ALIAS_LENGTH}
                    disabled={disabled}
                    autoFocus
                    placeholder={`留空恢复为 ${entry.name}`}
                    aria-label={`编辑 ${entry.name}（接口 ${entry.busid}）的别名`}
                    onChange={(event) => setDraftAlias(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === "Escape") {
                        event.preventDefault();
                        setEditingKey(null);
                      }
                    }}
                  />
                  <button type="submit" className="pbv2-btn" disabled={disabled}>
                    保存
                  </button>
                  <button
                    type="button"
                    className="pbv2-btn-link"
                    disabled={disabled}
                    onClick={() => setEditingKey(null)}
                  >
                    取消
                  </button>
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    className="pbv2-recent-pick"
                    disabled={disabled}
                    aria-label={`查找来源主机 ${entry.host}（${displayName}，接口 ${entry.busid}）`}
                    onClick={() => onFillHost(entry.host)}
                  >
                    <span className="pbv2-recent-name" title={displayName}>
                      {displayName}
                    </span>
                    {/* 优先展示来源 IP 与接口编号，确保窄屏与长原名下同型号设备仍可辨识。 */}
                    <span className="pbv2-recent-primary-meta">
                      <span className="pbv2-mono pbv2-recent-token">{entry.host}</span>
                      <span aria-hidden="true">·</span>
                      <span className="pbv2-recent-token">
                        接口 <span className="pbv2-mono">{entry.busid}</span>
                      </span>
                    </span>
                    <span
                      className="pbv2-recent-sub-meta"
                      title={entry.alias ? `${entry.name} · ${entry.vidPid}` : entry.vidPid}
                    >
                      {entry.alias ? `${entry.name} · ` : ""}
                      <span className="pbv2-mono">{entry.vidPid}</span>
                    </span>
                  </button>
                  <div className="pbv2-recent-actions">
                    <button
                      type="button"
                      className="pbv2-btn-link"
                      disabled={disabled}
                      aria-label={`设置 ${displayName}（接口 ${entry.busid}）别名`}
                      onClick={() => startEdit(entry)}
                    >
                      别名
                    </button>
                    <button
                      type="button"
                      className="pbv2-btn-link pbv2-btn-danger-link"
                      disabled={disabled}
                      aria-label={`删除 ${displayName}（接口 ${entry.busid}）记录`}
                      onClick={() => onForget(entry)}
                    >
                      删除
                    </button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>

      {hidden.length > 0 && (
        <div className="pbv2-recent-toggle-row">
          <button
            type="button"
            className="pbv2-btn-link"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? "收起多余记录" : `展开其余 ${hidden.length} 项`}
          </button>
        </div>
      )}
    </section>
  );
}
