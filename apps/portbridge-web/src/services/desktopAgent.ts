/**
 * 正式桌面入口唯一的 USB 操作适配器。所有返回值来自 Agent 的操作后枚举。
 * 故障由调用方展示，不提供演示数据或本地乐观更新。
 */
import { invokeAgentControlCall } from "./tauriClient";

/** id 来自原生设备身份摘要，离线记录的 busid 为空。 */
export interface UsbDevice {
  id: string;
  name: string;
  busid: string;
  vidPid: string;
  allowed: boolean;
  forced: boolean;
  state: "available" | "shared" | "attached" | "offline" | "remote" | "unavailable";
  client: string | null;
}

/** 断开必须使用端口号、远端地址和远端 BUSID 三者。 */
export interface ImportedPort {
  port: number;
  host: string;
  busid: string;
}

/** 非私网地址或其他服务端口建立的导入只能查看，不能交给 disconnect。 */
export type PortRecord = ImportedPort | { port: number; host: null; busid: string };

/** 0.4.1 待审批票据，仅 64 位小写 hex 字符串，禁止展示与持久化。 */
export interface ClaimTicket {
  ticket: string;
}

/** CLAIM 立即成功返回端口数组，新共享端待审批时返回一次性票据。 */
export type ClaimResult = PortRecord[] | ClaimTicket;

/** CHECK_APPROVAL 只读轮询返回的状态字面量。 */
export type ApprovalState = "waiting" | "approved";

/** 严格校验是否为合法 64 位小写 hex 审批票据对象。 */
export function isClaimTicket(value: unknown): value is ClaimTicket {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const ticket = (value as { ticket?: unknown }).ticket;
  return typeof ticket === "string" && /^[0-9a-f]{64}$/.test(ticket);
}

/** 不接受来自界面的工具路径、命令参数、策略位或状态字段。 */
export const desktopAgent = {
  local: () => invokeAgentControlCall<UsbDevice[]>("DEVICE_LIST", {}),
  remote: (host: string) => invokeAgentControlCall<UsbDevice[]>("REMOTE_LIST", { host }),
  ports: () => invokeAgentControlCall<PortRecord[]>("PORT_LIST", {}),
  share: (id: string) => invokeAgentControlCall<UsbDevice[]>("EXPORT_DEVICE", { id }),
  stop: (id: string) => invokeAgentControlCall<UsbDevice[]>("UNEXPORT_DEVICE", { id }),
  connect: (host: string, id: string) => invokeAgentControlCall<ClaimResult>("CLAIM", { host, id }),
  checkApproval: (host: string, id: string, ticket: string) =>
    invokeAgentControlCall<ApprovalState>("CHECK_APPROVAL", { host, id, ticket }),
  resumeClaim: (host: string, id: string, ticket: string) =>
    invokeAgentControlCall<PortRecord[]>("RESUME_CLAIM", { host, id, ticket }),
  cancelClaim: (host: string, id: string, ticket: string) =>
    invokeAgentControlCall<boolean>("CANCEL_CLAIM", { host, id, ticket }),
  disconnect: ({ host, busid, port }: ImportedPort) =>
    invokeAgentControlCall<PortRecord[]>("RELEASE", { host, busid, port })
};
