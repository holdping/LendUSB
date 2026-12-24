/**
 * 正式桌面入口。Agent 是设备和端口的唯一数据源，浏览器不模拟任何硬件能力。
 * 各页面共用一次只允许执行一项请求的锁，写操作失败后清除旧快照并等待人工刷新。
 */
import { useEffect, useRef, useState } from "react";
import { BrandIcon, NavIcon } from "./components/Icons";
import { QuickStartView } from "./components/QuickStartView";
import { desktopAgent, type UsbDevice, type ImportedPort, type PortRecord } from "./services/desktopAgent";
import { getTauriAgentStatus, isTauriEnvironment, type TauriAgentIpcStatus } from "./services/tauriClient";
import { ControlPlaneError } from "./types/controlPlane";

/** 导航和确认对象均保留操作发生时的来源，切换页面时不复用选中的设备。 */
const pages = {
  share: ["共享本机设备", "quickstart"],
  connect: ["接入远程设备", "nodes"],
  ports: ["已接入设备", "devices"],
  status: ["运行状态", "diagnostics"]
} as const;
type Page = keyof typeof pages;
type Confirmation = {
  label: string;
  target: string;
  warning: string;
  execute: () => Promise<string>;
};

/** 按当前平台解释缺失的接入工具，不把工具存在当成驱动已加载。 */
function clientHint(status: TauriAgentIpcStatus) {
  if (status.platform === "WINDOWS") return "请在这台电脑安装 usbip-win2 和虚拟 USB 驱动，重启后刷新。仅安装 usbipd-win 可以共享，无法接入。";
  if (status.platform === "LINUX") return "请安装 usbip 工具并加载 vhci-hcd 模块，然后刷新。";
  return "当前系统暂不支持原生 USB 接入。";
}

