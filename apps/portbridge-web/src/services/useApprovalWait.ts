/**
 * React Hook 薄封装：绑定 createApprovalWaitController 到桌面端组件生命周期。
 * 卸载时自动 dispose 废止晚到结果并清除内存中的审批票据。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { desktopAgent } from "./desktopAgent";
import {
  createApprovalWaitController,
  type ApprovalWaitController,
  type ApprovalWaitStartInput,
  type ApprovalWaitState
} from "./approvalWaitController";

export type { ApprovalWaitState, ApprovalWaitStartInput };

/** 管理单个等待对方授权的接入会话。 */
export function useApprovalWait() {
  const [waitState, setWaitState] = useState<ApprovalWaitState | null>(null);
  const controllerRef = useRef<ApprovalWaitController | null>(null);

  if (!controllerRef.current) {
    controllerRef.current = createApprovalWaitController(
      {
        check: desktopAgent.checkApproval,
        resume: desktopAgent.resumeClaim,
        cancel: desktopAgent.cancelClaim
      },
      setWaitState
    );
  }

  useEffect(() => {
    return () => {
      controllerRef.current?.dispose();
    };
  }, []);

  /** 启动等待授权（ticket 仅留存在控制器私有闭包中）。 */
  const startWait = useCallback((input: ApprovalWaitStartInput) => {
    return controllerRef.current?.start(input) ?? false;
  }, []);

  /** 取消当前等待并安全释放本地锁定。 */
  const cancelWait = useCallback(async () => {
    await controllerRef.current?.cancel();
  }, []);

  return {
    waitState,
    startWait,
    cancelWait
  };
}
