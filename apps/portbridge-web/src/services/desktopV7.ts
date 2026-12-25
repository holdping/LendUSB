/**
 * LendUSB 0.7.0 远程电脑与自建中继桌面 IPC 封装。
 * 严格对齐 docs/api/desktop-0.7.md v1，仅通过 agent_control_call 转发固定字段，
 * 不在前端持久化或记录访问密钥、一次性邀请码及内部引用标识。
 */
import { invokeAgentControlCall } from "./tauriClient";

/** 已配对电脑条目。relay 为 true 表示已开通中继路径；host 若为 240.x.y.z 则属内部引用。 */
export interface Computer {
  peer: string;
  host: string;
  alias: string;
  favorite: boolean;
  relay: boolean;
}

/** 自建中继只读状态快照，绝不回传访问密钥或邀请码原文。 */
export interface RelayStatus {
  endpoint: string | null;
  registered: boolean;
  inviteExpiresAtMs: number | null;
  computers: Computer[];
}

/** 单次有效的跨网限时邀请（120 秒），仅驻留内存展示。 */
export interface RelayInvite {
  invite: string;
  expiresAtMs: number;
}

/** 粘贴邀请完成配对后的返回结果；仅表示完成配对，不会自动接入设备。 */
export interface RelayJoinResult {
  host: string;
  peer: string;
}

/** 主动在线探测结果；失败不代表已撤销授权。 */
export interface PeerProbeResult {
  host: string;
  path: "direct" | "relay";
  latencyMs: number;
  platform: string | null;
  appVersion: string | null;
}

/** LendUSB 0.7.0 中继与远程电脑 IPC 命令集合（全部参数均为必填且不含多余字段）。 */
export const desktopV7 = {
  /** 配置自建中继地址与访问密钥，登记状态以随后读取的 RELAY_STATUS 快照为准。 */
  configure: (endpoint: string, key: string) =>
    invokeAgentControlCall<boolean>("RELAY_CONFIGURE", { endpoint, key }),
  /** 停用中继并清除本机配置与未过期邀请。 */
  disable: () => invokeAgentControlCall<boolean>("RELAY_DISABLE", {}),
  /** 读取中继配置状态、登记状态、当前邀请截止时间及已配对电脑列表。 */
  status: () => invokeAgentControlCall<RelayStatus>("RELAY_STATUS", {}),
  /** 生成 120 秒单次有效邀请，重发会自动替换旧邀请。 */
  invite: () => invokeAgentControlCall<RelayInvite>("RELAY_INVITE", {}),
  /** 取消当前尚未使用的限时邀请。 */
  cancel: () => invokeAgentControlCall<boolean>("RELAY_CANCEL", {}),
  /** 提交邀请码经中继完成一次双向配对，不会自动枚举或接入设备。 */
  join: (invite: string) =>
    invokeAgentControlCall<RelayJoinResult>("RELAY_JOIN", { invite }),
  /** 更新已配对电脑的本机别名与星标收藏状态（空别名表示清除）。 */
  updatePeer: (peer: string, alias: string, favorite: boolean) =>
    invokeAgentControlCall<boolean>("PEER_UPDATE", { peer, alias, favorite }),
  /** 主动探测已配对电脑的连通性、路径与对端版本信息。 */
  probePeer: (peer: string) =>
    invokeAgentControlCall<PeerProbeResult>("PEER_PROBE", { peer })
};
