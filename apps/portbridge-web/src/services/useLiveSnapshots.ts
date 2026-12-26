/**
 * 仅跟踪当前页面的只读快照。没有来源地址时不查询远端，也不会从历史记录发起网络连接。
 */
import { useEffectEvent, useLayoutEffect } from "react";
import { desktopAgent, type PortRecord, type UsbDevice } from "./desktopAgent";
import { getTauriAgentStatus, type TauriAgentIpcStatus } from "./tauriClient";
import { pollSnapshot } from "./liveSync";

/** 按页面区分返回值，防止将同为空数组的设备列表与端口列表混淆。 */
type Snapshot =
  | { kind: "share" | "connect" | "security"; list: UsbDevice[] }
  | { kind: "ports"; list: PortRecord[] }
  | { kind: "status"; info: TauriAgentIpcStatus };

/**
 * 只开放只读分支。页面切换、确认对话框、隐藏窗口使当前轮次失效。
 * 0.8.0 目标：正常局域网中从变化到界面更新控制在 2 秒内。
 * 活跃页面按 1000ms 串行间隔轮询（完成后再排下一轮，绝不重叠请求，离页或隐藏立即停止），
 * 且 connect 仅在已明确选中 source 时轮询该主机，绝不在后台扫描未知电脑或触发授权。
 */
export function useLiveSnapshots(
  page: Snapshot["kind"],
  source: string,
  enabled: boolean,
  apply: (value: Snapshot) => void,
  failed: (reason: unknown) => void
) {
  const onResult = useEffectEvent(apply);
  const onError = useEffectEvent(failed);
  useLayoutEffect(() => {
    if (!enabled || (page === "connect" && !source)) return;
    /** 只有明确选择或查找后才会收到非空的来源地址。 */
    async function read(): Promise<Snapshot> {
      switch (page) {
        case "share":
        case "security":
          return { kind: page, list: await desktopAgent.local() };
        case "connect":
          return { kind: page, list: await desktopAgent.remote(source) };
        case "ports":
          return { kind: page, list: await desktopAgent.ports() };
        case "status": {
          const info = await getTauriAgentStatus();
          if (!info?.connected || info.protocolVersion !== 1) throw new Error("Agent unavailable");
          return { kind: page, info };
        }
      }
    }
    let stop: (() => void) | undefined;
    /** 旧窗口发出的慢请求不能在切回之后覆盖新快照。 */
    function resume() {
      stop?.();
      if (!document.hidden) {
        const intervalMs = page === "status" ? 5000 : 1000;
        stop = pollSnapshot(intervalMs, read, onResult, onError);
      }
    }
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      stop?.();
      document.removeEventListener("visibilitychange", resume);
    };
  }, [page, source, enabled]);
}
