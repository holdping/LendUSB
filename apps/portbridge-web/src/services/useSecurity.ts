/**
 * Windows 0.4 安全共享轮询与受控写入 Hook。
 * 每约 3 秒只读轮询 SECURITY_STATUS（窗口隐藏时暂停）；
 * 临时 6 位配对码仅保存在组件内存中，到期（120 秒）、取消或断开连接即立刻清空，绝不落盘。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { desktopV4, type AccessPolicy, type SecurityStatus } from "./desktopV4";
import {
  describeSecurityError,
  hasAnyActiveSecurityDeadline,
  isValidPairingCode,
  reconcileOpenCodes,
  type SecurityErrorInfo
} from "../utils/securityUx";

/** 临时展示的配对码记录（仅驻留内存）。 */
export interface OpenPairingCode {
  code: string;
  expiresAt: number;
}

const POLL_INTERVAL_MS = 3000;
const DEFAULT_PAIR_TTL_SEC = 120;

/** 管理安全共享状态快照、待处理轮询、临时配对码倒计时与显式写入操作。 */
export function useSecurity(enabled: boolean, connected: boolean) {
  const active = enabled && connected;
  const [status, setStatus] = useState<SecurityStatus | null>(null);
  const [openCodes, setOpenCodes] = useState<Record<string, OpenPairingCode>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [pollError, setPollError] = useState<SecurityErrorInfo | null>(null);
  const [actionError, setActionError] = useState<SecurityErrorInfo | null>(null);
  const [notice, setNotice] = useState("");

  const sequence = useRef(0);
  const session = useRef(0);
  const opLock = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;

  /** 定时器与窗口恢复共用一次时钟校准，不依赖后续 IPC 成功就能抹去过期码。 */
  const updateClock = useCallback(() => {
    const now = Date.now();
    setNowMs(now);
    setOpenCodes((prev) => {
      const entries = Object.entries(prev);
      if (!entries.some(([, item]) => item.expiresAt <= now)) return prev;
      return Object.fromEntries(entries.filter(([, item]) => item.expiresAt > now));
    });
  }, []);

  /** 主动只读拉取一次安全共享快照，校准当前时钟并按后端 codeHost / codeExpiresAtMs 擦除失效码。 */
  const fetchSnapshot = useCallback(async (token: number, expectedSession: number) => {
    try {
      const snapshot = await desktopV4.status();
      if (token === sequence.current && expectedSession === session.current) {
        const now = Date.now();
        setNowMs(now);
        setStatus(snapshot);
        setOpenCodes((prev) => {
          if (
            "codeExpiresAtMs" in snapshot &&
            (snapshot.codeExpiresAtMs === null ||
              (typeof snapshot.codeExpiresAtMs === "number" && snapshot.codeExpiresAtMs <= now))
          ) {
            return Object.keys(prev).length > 0 ? {} : prev;
          }
          return reconcileOpenCodes(prev, snapshot);
        });
        setPollError(null);
      }
    } catch (reason) {
      if (token === sequence.current && expectedSession === session.current) {
        setPollError(describeSecurityError(reason));
      }
    }
  }, []);

  /** 断开连接或禁用 0.4 安全能力时立即清空全部状态与临时配对码。 */
  useEffect(() => {
    if (!active) {
      session.current += 1;
      sequence.current += 1;
      opLock.current = false;
      setStatus(null);
      setOpenCodes({});
      setPollError(null);
      setActionError(null);
      setNotice("");
      setBusy(false);
      return;
    }

    let timer: number | undefined;
    let alive = true;
    let loopId = 0;
    const currentSession = session.current;

    /** 可见性变化时立即校准时钟并擦除过期内存码（不等 IPC 返回），随后重建轮询。 */
    function resume() {
      const myLoop = ++loopId;
      window.clearTimeout(timer);
      if (!alive || document.hidden) return;
      updateClock();
      const tick = async () => {
        if (!opLock.current) {
          const reqToken = ++sequence.current;
          await fetchSnapshot(reqToken, currentSession);
        }
        if (alive && myLoop === loopId && currentSession === session.current && !document.hidden) {
          timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS);
        }
      };
      void tick();
    }

    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      alive = false;
      sequence.current += 1;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [active, fetchSnapshot, updateClock]);

  /** 存在任意有效截止时间时每秒刷新时钟，跨轮询与切页不重置，并即时擦除到期内存配对码。 */
  const hasAnyDeadline = hasAnyActiveSecurityDeadline(status, openCodes);
  useEffect(() => {
    if (!active || !hasAnyDeadline) return;
    const timer = window.setInterval(updateClock, 1000);
    return () => window.clearInterval(timer);
  }, [active, hasAnyDeadline, updateClock]);

  /** 通用串行写入包装器，成功后立即重新读取 SECURITY_STATUS。 */
  const runWrite = useCallback(
    async <T,>(
      task: () => Promise<T>,
      onSuccess?: (result: T) => string | void
    ): Promise<{ ok: boolean; value?: T }> => {
      if (!active || opLock.current) return { ok: false };
      opLock.current = true;
      sequence.current += 1;
      const currentSession = session.current;
      setBusy(true);
      setActionError(null);
      setNotice("");
      try {
        const value = await task();
        if (currentSession !== session.current) return { ok: false };
        const message = onSuccess?.(value);
        if (message) setNotice(message);
        const token = ++sequence.current;
        await fetchSnapshot(token, currentSession);
        return { ok: true, value };
      } catch (reason) {
        if (currentSession === session.current) {
          setActionError(describeSecurityError(reason));
        }
        return { ok: false };
      } finally {
        opLock.current = false;
        if (currentSession === session.current) {
          setBusy(false);
        }
      }
    },
    [active, fetchSnapshot]
  );

  /** 手动刷新安全状态（通过 activeRef 保持引用稳定，避免触发外层挂载 effect 重跑）。 */
  const refresh = useCallback(async () => {
    if (!activeRef.current || opLock.current) return;
    const token = ++sequence.current;
    await fetchSnapshot(token, session.current);
  }, [fetchSnapshot]);

  /** B 端主动向共享电脑发起配对申请。 */
  const requestPair = useCallback(
    async (host: string) => {
      const result = await runWrite(
        () => desktopV4.request(host),
        () => `已向 ${host} 发送配对申请，请在对方「安全管理」中同意并查看 6 位配对码。`
      );
      return result.ok;
    },
    [runWrite]
  );

  /** A 端同意配对申请，优先采用后端绝对截止时间 expiresAtMs，临时码仅驻留内存。 */
  const openPairing = useCallback(
    async (host: string) => {
      const result = await runWrite(
        () => desktopV4.open(host),
        (res) => {
          const ttlSec = Number.isFinite(res.expiresIn) && res.expiresIn > 0
            ? res.expiresIn
            : DEFAULT_PAIR_TTL_SEC;
          const now = Date.now();
          const expiresAt =
            typeof res.expiresAtMs === "number" && Number.isFinite(res.expiresAtMs) && res.expiresAtMs > 0
              ? res.expiresAtMs
              : now + ttlSec * 1000;
          setNowMs(now);
          setOpenCodes((prev) => ({
            ...prev,
            [host]: { code: res.code, expiresAt }
          }));
          /* 由临时码高亮行直接承担成功反馈，不额外保留易残留的绿色通知条。 */
          return "";
        }
      );
      return result.ok;
    },
    [runWrite]
  );

  /** A 端拒绝或取消配对申请，同时擦除内存中可能存在的临时配对码。 */
  const cancelPairing = useCallback(
    async (host: string) => {
      const result = await runWrite(
        () => desktopV4.cancel(host),
        () => {
          setOpenCodes((prev) => {
            if (!(host in prev)) return prev;
            const next = { ...prev };
            delete next[host];
            return next;
          });
          return `已拒绝或取消 ${host} 的配对请求。`;
        }
      );
      return result.ok;
    },
    [runWrite]
  );

  /** 手动关闭内存中某主机的临时配对码展示。 */
  const clearOpenCode = useCallback((host: string) => {
    setOpenCodes((prev) => {
      if (!(host in prev)) return prev;
      const next = { ...prev };
      delete next[host];
      return next;
    });
  }, []);

  /** B 端提交 6 位配对码；格式错误在前端即时拦截，成功由调用方触发重新查找。 */
  const submitPairCode = useCallback(
    async (host: string, code: string) => {
      const clean = code.trim();
      if (!isValidPairingCode(clean)) {
        setActionError({
          kind: "PAIR_CODE_INVALID",
          title: "请输入 6 位数字配对码",
          actionHint: "请在共享电脑「安全管理」同意配对后，输入界面临时显示的完整 6 位数字。",
          code: "PAIR_CODE_INVALID",
          detailId: null,
          retryable: false,
          canRequestPair: true,
          shouldWaitManualRetry: false,
          isSecurityUnavailable: false
        });
        return false;
      }
      const result = await runWrite(
        () => desktopV4.pair(host, clean),
        () => `已与 ${host} 完成配对，正在重新查找共享设备。`
      );
      return result.ok;
    },
    [runWrite]
  );

  /** 更新已配对电脑针对某设备的授权策略（ask / once / always / deny）。 */
  const setPolicy = useCallback(
    async (peer: string, id: string, policy: AccessPolicy, label = "授权策略") => {
      const result = await runWrite(
        () => desktopV4.policy(peer, id, policy),
        () => `已更新 ${label}。`
      );
      return result.ok;
    },
    [runWrite]
  );

  /** 撤销对某台电脑的信任关系。 */
  const revokePeer = useCallback(
    async (peer: string, hostLabel: string) => {
      const result = await runWrite(
        () => desktopV4.revoke(peer),
        () => `已撤销 ${hostLabel} 的信任并清理相关连接。`
      );
      return result.ok;
    },
    [runWrite]
  );

  /** 断开指定电脑对某设备的当前加密连接。 */
  const disconnectSession = useCallback(
    async (peer: string, id: string, label: string) => {
      const result = await runWrite(
        () => desktopV4.disconnect(peer, id),
        () => `已断开 ${label} 的加密连接。`
      );
      return result.ok;
    },
    [runWrite]
  );

  /** 暂停或恢复所有安全共享（暂停会结束当前加密会话，但不影响已有系统绑定）。 */
  const setPaused = useCallback(
    async (paused: boolean) => {
      const result = await runWrite(
        () => desktopV4.pause(paused),
        () => {
          if (paused) setOpenCodes({});
          return paused
            ? "已暂停所有安全共享。当前加密会话已结束，已有系统绑定不会被撤销，可随时恢复。"
            : "已恢复安全共享，已配对电脑可按授权策略重新接入。";
        }
      );
      return result.ok;
    },
    [runWrite]
  );

  /** 切换登录自启开关。 */
  const setAutostart = useCallback(
    async (enabledFlag: boolean) => {
      const result = await runWrite(
        () => desktopV4.autostart(enabledFlag),
        () => (enabledFlag ? "已开启登录自启。" : "已关闭登录自启。")
      );
      return result.ok;
    },
    [runWrite]
  );

  /** 清除瞬态操作提示与错误。 */
  const clearFeedback = useCallback(() => {
    setActionError(null);
    setNotice("");
  }, []);

  return {
    status: active ? status : null,
    openCodes: active ? openCodes : {},
    nowMs,
    busy: active ? busy : false,
    pollError: active ? pollError : null,
    actionError: active ? actionError : null,
    notice: active ? notice : "",
    refresh,
    requestPair,
    openPairing,
    cancelPairing,
    clearOpenCode,
    submitPairCode,
    setPolicy,
    revokePeer,
    disconnectSession,
    setPaused,
    setAutostart,
    clearFeedback
  };
}
