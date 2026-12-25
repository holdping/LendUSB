/**
 * LendUSB 0.7.0 我的电脑、中继配置/邀请、邀请配对及设备中心路径监控组件静态渲染测试。
 * 不依赖 JSX/tsx 或 jsdom。
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TransferSession } from "../services/desktopV5";
import type { Computer, RelayStatus } from "../services/desktopV7";
import { PortTelemetryStrip } from "./DeviceCenterView";
import { RecoveryPanel } from "./ReleaseInfo";
import { PairAssistantPanel } from "./SecurityView";
import {
  MyComputersSection,
  RelayJoinPanel,
  RelaySettingsPanel
} from "./RelayViews";

const PEER_HOME = "a".repeat(64);
const PEER_OFFICE = "b".repeat(64);

const sampleComputers: Computer[] = [
  {
    peer: PEER_HOME,
    host: "240.0.1.9",
    alias: "家中主机",
    favorite: true,
    relay: true
  },
  {
    peer: PEER_OFFICE,
    host: "192.168.88.42",
    alias: "",
    favorite: false,
    relay: false
  }
];

const sampleRelayStatus: RelayStatus = {
  endpoint: "relay.example.com:8443",
  registered: true,
  inviteExpiresAtMs: 1_800_000_120_000,
  computers: sampleComputers
};

describe("MyComputersSection", () => {
  it("隐藏 240.x.y.z 引用，展示别名、收藏、探测路径/耗时/系统/版本与撤销入口", () => {
    const html = renderToStaticMarkup(
      createElement(MyComputersSection, {
        computers: sampleComputers,
        probes: {
          [PEER_HOME]: {
            state: "online",
            result: {
              host: "240.0.1.9",
              path: "relay",
              latencyMs: 42,
              platform: "WINDOWS",
              appVersion: "0.7.0"
            }
          },
          [PEER_OFFICE]: { state: "idle" }
        },
        disabled: false,
        onLookup: vi.fn(),
        onProbe: vi.fn(),
        onToggleFavorite: vi.fn(),
        onRename: vi.fn(),
        onRevoke: vi.fn()
      })
    );
    expect(html).toContain("家中主机");
    expect(html).toContain("中继");
    expect(html).toContain("42 ms");
    expect(html).toContain("Windows");
    expect(html).toContain("v0.7.0");
    expect(html).toContain("未检测");
    expect(html).toContain("查找设备");
    expect(html).toContain("撤销信任");
    /* 严禁将 240.x.y.z 内部引用当作真实地址展示 */
    expect(html).not.toContain("240.0.1.9");
  });
});

describe("RelaySettingsPanel", () => {
  it("展示登记状态、倒计时与取消按钮，不回传或展示访问密钥", () => {
    const html = renderToStaticMarkup(
      createElement(RelaySettingsPanel, {
        status: sampleRelayStatus,
        activeInvite: {
          invite: `LU7-${"c".repeat(64)}-${"d".repeat(32)}`,
          expiresAtMs: 1_800_000_100_000
        },
        nowMs: 1_800_000_000_000,
        busy: false,
        disabled: false,
        errorText: "",
        noticeText: "",
        onConfigure: vi.fn(),
        onDisable: vi.fn(),
        onCreateInvite: vi.fn(),
        onCancelInvite: vi.fn(),
        onCopyInvite: vi.fn()
      })
    );
    expect(html).toContain("relay.example.com:8443");
    expect(html).toContain("已登记");
    expect(html).toContain("100 秒");
    expect(html).toContain("取消邀请");
    expect(html).toContain("停用中继");
    expect(html).toContain("type=\"password\"");
    expect(html).toContain("由本机 Agent 保存，提交后清空输入框");
    expect(html).toContain("relay.example.com:43242");
    expect(html).not.toContain("不会保存或回传");
  });
});

