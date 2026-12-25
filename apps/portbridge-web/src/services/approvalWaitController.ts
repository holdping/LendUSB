/**
 * PortBridge 0.4.1 待授权单飞轮询状态机控制器。
 * ticket 仅保存在闭包私有变量中，绝不暴露给视图状态、DOM 或本地存储；
 * 每约 2 秒发起一次单飞 CHECK_APPROVAL，仅在返回 approved 且当前等待仍有效时执行一次 RESUME_CLAIM。
 * 取消时先本地递增世代号阻断晚到结果，再等待在飞读取结束后发送 CANCEL_CLAIM。
 */
import { ControlPlaneError } from "../types/controlPlane";
import type { ApprovalState, PortRecord } from "./desktopAgent";

/** 单次等待授权最长持续时间（毫秒）。 */
export const APPROVAL_WAIT_TIMEOUT_MS = 120_000;
/** 只读检查对方审批状态的轮询间隔（毫秒）。 */
export const APPROVAL_POLL_INTERVAL_MS = 2_000;

/** 暴露给界面的只读等待状态（严禁包含 ticket）。 */
export interface ApprovalWaitState {
  host: string;
  id: string;
  deviceLabel: string;
  remainingSec: number;
  status: "waiting" | "resuming" | "cancelling";
}

/** 外部注入的受控 IPC 依赖，便于 Node 环境下无 DOM 单测全部竞态。 */
export interface ApprovalWaitTransport {
  check: (host: string, id: string, ticket: string) => Promise<ApprovalState>;
  resume: (host: string, id: string, ticket: string) => Promise<PortRecord[]>;
  cancel: (host: string, id: string, ticket: string) => Promise<boolean>;
}

/** 单次等待会话参数。 */
export interface ApprovalWaitStartInput {
  host: string;
  id: string;
  ticket: string;
  deviceLabel: string;
  onApproved: (ports: PortRecord[]) => void;
  onFailed: (reason: unknown) => void;
  onCancelled: (cancelWarning?: string) => void;
}

/** 状态机控制器公共接口。 */
export interface ApprovalWaitController {
  getState: () => ApprovalWaitState | null;
  start: (input: ApprovalWaitStartInput) => boolean;
  cancel: () => Promise<void>;
  dispose: () => void;
}

