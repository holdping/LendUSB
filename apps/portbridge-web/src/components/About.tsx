/** 许可查看器只加载随应用发布的本地资源，未连接 Agent 时也能阅读。 */
import { useEffect, useRef, useState } from "react";
import { APP_VERSION } from "../services/desktopV3";
import { desktopV8 } from "../services/desktopV8";
import { isTauriEnvironment } from "../services/tauriClient";
import {
  buildLocalUpdateNotice,
  describeV8Error,
  type LocalUpdateNotice
} from "../utils/automationUx";
import { isPrereleaseVersion } from "../utils/platformUx";
import { CloseIcon, CopyIcon } from "./Icons";
import "../styles/about.css";
import "../styles/automation.css";

type Catalog = typeof import("../generated/licenses.json");
type Entry = Catalog["components"][number];

/** 地址始终可选择。受 WebView 权限限制时提供手动复制，并且不导航离开应用。 */
function Source({ address }: { address: string }) {
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!message) return;
    const id = window.setTimeout(() => setMessage(""), 2500);
    return () => window.clearTimeout(id);
  }, [message]);

  /** 只在用户点击时访问剪贴板，不读取已有内容。 */
  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setMessage("已复制");
    } catch {
      setMessage("请选中地址复制");
    }
  }

  return (
    <div className="pb-source">
      <span>{address}</span>
      <button type="button" className="btn-copy" onClick={copy} aria-live="polite">
        <CopyIcon />{message || "复制源码地址"}
      </button>
    </div>
  );
}

/** 只在打开条目时挂载大段原文，避免数百份许可同时占用 WebView。 */
function ComponentNotice({ entry, texts }: { entry: Entry; texts: string[] }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>
        <strong>{entry.name}</strong> {entry.version} · {entry.ecosystem}
        <span>{entry.license}</span>
      </summary>
      {expanded && (
        <>
          {entry.ecosystem === "Ubuntu" && (
            <p>随包源码和具体版本保存在 /usr/share/doc/portbridge/usbip/。</p>
          )}
          {/* 原厂安装项与程序实际链接的原生加载器有不同的交付方式。 */}
          {entry.ecosystem === "Windows" && entry.name !== "WebView2Loader" && (
            <p>Windows 标准版按需联网获取原厂组件，离线完整版内置安装程序。已安装的版本可能不同。</p>
          )}
          <Source address={entry.source} />
          {entry.texts.map(index => <pre key={index}>{texts[index]}</pre>)}
        </>
      )}
    </details>
  );
}

/** 查询与平台组合筛选。切换搜索结果时重置阅读位置，不改变主界面的设备选择。 */
function Notices({ data }: { data: Catalog }) {
  const [thirdParty, setThirdParty] = useState(false);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("");
  const matches = data.components.filter(c =>
    (!scope || c.ecosystem === scope) &&
    [c.name, c.version, c.ecosystem, c.license].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  );
  return (
    <>
      <div className="segmented" role="group" aria-label="许可内容">
        <button type="button" className="seg-option" aria-pressed={!thirdParty}
          onClick={() => setThirdParty(false)}>开源许可证</button>
        <button type="button" className="seg-option" aria-pressed={thirdParty}
          onClick={() => setThirdParty(true)}>第三方组件（{data.components.length}）</button>
      </div>
      {thirdParty ? (
        <>
          <div className="pb-filters">
            <input type="search" placeholder="搜索组件、版本或许可证" aria-label="搜索第三方组件"
              value={query} onChange={e => setQuery(e.target.value)} />
            <select value={scope} onChange={e => setScope(e.target.value)} aria-label="组件来源">
              <option value="">全部来源</option>
              {Array.from(new Set(data.components.map(c => c.ecosystem))).map(s => <option key={s}>{s}</option>)}
            </select>
            <span role="status">{matches.length} 项</span>
          </div>
          <div className="pb-notices" key={scope + ":" + query}>
            {matches.length === 0 && <p>没有匹配的组件</p>}
            {matches.map(entry => (
              <ComponentNotice key={entry.ecosystem + entry.name + entry.version} entry={entry} texts={data.texts} />
            ))}
          </div>
        </>
      ) : (
        <div className="pb-notices" tabIndex={0} aria-label="MIT 许可全文">
          <p>LendUSB 自研代码采用 MIT 许可证。第三方清单涵盖各平台的随包组件和独立下载项。</p>
          <p>Windows 标准版按需下载驱动和运行库，离线完整版内置这些组件。微软组件可能发送诊断数据，详见 https://aka.ms/privacy。</p>
          <pre>{data.project}</pre>
        </div>
      )}
    </>
  );
}

/** 仅在预发布候选版本（如 1.0.0-rc.1）时渲染清晰说明，提示正式版发布后可检测到更新。 */
export function CandidateVersionBanner({ version }: { version: string }) {
  const clean = version.trim().replace(/^v/i, "");
  if (!isPrereleaseVersion(clean)) {
    return null;
  }
  return (
    <div className="notice-box notice-warn pb-candidate-banner" role="note" aria-label="候选版本提示">
      <strong>候选版本</strong>
      <span>当前为发布候选版本（v{clean}），正式版发布并放入下载目录后会提示更新。</span>
    </div>
  );
}

