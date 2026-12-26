/**
 * Windows 0.5.0 设备中心轻量单飞轮询与受控写入 Hook。
 * 展示「已接入设备」时快频（2 秒）刷新传输指标；其余页面降频（6 秒），窗口隐藏或操作繁忙时完全暂停。
 * 所有写操作递增序列号并丢弃在途旧快照，避免旧结果覆盖刚刚提交的收藏或自动恢复偏好。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { desktopV5, type DeviceCenter } from "./desktopV5";
import { desktopV8, type FavoriteAutomationPrefs } from "./desktopV8";
import { describeV8Error } from "../utils/automationUx";
import { describeV5Error } from "../utils/deviceCenterUx";
import type { ErrorGuidance } from "../utils/liveUx";

const FAST_POLL_MS = 1000;
const SLOW_POLL_MS = 3000;

export interface UseDeviceCenterOptions {
  enabled: boolean;
  connected: boolean;
  paused: boolean;
  fastPoll: boolean;
}

/** 管理收藏列表、传输会话指标、单飞轮询与显式收藏写入。 */
export function useDeviceCenter({
  enabled,
  connected,
  paused,
  fastPoll
}: UseDeviceCenterOptions) {
  const active = enabled && connected;
  const [center, setCenter] = useState<DeviceCenter | null>(null);
  const [snapshotAtMs, setSnapshotAtMs] = useState(() => Date.now());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pollError, setPollError] = useState<ErrorGuidance | null>(null);
  const [actionError, setActionError] = useState<ErrorGuidance | null>(null);
  const [saving, setSaving] = useState(false);

  const sessionRef = useRef(0);
  const sequenceRef = useRef(0);
  const inFlightRef = useRef(false);
  const activeRef = useRef(active);
  const pausedRef = useRef(paused);
  const fastPollRef = useRef(fastPoll);
  activeRef.current = active;
  pausedRef.current = paused;
  fastPollRef.current = fastPoll;

  /** 单飞拉取一次设备中心快照，过期或跨会话响应直接丢弃。 */
  const fetchOnce = useCallback(async (force = false): Promise<DeviceCenter | null> => {
    if (!activeRef.current) return null;
    if (!force && inFlightRef.current) return null;
    const reqSession = sessionRef.current;
    const reqToken = ++sequenceRef.current;
    inFlightRef.current = true;
    try {
      const next = await desktopV5.center();
      if (reqSession === sessionRef.current && reqToken === sequenceRef.current) {
        const ts = Date.now();
        setSnapshotAtMs(ts);
        setNowMs(ts);
        setCenter(next);
        setPollError(null);
      }
      return next;
    } catch (reason) {
      if (reqSession === sessionRef.current && reqToken === sequenceRef.current) {
        setPollError(describeV5Error(reason, { context: "center" }));
      }
      return null;
    } finally {
      if (reqSession === sessionRef.current && reqToken === sequenceRef.current) {
        inFlightRef.current = false;
      }
    }
  }, []);

  /** 对外按需刷新入口（例如托盘操作或断开/接入完成后同步状态）。 */
  const refresh = useCallback(async (): Promise<DeviceCenter | null> => {
    return fetchOnce(true);
  }, [fetchOnce]);

  /** 显式更新收藏或断网自动恢复开关；失败返回 null 并保留可操作错误提示。 */
  const saveFavorite = useCallback(
    async (key: string, enabledFlag: boolean, autoRecover: boolean): Promise<DeviceCenter | null> => {
      if (!activeRef.current) return null;
      const reqSession = sessionRef.current;
      const reqToken = ++sequenceRef.current;
      setSaving(true);
      setActionError(null);
      try {
        const next = await desktopV5.save(key, enabledFlag, autoRecover);
        if (reqSession === sessionRef.current && reqToken === sequenceRef.current) {
          const ts = Date.now();
          setSnapshotAtMs(ts);
          setNowMs(ts);
          setCenter(next);
          setPollError(null);
        }
        return next;
      } catch (reason) {
        if (reqSession === sessionRef.current && reqToken === sequenceRef.current) {
          setActionError(describeV5Error(reason, { context: "favorite" }));
        }
        return null;
      } finally {
        if (reqSession === sessionRef.current) {
          inFlightRef.current = false;
          setSaving(false);
        }
      }
    },
    []
  );

  /** 0.8.0 显式更新四个独立自动接入开关，递增序列号防旧轮询覆盖刚提交的偏好。 */
  const setAutomation = useCallback(
    async (prefs: FavoriteAutomationPrefs): Promise<DeviceCenter | null> => {
      if (!activeRef.current) return null;
      const reqSession = sessionRef.current;
      const reqToken = ++sequenceRef.current;
      setSaving(true);
      setActionError(null);
      try {
        const next = await desktopV8.setAutomation(prefs);
        if (reqSession === sessionRef.current && reqToken === sequenceRef.current) {
          const ts = Date.now();
          setSnapshotAtMs(ts);
          setNowMs(ts);
          setCenter(next);
          setPollError(null);
        }
        return next;
      } catch (reason) {
        if (reqSession === sessionRef.current && reqToken === sequenceRef.current) {
          setActionError(describeV8Error(reason, "automation"));
        }
        return null;
      } finally {
        if (reqSession === sessionRef.current) {
          inFlightRef.current = false;
          setSaving(false);
        }
      }
    },
    []
  );

  /** 0.8.0 停止指定收藏设备的当前自动尝试（保留收藏与偏好，不断开已连接设备）。 */
  const cancelAutomation = useCallback(async (key: string): Promise<DeviceCenter | null> => {
    if (!activeRef.current) return null;
    const reqSession = sessionRef.current;
    const reqToken = ++sequenceRef.current;
    setSaving(true);
    setActionError(null);
    try {
      const next = await desktopV8.cancelAutomation(key);
      if (reqSession === sessionRef.current && reqToken === sequenceRef.current) {
        const ts = Date.now();
        setSnapshotAtMs(ts);
        setNowMs(ts);
        setCenter(next);
        setPollError(null);
      }
      return next;
    } catch (reason) {
      if (reqSession === sessionRef.current && reqToken === sequenceRef.current) {
        setActionError(describeV8Error(reason, "cancel"));
      }
      return null;
    } finally {
      if (reqSession === sessionRef.current) {
        inFlightRef.current = false;
        setSaving(false);
      }
    }
  }, []);

  /** 清空上一次收藏操作错误提示。 */
  const clearActionError = useCallback(() => {
    setActionError(null);
  }, []);

  /** 禁用或断开 Agent 时清空状态，避免保留上一会话的过期收藏或流量。 */
  useEffect(() => {
    if (!active) {
      sessionRef.current += 1;
      sequenceRef.current += 1;
      inFlightRef.current = false;
      setCenter(null);
      setPollError(null);
      setActionError(null);
      setSaving(false);
      return;
    }

    let alive = true;
    let timer: number | undefined;
    let loopId = 0;

    function scheduleNext(myLoop: number) {
      if (!alive || myLoop !== loopId || !activeRef.current || document.hidden) return;
      const delay = fastPollRef.current ? FAST_POLL_MS : SLOW_POLL_MS;
      timer = window.setTimeout(() => void tick(myLoop), delay);
    }

    async function tick(myLoop: number) {
      if (!alive || myLoop !== loopId || !activeRef.current || document.hidden) return;
      if (!pausedRef.current && !inFlightRef.current) {
        await fetchOnce(false);
      }
      scheduleNext(myLoop);
    }

    function resume() {
      const myLoop = ++loopId;
      window.clearTimeout(timer);
      if (!alive || !activeRef.current || document.hidden) return;
      void tick(myLoop);
    }

    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      alive = false;
      loopId += 1;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [active, fetchOnce, fastPoll]);

  /** 存在任意重试倒计时时每秒刷新本机时钟，在两次轮询间平滑递减。 */
  const hasRetryCountdown = Boolean(
    center?.favorites.some(
      (fav) => typeof fav.retryInMs === "number" && Number.isFinite(fav.retryInMs)
    )
  );
  useEffect(() => {
    if (!active || !hasRetryCountdown) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active, hasRetryCountdown]);

  return {
    center,
    snapshotAtMs,
    nowMs,
    pollError,
    actionError,
    saving,
    refresh,
    saveFavorite,
    setAutomation,
    cancelAutomation,
    clearActionError
  };
}