/** 创建独立于 React DOM 的等待授权单飞状态机控制器。 */
export function createApprovalWaitController(
  transport: ApprovalWaitTransport,
  onStateChange?: (state: ApprovalWaitState | null) => void
): ApprovalWaitController {
  let state: ApprovalWaitState | null = null;
  let seq = 0;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let activeTicket: string | null = null;
  let activeMeta: ApprovalWaitStartInput | null = null;
  let inFlightCheck: Promise<unknown> | null = null;
  let deadlineMs = 0;

  /** 更新外部可见状态快照并通知订阅者。 */
  function publish(next: ApprovalWaitState | null) {
    state = next;
    onStateChange?.(next ? { ...next } : null);
  }

  /** 清理所有本地定时器。 */
  function clearTimers() {
    if (pollTimer !== undefined) {
      clearTimeout(pollTimer);
      pollTimer = undefined;
    }
    if (tickTimer !== undefined) {
      clearInterval(tickTimer);
      tickTimer = undefined;
    }
  }

  /** 彻底清空内部会话与私有票据。 */
  function resetInternal() {
    clearTimers();
    activeTicket = null;
    activeMeta = null;
    inFlightCheck = null;
    deadlineMs = 0;
    publish(null);
  }

  /** 计算距超时截止点的剩余整秒数。 */
  function computeRemaining(): number {
    return Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
  }

  /** 启动等待授权会话；已有活跃会话时拒绝覆盖。 */
  function start(input: ApprovalWaitStartInput): boolean {
    if (state !== null) return false;
    const token = ++seq;
    activeTicket = input.ticket;
    activeMeta = input;
    deadlineMs = Date.now() + APPROVAL_WAIT_TIMEOUT_MS;

    publish({
      host: input.host,
      id: input.id,
      deviceLabel: input.deviceLabel,
      remainingSec: computeRemaining(),
      status: "waiting"
    });

    /** 终止并回调失败，确保绝不重复发起 CLAIM 或 RESUME_CLAIM。 */
    function fail(reason: unknown) {
      if (token !== seq) return;
      seq += 1;
      const cb = input.onFailed;
      resetInternal();
      cb(reason);
    }

    /** 检查是否超过 120 秒上限；超时抛出 APPROVAL_EXPIRED。 */
    function isExpired(): boolean {
      if (Date.now() < deadlineMs) return false;
      fail(new ControlPlaneError("DEVICE_GONE", false, "approval-timeout", "APPROVAL_EXPIRED: 等待对方同意已超过 120 秒。"));
      return true;
    }

    /** 每秒更新剩余倒计时，到期立即触发超时退出。 */
    tickTimer = setInterval(() => {
      if (token !== seq || !state || state.status !== "waiting") return;
      if (isExpired()) return;
      publish({ ...state, remainingSec: computeRemaining() });
    }, 1000);

    /** 单飞轮询一次只读 CHECK_APPROVAL；approved 后立即一次 RESUME_CLAIM。 */
    function schedulePoll() {
      if (token !== seq) return;
      pollTimer = setTimeout(() => {
        void runPoll();
      }, APPROVAL_POLL_INTERVAL_MS);
    }

    async function runPoll() {
      if (token !== seq || !activeTicket || inFlightCheck) return;
      if (isExpired()) return;
      const ticket = activeTicket;
      const promise = transport.check(input.host, input.id, ticket);
      inFlightCheck = promise;
      let result: ApprovalState;
      try {
        result = await promise;
      } catch (reason) {
        if (inFlightCheck === promise) inFlightCheck = null;
        fail(reason);
        return;
      }
      if (inFlightCheck === promise) inFlightCheck = null;
      if (token !== seq) return;

      if (result === "waiting") {
        if (isExpired()) return;
        schedulePoll();
        return;
      }

      if (result === "approved") {
        /* 避免页面休眠或事件循环延迟导致计时器未触发时，对已超过 120s 的晚到 approved 误发 RESUME_CLAIM。 */
        if (isExpired()) return;
        clearTimers();
        if (token !== seq) return;
        publish({
          host: input.host,
          id: input.id,
          deviceLabel: input.deviceLabel,
          remainingSec: computeRemaining(),
          status: "resuming"
        });
        try {
          const ports = await transport.resume(input.host, input.id, ticket);
          if (token !== seq) return;
          if (!Array.isArray(ports)) {
            throw new ControlPlaneError("INTERNAL", false, "resume-invalid", "RESUME_CLAIM 返回格式异常。");
          }
          seq += 1;
          const cb = input.onApproved;
          resetInternal();
          cb(ports);
        } catch (reason) {
          fail(reason);
        }
        return;
      }

      fail(new ControlPlaneError("INTERNAL", false, "approval-state-invalid", "CHECK_APPROVAL 返回未知状态。"));
    }

    schedulePoll();
    return true;
  }

  /** 取消当前等待：先本地递增世代号阻断晚到结果，再等在飞读取 settle 后发送 CANCEL_CLAIM。 */
  async function cancel(): Promise<void> {
    if (!state || state.status !== "waiting" || !activeTicket || !activeMeta) return;
    const cancelToken = ++seq;
    const meta = activeMeta;
    const ticket = activeTicket;
    const pendingCheck = inFlightCheck;
    clearTimers();
    publish({ ...state, status: "cancelling" });

    if (pendingCheck) {
      await pendingCheck.catch(() => undefined);
    }
    if (cancelToken !== seq) return;

    let cancelWarning: string | undefined;
    try {
      await transport.cancel(meta.host, meta.id, ticket);
    } catch {
      cancelWarning = "已停止等待接入；通知共享电脑取消申请时遇到网络异常，对方列表中可能短暂保留该项。";
    }
    if (cancelToken !== seq) return;
    seq += 1;
    const cb = meta.onCancelled;
    resetInternal();
    cb(cancelWarning);
  }

  /** 卸载时立即废止当前世代并清理内存票据与定时器，防止晚到 RESUME_CLAIM。 */
  function dispose() {
    seq += 1;
    clearTimers();
    activeTicket = null;
    activeMeta = null;
    inFlightCheck = null;
    deadlineMs = 0;
    state = null;
  }

  return {
    getState: () => (state ? { ...state } : null),
    start,
    cancel,
    dispose
  };
}
