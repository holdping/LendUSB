/**
 * 次级视图集合：节点与拓扑、传输诊断、策略与审计、系统设置
 * 所有集合均带空态防崩溃保护，开关具备完整 aria-label，状态色严格遵循安全语义。
 */
import { useState } from "react";
import type {
  AuditLogEntry,
  BindScope,
  DeviceRecord,
  LocalRole,
  NodeRecord,
  PolicyMatrix,
  UrbLogEntry
} from "../types/controlPlane";
import { DEVICE_LATENCY_SERIES } from "../data/mockFixtures";
import { getUrbStatusTone } from "../utils/policy";

/** 渲染节点拓扑图与跨平台能力矩阵 */
export function NodesView({
  nodes,
  selectedNodeId,
  onSelectNode
}: {
  nodes: NodeRecord[];
  selectedNodeId: string;
  onSelectNode: (id: string) => void;
}) {
  const current = nodes.find((n) => n.id === selectedNodeId) || nodes[0] || null;
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const linux = nodeMap.get("node-linux");
  const relay = nodeMap.get("node-relay");
  const win = nodeMap.get("node-win");
  const mac = nodeMap.get("node-mac");

  return (
    <div className="page-scroll">
      <div className="surface-section">
        <div className="section-head">
          <h2>私有网络拓扑</h2>
          <p>点击节点查看 TLS 1.3 指纹、运行角色与当前数据面能力</p>
        </div>

        {nodes.length === 0 ? (
          <div style={{ padding: "24px", textAlign: "center", color: "var(--text-secondary)" }}>
            当前尚未配对任何节点，可点击右上角「配对新节点」建立 mTLS 信任。
          </div>
        ) : (
          <>
            <div className="topo-stage">
              <svg className="topo-svg" viewBox="0 0 780 240" role="img" aria-label="Host Relay Client 拓扑图">
                {linux && relay ? (
                  <line x1={linux.x + 170} y1={linux.y + 38} x2={relay.x} y2={relay.y + 38} stroke="var(--accent)" strokeWidth="2" />
                ) : null}
                {relay && win ? (
                  <line x1={relay.x + 170} y1={relay.y + 38} x2={win.x} y2={win.y + 38} stroke="var(--state-ok)" strokeWidth="2" />
                ) : null}
                {relay && mac ? (
                  <line x1={relay.x + 170} y1={relay.y + 38} x2={mac.x} y2={mac.y + 38} stroke="var(--border-strong)" strokeWidth="2" strokeDasharray="5 4" />
                ) : null}

                {nodes.slice(4).map((extra, idx) =>
                  relay ? (
                    <line
                      key={`edge-${extra.id}`}
                      x1={relay.x + 85}
                      y1={relay.y + 76}
                      x2={304 + idx * 18}
                      y2={170}
                      stroke="var(--accent)"
                      strokeWidth="1.5"
                      strokeDasharray="4 4"
                    />
                  ) : null
                )}

                <rect x="220" y="109" width="68" height="22" rx="5" fill="var(--bg-surface-solid)" />
                <text x="254" y="125" fill="var(--text-secondary)" fontSize="13" textAnchor="middle" fontFamily="var(--font-mono)">
                  TLS 1.3
                </text>
                <rect x="502" y="80" width="44" height="22" rx="5" fill="var(--bg-surface-solid)" />
                <text x="524" y="96" fill="var(--state-ok)" fontSize="13" textAnchor="middle" fontFamily="var(--font-mono)">
                  UDE
                </text>
                <rect x="502" y="138" width="44" height="22" rx="5" fill="var(--bg-surface-solid)" />
                <text x="524" y="154" fill="var(--text-secondary)" fontSize="13" textAnchor="middle" fontFamily="var(--font-mono)">
                  SDK
                </text>

                {nodes.map((node) => {
                  const selected = current?.id === node.id;
                  return (
                    <g
                      key={node.id}
                      style={{ cursor: "pointer" }}
                      tabIndex={0}
                      role="button"
                      aria-label={`选择节点 ${node.name}`}
                      onClick={() => onSelectNode(node.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onSelectNode(node.id);
                        }
                      }}
                    >
                      <rect
                        x={node.x}
                        y={node.y}
                        width="170"
                        height="76"
                        rx="10"
                        fill={selected ? "var(--accent-surface)" : "var(--bg-surface-solid)"}
                        stroke={selected ? "var(--accent)" : "var(--border-strong)"}
                        strokeWidth={selected ? "2" : "1"}
                      />
                      <text x={node.x + 14} y={node.y + 28} fill="var(--text-primary)" fontSize="14" fontWeight="600">
                        {node.name}
                      </text>
                      <text x={node.x + 14} y={node.y + 49} fill="var(--text-secondary)" fontSize="13">
                        {node.role}
                      </text>
                      <text x={node.x + 14} y={node.y + 66} fill="var(--text-muted)" fontSize="13" fontFamily="var(--font-mono)">
                        {node.latency}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            {current ? (
              <div className="node-detail-strip">
                <div className="kv-item">
                  <span className="kv-k">节点名称</span>
                  <span className="kv-v" title={`${current.name} · ${current.os}`}>
                    {current.name} · {current.os}
                  </span>
                </div>
                <div className="kv-item">
                  <span className="kv-k">地址</span>
                  <span className="kv-v mono" title={current.addr}>{current.addr}</span>
                </div>
                <div className="kv-item">
                  <span className="kv-k">证书指纹</span>
                  <span className="kv-v mono" title={current.fingerprint}>{current.fingerprint}</span>
                </div>
                <div className="kv-item">
                  <span className="kv-k">数据面能力</span>
                  <span className="kv-v" title={current.modeSupport}>{current.modeSupport}</span>
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>

      <div className="surface-section">
        <div className="section-head">
          <h2>跨平台能力矩阵</h2>
          <p>透明模式依赖平台虚拟总线驱动；macOS 当前优先开放用户态 SDK 模式</p>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>目标平台</th>
                <th>Host 导出</th>
                <th>透明 Client</th>
                <th>SDK Client</th>
                <th>底层依赖</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Linux x64 / arm64</td>
                <td><span className="status-cell status-ok">已支持</span></td>
                <td><span className="status-cell status-ok">已支持</span></td>
                <td><span className="status-cell status-ok">已支持</span></td>
                <td className="mono">usbip_host / vhci_hcd</td>
              </tr>
              <tr>
                <td>Windows 10 / 11 x64</td>
                <td><span className="status-cell status-ok">MVP 验证</span></td>
                <td><span className="status-cell status-ok">已支持</span></td>
                <td><span className="status-cell status-ok">已支持</span></td>
                <td className="mono">usbip-win2 / WinUSB</td>
              </tr>
              <tr>
                <td>macOS Apple Silicon</td>
                <td><span className="status-cell status-warn">用户态受限</span></td>
                <td><span className="status-cell status-danger">待签名验证</span></td>
                <td><span className="status-cell status-ok">已支持</span></td>
                <td className="mono">DriverKit Extension</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/** 渲染传输诊断视图（按设备隔离样本、严格状态语义与人工恢复指引） */
export function DiagnosticsView({
  devices,
  diagDeviceId,
  recoveryHold,
  tlsStrict,
  urbLogs,
  isBusy,
  onSelectDiagDevice,
  onRecover,
  onForceRelease,
  onCopySummary
}: {
  devices: DeviceRecord[];
  diagDeviceId: string;
  recoveryHold: boolean;
  tlsStrict: boolean;
  urbLogs: UrbLogEntry[];
  isBusy: boolean;
  onSelectDiagDevice: (id: string) => void;
  onRecover: () => void;
  onForceRelease: () => void;
  onCopySummary: () => void;
}) {
  const [urbFilter, setUrbFilter] = useState<"ALL" | "SUBMIT" | "RET_SUBMIT" | "UNLINK">("ALL");
  const activeDev = devices.find((d) => d.id === diagDeviceId) || devices[0] || null;
  const isSessionLive = activeDev?.protocolState === "ACTIVE" || activeDev?.protocolState === "RESERVED";
  const series = (activeDev && DEVICE_LATENCY_SERIES[activeDev.id]) || [];
  const activePts = recoveryHold && isSessionLive ? series.slice(0, 8) : series;

  const coords =
    activePts.length > 0
      ? activePts.map((v, i) => [40 + (i / Math.max(series.length - 1, 1)) * 580, 168 - (v / 6) * 144])
      : [];
  const pathD = coords.map((c, i) => `${i === 0 ? "M" : "L"} ${c[0].toFixed(1)} ${c[1].toFixed(1)}`).join(" ");
  const last = coords.length > 0 ? coords[coords.length - 1] : null;
  const holdActive = recoveryHold && isSessionLive;
  const stroke = holdActive ? "var(--state-warn)" : "var(--accent)";

  const deviceLogs = activeDev ? urbLogs.filter((l) => l.deviceId === activeDev.id) : [];
  const filteredLogs = deviceLogs.filter((l) => urbFilter === "ALL" || l.command === urbFilter);

  const steps = holdActive
    ? [
        { label: "发现", cls: "is-done" },
        { label: "mTLS 认证", cls: "is-done" },
        { label: "租约锁定", cls: "is-done" },
        { label: "驱动解绑", cls: "is-done" },
        { label: "断连待人工确认", cls: "is-hold" },
        { label: "释放与重枚举", cls: "" }
      ]
    : isSessionLive
      ? [
          { label: "发现", cls: "is-done" },
          { label: "mTLS 认证", cls: "is-done" },
          { label: "租约锁定", cls: "is-done" },
          { label: "驱动解绑", cls: "is-done" },
          { label: "URB 转发中", cls: "is-active" },
          { label: "释放恢复", cls: "" }
        ]
      : [
          { label: "发现", cls: activeDev?.protocolState === "OFFLINE" ? "" : "is-done" },
          { label: "mTLS 认证", cls: "" },
          { label: "租约锁定", cls: "" },
          { label: "驱动解绑", cls: "" },
          { label: "未建立会话", cls: "" }
        ];

  return (
    <div className="page-scroll">
      <div className="surface-section">
        <div className="section-head">
          <h2>会话状态机</h2>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <select
              className="select-input"
              value={activeDev?.id || ""}
              aria-label="选择诊断会话"
              onChange={(event) => onSelectDiagDevice(event.target.value)}
            >
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.busId})
                </option>
              ))}
            </select>
            {holdActive ? (
              <>
                <button type="button" className="btn btn-secondary" disabled={isBusy} onClick={onRecover}>
                  重新 CLAIM 并恢复
                </button>
                <button type="button" className="btn btn-danger" disabled={isBusy} onClick={onForceRelease}>
                  安全释放租约
                </button>
              </>
            ) : null}
          </div>
        </div>

        <div className="fsm-track">
          {steps.map((step, idx) => (
            <span key={step.label} style={{ display: "inline-flex", alignItems: "center" }}>
              {idx > 0 ? <span className="fsm-sep" aria-hidden="true" /> : null}
              <span className={`fsm-step ${step.cls}`}>{step.label}</span>
            </span>
          ))}
        </div>

        {holdActive ? (
          <div className="notice-box notice-warn">
            未完成的 OUT 请求已取消且不会自动重放；选择「重新 CLAIM 并恢复」后需重新枚举设备，上层应用需重新打开句柄。
          </div>
        ) : null}
      </div>

      <div className="surface-section">
        <div className="section-head">
          <h2>RTT 延迟采样</h2>
          <p>
            {holdActive
              ? "采样已在断连时刻冻结，等待人工确认"
              : isSessionLive
                ? `正在观测 ${activeDev?.name || ""}（心跳 5s，失联阈值 15s）`
                : "当前设备未处于活跃传输会话"}
          </p>
        </div>
        <div className="chart-grid">
          <div className="chart-box">
            {coords.length === 0 || !last ? (
              <div style={{ padding: "76px 16px", textAlign: "center", color: "var(--text-secondary)" }}>
                暂无活跃会话 RTT 采样数据。
              </div>
            ) : (
              <svg viewBox="0 0 640 196" style={{ width: "100%", height: "196px", display: "block" }} role="img" aria-label="RTT 延迟趋势图">
                {[0, 2, 4, 6].map((val) => {
                  const y = 168 - (val / 6) * 144;
                  return (
                    <g key={val}>
                      <line x1="40" y1={y} x2="620" y2={y} stroke="var(--border-hairline)" strokeWidth="1" />
                      <text x="32" y={y + 4} textAnchor="end" fontSize="13" fill="var(--text-muted)">
                        {val}
                      </text>
                    </g>
                  );
                })}
                <path d={pathD} fill="none" stroke={stroke} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
                <circle cx={last[0]} cy={last[1]} r="4.5" fill={stroke} />
                {holdActive ? (
                  <>
                    <line x1={last[0]} y1="24" x2={last[0]} y2="168" stroke="var(--state-warn)" strokeWidth="1.5" strokeDasharray="4 4" />
                    <text x={Math.min(last[0] + 8, 460)} y="42" fontSize="13" fontWeight="600" fill="var(--state-warn)">
                      链路中断（已暂停重连）
                    </text>
                  </>
                ) : null}
              </svg>
            )}
          </div>
          <div className="metrics-side">
            <div className="metric-row">
              <span className="kv-k">当前 RTT</span>
              <strong style={{ color: holdActive ? "var(--state-warn)" : "var(--text-primary)" }}>
                {holdActive ? "中断" : activeDev?.rttMs != null && isSessionLive ? `${activeDev.rttMs.toFixed(1)} ms` : "未建链"}
              </strong>
            </div>
            <div className="metric-row">
              <span className="kv-k">平均吞吐</span>
              <strong>
                {holdActive ? "0 KB/s" : activeDev?.throughputKbps != null && isSessionLive ? `${activeDev.throughputKbps} KB/s` : "0 KB/s"}
              </strong>
            </div>
            <div className="metric-row">
              <span className="kv-k">加密状态</span>
              <strong style={{ color: tlsStrict ? "var(--state-ok)" : "var(--state-danger)" }}>
                {tlsStrict ? "TLS 1.3" : "已降级（高风险）"}
              </strong>
            </div>
          </div>
        </div>
      </div>

      <div className="surface-section">
        <div className="section-head">
          <h2>USB/IP 协议消息流</h2>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
            <div className="segmented" role="group" aria-label="筛选协议帧类型">
              {(["ALL", "SUBMIT", "RET_SUBMIT", "UNLINK"] as const).map((cmd) => (
                <button
                  key={cmd}
                  type="button"
                  className="seg-option"
                  aria-pressed={urbFilter === cmd}
                  onClick={() => setUrbFilter(cmd)}
                >
                  {cmd === "ALL" ? "全部" : cmd}
                </button>
              ))}
            </div>
            <button type="button" className="btn btn-secondary" onClick={onCopySummary}>
              复制摘要
            </button>
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>序列号</th>
                <th>方向</th>
                <th>命令</th>
                <th>端点</th>
                <th>长度</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: "center", color: "var(--text-secondary)", padding: "24px" }}>
                    该设备暂无匹配的协议帧记录。
                  </td>
                </tr>
              ) : (
                filteredLogs.map((log, i) => {
                  const tone = getUrbStatusTone(log.status);
                  return (
                    <tr key={`${log.seq}-${i}`}>
                      <td className="mono">{log.time}</td>
                      <td className="mono">{log.seq}</td>
                      <td>{log.direction}</td>
                      <td className="mono">{log.command}</td>
                      <td className="mono">{log.endpoint}</td>
                      <td className="mono">{log.length}</td>
                      <td>
                        <span className={`status-cell status-${tone}`}>{log.status}</span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/** 渲染策略与审计视图（所有高危变更均交由父组件弹二次确认） */
export function SecurityView({
  policies,
  tlsStrict,
  rateLimitEnabled,
  audits,
  onRequestTogglePolicy,
  onRequestToggleSecurityFlag
}: {
  policies: PolicyMatrix;
  tlsStrict: boolean;
  rateLimitEnabled: boolean;
  audits: AuditLogEntry[];
  onRequestTogglePolicy: (key: keyof PolicyMatrix, nextValue: boolean) => void;
  onRequestToggleSecurityFlag: (flag: "tlsStrict" | "rateLimitEnabled", nextValue: boolean) => void;
}) {
  const defs: Array<{ key: keyof PolicyMatrix; name: string; desc: string }> = [
    { key: "uart", name: "串口 UART", desc: "允许导出 FTDI、CP210x 等串口设备" },
    { key: "bulk", name: "自定义 Bulk / 调试器", desc: "允许导出 ST-LINK、J-Link 等自定义端点设备" },
    { key: "printer", name: "打印机", desc: "允许导出无状态 USB 打印队列设备" },
    { key: "hid_boot", name: "启动关键输入（HID Boot）", desc: "默认关闭；开启须 OVERRIDE 确认" },
    { key: "storage", name: "大容量存储（MSC）", desc: "默认关闭；开启须 OVERRIDE 确认" },
    { key: "composite", name: "未验证复合设备", desc: "仍须完成逐接口审计且 allow_mask 非零方可导出" }
  ];

  return (
    <div className="page-scroll">
      <div className="two-col">
        <div className="surface-section">
          <div className="section-head">
            <h2>设备类别默认准入策略</h2>
            <p>高危类别开启须二次确认，关闭将自动撤销已覆写设备</p>
          </div>
          <div className="policy-list">
            {defs.map((item) => (
              <div className="policy-row" key={item.key}>
                <div>
                  <div className="policy-name">{item.name}</div>
                  <div className="policy-desc">{item.desc}</div>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    aria-label={item.name}
                    checked={policies[item.key]}
                    onChange={(event) => onRequestTogglePolicy(item.key, event.target.checked)}
                  />
                  <span className="switch-track" />
                </label>
              </div>
            ))}
          </div>
        </div>

        <div className="surface-section">
          <div className="section-head">
            <h2>传输安全与边界防护</h2>
            <p>降级加密或限流必须显式确认并写入审计日志</p>
          </div>
          <div className="policy-list">
            <div className="policy-row">
              <div>
                <div className="policy-name">强制 TLS 1.3 over TCP</div>
                <div className="policy-desc">验证 mTLS 证书指纹，禁止未认证降级</div>
              </div>
              <label className="switch">
                <input
                  type="checkbox"
                  aria-label="强制 TLS 1.3 over TCP"
                  checked={tlsStrict}
                  onChange={(event) => onRequestToggleSecurityFlag("tlsStrict", event.target.checked)}
                />
                <span className="switch-track" />
              </label>
            </div>
            <div className="policy-row">
              <div>
                <div className="policy-name">协议边界限流与长度校验</div>
                <div className="policy-desc">校验描述符与 URB 长度，上限 1024 URB/s</div>
              </div>
              <label className="switch">
                <input
                  type="checkbox"
                  aria-label="协议边界限流与长度校验"
                  checked={rateLimitEnabled}
                  onChange={(event) => onRequestToggleSecurityFlag("rateLimitEnabled", event.target.checked)}
                />
                <span className="switch-track" />
              </label>
            </div>
            <div className="policy-row">
              <div>
                <div className="policy-name">默认租约 TTL / 心跳</div>
                <div className="policy-desc">超过 15s 无有效心跳进入恢复流程，最大上限 3600s</div>
              </div>
              <span className="mono">60s / 5s</span>
            </div>
          </div>
        </div>
      </div>

      <div className="surface-section">
        <div className="section-head">
          <h2>审计日志</h2>
          <p>记录每次租约变更、接口审计、策略变更与安全降级</p>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>事件代码</th>
                <th>设备 / 节点</th>
                <th>操作者</th>
                <th>结果</th>
                <th>说明</th>
              </tr>
            </thead>
            <tbody>
              {audits.map((a, idx) => {
                const tone =
                  a.result === "已降级"
                    ? "status-danger"
                    : a.result === "已阻止" || a.result === "人工覆写" || a.result === "已回收"
                      ? "status-warn"
                      : "status-ok";
                return (
                  <tr key={`${a.time}-${a.code}-${idx}`}>
                    <td className="mono">{a.time}</td>
                    <td className="mono">{a.code}</td>
                    <td className="mono">{a.target}</td>
                    <td>{a.actor}</td>
                    <td>
                      <span className={`status-cell ${tone}`}>{a.result}</span>
                    </td>
                    <td>{a.detail}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/** 渲染系统设置视图（外观材质、角色、监听范围、自动恢复与快捷键） */
export function SettingsView({
  theme,
  localRole,
  bindScope,
  autoRebind,
  onChangeTheme,
  onChangeRole,
  onChangeBindScope,
  onToggleRebind
}: {
  theme: "light" | "dark";
  localRole: LocalRole;
  bindScope: BindScope;
  autoRebind: boolean;
  onChangeTheme: (theme: "light" | "dark") => void;
  onChangeRole: (role: LocalRole) => void;
  onChangeBindScope: (scope: BindScope) => void;
  onToggleRebind: (value: boolean) => void;
}) {
  return (
    <div className="page-scroll">
      <div className="surface-section" style={{ maxWidth: "740px" }}>
        <div className="section-head">
          <h2>外观材质与本机角色</h2>
          <p>桌面端控制台与 usbbridge-agent 通过本地 IPC 隔离通信</p>
        </div>
        <div className="policy-list">
          <div className="policy-row">
            <div>
              <div className="policy-name">外观主题</div>
              <div className="policy-desc">macOS 原生半透明浅色或深色材质</div>
            </div>
            <div className="segmented" role="group" aria-label="外观主题">
              <button
                type="button"
                className="seg-option"
                aria-pressed={theme === "light"}
                onClick={() => onChangeTheme("light")}
              >
                浅色
              </button>
              <button
                type="button"
                className="seg-option"
                aria-pressed={theme === "dark"}
                onClick={() => onChangeTheme("dark")}
              >
                深色
              </button>
            </div>
          </div>

          <div className="policy-row">
            <div>
              <div className="policy-name">本机运行角色</div>
              <div className="policy-desc">控制是否同时提供 Host 导出与远程 Client 挂载</div>
            </div>
            <select
              className="select-input"
              aria-label="本机运行角色"
              value={localRole}
              onChange={(event) => onChangeRole(event.target.value as LocalRole)}
            >
              <option value="both">Host + Client</option>
              <option value="host">仅 Host（只导出）</option>
              <option value="client">仅 Client（只挂载）</option>
            </select>
          </div>

          <div className="policy-row">
            <div>
              <div className="policy-name">默认监听范围</div>
              <div className="policy-desc">首版默认仅允许局域网和可信私有 VPN 网段</div>
            </div>
            <select
              className="select-input"
              aria-label="默认监听范围"
              value={bindScope}
              onChange={(event) => onChangeBindScope(event.target.value as BindScope)}
            >
              <option value="lan">局域网与私有 VPN</option>
              <option value="loopback">仅回环调试（127.0.0.1）</option>
              <option value="relay">仅经授权中继节点</option>
            </select>
          </div>

          <div className="policy-row">
            <div>
              <div className="policy-name">停止导出时自动恢复本地驱动</div>
              <div className="policy-desc">Host 卸载或退出前尝试 rebind 原驱动</div>
            </div>
            <label className="switch">
              <input
                type="checkbox"
                aria-label="停止导出时自动恢复本地驱动"
                checked={autoRebind}
                onChange={(event) => onToggleRebind(event.target.checked)}
              />
              <span className="switch-track" />
            </label>
          </div>
        </div>
      </div>

      <div className="surface-section" style={{ maxWidth: "740px" }}>
        <div className="section-head">
          <h2>键盘快捷键</h2>
          <p>弹窗或抽屉打开时自动屏蔽全局导航快捷键</p>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>快捷键</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="mono">Ctrl / Cmd + K</td>
                <td>聚焦设备搜索框</td>
              </tr>
              <tr>
                <td className="mono">1 - 5</td>
                <td>切换设备 / 节点 / 诊断 / 策略 / 设置</td>
              </tr>
              <tr>
                <td className="mono">↑ / ↓</td>
                <td>在设备列表中上下导航</td>
              </tr>
              <tr>
                <td className="mono">Esc</td>
                <td>关闭当前审计抽屉或确认弹窗</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