describe("RelayJoinPanel", () => {
  it("渲染一次性邀请输入与粘贴配对说明", () => {
    const html = renderToStaticMarkup(
      createElement(RelayJoinPanel, {
        busy: false,
        disabled: false,
        errorText: "",
        noticeText: "",
        onJoin: vi.fn()
      })
    );
    expect(html).toContain("LU7-");
    expect(html).toContain("通过邀请配对");
  });
});

describe("PortTelemetryStrip 0.7 连接路径", () => {
  it("中继路径时展示「中继」并将 RTT 说明限定为到中继这一段，usbP95Us=null 仍显示未测", () => {
    const relaySession: TransferSession = {
      key: "a".repeat(64),
      host: "240.0.1.9",
      busid: "7-2",
      port: 1,
      name: "USB-Enhanced-SERIAL CH343",
      vidPid: "1a86:55d3",
      elapsedMs: 65_000,
      upBytes: 1024,
      downBytes: 2048,
      upBps: 512,
      downBps: 1024,
      rttUs: 24_000,
      usbP95Us: null,
      interruptions: 0,
      encrypted: true,
      autoEligible: true,
      path: "relay"
    };
    const html = renderToStaticMarkup(
      createElement(PortTelemetryStrip, {
        session: relaySession,
        favorite: undefined,
        expanded: true,
        disabled: false,
        onToggleExpand: vi.fn(),
        onFavorite: vi.fn()
      })
    );
    expect(html).toContain("中继");
    expect(html).toContain("到中继 RTT");
    expect(html).toContain("本机到中继这一段");
    expect(html).toContain("未测");
  });
});

describe("240.x.y.z 内部引用边界与过期反馈回归", () => {
  it("RecoveryPanel 传入 formatHostLabel 后在正文与 aria-label 均不泄露 240.x.y.z", () => {
    const html = renderToStaticMarkup(
      createElement(RecoveryPanel, {
        items: [{ host: "240.0.1.9", busid: "7-2", port: 1, state: "ready" }],
        disabled: false,
        formatHostLabel: (host: string) => (host === "240.0.1.9" ? "家中工作站" : host),
        onRetry: vi.fn(),
        onDismiss: vi.fn()
      })
    );
    expect(html).toContain("家中工作站");
    expect(html).not.toContain("240.0.1.9");
  });

  it("PairAssistantPanel relay_pair_required 模式引导使用 LU7- 邀请，不渲染局域网申请配对与 6 位码", () => {
    const html = renderToStaticMarkup(
      createElement(PairAssistantPanel, {
        host: "240.0.1.9",
        hostLabel: "家中工作站",
        mode: "relay_pair_required",
        requested: false,
        busy: false,
        errorText: "",
        onRequestPair: vi.fn(),
        onSubmitCode: vi.fn(),
        onRecheck: vi.fn(),
        onClearHost: vi.fn()
      })
    );
    expect(html).toContain("家中工作站");
    expect(html).toContain("LU7-");
    expect(html).toContain("通过邀请配对");
    expect(html).not.toContain("申请配对");
    expect(html).not.toContain("6 位配对码");
    expect(html).not.toContain("240.0.1.9");
  });

  it("RelaySettingsPanel 在 inviteExpired 为真且无有效邀请时展示过期重发提示", () => {
    const html = renderToStaticMarkup(
      createElement(RelaySettingsPanel, {
        status: {
          endpoint: "relay.example.com:8443",
          registered: true,
          inviteExpiresAtMs: null,
          computers: sampleComputers
        },
        activeInvite: null,
        inviteExpired: true,
        nowMs: 1_800_000_200_000,
        busy: false,
        disabled: false,
        errorText: "",
        noticeText: "",
        onConfigure: vi.fn(),
        onDisable: vi.fn(),
        onCreateInvite: vi.fn(),
        onCancelInvite: vi.fn(),
        onCopyInvite: vi.fn()
      })
    );
    expect(html).toContain("已过期");
    expect(html).toContain("重新生成");
    expect(html).not.toContain("LU7-");
  });
});
