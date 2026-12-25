/**
 * Linux 0.6.0 角色安装与修复面板组件。
 * 仅在 Linux 且 STATUS 上报 roleSetup=true 时展示；只读探测不写入系统配置，
 * 必须经用户至少勾选一项角色并在确认框中同意系统授权后才会调用 CONFIGURE_ROLES。
 */
import { useEffect, useState } from "react";
import "../styles/platformV6.css";

/** LinuxRoleSetupPanel 属性定义。 */
export interface LinuxRoleSetupPanelProps {
  hostTool: boolean;
  clientTool: boolean;
  busy: boolean;
  disabled: boolean;
  errorText: string;
  noticeText: string;
  onRequestConfigure: (selection: { share: boolean; connect: boolean }) => void;
}

/** 渲染 Linux 角色状态只读摘要、角色勾选与系统授权配置入口。 */
export function LinuxRoleSetupPanel({
  hostTool,
  clientTool,
  busy,
  disabled,
  errorText,
  noticeText,
  onRequestConfigure
}: LinuxRoleSetupPanelProps) {
  /* 所选即配置后的最终角色：默认保留已启用角色，缺失角色由用户手动勾选添加。 */
  const [share, setShare] = useState(hostTool);
  const [connect, setConnect] = useState(clientTool);

  /* 仅当外部 STATUS 真实角色状态变更时同步勾选，禁止依赖本地勾选态导致无法取消最后一个。 */
  useEffect(() => {
    setShare(hostTool);
    setConnect(clientTool);
  }, [hostTool, clientTool]);

  const nothingSelected = !share && !connect;
  const allReady = hostTool && clientTool;
  const willRemove = (hostTool && !share) || (clientTool && !connect);

  return (
    <section className="surface-section pbp-role-panel" aria-label="Linux 角色安装与修复">
      <div className="section-head">
        <h2>Linux 角色安装与修复</h2>
        <p>
          当前状态为只读探测，不会自动修改系统配置。所选即为配置后的最终角色（保留已勾选、移除未勾选、勾选缺失角色可添加），确认后将通过系统授权（polkit）执行；普通用户直接运行桌面即可。
        </p>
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

      <div className="pbp-role-list">
        <label className="pbp-role-row">
          <span className="pbp-role-check">
            <input
              type="checkbox"
              className="pbp-role-input"
              checked={share}
              disabled={disabled || busy}
              onChange={(event) => setShare(event.currentTarget.checked)}
            />
            <span className="pbp-role-text">
              <strong>共享本机设备（主机角色）</strong>
              <span className="policy-desc">准备 usbip-host 与共享服务所需系统环境。</span>
            </span>
          </span>
          <span className={`status-cell ${hostTool ? "status-ok" : "status-warn"}`}>
            {hostTool ? "已就绪" : "未配置"}
          </span>
        </label>

        <label className="pbp-role-row">
          <span className="pbp-role-check">
            <input
              type="checkbox"
              className="pbp-role-input"
              checked={connect}
              disabled={disabled || busy}
              onChange={(event) => setConnect(event.currentTarget.checked)}
            />
            <span className="pbp-role-text">
              <strong>接入远程设备（客户端角色）</strong>
              <span className="policy-desc">准备 vhci-hcd 与虚拟 USB 接入所需系统环境。</span>
            </span>
          </span>
          <span className={`status-cell ${clientTool ? "status-ok" : "status-warn"}`}>
            {clientTool ? "已就绪" : "未配置"}
          </span>
        </label>
      </div>

      <div className="pbp-role-foot">
        <span className="policy-desc">
          {nothingSelected
            ? "请至少勾选一项角色。"
            : willRemove
              ? "注意：取消已就绪角色将移除对应配置。"
              : allReady
                ? "两项角色均已就绪；如遇驱动异常可勾选后重新修复。"
                : "取消系统授权或失败不会改变已有状态。"}
        </span>
        <button
          type="button"
          className="btn btn-primary"
          disabled={disabled || busy || nothingSelected}
          onClick={() => onRequestConfigure({ share, connect })}
        >
          {busy ? "正在配置…" : allReady ? "修复所选角色" : "配置所选角色"}
        </button>
      </div>
    </section>
  );
}
