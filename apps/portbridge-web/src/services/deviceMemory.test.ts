/** 历史记录只提供重新查找的线索，禁止将其当成设备授权或命令参数。 */
import { describe, expect, it } from "vitest";
import { readMemory, rememberDevice, renameDevice, writeMemory } from "./deviceMemory";
import type { UsbDevice } from "./desktopAgent";

const device: UsbDevice = {
  id: "opaque-id", name: "XBOX 360", busid: "7-3", vidPid: "045e:028e",
  state: "remote", client: null, forced: false, allowed: true
};

describe("本机设备记忆", () => {
  /** 同型号手柄和不同电脑不能串用别名，重复接入时更新次序。 */
  it("区分两只手柄，保留别名和来源", () => {
    const host = "192.168.88.21";
    const first = rememberDevice([], host, device);
    const labeled = renameDevice(first, first[0], " 左手柄 ");
    const second = rememberDevice(labeled, host, {...device, id: "other", busid: "7-4"});
    const third = rememberDevice(second, "192.168.88.42", device);
    const again = rememberDevice(third, host, device);
    expect(again).toHaveLength(3);
    expect(again.map(entry => entry.alias)).toEqual(["左手柄", "", ""]);
    expect(JSON.stringify(again)).not.toContain("opaque-id");
    expect(renameDevice(again, again[0], "")[0].alias).toBe("");
  });

  /** 非私网地址、损坏的 JSON、过期格式和不允许的字段都不会成为连接线索。 */
  it("限制长度与数量，并能从受限存储和损坏记录恢复", () => {
    let entries = rememberDevice([], "192.168.1.1", device);
    for (let n = 2; n <= 15; n++) entries = rememberDevice(entries, "192.168.1." + n, device);
    expect(entries).toHaveLength(8);
    let raw = "";
    const storage = {getItem: () => raw, setItem: (_key: string, value: string) => { raw = value; }};
    expect(writeMemory(entries, storage)).toBe(true);
    expect(readMemory(storage)).toEqual(entries);
    raw = JSON.stringify([{...entries[0], host: "8.8.8.8"}, {...entries[1], busid: "-h"}, null]);
    expect(readMemory(storage)).toEqual([]);
    raw = "{";
    expect(readMemory(storage)).toEqual([]);
    expect(writeMemory(entries, {setItem() {throw new Error("restricted");}})).toBe(false);
  });
});
