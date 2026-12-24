/**
 * 窗口恢复可见后读取常驻 Agent 保存的失联提示。页面只读本机状态，不驱动后台网络检查。
 */
import { useEffect, useRef, useState } from "react";
import { desktopV3, type RecoveryItem } from "./desktopV3";

/** 一次只保留一个可更新界面的请求，忽略操作与轮询不能互相覆盖。 */
export function useRecovery(connected: boolean, paused: boolean) {
  const [items, setItems] = useState<RecoveryItem[]>([]);
  const [error, setError] = useState("");
  const [dismissError, setDismissError] = useState("");
  const [dismissing, setDismissing] = useState(false);
  const sequence = useRef(0);
  const session = useRef(0);

  useEffect(() => {
    /* 临时弹窗只暂停刷新，握手丢失则不再展示旧会话的操作。 */
    if (!connected) {
      session.current++;
      setItems([]);
      setError("");
      setDismissError("");
      return;
    }
    if (paused || dismissing) return;
    let timer: number | undefined;
    /** 失去可见性立即作废旧快照，避免隐藏的 WebView 持续访问管道。 */
    function resume() {
      const token = ++sequence.current;
      window.clearTimeout(timer);
      if (document.hidden) return;
      const read = async () => {
        try {
          const snapshot = await desktopV3.recovery();
          if (token === sequence.current) {
            setItems(snapshot);
            setError("");
            if (!snapshot.length) setDismissError("");
          }
        } catch {
          if (token === sequence.current) {
            setItems([]);
            setError("暂时无法检查断线设备，正在重试。");
          }
        }
        if (token === sequence.current) timer = window.setTimeout(read, 4000);
      };
      void read();
    }
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      sequence.current++;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [connected, paused, dismissing]);

  /** 只移除提示。硬件释放仍走带端口核验的独立确认流程。 */
  async function dismiss(item: RecoveryItem) {
    if (!connected || paused || dismissing) return;
    sequence.current++;
    const token = session.current;
    setDismissError("");
    setDismissing(true);
    try {
      const remaining = await desktopV3.dismiss(item);
      if (token === session.current) setItems(remaining);
    } catch {
      if (token === session.current) setDismissError("未能忽略这条提示，请稍后再试。");
    } finally {
      setDismissing(false);
    }
  }
  return { items: connected ? items : [], error: connected ? error || dismissError : "", dismissing, dismiss };
}