/** 渲染本地更新检查结果；严格双门禁：仅 signatureVerified=true 时展示「发布签名已验证」与说明。 */
export function LocalUpdateNoticeView({
  notice,
  showScopeNote = true
}: {
  notice: LocalUpdateNotice;
  showScopeNote?: boolean;
}) {
  const titleClass =
    notice.tone === "danger"
      ? "pba-update-danger"
      : notice.tone === "ok"
        ? "pba-update-ok"
        : "pba-update-warn";
  const headingText =
    notice.tone === "danger"
      ? `安装包 v${notice.version}（校验未通过，请勿安装）`
      : notice.hasNewer
        ? notice.signatureVerified
          ? `发现较新安装包 v${notice.version}`
          : `发现较新安装包 v${notice.version}（未验证签名）`
        : `下载目录安装包 v${notice.version}`;

  return (
    <div className="pb-update-result" role="status">
      <div className="pb-update-result-head">
        <strong className={titleClass}>{headingText}</strong>
        <span> · {notice.filename}</span>
      </div>
      <div>{notice.integrityText}</div>
      {notice.signatureVerified && notice.notes && (
        <div className="pb-update-notes">更新说明：{notice.notes}</div>
      )}
      {showScopeNote && <div className="pb-update-scope">{notice.scopeNote}</div>}
    </div>
  );
}

/** 原生对话框负责焦点隔离和 Esc 关闭。关闭时卸载筛选状态，下次从项目许可开始。 */
export function About() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Catalog>();
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateNotice, setUpdateNotice] = useState<LocalUpdateNotice | null>(null);
  const [updateMessage, setUpdateMessage] = useState("");
  const desktop = isTauriEnvironment();
  const displayVersion = APP_VERSION || data?.version || "";
  const isCandidate = isPrereleaseVersion(displayVersion);
  /* 未打开时不保留隐藏的 dialog，以免与共享和接入确认窗口发生冲突。 */
  useEffect(() => {
    if (active) dialog.current?.showModal();
  }, [active]);

  /** 延迟解析许可分包。使用应用的构建版本，不受旧版 Agent 版本影响。 */
  async function show() {
    setActive(true);
    setFailed(false);
    setUpdateNotice(null);
    setUpdateMessage("");
    try {
      setData((await import("../generated/licenses.json")).default);
    } catch {
      setFailed(true);
    }
  }

  /** 只读检查系统下载目录中的安装包、摘要与发布签名结果，不联网下载也不执行安装。 */
  async function checkLocalUpdate() {
    if (!desktop || checkingUpdate) return;
    setCheckingUpdate(true);
    setUpdateNotice(null);
    setUpdateMessage("");
    try {
      const result = await desktopV8.checkUpdate();
      if (!result) {
        setUpdateMessage("未在系统下载目录发现可用的更新安装包。仅作本地只读检查，不联网更新，也不执行安装。");
      } else {
        setUpdateNotice(buildLocalUpdateNotice(result, displayVersion));
      }
    } catch (reason) {
      const guidance = describeV8Error(reason, "update");
      setUpdateMessage(`${guidance.title}。${guidance.actionHint}`);
    } finally {
      setCheckingUpdate(false);
    }
  }

  return (
    <>
      <button type="button" className="btn btn-secondary pb-about-open" aria-label="关于 LendUSB"
        aria-haspopup="dialog" onClick={show}>关于</button>
      {active && <dialog className="pb-about" ref={dialog} aria-labelledby="pb-about-title"
        onKeyDown={event => {
          /* 保持 Esc、Tab 和文本编辑的原生行为，拦住外层的切页、查询和浏览器刷新。 */
          event.stopPropagation();
          if (event.key === "F5" || ((event.ctrlKey || event.metaKey) && ["k", "r"].includes(event.key.toLowerCase()))) {
            event.preventDefault();
          }
        }}
        onClose={() => setActive(false)}
        onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <div className="pb-about-content">
          <div className="pb-about-title">
            <div className="pb-about-title-group">
              <h2 id="pb-about-title">关于 LendUSB {displayVersion && "v" + displayVersion}</h2>
              {isCandidate && <span className="status-cell status-warn">候选版本</span>}
            </div>
            <button className="btn-icon" type="button" aria-label="关闭关于窗口"
              onClick={() => dialog.current?.close()}><CloseIcon /></button>
          </div>
          <CandidateVersionBanner version={displayVersion} />
          {desktop && (
            <section className="pba-update-box" aria-label="本地下载目录更新检查">
              <div className="pba-update-head">
                <span>仅只读检查本机下载目录（不联网下载、不自动安装，由你手动决定）</span>
                <button
                  type="button"
                  className="btn btn-secondary pba-btn-compact"
                  disabled={checkingUpdate}
                  onClick={() => void checkLocalUpdate()}
                >
                  {checkingUpdate ? "检查中…" : "检查本地更新"}
                </button>
              </div>
              {updateMessage && <span role="status">{updateMessage}</span>}
              {updateNotice && <LocalUpdateNoticeView notice={updateNotice} showScopeNote={false} />}
            </section>
          )}
          {data ? <Notices data={data} /> :
            <p role="status">{failed ? "无法加载许可清单，请查看安装包中的 NOTICES.txt。" : "正在读取许可清单…"}</p>}
        </div>
      </dialog>}
    </>
  );
}