/** 原生确认对话框自动管理焦点和 Esc。只有明确点击操作按钮才提交。 */
function ConfirmAction({ action, finish }: { action: Confirmation; finish: (yes: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  return (
    <dialog className="modal-dialog live-dialog" ref={dialog} onCancel={() => finish(false)} aria-labelledby="confirm-title">
      <div className="modal-head"><h3 id="confirm-title">确认{action.label}</h3></div>
      <div className="modal-body"><strong>{action.target}</strong><span>{action.warning}</span></div>
      <div className="modal-foot">
        <button type="button" autoFocus className="btn btn-secondary" onClick={() => finish(false)}>取消</button>
        <button type="button" className="btn btn-primary" onClick={() => finish(true)}>{action.label}</button>
      </div>
    </dialog>
  );
}

/** 只在桌面版启用 Agent。当前状态由握手与系统工具回读共同决定。 */
export function App() {
  const [page, setPage] = useState<Page>("share");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [status, setStatus] = useState<TauriAgentIpcStatus | null>(null);
  const [devices, setDevices] = useState<UsbDevice[] | null>(null);
  const [ports, setPorts] = useState<PortRecord[] | null>(null);
  const [address, setAddress] = useState("");
  const [source, setSource] = useState("");
  const [selected, setSelected] = useState("");
  const [pending, setPending] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const locked = useRef(false);
  const desktop = isTauriEnvironment();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  /** 在 React 重渲染之前同步上锁，避免同一事件循环重复发送请求。 */
  async function perform(label: string, task: () => Promise<string>) {
    if (locked.current || !desktop) return;
    locked.current = true;
    setBusy(label);
    setError("");
    setNotice("");
    try {
      setNotice(await task());
    } catch (reason) {
      setDevices(null);
      setPorts(null);
      setSelected("");
      const message = reason instanceof ControlPlaneError
        ? reason.message + "（" + reason.code + " · " + reason.detailId + "）"
        : "未收到本地 Agent 的有效响应，请刷新或重新打开桌面程序。";
      setError(message);
    } finally {
      locked.current = false;
      setBusy("");
    }
  }

  /** 地址改变必须清空旧列表。只有手动查找或刷新已查找的主机才发起远程请求。 */
  function load(next: Page, host = "") {
    if (locked.current) return;
    setPage(next);
    setSelected("");
    setDevices(null);
    setPorts(null);
    setSource("");
    void perform("正在读取设备状态…", async () => {
      setStatus(null);
      const info = await getTauriAgentStatus();
      if (!info?.connected || info.protocolVersion !== 1) throw new Error("Agent unavailable");
      document.documentElement.classList.toggle("is-tauri-macos", info.platform === "MACOS");
      setStatus(info);
      if (next === "share" && (info.hostTool || info.platform === "LINUX")) {
        setDevices(await desktopAgent.local());
      } else if (next === "ports" && info.clientTool) {
        setPorts(await desktopAgent.ports());
      } else if (next === "connect" && host) {
        const list = await desktopAgent.remote(host);
        setDevices(list);
        setSource(host);
      }
      return "";
    });
  }

  useEffect(() => {
    /* 延迟到挂载完成，开发模式下的重复挂载不会同时启动两次探测。 */
    if (!desktop) return;
    const timer = window.setTimeout(() => load("share"), 0);
    return () => window.clearTimeout(timer);
  }, [desktop]);

  /** 确认时锁定枚举结果和主机，写入成功后仅采用 Agent 已核实的返回值。 */
  function requestDevice(device: UsbDevice) {
    if (page === "share" && !status?.hostTool) return;
    const target = device.name + " · " + (device.busid || "离线登记") + " · " + device.vidPid;
    if (page === "connect" && source && device.state === "remote" && device.allowed && status?.clientTool) {
      setPending({
        label: "接入到本机", target: target + " · " + source,
        warning: "请只接入可信的设备。本机会加载驱动并接收设备输入，远端电脑将暂时无法使用它。USB/IP 传输没有加密。",
        execute: async () => {
          const imported = await desktopAgent.connect(source, device.id);
          setPorts(imported);
          setDevices(null);
          setPage("ports");
          return device.name + " 已接入本机。";
        }
      });
    } else if (page === "share" && device.state === "available" && device.allowed) {
      setPending({
        label: "开始共享", target,
        warning: "远端接入后，本机将暂时失去整台设备。共享键鼠、蓝牙或网卡前请准备备用连接。存储设备请先停止读写并卸载卷。能访问本机 TCP 3240 的电脑都可能接入，直到你停止共享。",
        execute: async () => {
          setDevices(await desktopAgent.share(device.id));
          return "已确认共享。请在另一台电脑选择“接入远程设备”，输入这台电脑的局域网地址。";
        }
      });
    } else if (page === "share" && !device.forced && ["shared", "offline"].includes(device.state)) {
      setPending({
        label: device.state === "offline" ? "取消离线共享" : "停止共享", target,
        warning: "将移除共享登记。再次插入后如需共享，请重新开启。请确认其他电脑已经断开。",
        execute: async () => {
          setDevices(await desktopAgent.stop(device.id));
          setSelected("");
          return "已确认移除该设备的共享登记。";
        }
      });
    }
  }

  /** 指定完整端口归属信息，避免驱动复用端口后误断开。 */
  function requestDisconnect(port: ImportedPort) {
    setPending({
      label: "断开连接", target: port.host + " · " + port.busid + " · 端口 " + port.port,
      warning: "请先关闭使用设备的程序。存储设备请先停止读写并卸载卷，避免数据丢失。断开后共享电脑仍会保留共享登记。",
      execute: async () => {
        setPorts(await desktopAgent.disconnect(port));
        return "已确认断开连接。";
      }
    });
  }

  if (!desktop) {
    return <main className="live-browser"><div className="brand-mark"><BrandIcon /></div>
      <h1>请打开 PortBridge 桌面版</h1><p>浏览器无法使用本地 USB 驱动。请在电脑上启动 PortBridge，再选择共享或接入。</p>
    </main>;
  }

  const noClient = status && !status.clientTool ? clientHint(status) : "";
  const disabled = Boolean(busy || pending);
  return (
    <div className="app-shell live-app">
      <aside className="sidebar" aria-label="主导航">
        <div className="brand"><div className="brand-mark"><BrandIcon /></div>
          <div><div className="brand-title">PortBridge</div><div className="brand-sub">局域网 USB 共享</div></div>
        </div>
        <nav className="nav-list">
          {(Object.keys(pages) as Page[]).map(key =>
            <button type="button" key={key} className="nav-item" disabled={disabled}
              aria-current={key === page ? "page" : undefined} onClick={() => load(key)}>
              <NavIcon view={pages[key][1]} /><span>{pages[key][0]}</span>
            </button>
          )}
        </nav>
        <div className="sidebar-footer">
          <strong>{status?.connected ? "本地 Agent 已响应" : busy ? "正在检查…" : "未连接 Agent"}</strong>
          <span>{status?.platform ?? "请刷新重试"}</span>
        </div>
      </aside>
      <main className="main-area">
        <header className="topbar" data-tauri-drag-region>
          <h1 className="page-title">{pages[page][0]}</h1>
          <div className="topbar-right">
            <button type="button" className="btn btn-secondary" onClick={() => setTheme(theme === "light" ? "dark" : "light")}>
              {theme === "light" ? "深色" : "浅色"}
            </button>
            <button type="button" className="btn btn-secondary" disabled={disabled}
              onClick={() => load(page, page === "connect" ? source : "")}>刷新</button>
          </div>
        </header>
        <div className="quickstart-page" aria-busy={Boolean(busy)}>
          {error && <div className="notice-box notice-danger" role="alert">{error}</div>}
          {(busy || notice) && <div className="notice-box notice-info" role="status">{busy || notice}</div>}
          {(page === "share" || page === "connect") && status && (
            <QuickStartView role={page} devices={devices} selectedId={selected} disabled={disabled}
              status={status} address={address} source={source} noClient={noClient}
              onSelect={setSelected} onRequest={requestDevice}
              onAddress={value => { setAddress(value); setDevices(null); setSource(""); setSelected(""); setError(""); setNotice(""); }}
              onSearch={() => load("connect", address.trim())} />
          )}
          {page === "ports" && status && (
            <section className="surface-section">
              <div className="section-head"><h2>连接到本机的 USB 设备</h2><p>断开前请关闭正在使用设备的程序。</p></div>
              {noClient && <div className="notice-box notice-warn">{noClient}</div>}
              {ports?.length === 0 && <p>尚未接入设备。请在“接入远程设备”中查找共享电脑。</p>}
              {ports?.map(port => <div className="policy-row" key={port.port}>
                <div><strong>{port.host ?? "外部连接"} · {port.busid}</strong><div className="policy-desc">本机虚拟端口 {port.port}</div></div>
                {port.host === null ? <span>请用原接入工具断开</span> :
                  <button className="btn btn-secondary" disabled={disabled} onClick={() => requestDisconnect(port)}>断开连接</button>}
              </div>)}
            </section>
          )}
          {page === "status" && status && (
            <section className="surface-section">
              <div className="section-head"><h2>本机环境</h2><p>检测到工具后，仍需系统驱动和相应权限。</p></div>
              {[
                ["本地 Agent", status.platform + " · IPC v" + status.protocolVersion],
                ["局域网地址", status.addresses.join(" / ") || "未检测到私网 IPv4"],
                ["共享工具", status.hostTool ? "已找到" : "未找到"],
                ["接入工具", status.clientTool ? "已找到" : "未找到"]
              ].map(([key, value]) => <div className="policy-row" key={key}><strong>{key}</strong><span>{value}</span></div>)}
              {noClient && <div className="notice-box notice-warn">{noClient}</div>}
              <p>仅在可信局域网使用。关闭窗口不会自动停止共享或断开已接入的设备。</p>
            </section>
          )}
        </div>
      </main>
      {pending && <ConfirmAction action={pending} finish={yes => {
        setPending(null);
        if (yes) void perform("正在执行并核对系统状态…", pending.execute);
      }} />}
    </div>
  );
}
