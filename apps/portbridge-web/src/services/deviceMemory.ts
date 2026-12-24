/** 本机最近接入记录，只用于显示和填入已验证的地址。 */
import type { UsbDevice } from "./desktopAgent";
import { validatePrivateIpv4 } from "../utils/liveUx";

const MEMORY_STORE = "portbridge.device-history.v1";
const LIMIT = 8;

/** 按地址、接口编号和型号区分记录，不持久化原生设备标识。 */
export interface DeviceMemory {
  host: string;
  name: string;
  alias: string;
  busid: string;
  vidPid: string;
}

/** 同型号设备在不同接口上可以分别命名。该匹配仅用于展示。 */
export function matchesDevice(entry: DeviceMemory, host: string, device: Pick<UsbDevice, "busid" | "vidPid">) {
  return entry.host === host && entry.busid === device.busid && entry.vidPid === device.vidPid;
}

/** 限制显示长度，移除控制符和双向覆盖符。 */
function display(text: string, limit: number) {
  return Array.from(text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, "").trim()).slice(0, limit).join("");
}

/** 按白名单重新构造条目，避免将历史数据、原生标识或未知字段带入存储。 */
function sanitize(raw: unknown): DeviceMemory[] {
  if (!Array.isArray(raw)) return [];
  const entries: DeviceMemory[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const { host, name, alias, busid, vidPid } = item;
    if (typeof host !== "string" || host !== host.trim() || !validatePrivateIpv4(host).valid ||
        typeof name !== "string" || typeof alias !== "string" ||
        typeof busid !== "string" || busid.length >= 32 || !/^\d+-\d+(?:\.\d+)*$/.test(busid) ||
        typeof vidPid !== "string" || !/^[\da-f]{4}:[\da-f]{4}$/i.test(vidPid) ||
        entries.some(entry => matchesDevice(entry, host, item))) continue;
    entries.push({ host, name: display(name, 160) || vidPid, alias: display(alias, 32), busid, vidPid });
    if (entries.length === LIMIT) break;
  }
  return entries;
}

/** WebView 隐私模式可能在读取 localStorage 属性时就抛出异常。 */
export function readMemory(storage?: Pick<Storage, "getItem">): DeviceMemory[] {
  try {
    const raw = (storage ?? window.localStorage).getItem(MEMORY_STORE);
    return raw && raw.length <= 16384 ? sanitize(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

/** 写入失败只影响历史记录，不能改变已经核实的接入结果。 */
export function writeMemory(entries: DeviceMemory[], storage?: Pick<Storage, "setItem">) {
  try {
    (storage ?? window.localStorage).setItem(MEMORY_STORE, JSON.stringify(sanitize(entries)));
    return true;
  } catch {
    return false;
  }
}

/** 仅在接入回读成功后调用，新条目置顶并继承相同位置与型号的别名。 */
export function rememberDevice(entries: DeviceMemory[], host: string, device: UsbDevice) {
  const alias = entries.find(entry => matchesDevice(entry, host, device))?.alias ?? "";
  return sanitize([{host, name: device.name, alias, busid: device.busid, vidPid: device.vidPid}, ...entries]);
}

/** 空别名还原为设备原名。 */
export function renameDevice(entries: DeviceMemory[], target: DeviceMemory, alias: string) {
  return entries.map(entry => matchesDevice(entry, target.host, target) ? {...entry, alias: display(alias, 32)} : entry);
}
