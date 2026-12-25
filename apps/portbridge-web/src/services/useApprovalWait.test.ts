/**
 * PortBridge 0.4.1 等待授权单飞轮询状态机单元测试。
 * 覆盖 waiting->approved 仅一次 RESUME_CLAIM、取消与在飞 CHECK_APPROVAL 竞态、
 * 120 秒超时、PERMISSION_DENIED/APPROVAL_EXPIRED/网络异常终止，以及禁止重复 CLAIM。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApprovalWaitController, APPROVAL_WAIT_TIMEOUT_MS, APPROVAL_POLL_INTERVAL_MS } from "./approvalWaitController";
import { ControlPlaneError } from "../types/controlPlane";

const TICKET = "a".repeat(64);
const HOST = "192.168.88.21";
const DEVICE_ID = "dev-pad-1";

describe("approvalWaitController 等待授权状态机", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("每 2 秒单飞轮询 CHECK_APPROVAL，返回 approved 后仅一次 RESUME_CLAIM", async () => {
    let checkCount = 0;
    const check = vi.fn(async () => {
      checkCount += 1;
      return checkCount >= 2 ? ("approved" as const) : ("waiting" as const);
    });
    const resume = vi.fn(async () => [{ port: 1, host: HOST, busid: "7-3" }]);
    const cancel = vi.fn(async () => true);
    const onApproved = vi.fn();
    const onFailed = vi.fn();
    const onCancelled = vi.fn();

    const ctrl = createApprovalWaitController({ check, resume, cancel });
    const started = ctrl.start({
      host: HOST,
      id: DEVICE_ID,
      ticket: TICKET,
      deviceLabel: "XBOX 360 手柄",
      onApproved,
      onFailed,
      onCancelled
    });
    expect(started).toBe(true);
    expect(ctrl.getState()).toMatchObject({
      host: HOST,
      id: DEVICE_ID,
      deviceLabel: "XBOX 360 手柄",
      remainingSec: 120,
      status: "waiting"
    });
    /* 严禁将 ticket 暴露在对外 UI state 对象中 */
    expect(JSON.stringify(ctrl.getState())).not.toContain(TICKET);

    await vi.advanceTimersByTimeAsync(APPROVAL_POLL_INTERVAL_MS);
    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith(HOST, DEVICE_ID, TICKET);
    expect(resume).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(APPROVAL_POLL_INTERVAL_MS);
    expect(check).toHaveBeenCalledTimes(2);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledWith(HOST, DEVICE_ID, TICKET);
    expect(onApproved).toHaveBeenCalledWith([{ port: 1, host: HOST, busid: "7-3" }]);
    expect(onFailed).not.toHaveBeenCalled();
    expect(ctrl.getState()).toBeNull();
  });

  it("取消与在飞 CHECK_APPROVAL 竞态：等待读取完成后发 CANCEL_CLAIM，绝不发 RESUME_CLAIM", async () => {
    let resolveCheck!: (val: "waiting" | "approved") => void;
    const check = vi.fn(
      () => new Promise<"waiting" | "approved">((resolve) => { resolveCheck = resolve; })
    );
    const resume = vi.fn(async () => [{ port: 1, host: HOST, busid: "7-3" }]);
    const cancel = vi.fn(async () => true);
    const onApproved = vi.fn();
    const onFailed = vi.fn();
    const onCancelled = vi.fn();

    const ctrl = createApprovalWaitController({ check, resume, cancel });
    ctrl.start({
      host: HOST,
      id: DEVICE_ID,
      ticket: TICKET,
      deviceLabel: "XBOX 360 手柄",
      onApproved,
      onFailed,
      onCancelled
    });

    /* 触发第一次 CHECK_APPROVAL 并保持在飞 */
    await vi.advanceTimersByTimeAsync(APPROVAL_POLL_INTERVAL_MS);
    expect(check).toHaveBeenCalledTimes(1);

    /* 在飞期间用户点取消 */
    const cancelPromise = ctrl.cancel();
    expect(ctrl.getState()?.status).toBe("cancelling");
    expect(cancel).not.toHaveBeenCalled();

    /* 晚到的读取即使返回 approved，也必须被本地阻止 */
    resolveCheck("approved");
    await cancelPromise;

    expect(resume).not.toHaveBeenCalled();
    expect(onApproved).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith(HOST, DEVICE_ID, TICKET);
    expect(onCancelled).toHaveBeenCalledTimes(1);
    expect(ctrl.getState()).toBeNull();
  });

  it("等待超过 120 秒后终止轮询并报告 APPROVAL_EXPIRED", async () => {
    const check = vi.fn(async () => "waiting" as const);
    const resume = vi.fn(async () => []);
    const cancel = vi.fn(async () => true);
    const onFailed = vi.fn();

    const ctrl = createApprovalWaitController({ check, resume, cancel });
    ctrl.start({
      host: HOST,
      id: DEVICE_ID,
      ticket: TICKET,
      deviceLabel: "手柄",
      onApproved: vi.fn(),
      onFailed,
      onCancelled: vi.fn()
    });

    await vi.advanceTimersByTimeAsync(APPROVAL_WAIT_TIMEOUT_MS + 1000);
    expect(onFailed).toHaveBeenCalledTimes(1);
    const err = onFailed.mock.calls[0][0];
    expect(String(err?.message ?? err)).toContain("APPROVAL_EXPIRED");
    expect(resume).not.toHaveBeenCalled();
    expect(ctrl.getState()).toBeNull();
  });

  it("遇到 PERMISSION_DENIED 或网络错误立即终止等待且不重试", async () => {
    const check = vi.fn(async () => {
      throw new ControlPlaneError("PERMISSION_DENIED", false, "d-deny", "共享电脑已拒绝此设备的访问。");
    });
    const resume = vi.fn(async () => []);
    const cancel = vi.fn(async () => true);
    const onFailed = vi.fn();

    const ctrl = createApprovalWaitController({ check, resume, cancel });
    ctrl.start({
      host: HOST,
      id: DEVICE_ID,
      ticket: TICKET,
      deviceLabel: "手柄",
      onApproved: vi.fn(),
      onFailed,
      onCancelled: vi.fn()
    });

    await vi.advanceTimersByTimeAsync(APPROVAL_POLL_INTERVAL_MS * 3);
    expect(check).toHaveBeenCalledTimes(1);
    expect(resume).not.toHaveBeenCalled();
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(ctrl.getState()).toBeNull();
  });

  it("RESUME_CLAIM 失败时直接报错终止，禁止自动重发 RESUME_CLAIM", async () => {
    const check = vi.fn(async () => "approved" as const);
    const resume = vi.fn(async () => {
      throw new ControlPlaneError("TRANSPORT_UNAVAILABLE", true, "d-net", "连接中断");
    });
    const onFailed = vi.fn();

    const ctrl = createApprovalWaitController({ check, resume, cancel: vi.fn(async () => true) });
    ctrl.start({
      host: HOST,
      id: DEVICE_ID,
      ticket: TICKET,
      deviceLabel: "手柄",
      onApproved: vi.fn(),
      onFailed,
      onCancelled: vi.fn()
    });

    await vi.advanceTimersByTimeAsync(APPROVAL_POLL_INTERVAL_MS * 2);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(ctrl.getState()).toBeNull();
  });

  it("dispose 卸载后晚到 CHECK_APPROVAL 返回 approved 也不会发起 RESUME_CLAIM", async () => {
    let resolveCheck!: (val: "waiting" | "approved") => void;
    const check = vi.fn(
      () => new Promise<"waiting" | "approved">((resolve) => { resolveCheck = resolve; })
    );
    const resume = vi.fn(async () => []);
    const ctrl = createApprovalWaitController({ check, resume, cancel: vi.fn(async () => true) });
    ctrl.start({
      host: HOST,
      id: DEVICE_ID,
      ticket: TICKET,
      deviceLabel: "手柄",
      onApproved: vi.fn(),
      onFailed: vi.fn(),
      onCancelled: vi.fn()
    });
    await vi.advanceTimersByTimeAsync(APPROVAL_POLL_INTERVAL_MS);
    ctrl.dispose();
    resolveCheck("approved");
    await vi.advanceTimersByTimeAsync(APPROVAL_POLL_INTERVAL_MS);
    expect(resume).not.toHaveBeenCalled();
  });

  it("页面休眠跨过 120s 后晚到的 approved 不得续接 RESUME_CLAIM，应判定 APPROVAL_EXPIRED", async () => {
    let resolveCheck!: (val: "waiting" | "approved") => void;
    const check = vi.fn(
      () => new Promise<"waiting" | "approved">((resolve) => { resolveCheck = resolve; })
    );
    const resume = vi.fn(async () => [{ port: 1, host: HOST, busid: "7-3" }]);
    const onApproved = vi.fn();
    const onFailed = vi.fn();

    const ctrl = createApprovalWaitController({ check, resume, cancel: vi.fn(async () => true) });
    ctrl.start({
      host: HOST,
      id: DEVICE_ID,
      ticket: TICKET,
      deviceLabel: "手柄",
      onApproved,
      onFailed,
      onCancelled: vi.fn()
    });

    await vi.advanceTimersByTimeAsync(APPROVAL_POLL_INTERVAL_MS);
    expect(check).toHaveBeenCalledTimes(1);

    /* 模拟系统休眠导致计时器未触发，墙钟直接越过 120s 截止时间后再收到晚到 approved */
    vi.setSystemTime(1_000_000 + APPROVAL_WAIT_TIMEOUT_MS + 5_000);
    resolveCheck("approved");
    await Promise.resolve();
    await Promise.resolve();

    expect(resume).not.toHaveBeenCalled();
    expect(onApproved).not.toHaveBeenCalled();
    expect(onFailed).toHaveBeenCalledTimes(1);
    const err = onFailed.mock.calls[0][0];
    expect(String(err?.message ?? err)).toContain("APPROVAL_EXPIRED");
    expect(ctrl.getState()).toBeNull();
  });
});
