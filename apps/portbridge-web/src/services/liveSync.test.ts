/** 以可控定时器复现热插拔、异步超时和页面切换竞态。 */
import { afterEach, expect, it, vi } from "vitest";
import { pollSnapshot, keepSelection } from "./liveSync";
import type { UsbDevice } from "./desktopAgent";

afterEach(() => vi.useRealTimers());

/** 慢请求结束前不得发第二个请求，旧页晚到的结果也不能再渲染。 */
it("串行读取且取消时丢弃在途结果", async () => {
  vi.useFakeTimers();
  let finish!: (value: number) => void;
  const read = vi.fn(() => new Promise<number>(resolve => {finish = resolve;}));
  const apply = vi.fn();
  const stop = pollSnapshot(2000, read, apply, apply);
  await vi.advanceTimersByTimeAsync(9000);
  expect(read).toHaveBeenCalledTimes(1);
  stop();
  finish(1);
  await vi.advanceTimersByTimeAsync(6000);
  expect(apply).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledTimes(1);
});

/** 误将读取失败变成空数组会让用户错误判断设备已断开。 */
it("读取失败独立报告，下次只读取快照并恢复", async () => {
  vi.useFakeTimers();
  const read = vi.fn<() => Promise<number>>().mockRejectedValueOnce("offline").mockResolvedValue(5);
  const apply = vi.fn();
  const fail = vi.fn();
  const stop = pollSnapshot(1000, read, apply, fail);
  await vi.advanceTimersByTimeAsync(1000);
  expect(fail).toHaveBeenCalledWith("offline");
  expect(apply).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(apply).toHaveBeenCalledWith(5);
  stop();
});

/** 列表排序变化不能导致改选，状态、身份或操作权限变化后必须重新选择。 */
it("只保留仍可核对的同一目标", () => {
  const original: UsbDevice = {id:"x", busid:"7-2", name:"USB", state:"available", allowed:true, forced:false, client:null, vidPid:"1a86:55d3"};
  const another = {...original, id:"y"};
  expect(keepSelection("x", [original], [another, original])).toBe("x");
  for (const list of [[],[another],[{...original, allowed:false}],[{...original, forced:true}],
    [{...original, state:"shared" as const}], [original, original]]) {
    expect(keepSelection("x", [original], list)).toBe("");
  }
});
