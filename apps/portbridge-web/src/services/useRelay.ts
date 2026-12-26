/**
 * LendUSB 0.7.0 远程电脑与自建中继状态管理 Hook。
 * 管理 RELAY_STATUS 读取（旧端无新 IPC 时静默降级隐藏入口）、
 * 120 秒限时邀请内存驻留与绝对时间倒计时校准、主动在线探测以及显式写入操作。
 * 严格禁止将访问密钥、邀请码或 240.x.y.z 内部引用写入任何浏览器存储或日志。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopV7,
  type Computer,
  type PeerProbeResult,
  type RelayInvite,
  type RelayJoinResult,
  type RelayStatus
} from "./desktopV7";
import { desktopV8 } from "./desktopV8";
import { describeV8Error } from "../utils/automationUx";
import {
  describeRelayError,
  formatComputerDisplayName,
  formatShortPeerId,
  isRelayRefHost,
  isRelayUnsupportedError,
  validatePeerAlias,
  validateRelayEndpoint,
  validateRelayInvite,
  validateRelayKey
} from "../utils/relayUx";

/** 单台已配对电脑的最近一次主动探测状态（默认 idle，未检测保持未知）。 */
export interface PeerProbeEntry {
  state: "idle" | "probing" | "online" | "error";
  result?: PeerProbeResult;
  errorText?: string;
}

