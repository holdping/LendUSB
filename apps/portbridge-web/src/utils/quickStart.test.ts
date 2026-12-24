import { describe, expect, it } from "vitest";
import { INITIAL_DEVICES, INITIAL_NODES, INITIAL_POLICIES } from "../data/mockFixtures";
import {
  getQuickStartAction,
  getQuickStartCandidates,
  getQuickStartNodes,
  getQuickStartStep,
  type QuickStartRole
} from "./quickStart";

describe("quick start flow", () => {
  it("只为共享模式提供本机且通过策略的设备", () => {
    const candidates = getQuickStartCandidates(INITIAL_DEVICES, INITIAL_POLICIES, "share");

    expect(candidates.every((device) => device.origin === "local")).toBe(true);
    expect(candidates.map((device) => device.id)).toEqual(["dev-ft232"]);
  });

  it("只为接入模式提供远程空闲设备", () => {
    const candidates = getQuickStartCandidates(INITIAL_DEVICES, INITIAL_POLICIES, "connect");

    expect(candidates.map((device) => device.id)).toEqual(["dev-printer"]);
  });

  it("根据角色返回不会绕过安全检查的下一步动作", () => {
    const localDevice = INITIAL_DEVICES.find((device) => device.id === "dev-ft232");
    const remoteDevice = INITIAL_DEVICES.find((device) => device.id === "dev-printer");

    expect(localDevice).toBeDefined();
    expect(remoteDevice).toBeDefined();
    expect(getQuickStartAction(localDevice!, "share").kind).toBe("export");
    expect(getQuickStartAction(remoteDevice!, "connect").kind).toBe("mount");
  });

  it("按设备和节点选择状态推进向导步骤", () => {
    const role: QuickStartRole = "share";
    const device = INITIAL_DEVICES.find((item) => item.id === "dev-ft232");
    const node = INITIAL_NODES[0];

    expect(getQuickStartStep(role, null, null)).toBe(1);
    expect(getQuickStartStep(role, device!, null)).toBe(2);
    expect(getQuickStartStep(role, device!, node)).toBe(3);
  });

  it("共享模式排除设备 Host 和当前电脑，避免选择自己", () => {
    const device = INITIAL_DEVICES.find((item) => item.id === "dev-ft232")!;

    const nodes = getQuickStartNodes(INITIAL_NODES, device, "share", "macbook-pro-m3");

    expect(nodes.map((node) => node.name)).toEqual(["lan-relay-01", "win-workstation"]);
  });

  it("接入模式只保留远程设备实际所在的 Host", () => {
    const device = INITIAL_DEVICES.find((item) => item.id === "dev-printer")!;

    const nodes = getQuickStartNodes(INITIAL_NODES, device, "connect", "macbook-pro-m3");

    expect(nodes.map((node) => node.id)).toEqual(["node-win"]);
  });

  it("未选设备时不展示目标节点，防止误提交不完整流程", () => {
    expect(getQuickStartNodes(INITIAL_NODES, null, "share", "macbook-pro-m3")).toEqual([]);
  });
});
