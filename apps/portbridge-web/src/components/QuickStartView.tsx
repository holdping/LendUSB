/**
 * PortBridge 普通用户快速开始页。
 * 页面只暴露角色、设备和目标节点三个选择，复杂策略仍保留在专家工作台中。
 */
import { useMemo } from "react";
import type {
  DevicePrimaryActionKind,
  DeviceRecord,
  NodeRecord,
  Platform,
  PolicyMatrix
} from "../types/controlPlane";
import { PLATFORM_CAPABILITIES } from "../utils/policy";
import {
  getQuickStartAction,
  getQuickStartCandidates,
  getQuickStartNodes,
  getQuickStartStep,
  type QuickStartRole
} from "../utils/quickStart";

interface QuickStartViewProps {
  platform: Platform;
  role: QuickStartRole;
  devices: DeviceRecord[];
  nodes: NodeRecord[];
  policies: PolicyMatrix;
  selectedDeviceId: string;
  selectedNodeId: string;
  isBusy: boolean;
  onRoleChange: (role: QuickStartRole) => void;
  onSelectDevice: (id: string) => void;
  onSelectNode: (id: string) => void;
  onStart: (device: DeviceRecord, action: DevicePrimaryActionKind, role: QuickStartRole) => void;
  onOpenDevices: () => void;
}

function roleLabel(role: QuickStartRole): string {
  return role === "share" ? "把本机设备分享出去" : "接入另一台电脑的设备";
}

function roleDescription(role: QuickStartRole): string {
  return role === "share"
    ? "这台电脑连接着 USB 设备，准备让另一台电脑使用。"
    : "USB 设备已经在另一台电脑上共享，准备接入本机。";
}

/** 渲染一个真实操作步骤，避免把技术字段提前暴露给普通用户。 */
function StepLabel({ number, title, active }: { number: number; title: string; active: boolean }) {
  return (
    <div className={`quickstart-step-label${active ? " is-active" : ""}`}>
      <span className="quickstart-step-number" aria-hidden="true">
        {number}
      </span>
      <span>{title}</span>
    </div>
  );
}