/** 维护中继配置、限时邀请内存态、已配对电脑列表与单机探测结果。 */
export function useRelay(enabled: boolean, connected: boolean) {
  const active = enabled && connected;
  const [supported, setSupported] = useState(false);
  const [status, setStatus] = useState<RelayStatus | null>(null);
  const [activeInvite, setActiveInvite] = useState<RelayInvite | null>(null);
  const [inviteExpired, setInviteExpired] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [probes, setProbes] = useState<Record<string, PeerProbeEntry>>({});
  const [busy, setBusy] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [settingsNotice, setSettingsNotice] = useState("");
  const [joinError, setJoinError] = useState("");
  const [joinNotice, setJoinNotice] = useState("");
  const [computersError, setComputersError] = useState("");
  const [computersNotice, setComputersNotice] = useState("");
  const [relayTestSupported, setRelayTestSupported] = useState(true);
  const [relayTesting, setRelayTesting] = useState(false);
  const [relayTestLatencyMs, setRelayTestLatencyMs] = useState<number | null>(null);
  const [relayTestError, setRelayTestError] = useState("");

  const sessionRef = useRef(0);
  const seqRef = useRef(0);
  const opLockRef = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;
  const hadActiveInviteRef = useRef(false);

  /** 校准当前本机时钟；内存中的一次性邀请到期即立刻清除并给出过期提示。 */
  const syncClock = useCallback(() => {
    const now = Date.now();
    setNowMs(now);
    setActiveInvite((prev) => {
      if (prev && prev.expiresAtMs <= now) {
        hadActiveInviteRef.current = false;
        setInviteExpired(true);
        return null;
      }
      return prev;
    });
    setStatus((prev) => {
      if (
        prev &&
        typeof prev.inviteExpiresAtMs === "number" &&
        prev.inviteExpiresAtMs <= now &&
        hadActiveInviteRef.current
      ) {
        hadActiveInviteRef.current = false;
        setInviteExpired(true);
      }
      return prev;
    });
  }, []);

  /** 读取一次 RELAY_STATUS；遇 UNSUPPORTED 静默降级隐藏 0.7 入口，不抛出打扰提示。 */
  const fetchStatus = useCallback(async (expectedSession: number, token: number) => {
    try {
      const snapshot = await desktopV7.status();
      if (expectedSession !== sessionRef.current || token !== seqRef.current) return null;
      const now = Date.now();
      setNowMs(now);
      setSupported(true);
      setStatus(snapshot);
      /* 后端返回无有效邀请或已过期时立即清除内存中的邀请原文，若先前存在有效邀请则标记已过期。 */
      if (
        snapshot.inviteExpiresAtMs === null ||
        !Number.isFinite(snapshot.inviteExpiresAtMs) ||
        snapshot.inviteExpiresAtMs <= now
      ) {
        setActiveInvite(null);
        if (hadActiveInviteRef.current) {
          hadActiveInviteRef.current = false;
          setInviteExpired(true);
        }
      } else {
        hadActiveInviteRef.current = true;
        setInviteExpired(false);
      }
      /* 清理已被撤销电脑对应的残留探测结果。 */
      setProbes((prev) => {
        const peerSet = new Set(snapshot.computers.map((item) => item.peer));
        const keys = Object.keys(prev);
        if (keys.every((k) => peerSet.has(k))) return prev;
        return Object.fromEntries(Object.entries(prev).filter(([k]) => peerSet.has(k)));
      });
      return snapshot;
    } catch (reason) {
      if (expectedSession !== sessionRef.current || token !== seqRef.current) return null;
      if (isRelayUnsupportedError(reason)) {
        setSupported(false);
        setStatus(null);
        setActiveInvite(null);
        return null;
      }
      /* 非 UNSUPPORTED 瞬态失败保持既有 supported 状态，由调用方按需展示错误。 */
      return null;
    }
  }, []);

  /** 启用或断开 Agent 时重置全部 0.7 内存状态，防止跨会话残留敏感邀请码。 */
  useEffect(() => {
    if (!active) {
      sessionRef.current += 1;
      seqRef.current += 1;
      opLockRef.current = false;
      setSupported(false);
      setStatus(null);
      setActiveInvite(null);
      setInviteExpired(false);
      hadActiveInviteRef.current = false;
      setProbes({});
      setBusy(false);
      setSettingsError("");
      setSettingsNotice("");
      setJoinError("");
      setJoinNotice("");
      setComputersError("");
      setComputersNotice("");
      setRelayTestSupported(true);
      setRelayTesting(false);
      setRelayTestLatencyMs(null);
      setRelayTestError("");
      return;
    }
    const currentSession = sessionRef.current;
    const token = ++seqRef.current;
    void fetchStatus(currentSession, token);

    const onVisibility = () => {
      if (!document.hidden) {
        syncClock();
        if (activeRef.current && !opLockRef.current) {
          const nextToken = ++seqRef.current;
          void fetchStatus(sessionRef.current, nextToken);
        }
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, fetchStatus, syncClock]);

  /** 只要存在未过期邀请截止时间，每秒刷新一次剩余秒数并到期即清空内存原文。 */
  const hasInviteDeadline = Boolean(
    activeInvite ||
      (status?.inviteExpiresAtMs !== null &&
        typeof status?.inviteExpiresAtMs === "number" &&
        Number.isFinite(status.inviteExpiresAtMs) &&
        status.inviteExpiresAtMs > nowMs)
  );
  useEffect(() => {
    if (!active || !hasInviteDeadline) return;
    const timer = window.setInterval(syncClock, 1000);
    return () => window.clearInterval(timer);
  }, [active, hasInviteDeadline, syncClock]);

  /** 主动刷新 RELAY_STATUS 快照。 */
  const refresh = useCallback(async () => {
    if (!activeRef.current || opLockRef.current) return null;
    const token = ++seqRef.current;
    return fetchStatus(sessionRef.current, token);
  }, [fetchStatus]);

  /** 配置并启用自建中继；完成后以快照 registered 字段为准反馈真实登记状态。 */
  const configure = useCallback(
    async (endpoint: string, key: string): Promise<boolean> => {
      if (!activeRef.current || opLockRef.current) return false;
      const epCheck = validateRelayEndpoint(endpoint);
      if (!epCheck.valid) {
        setSettingsError(epCheck.message || "请输入有效的中继地址。");
        setSettingsNotice("");
        return false;
      }
      const keyCheck = validateRelayKey(key);
      if (!keyCheck.valid) {
        setSettingsError(keyCheck.message || "请输入 64 位小写十六进制访问密钥。");
        setSettingsNotice("");
        return false;
      }
      opLockRef.current = true;
      seqRef.current += 1;
      const currentSession = sessionRef.current;
      setBusy(true);
      setSettingsError("");
      setSettingsNotice("");
      setInviteExpired(false);
      setRelayTestLatencyMs(null);
      setRelayTestError("");
      try {
        await desktopV7.configure(epCheck.normalized, keyCheck.normalized);
        if (currentSession !== sessionRef.current) return false;
        hadActiveInviteRef.current = false;
        setActiveInvite(null);
        const token = ++seqRef.current;
        const snap = await fetchStatus(currentSession, token);
        setSettingsNotice(
          snap?.registered
            ? "中继配置已保存并完成登记。"
            : "中继配置已保存，正在等待登记确认，可稍后刷新核对。"
        );
        return true;
      } catch (reason) {
        if (currentSession === sessionRef.current) {
          const g = describeRelayError(reason, "configure");
          setSettingsError(`${g.title}：${g.actionHint}`);
        }
        return false;
      } finally {
        opLockRef.current = false;
        if (currentSession === sessionRef.current) setBusy(false);
      }
    },
    [fetchStatus]
  );

  /** 停用中继并立刻清除内存邀请。 */
  const disable = useCallback(async (): Promise<boolean> => {
    if (!activeRef.current || opLockRef.current) return false;
    opLockRef.current = true;
    seqRef.current += 1;
    const currentSession = sessionRef.current;
    setBusy(true);
    setSettingsError("");
    setSettingsNotice("");
    try {
      await desktopV7.disable();
      if (currentSession !== sessionRef.current) return false;
      hadActiveInviteRef.current = false;
      setActiveInvite(null);
      setInviteExpired(false);
      setRelayTestLatencyMs(null);
      setRelayTestError("");
      const token = ++seqRef.current;
      await fetchStatus(currentSession, token);
      setSettingsNotice("已停用中继并清除本机中继配置与未过期邀请。");
      return true;
    } catch (reason) {
      if (currentSession === sessionRef.current) {
        const g = describeRelayError(reason, "disable");
        setSettingsError(`${g.title}：${g.actionHint}`);
      }
      return false;
    } finally {
      opLockRef.current = false;
      if (currentSession === sessionRef.current) setBusy(false);
    }
  }, [fetchStatus]);

  /** 生成一次性限时邀请（重发自动替换内存旧码）。 */
  const createInvite = useCallback(async (): Promise<RelayInvite | null> => {
    if (!activeRef.current || opLockRef.current) return null;
    opLockRef.current = true;
    seqRef.current += 1;
    const currentSession = sessionRef.current;
    setBusy(true);
    setSettingsError("");
    setSettingsNotice("");
    try {
      const invite = await desktopV7.invite();
      if (currentSession !== sessionRef.current) return null;
      const now = Date.now();
      setNowMs(now);
      setInviteExpired(false);
      hadActiveInviteRef.current = invite.expiresAtMs > now;
      setActiveInvite(invite);
      const token = ++seqRef.current;
      await fetchStatus(currentSession, token);
      /* 若后端已回报有效截止时间，保留当前内存邀请供用户复制。 */
      if (invite.expiresAtMs > Date.now()) {
        hadActiveInviteRef.current = true;
        setInviteExpired(false);
        setActiveInvite(invite);
      }
      return invite;
    } catch (reason) {
      if (currentSession === sessionRef.current) {
        const g = describeRelayError(reason, "invite");
        setSettingsError(`${g.title}：${g.actionHint}`);
      }
      return null;
    } finally {
      opLockRef.current = false;
      if (currentSession === sessionRef.current) setBusy(false);
    }
  }, [fetchStatus]);

  /** 取消当前限时邀请并立刻从内存擦除。 */
  const cancelInvite = useCallback(async (): Promise<boolean> => {
    if (!activeRef.current || opLockRef.current) return false;
    opLockRef.current = true;
    seqRef.current += 1;
    const currentSession = sessionRef.current;
    setBusy(true);
    setSettingsError("");
    setSettingsNotice("");
    try {
      await desktopV7.cancel();
      if (currentSession !== sessionRef.current) return false;
      hadActiveInviteRef.current = false;
      setActiveInvite(null);
      setInviteExpired(false);
      setRelayTestLatencyMs(null);
      setRelayTestError("");
      const token = ++seqRef.current;
      await fetchStatus(currentSession, token);
      setSettingsNotice("已取消当前跨网邀请。");
      return true;
    } catch (reason) {
      if (currentSession === sessionRef.current) {
        const g = describeRelayError(reason, "cancel");
        setSettingsError(`${g.title}：${g.actionHint}`);
      }
      return false;
    } finally {
      opLockRef.current = false;
      if (currentSession === sessionRef.current) setBusy(false);
    }
  }, [fetchStatus]);

  /** 粘贴一次性邀请完成配对（仅完成配对，不自动查找或接入设备）。 */
  const join = useCallback(
    async (inviteInput: string): Promise<RelayJoinResult | null> => {
      if (!activeRef.current || opLockRef.current) return null;
      const check = validateRelayInvite(inviteInput);
      if (!check.valid) {
        setJoinError(check.message || "请输入完整的 LU7- 一次性邀请码。");
        setJoinNotice("");
        return null;
      }
      opLockRef.current = true;
      seqRef.current += 1;
      const currentSession = sessionRef.current;
      setBusy(true);
      setJoinError("");
      setJoinNotice("");
      try {
        const result = await desktopV7.join(check.normalized);
        if (currentSession !== sessionRef.current) return null;
        const token = ++seqRef.current;
        const snap = await fetchStatus(currentSession, token);
        const matched = snap?.computers.find((item) => item.peer === result.peer);
        const safeLabel = matched
          ? formatComputerDisplayName(matched)
          : isRelayRefHost(result.host)
            ? `中继电脑 ${formatShortPeerId(result.peer)}`
            : result.host;
        setJoinNotice(`已完成与 ${safeLabel} 的配对，请在「我的电脑」中点击「查找设备」后再选择接入。`);
        return result;
      } catch (reason) {
        if (currentSession === sessionRef.current) {
          const g = describeRelayError(reason, "join");
          setJoinError(`${g.title}：${g.actionHint}`);
        }
        return null;
      } finally {
        opLockRef.current = false;
        if (currentSession === sessionRef.current) setBusy(false);
      }
    },
    [fetchStatus]
  );

  /** 更新已配对电脑的别名或星标收藏偏好。 */
  const updatePeer = useCallback(
    async (computer: Computer, nextAlias: string, nextFavorite: boolean): Promise<boolean> => {
      if (!activeRef.current || opLockRef.current) return false;
      const aliasCheck = validatePeerAlias(nextAlias);
      if (!aliasCheck.valid) {
        setComputersError(aliasCheck.message || "别名格式无效。");
        setComputersNotice("");
        return false;
      }
      opLockRef.current = true;
      seqRef.current += 1;
      const currentSession = sessionRef.current;
      setBusy(true);
      setComputersError("");
      setComputersNotice("");
      try {
        await desktopV7.updatePeer(computer.peer, aliasCheck.normalized, nextFavorite);
        if (currentSession !== sessionRef.current) return false;
        const token = ++seqRef.current;
        await fetchStatus(currentSession, token);
        if (aliasCheck.normalized !== computer.alias) {
          setComputersNotice(
            aliasCheck.normalized
              ? `已将别名更新为「${aliasCheck.normalized}」。`
              : "已清除别名。"
          );
        } else {
          setComputersNotice(nextFavorite ? "已收藏该电脑。" : "已取消收藏该电脑。");
        }
        return true;
      } catch (reason) {
        if (currentSession === sessionRef.current) {
          const g = describeRelayError(reason, "update");
          setComputersError(`${g.title}：${g.actionHint}`);
        }
        return false;
      } finally {
        opLockRef.current = false;
        if (currentSession === sessionRef.current) setBusy(false);
      }
    },
    [fetchStatus]
  );

  /** 主动探测指定电脑（不占用全局配置锁，支持单行独立加载态；失败不视为已撤销）。 */
  const probePeer = useCallback(async (peer: string): Promise<PeerProbeResult | null> => {
    if (!activeRef.current) return null;
    const currentSession = sessionRef.current;
    setProbes((prev) => ({
      ...prev,
      [peer]: { state: "probing" }
    }));
    try {
      const result = await desktopV7.probePeer(peer);
      if (currentSession !== sessionRef.current) return null;
      setProbes((prev) => ({
        ...prev,
        [peer]: { state: "online", result }
      }));
      return result;
    } catch (reason) {
      if (currentSession !== sessionRef.current) return null;
      const g = describeRelayError(reason, "probe");
      setProbes((prev) => ({
        ...prev,
        [peer]: { state: "error", errorText: `${g.title}：${g.actionHint}` }
      }));
      return null;
    }
  }, []);

  /** 0.8.0 独立执行中继连通性与认证握手测试（不生成邀请，不泄露密钥）。 */
  const testRelay = useCallback(async (): Promise<number | null> => {
    if (!activeRef.current || relayTesting) return null;
    const currentSession = sessionRef.current;
    setRelayTesting(true);
    setRelayTestError("");
    setRelayTestLatencyMs(null);
    try {
      const res = await desktopV8.relayTest();
      if (currentSession !== sessionRef.current) return null;
      const ms = Math.max(0, Math.round(res.latencyMs));
      setRelayTestLatencyMs(ms);
      return ms;
    } catch (reason) {
      if (currentSession !== sessionRef.current) return null;
      if (isRelayUnsupportedError(reason)) {
        setRelayTestSupported(false);
        return null;
      }
      const guidance = describeV8Error(reason, "relay_test");
      setRelayTestError(`${guidance.title}：${guidance.actionHint}`);
      return null;
    } finally {
      if (currentSession === sessionRef.current) {
        setRelayTesting(false);
      }
    }
  }, [relayTesting]);

  /** 清除瞬态反馈提示。 */
  const clearFeedback = useCallback(() => {
    setSettingsError("");
    setSettingsNotice("");
    setJoinError("");
    setJoinNotice("");
    setComputersError("");
    setComputersNotice("");
    setRelayTestError("");
  }, []);

  return {
    supported: active ? supported : false,
    status: active ? status : null,
    computers: active ? status?.computers ?? [] : [],
    activeInvite: active ? activeInvite : null,
    inviteExpired: active ? inviteExpired : false,
    nowMs,
    probes: active ? probes : {},
    busy: active ? busy : false,
    settingsError: active ? settingsError : "",
    settingsNotice: active ? settingsNotice : "",
    joinError: active ? joinError : "",
    joinNotice: active ? joinNotice : "",
    computersError: active ? computersError : "",
    computersNotice: active ? computersNotice : "",
    relayTestSupported: active ? relayTestSupported : false,
    relayTesting: active ? relayTesting : false,
    relayTestLatencyMs: active ? relayTestLatencyMs : null,
    relayTestError: active ? relayTestError : "",
    refresh,
    configure,
    disable,
    createInvite,
    cancelInvite,
    join,
    updatePeer,
    probePeer,
    testRelay,
    clearFeedback
  };
}
