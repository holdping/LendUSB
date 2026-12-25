/**
 * Windows 0.4 安全共享。界面只传设备摘要与已配对身份，配对码仅在发起者和审批者的临时界面存在。
 */
import { invokeAgentControlCall as call } from "./tauriClient";

/** ask 是缺省值。once 仅在当前进程生效，60 秒内可消费一次。 */
export type AccessPolicy = "ask" | "once" | "always" | "deny";
/** 每台电脑按证书指纹识别，地址只作最近一次联系提示。 */
export interface TrustedPeer {
  peer: string;
  host: string;
  policies: Record<string, AccessPolicy>;
  /** 0.4.2 起按设备摘要返回已批准但尚未使用的单次许可截止时间，单位为 Unix 毫秒。 */
  onceExpiresAtMs?: Record<string, number>;
}
/** 每个申请与唯一的设备摘要绑定。关闭授权弹窗不隐式批准。 */
export interface DeviceAccess {
  peer: string;
  host: string;
  id: string;
  busid: string;
  name: string;
  /** 仅待审批行有截止时间，已连接设备没有审批倒计时。 */
  expiresAtMs?: number;
}
/** 这里仅返回脱敏记录，时间为 Unix 秒。guarded 仅描述本机共享端口隔离。 */
export interface SecurityStatus {
  fingerprint: string;
  guarded: boolean;
  listening: boolean;
  paused: boolean;
  autostart: boolean;
  peers: TrustedPeer[];
  pairing: string[];
  /** 按来源 IP 返回待处理配对申请的截止时间，缺省表示旧 Agent 无计时信息。 */
  pairingExpiresAtMs?: Record<string, number>;
  /** 同时只有一个有效码。过期、配对、撤销或重启时为 null，不在快照下发码值。 */
  codeHost?: string | null;
  /** 临时码的独立截止时间，单位为 Unix 毫秒，与 codeHost 同时有效。 */
  codeExpiresAtMs?: number | null;
  pending: DeviceAccess[];
  active: DeviceAccess[];
  events: Array<{ time: number; action: string; host: string; busid: string }>;
}

/** 写入成功返回 true，之后重新读取快照。只允许显式申请或授权，不自动重放接入。 */
export const desktopV4 = {
  status: () => call<SecurityStatus>("SECURITY_STATUS", {}),
  request: (host: string) => call<boolean>("PAIR_REQUEST", { host }),
  open: (host: string) => call<{code: string; expiresIn: number; expiresAtMs?: number}>("PAIR_OPEN", { host }),
  cancel: (host: string) => call<boolean>("PAIR_CANCEL", { host }),
  pair: (host: string, code: string) => call<boolean>("PAIR_CONNECT", { host, code }),
  policy: (peer: string, id: string, policy: AccessPolicy) => call<boolean>("SET_POLICY", { peer, id, policy }),
  revoke: (peer: string) => call<boolean>("REVOKE_PEER", { peer }),
  disconnect: (peer: string, id: string) => call<boolean>("END_SESSION", { peer, id }),
  pause: (paused: boolean) => call<boolean>("PAUSE_SHARING", { paused }),
  autostart: (enabled: boolean) => call<boolean>("SET_AUTOSTART", { enabled })
};
