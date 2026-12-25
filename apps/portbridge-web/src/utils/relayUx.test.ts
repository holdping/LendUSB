/**
 * LendUSB 0.7.0 远程电脑与自建中继前端纯函数单元测试。
 * 重点守卫：240.x.y.z 内部引用识别与禁手输/禁展示、endpoint/key/invite/alias 严格校验、
 * 计算机列表排序及错误语义映射。
 */
import { describe, expect, it } from "vitest";
import type { Computer } from "../services/desktopV7";
import { ControlPlaneError } from "../types/controlPlane";
import {
  describeRelayError,
  formatComputerDisplayName,
  formatPeerHostLabel,
  isRelayRefHost,
  maskRelayRefs,
  sortComputers,
  validatePeerAlias,
  validateRelayEndpoint,
  validateRelayInvite,
  validateRelayKey
} from "./relayUx";
import { validatePrivateIpv4 } from "./liveUx";

const PEER_A = "a".repeat(64);
const PEER_B = "b".repeat(64);
const VALID_KEY = "0123456789abcdef".repeat(4);
const VALID_INVITE = `LU7-${"c".repeat(64)}-${"d".repeat(32)}`;

describe("240.x.y.z 内部引用识别与防护", () => {
  it("准确识别 240.x.y.z 引用并拒绝局域网手输", () => {
    expect(isRelayRefHost("240.0.0.1")).toBe(true);
    expect(isRelayRefHost("240.12.34.56")).toBe(true);
    expect(isRelayRefHost("192.168.88.21")).toBe(false);
    expect(isRelayRefHost("10.0.0.1")).toBe(false);
    expect(isRelayRefHost("240.999.0.1")).toBe(false);
    expect(isRelayRefHost("")).toBe(false);
    expect(isRelayRefHost(null)).toBe(false);

    const check = validatePrivateIpv4("240.0.1.2");
    expect(check.valid).toBe(false);
    expect(check.message).toContain("中继引用");
  });

  it("界面展示标签绝不暴露 240.x.y.z 裸引用", () => {
    const relayComp: Computer = {
      peer: PEER_A,
      host: "240.0.1.2",
      alias: "",
      favorite: false,
      relay: true
    };
    const label = formatPeerHostLabel(relayComp.host, [relayComp]);
    expect(label).not.toContain("240.0.1.2");
    expect(label).toContain("aaaaaaaa");

    const aliasedComp: Computer = { ...relayComp, alias: "家中工作站" };
    expect(formatPeerHostLabel("240.0.1.2", [aliasedComp])).toBe("家中工作站");
    expect(formatPeerHostLabel("192.168.88.21", [])).toBe("192.168.88.21");
    expect(formatComputerDisplayName(relayComp)).not.toContain("240.0.1.2");
  });
});

describe("中继参数与邀请码校验", () => {
  it("校验 DNS/IPv4:端口，拒绝协议前缀、越界端口与空值", () => {
    expect(validateRelayEndpoint("relay.example.com:8443").valid).toBe(true);
    expect(validateRelayEndpoint("203.0.113.10:3478").valid).toBe(true);
    expect(validateRelayEndpoint("https://relay.example.com:8443").valid).toBe(false);
    expect(validateRelayEndpoint("relay.example.com:0").valid).toBe(false);
    expect(validateRelayEndpoint("relay.example.com:70000").valid).toBe(false);
    expect(validateRelayEndpoint("relay.example.com").valid).toBe(false);
    expect(validateRelayEndpoint("").valid).toBe(false);
  });

  it("访问密钥严格限定 64 位小写十六进制", () => {
    expect(validateRelayKey(VALID_KEY).valid).toBe(true);
    expect(validateRelayKey(VALID_KEY.toUpperCase()).valid).toBe(false);
    expect(validateRelayKey("abc").valid).toBe(false);
  });

  it("邀请码严格限定 LU7-64位hex-32位hex 三段格式", () => {
    expect(validateRelayInvite(VALID_INVITE).valid).toBe(true);
    expect(validateRelayInvite(`  ${VALID_INVITE}  `).normalized).toBe(VALID_INVITE);
    expect(validateRelayInvite(`LU7-${"C".repeat(64)}-${"d".repeat(32)}`).valid).toBe(false);
    expect(validateRelayInvite("LU6-bad").valid).toBe(false);
    expect(validateRelayInvite("").valid).toBe(false);
  });

  it("电脑别名最长 40 字符并拒绝控制字符，允许空串清除", () => {
    expect(validatePeerAlias("").valid).toBe(true);
    expect(validatePeerAlias("公司台式机").valid).toBe(true);
    expect(validatePeerAlias("a".repeat(40)).valid).toBe(true);
    expect(validatePeerAlias("a".repeat(41)).valid).toBe(false);
    expect(validatePeerAlias("bad\nname").valid).toBe(false);
    expect(validatePeerAlias("bad\u0000name").valid).toBe(false);
  });
});

describe("列表排序与错误引导", () => {
  it("收藏电脑排在前面，同优先级保持原顺序或别名排序", () => {
    const list: Computer[] = [
      { peer: PEER_B, host: "192.168.88.42", alias: "工位 B", favorite: false, relay: false },
      { peer: PEER_A, host: "240.0.0.9", alias: "家中 A", favorite: true, relay: true }
    ];
    expect(sortComputers(list).map((c) => c.peer)).toEqual([PEER_A, PEER_B]);
  });

  it("映射中继典型错误码，不泄露底层密钥或邀请信息", () => {
    const pairErr = describeRelayError(
      new ControlPlaneError("PAIR_REQUIRED" as unknown as "PERMISSION_DENIED", false, "r1", "expired"),
      "join"
    );
    expect(pairErr.title).toContain("邀请");

    const secErr = describeRelayError(
      new ControlPlaneError("INTERNAL", false, "r2", "SECURITY_UNAVAILABLE: not registered"),
      "invite"
    );
    expect(secErr.actionHint).toContain("登记");
  });

  it("maskRelayRefs 替换错误消息中偶然出现的 240.x.y.z 内部引用，保持电脑身份一致", () => {
    const computers: Computer[] = [
      { peer: PEER_A, host: "240.0.1.9", alias: "家中工作站", favorite: true, relay: true },
      { peer: PEER_B, host: "240.0.2.8", alias: "", favorite: false, relay: true }
    ];
    expect(maskRelayRefs("连接 240.0.1.9 失败，请核对 192.168.88.21 与 240.0.2.8", computers)).toBe(
      "连接 家中工作站 失败，请核对 192.168.88.21 与 中继电脑 bbbbbbbb"
    );
  });
});
