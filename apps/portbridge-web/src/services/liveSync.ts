/** 桌面快照调度。定时器只持有读操作，不保存确认请求或写操作。 */
import type { UsbDevice } from "./desktopAgent";

/** 单次完成后再等待下一轮。离页时取消定时器，同时令正在传输的结果失效。 */
export function pollSnapshot<T>(
  ms: number,
  read: () => Promise<T>,
  apply: (value: T) => void,
  failed: (reason: unknown) => void
) {
  let cancelled = false;
  let timer = setTimeout(tick, ms);
  /** 成功和失败都必须核对页面是否还在等待这一轮。 */
  async function tick() {
    try {
      const value = await read();
      if (!cancelled) apply(value);
    } catch (reason) {
      if (!cancelled) failed(reason);
    } finally {
      if (!cancelled) timer = setTimeout(tick, ms);
    }
  }
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}

/** 只保留身份、端口和操作条件均未变化的唯一选中项，绝不按位置替补。 */
export function keepSelection(id: string, before: UsbDevice[] | null, after: UsbDevice[]) {
  if (!id || !before) return "";
  const old = before.filter(d => d.id === id);
  const next = after.filter(d => d.id === id);
  if (old.length !== 1 || next.length !== 1) return "";
  const a = old[0];
  const b = next[0];
  return a.busid === b.busid && a.vidPid === b.vidPid && a.state === b.state &&
    a.allowed === b.allowed && a.forced === b.forced && a.client === b.client ? id : "";
}
