/**
 * 从系统快照渲染共享和接入两条路径。所有变更先显示明确的目标，再由上层确认。
 */
import type { UsbDevice } from "../services/desktopAgent";
import type { TauriAgentIpcStatus } from "../services/tauriClient";
import { UsbDeviceGlyph } from "./Icons";

/** source 只在响应与最近一次查询地址一致时存在，防止修改地址后误接入。 */
interface QuickStartViewProps {
  role: "share" | "connect";
  devices: UsbDevice[] | null;
  selectedId: string;
  disabled: boolean;
  status: TauriAgentIpcStatus;
  address: string;
  source: string;
  noClient: string;
  onSelect: (id: string) => void;
  onRequest: (device: UsbDevice) => void;
  onAddress: (value: string) => void;
  onSearch: () => void;
}

/** 状态与可用操作分开呈现，离线登记不能被当作可接入设备。 */
function describe(device: UsbDevice) {
  if (device.state === "unavailable") return "驱动未就绪";
  if (device.forced) return "需检查驱动";
  if (device.state === "offline") return "已拔出 · 保留共享";
  if (device.state === "attached") return "正在使用";
  if (device.state === "shared") return "已共享";
  if (!device.allowed) return "仅查看";
  return device.state === "remote" ? "可接入" : "可共享";
}

/** 除取消登记外，只有原生端确认放行的设备才提供操作。 */
function action(device: UsbDevice | undefined) {
  if (!device || device.forced) return "";
  if (device.state === "offline") return "取消离线共享";
  if (device.state === "shared") return "停止共享";
  if (!device.allowed) return "";
  if (device.state === "remote") return "接入到本机";
  return device.state === "available" ? "开始共享" : "";
}

/** 普通用户只需选择设备。共享方直接展示本机地址，不暗示共享仅向某台电脑开放。 */
export function QuickStartView({
  role, devices, selectedId, disabled, status, address, source, noClient,
  onSelect, onRequest, onAddress, onSearch
}: QuickStartViewProps) {
  const local = role === "share";
  const selected = devices?.find(device => device.id === selectedId);
  const label = local && !status.hostTool ? "" : action(selected);
  const ordered = [...(devices ?? [])].sort((a, b) => Number(Boolean(action(b))) - Number(Boolean(action(a))));
  return (
    <div className="quickstart-layout">
      <section className="quickstart-flow" aria-label="USB 设备选择">
        <div className="quickstart-section">
          <div className="quickstart-section-heading">
            <div>
              <h3>{local ? "选择插在这台电脑上的设备" : "查找共享电脑"}</h3>
              <p>{local ? "插入 USB 设备后点“刷新”。同名设备可按接口编号区分。" : "输入另一台电脑在“共享本机设备”中显示的局域网地址。"}</p>
            </div>
            {devices && <span className="quickstart-count">{devices.filter(d => d.state !== "offline").length} 台在线</span>}
          </div>
          {!local && (
            <form className="live-search" onSubmit={event => { event.preventDefault(); if (address.trim() && !disabled) onSearch(); }}>
              <input type="text" aria-label="共享电脑的局域网 IPv4 地址" required autoComplete="off"
                placeholder="例如 192.168.1.20" className="field-input" value={address} maxLength={15}
                disabled={disabled} onChange={event => onAddress(event.currentTarget.value)} />
              <button className="btn btn-primary" type="submit" disabled={disabled || !address.trim()}>查找设备</button>
            </form>
          )}
          {!local && noClient && <div className="notice-box notice-warn">{noClient} 仍可查找共享设备。</div>}
          {local && !status.hostTool && <div className="notice-box notice-warn">
            {status.platform === "WINDOWS" ? "请安装 usbipd-win 并启动服务，然后刷新。"
              : status.platform === "LINUX" ? "请安装 usbip 工具，加载 usbip-host 并启动 usbipd。当前只能查看设备。"
              : "当前系统暂不支持本机 USB 共享。"}
          </div>}
          {local && devices && !devices.some(d => d.state !== "offline") &&
            <div className="quickstart-empty" role="status"><strong>没有检测到在线 USB 设备</strong>
              <span>请检查设备连接和系统驱动，然后点“刷新”。</span>
            </div>}
          {!local && devices?.length === 0 && <div className="quickstart-empty" role="status">
            <strong>{source} 没有可接入的设备</strong><span>请确认设备已插好、已开启共享，并且没有被其他电脑占用。</span>
          </div>}
        </div>
        {ordered.length > 0 && <div className="live-list" role="group" aria-label="选择 USB 设备">
          {ordered.map(device => (
            <button key={device.id} type="button" aria-pressed={device.id === selectedId} disabled={disabled}
              className="live-row" onClick={() => onSelect(device.id)}>
              <span className="device-glyph"><UsbDeviceGlyph name={device.name} /></span>
              <span className="quickstart-device-main">
                <strong>{device.name}</strong>
                <span className="quickstart-device-meta">{device.vidPid || "未知型号"} · {device.busid ? "接口 " + device.busid : "离线记录"}</span>
              </span>
              <span className={"status-cell " + (device.state === "offline" ? "status-warn" : action(device) || device.state === "attached" ? "status-ok" : "status-neutral")}>
                {describe(device)}
              </span>
            </button>
          ))}
        </div>}
      </section>
      <aside className="quickstart-summary" aria-label="确认操作">
        {/* 标题与设备信息保持为一组，和左栏标题、说明使用相同的行间距。 */}
        <div>
          <h3>{selected ? selected.name : "操作提示"}</h3>
          {selected && <p>{describe(selected)} · {selected.vidPid}{selected.busid && " · " + selected.busid}</p>}
        </div>
        {selected?.state === "attached" && <p>请先在 {selected.client || "接入端"} 断开此设备。</p>}
        {selected?.state === "offline" && <p>设备已拔出，共享登记仍在。取消后下次插入需要重新共享。</p>}
        {selected?.forced && <p>请使用系统 USB/IP 工具检查强制绑定的驱动。</p>}
        {selected?.state === "unavailable" && <p>请等待系统加载设备驱动后刷新。</p>}
        {selected && !action(selected) && !selected.forced && !["attached", "unavailable"].includes(selected.state) && <p>设备信息不完整，请在共享电脑上检查设备并刷新。</p>}
        {selected?.state === "available" && label && <p>共享的是整台设备。另一台电脑接入后，本机将暂时无法使用它的所有功能。</p>}
        {selected?.state === "remote" && label && <p>接入会把整台设备交给本机使用。请核对接口编号，并确认来源可信。</p>}
        {label && selected && <button type="button" className={"btn quickstart-start " + (selected.state === "offline" || selected.state === "shared" ? "btn-secondary" : "btn-primary")}
          disabled={disabled || (!local && (!source || Boolean(noClient)))} onClick={() => onRequest(selected)}>{label}</button>}
        {local ? <>
          <div className="live-address">
            <strong>本机局域网地址</strong>
            {status.addresses.length ? status.addresses.map(ip => <span className="mono" key={ip}>{ip}</span>) : <span>未找到私网 IPv4，请检查网络。</span>}
          </div>
          <p>共享后，在另一台电脑选择“接入远程设备”，输入与它同一网络的地址。</p>
        </> : <p>{source ? "设备来自 " + source + "。接入后可在“已接入设备”中断开。" : "请先在插有设备的电脑上开启共享，再查找设备。"}</p>}
        <div className="notice-box notice-warn">仅限可信网络。原生 USB/IP 未加密，其他可访问共享服务的电脑也可能接入。</div>
      </aside>
    </div>
  );
}
