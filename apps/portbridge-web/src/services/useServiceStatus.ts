/**
 * LendUSB 0.9.0 后台系统服务状态读取与受控操作 Hook。
 * 服务停机或读取失败时绝不阻塞「运行状态」页，也不将本机 Agent 误标为断连；
 * 旧版 Agent 返回 UNSUPPORTED 时静默降级为 legacyUnsupported，避免产生误报。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { desktopV9, type ServiceControlAction, type ServiceSnapshot } from "./desktopV9";
import { describeServiceError, isServiceUnsupportedError } from "../utils/serviceUx";

/** 管理后台系统服务快照、只读刷新、启停控制及无人值守规则写入。 */
export function useServiceStatus(enabled: boolean) {
  const [snapshot, setSnapshot] = useState<ServiceSnapshot | null>(null);
  const [legacyUnsupported, setLegacyUnsupported] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [noticeText, setNoticeText] = useState("");

  const sessionRef = useRef(0);
  const seqRef = useRef(0);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  /** 只读拉取一次 SERVICE_STATUS；遇旧版 UNSUPPORTED 静默隐藏。 */
  const refresh = useCallback(async (): Promise<ServiceSnapshot | null> => {
    if (!enabledRef.current) return null;
    const mySession = sessionRef.current;
    const myToken = ++seqRef.current;
    setLoading(true);
    try {
      const next = await desktopV9.status();
      if (mySession === sessionRef.current && myToken === seqRef.current) {
        setSnapshot(next);
        setLegacyUnsupported(false);
        setErrorText("");
      }
      return next;
    } catch (reason) {
      if (mySession === sessionRef.current && myToken === seqRef.current) {
        if (isServiceUnsupportedError(reason)) {
          setSnapshot(null);
          setLegacyUnsupported(true);
          setErrorText("");
        } else {
          const g = describeServiceError(reason, "status");
          setErrorText(`${g.title}。${g.actionHint}`);
        }
      }
      return null;
    } finally {
      if (mySession === sessionRef.current && myToken === seqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  /** 启用或断开 Agent 会话时同步初始化或重置状态。 */
  useEffect(() => {
    if (!enabled) {
      sessionRef.current += 1;
      seqRef.current += 1;
      setSnapshot(null);
      setLegacyUnsupported(false);
      setLoading(false);
      setBusy(false);
      setErrorText("");
      setNoticeText("");
      return;
    }
    void refresh();
  }, [enabled, refresh]);

  /** 控制本机后台系统服务（start / stop / restart），结果严格以返回快照为准。 */
  const control = useCallback(async (action: ServiceControlAction): Promise<boolean> => {
    if (!enabledRef.current) return false;
    const mySession = sessionRef.current;
    const myToken = ++seqRef.current;
    setBusy(true);
    setErrorText("");
    setNoticeText("");
    try {
      const next = await desktopV9.control(action);
      if (mySession === sessionRef.current && myToken === seqRef.current) {
        setSnapshot(next);
        setLegacyUnsupported(false);
        setNoticeText(
          action === "start"
            ? next.running
              ? "已启动后台系统服务。"
              : "已发送启动请求，服务仍在初始化或未响应，请稍后刷新核对。"
            : action === "stop"
              ? !next.running
                ? "已停止后台系统服务。"
                : "已发送停止请求，服务尚未完全停止，请稍后刷新核对。"
              : next.running
                ? "已重启后台系统服务。"
                : "已发送重启请求，服务正在恢复中，请稍后刷新核对。"
        );
      }
      return true;
    } catch (reason) {
      if (mySession === sessionRef.current && myToken === seqRef.current) {
        const g = describeServiceError(reason, "control");
        setErrorText(`${g.title}。${g.actionHint}`);
      }
      return false;
    } finally {
      if (mySession === sessionRef.current) {
        setBusy(false);
      }
    }
  }, []);

  /** 开启或关闭指定设备的无人值守自动共享规则，严格回读快照。 */
  const setUnattended = useCallback(
    async (id: string, nextEnabled: boolean, deviceName: string): Promise<boolean> => {
      if (!enabledRef.current) return false;
      const mySession = sessionRef.current;
      const myToken = ++seqRef.current;
      setBusy(true);
      setErrorText("");
      setNoticeText("");
      try {
        const next = await desktopV9.setUnattended(id, nextEnabled);
        if (mySession === sessionRef.current && myToken === seqRef.current) {
          setSnapshot(next);
          setNoticeText(
            nextEnabled
              ? `已开启「${deviceName}」的无人值守自动共享规则。`
              : `已关闭「${deviceName}」的自动共享规则。`
          );
        }
        return true;
      } catch (reason) {
        if (mySession === sessionRef.current && myToken === seqRef.current) {
          const g = describeServiceError(reason, "rule");
          setErrorText(`${g.title}。${g.actionHint}`);
        }
        return false;
      } finally {
        if (mySession === sessionRef.current) {
          setBusy(false);
        }
      }
    },
    []
  );

  return {
    snapshot: enabled ? snapshot : null,
    legacyUnsupported: enabled ? legacyUnsupported : false,
    loading: enabled ? loading : false,
    busy: enabled ? busy : false,
    errorText: enabled ? errorText : "",
    noticeText: enabled ? noticeText : "",
    refresh,
    control,
    setUnattended
  };
}
