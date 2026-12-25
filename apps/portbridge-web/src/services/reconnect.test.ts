/** 使用接入和断开回读检查快捷项的身份、生命周期和并存行为。 */
import { describe, expect, it } from "vitest";
import type { UsbDevice } from "./desktopAgent";
import { reconnectCandidates, recordConnected, recordDisconnected } from "./reconnect";

const host = "192.168.88.21";
const device: UsbDevice = {
  id: "a".repeat(64), name: "USB-Enhanced-SERIAL CH343", busid: "7-2", vidPid: "1a86:55d3",
  allowed: true, forced: false, state: "remote", client: null
};
const original = { host, busid: device.busid, port: 1 };
const connected = recordConnected([], host, device, [original]);
const disconnected = recordDisconnected(connected, original, []);

describe("在已接入设备页重新接入", () => {
  /** 再次接入未必分配相同的端口。 */
  it("手动断开保留原设备，重接后只跟踪新端口", () => {
    expect(connected).toEqual([{ host, device, port: 1 }]);
    expect(reconnectCandidates(disconnected, [])).toEqual([{ host, device, port: null }]);
    const moved = { ...original, port: 8 };
    const again = recordConnected(disconnected, host, device, [moved]);
    expect(again).toEqual([{ host, device, port: 8 }]);
    expect(reconnectCandidates(again, [])).toEqual([]);
    expect(recordDisconnected(again, moved, [])).toEqual(disconnected);
  });

  /** 列表消失、外部会话、重复回读或端口复用均不能充当用户确认。 */
  it("不从异常掉线、未知端口或不符的释放结果推断断开", () => {
    expect(reconnectCandidates(connected, [])).toEqual([]);
    expect(recordDisconnected([], original, [])).toEqual([]);
    for (const changed of [{ port: 4 }, { host: "192.168.88.20" }, { busid: "7-3" }]) {
      expect(recordDisconnected(connected, { ...original, ...changed }, [])).toEqual(connected);
    }
    for (const live of [original, { ...original, port: 5 }, { ...original, host: null }]) {
      expect(recordDisconnected(connected, original, [live])).toEqual(connected);
      expect(reconnectCandidates(disconnected, [live])).toEqual([]);
    }
    expect(reconnectCandidates(disconnected, null)).toEqual([]);
  });

  /** 只有可信的远程选择与唯一端口对应时才形成可用于后续操作的记录。 */
  it("拒绝缺失、歧义或不可操作的目标", () => {
    for (const ports of [[], [{ ...original, host: null }], [original, { ...original, port: 9 }]]) {
      expect(recordConnected([], host, device, ports)).toEqual([]);
    }
    for (const invalid of [{ id: "" }, { allowed: false }, { forced: true }, { state: "offline" as const }]) {
      expect(recordConnected([], host, { ...device, ...invalid }, [original])).toEqual([]);
    }
  });

  /** 相同型号与接口号很常见，不能把网络地址或虚拟端口当作唯一设备身份。 */
  it("不同电脑同名设备可共存，主动选择同一接口的新设备才替换原身份", () => {
    const other = { ...original, host: "192.168.88.12" };
    const replacement = { ...device, id: "b".repeat(64) };
    const both = recordConnected(disconnected, other.host, replacement, [other]);
    expect(reconnectCandidates(both, [other])).toEqual(disconnected);
    const released = recordDisconnected(both, other, []);
    expect(reconnectCandidates(released, []).map(entry => entry.host)).toEqual([other.host, host]);
    const swapped = recordConnected(released, host, replacement, [original]);
    expect(swapped.filter(entry => entry.host === host)).toEqual([{ host, device: replacement, port: 1 }]);
    expect(reconnectCandidates(swapped, [original]).map(entry => entry.host)).toEqual([other.host]);
  });

  /** 快捷项上限与本机历史一致，淘汰旧项不影响仍在使用的连接。 */
  it("只保留最近八次断开的设备，仍在使用的端口可以照常断开", () => {
    let entries = connected;
    for (let i = 1; i <= 9; i++) {
      const next = { ...original, busid: `2-${i}`, port: 2 };
      entries = recordConnected(entries, host, { ...device, id: String(i).repeat(64), busid: next.busid }, [original, next]);
      entries = recordDisconnected(entries, next, [original]);
    }
    expect(reconnectCandidates(entries, [original])).toHaveLength(8);
    expect(entries).toHaveLength(9);
    const after = recordDisconnected(entries, original, []);
    expect(after).toHaveLength(8);
    expect(after[0]).toEqual(disconnected[0]);
  });
});