/** 快速开始主视图。 */
export function QuickStartView({
  platform,
  role,
  devices,
  nodes,
  policies,
  selectedDeviceId,
  selectedNodeId,
  isBusy,
  onRoleChange,
  onSelectDevice,
  onSelectNode,
  onStart,
  onOpenDevices
}: QuickStartViewProps) {
  const candidates = useMemo(
    () => getQuickStartCandidates(devices, policies, role),
    [devices, policies, role]
  );
  const selectedDevice = candidates.find((device) => device.id === selectedDeviceId) || candidates[0] || null;
  const hostName = PLATFORM_CAPABILITIES[platform].hostName;
  const nodeOptions = useMemo(() => {
    return getQuickStartNodes(nodes, selectedDevice, role, hostName);
  }, [nodes, role, selectedDevice, hostName]);
  const selectedNode = nodeOptions.find((node) => node.id === selectedNodeId) || nodeOptions[0] || null;
  const action = selectedDevice ? getQuickStartAction(selectedDevice, role) : null;
  const step = getQuickStartStep(role, selectedDevice, selectedNode);
  const canStart = Boolean(selectedDevice && selectedNode && action && action.kind !== "none" && !isBusy);

  return (
    <div className="quickstart-page">
      <section className="quickstart-heading" aria-labelledby="quickstart-title">
        <div>
          <h2 id="quickstart-title">三步完成 USB 共享</h2>
          <p>不需要记 BusID，也不用手动输入命令。选好设备和目标电脑后，PortBridge 会替你完成检查。</p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={onOpenDevices}>
          打开全部设备
        </button>
      </section>

      <div className="quickstart-layout">
        <section className="quickstart-flow" aria-label="快速开始向导">
          <div className="quickstart-progress" aria-label={`当前第 ${step} 步`}>
            <StepLabel number={1} title="选择操作" active={step === 1} />
            <span className="quickstart-progress-line" aria-hidden="true" />
            <StepLabel number={2} title="选择设备" active={step === 2} />
            <span className="quickstart-progress-line" aria-hidden="true" />
            <StepLabel number={3} title="确认连接" active={step === 3} />
          </div>

          <div className="quickstart-section">
            <h3>你要做什么</h3>
            <div className="quickstart-choice-grid" role="radiogroup" aria-label="选择 USB 操作">
              {(["share", "connect"] as const).map((nextRole) => (
                <button
                  key={nextRole}
                  type="button"
                  className={`quickstart-choice${role === nextRole ? " is-selected" : ""}`}
                  role="radio"
                  aria-checked={role === nextRole}
                  onClick={() => onRoleChange(nextRole)}
                >
                  <span className="quickstart-choice-title">{roleLabel(nextRole)}</span>
                  <span className="quickstart-choice-description">{roleDescription(nextRole)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="quickstart-section">
            <div className="quickstart-section-heading">
              <div>
                <h3>选择设备</h3>
                <p>{role === "share" ? "只显示插在本机、可以安全共享的设备。" : "只显示另一台电脑已经共享、可以接入的设备。"}</p>
              </div>
              <span className="quickstart-count">{candidates.length} 台可用</span>
            </div>

            {candidates.length > 0 ? (
              <div className="quickstart-device-list" role="radiogroup" aria-label="选择 USB 设备">
                {candidates.map((device) => (
                  <button
                    key={device.id}
                    type="button"
                    className={`quickstart-device${selectedDevice?.id === device.id ? " is-selected" : ""}`}
                    role="radio"
                    aria-checked={selectedDevice?.id === device.id}
                    onClick={() => onSelectDevice(device.id)}
                  >
                    <span className="quickstart-device-main">
                      <span className="quickstart-device-name">{device.name}</span>
                      <span className="quickstart-device-meta">{device.vendor} · {device.nodeName}</span>
                    </span>
                    <span className="quickstart-device-status">
                      {device.localExported && role === "share" ? "已共享" : "可用"}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="quickstart-empty" role="status">
                <strong>{role === "share" ? "还没有可共享的本机设备" : "还没有可接入的远程设备"}</strong>
                <span>
                  {role === "share"
                    ? "请插入串口、开发板或自定义 Bulk 设备后刷新总线。"
                    : "请先在另一台电脑打开共享，并确认网络连接正常。"}
                </span>
                <button type="button" className="link-btn" onClick={onOpenDevices}>
                  查看设备状态
                </button>
              </div>
            )}
          </div>

          <div className="quickstart-section">
            <div className="quickstart-section-heading">
              <div>
                <h3>{role === "share" ? "选择使用它的电脑" : "确认设备来源"}</h3>
                <p>{role === "share" ? "只需要选一次，后续可以在节点页修改。" : "这是设备当前所在的 Host 节点。"}</p>
              </div>
            </div>
            {nodeOptions.length > 0 ? (
              <div className="quickstart-node-list" role="radiogroup" aria-label="选择目标电脑">
                {nodeOptions.map((node) => (
                  <button
                    key={node.id}
                    type="button"
                    className={`quickstart-node${selectedNode?.id === node.id ? " is-selected" : ""}`}
                    role="radio"
                    aria-checked={selectedNode?.id === node.id}
                    onClick={() => onSelectNode(node.id)}
                  >
                    <span>
                      <strong>{node.name}</strong>
                      <small>{node.os} · {node.addr}</small>
                    </span>
                    <span className="quickstart-node-latency">{node.latency}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="quickstart-empty" role="status">
                <strong>{selectedDevice ? "还没有已配对的电脑" : "先选择一个设备"}</strong>
                <span>
                  {selectedDevice
                    ? "先到节点页完成一次配对，再回来开始共享。"
                    : "选择设备后，这里会自动显示可用的目标电脑。"}
                </span>
                <button type="button" className="link-btn" onClick={onOpenDevices}>
                  {selectedDevice ? "先去查看设备" : "打开全部设备"}
                </button>
              </div>
            )}
          </div>
        </section>

        <aside className="quickstart-summary" aria-label="连接摘要">
          <div className="quickstart-summary-head">
            <div>
              <h3>准备情况</h3>
              <p>{hostName}</p>
            </div>
            <span className={`quickstart-ready-mark${canStart ? " is-ready" : ""}`} aria-label={canStart ? "可以开始" : "尚未完成选择"}>
              {canStart ? "✓" : ""}
            </span>
          </div>

          <div className="quickstart-summary-list">
            <div>
              <span>操作</span>
              <strong>{roleLabel(role)}</strong>
            </div>
            <div>
              <span>设备</span>
              <strong>{selectedDevice?.name || "尚未选择"}</strong>
            </div>
            <div>
              <span>电脑</span>
              <strong>{selectedNode?.name || "尚未选择"}</strong>
            </div>
          </div>

          <div className={`quickstart-summary-note${action?.ready ? " is-success" : ""}`}>
            {action?.detail || "完成上面的选择后，这里会告诉你下一步。"}
          </div>

          <button
            type="button"
            className="btn btn-primary quickstart-start"
            disabled={!canStart}
            onClick={() => {
              if (selectedDevice && action && action.kind !== "none") {
                onStart(selectedDevice, action.kind, role);
              }
            }}
          >
            {isBusy ? "正在处理" : action?.ready ? "已经在共享" : action?.label || "完成选择后继续"}
          </button>

          <button type="button" className="quickstart-expert-link" onClick={onOpenDevices}>
            需要更多控制？打开专家工作台
          </button>
        </aside>
      </div>
    </div>
  );
}
