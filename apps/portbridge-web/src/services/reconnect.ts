/** 当前窗口内的手动重接记录。禁止使用持久化的显示历史还原接入身份。 */
import type { ImportedPort, PortRecord, UsbDevice } from "./desktopAgent";

/** 非空端口来自成功接入的回读，只有用户主动断开且回读确认后才置空。 */
export interface ReconnectEntry {
  host: string;
  device: UsbDevice;
  port: number | null;
}

const MAX_DISCONNECTED = 8;

/** 来源不明且接口相同的端口也暂时阻止重接，避免把外部连接当成空闲。 */
function occupied(ports: PortRecord[], host: string, busid: string) {
  return ports.some(p => p.busid === busid && (p.host === host || p.host === null));
}

/** 接入成功后，将原选择与本次回读的虚拟端口绑定。 */
export function recordConnected(
  entries: ReconnectEntry[], host: string, device: UsbDevice, ports: PortRecord[]
): ReconnectEntry[] {
  if (!host || !device.id || !device.busid || device.state !== "remote" || !device.allowed || device.forced) {
    return entries;
  }
  const matches = ports.filter(p => p.host === host && p.busid === device.busid);
  if (matches.length !== 1) return entries;
  const { port } = matches[0];
  /* 原端口可能被重新分配。新接入取代同一来源接口的旧快捷项，保留其他电脑的同名设备。 */
  const others = entries.filter(entry =>
    entry.port !== port && !(entry.host === host && entry.device.busid === device.busid)
  );
  return [{ host, device: { ...device }, port }, ...others];
}

/** 仅在明确释放原端口后生成快捷项。 */
export function recordDisconnected(
  entries: ReconnectEntry[], port: ImportedPort, ports: PortRecord[]
): ReconnectEntry[] {
  const target = entries.find(entry =>
    entry.port === port.port && entry.host === port.host && entry.device.busid === port.busid
  );
  if (!target || ports.some(p => p.port === port.port) || occupied(ports, port.host, port.busid)) return entries;

  /* 只限制已断开的快捷项，不能因数量上限丢失尚在使用的设备身份。 */
  const recent = entries.filter(entry => entry.port === null).slice(0, MAX_DISCONNECTED - 1);
  const active = entries.filter(entry => entry !== target && entry.port !== null);
  return [{ ...target, port: null }, ...recent, ...active];
}

/** 只读刷新不能创建新的接入目标。 */
export function reconnectCandidates(entries: ReconnectEntry[], ports: PortRecord[] | null): ReconnectEntry[] {
  if (ports === null) return [];
  return entries.filter(entry => entry.port === null && !occupied(ports, entry.host, entry.device.busid));
}
