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

/** 不接受来自界面的工具路径、命令参数、策略位或状态字段。 */
export const desktopAgent = {
  local: () => invokeAgentControlCall<UsbDevice[]>("DEVICE_LIST", {}),
  remote: (host: string) => invokeAgentControlCall<UsbDevice[]>("REMOTE_LIST", { host }),
  ports: () => invokeAgentControlCall<PortRecord[]>("PORT_LIST", {}),
  share: (id: string) => invokeAgentControlCall<UsbDevice[]>("EXPORT_DEVICE", { id }),
  stop: (id: string) => invokeAgentControlCall<UsbDevice[]>("UNEXPORT_DEVICE", { id }),
  connect: (host: string, id: string) => invokeAgentControlCall<PortRecord[]>("CLAIM", { host, id }),
  disconnect: ({ host, busid, port }: ImportedPort) =>
    invokeAgentControlCall<PortRecord[]>("RELEASE", { host, busid, port })
};
