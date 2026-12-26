/**
 * LendUSB 0.4.0 Windows 安全共享 UI 组件无头渲染测试。
 * 采用 Vitest + React.createElement + renderToStaticMarkup 验证各视图语义、边界状态与文案。
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SecurityStatus } from "../services/desktopV4";
import type { UsbDevice } from "../services/desktopAgent";
import {
  PairAssistantPanel,
  SecurityAttentionBanner,
  SecurityView
} from "./SecurityView";
import { PeerVersion } from "./ReleaseInfo";
import { QuickStartView } from "./QuickStartView";

const SAMPLE_STATUS: SecurityStatus = {
  fingerprint: "AABBCCDD11223344EEFF001122334455",
  guarded: true,
  listening: true,
  paused: false,
  autostart: true,
  peers: [
    {
      peer: "peer-win-b-00112233",
      host: "192.168.88.42",
      policies: {
        "dev-pad-1": "ask",
        "dev-serial-2": "always"
      }
    }
  ],
  pairing: ["192.168.88.49"],
  pending: [
    {
      peer: "peer-win-b-00112233",
      host: "192.168.88.42",
      id: "dev-disk-9",
      busid: "2-1",
      name: "SanDisk USB 大容量存储"
    }
  ],
  active: [
    {
      peer: "peer-win-b-00112233",
      host: "192.168.88.42",
      id: "dev-pad-1",
      busid: "7-3",
      name: "XBOX 360 手柄"
    }
  ],
  events: [
    { time: 1735000240, action: "已允许仅本次接入", host: "192.168.88.42", busid: "2-1" },
    { time: 1735000120, action: "已断开加密连接", host: "192.168.88.42", busid: "7-3" },
    { time: 1735000000, action: "已完成设备配对", host: "192.168.88.42", busid: "" }
  ]
};

const SAMPLE_LOCAL_DEVICES: UsbDevice[] = [
  {
    id: "dev-pad-1",
    name: "XBOX 360 手柄",
    busid: "7-3",
    vidPid: "045e:028e",
    allowed: true,
    forced: false,
    state: "shared",
    client: null
  }
];

describe("SecurityAttentionBanner", () => {
  it("无待处理项时隐藏，有待处理项时显示醒目数量与入口", () => {
    expect(
      renderToStaticMarkup(
        createElement(SecurityAttentionBanner, {
          pairingCount: 0,
          pendingCount: 0,
          onOpen: vi.fn()
        })
      )
    ).toBe("");

    const html = renderToStaticMarkup(
      createElement(SecurityAttentionBanner, {
        pairingCount: 1,
        pendingCount: 2,
        onOpen: vi.fn()
      })
    );
    expect(html).toContain("1 个配对申请");
    expect(html).toContain("2 个设备接入审批");
    expect(html).toContain("前往处理");
    expect(html).toContain("role=\"alert\"");
    expect(html).not.toContain("60 秒");

    const disabledHtml = renderToStaticMarkup(
      createElement(SecurityAttentionBanner, {
        pairingCount: 1,
        pendingCount: 0,
        disabled: true,
        onOpen: vi.fn()
      })
    );
    expect(disabledHtml).toContain("disabled=\"\"");
  });
});

describe("SecurityView 三个子视图", () => {
  const baseProps = {
    status: SAMPLE_STATUS,
    localDevices: SAMPLE_LOCAL_DEVICES,
    section: "peers" as const,
    onSectionChange: vi.fn(),
    openCodes: { "192.168.88.49": { code: "482910", expiresAt: 220_000 } },
    nowMs: 100_000,
    busy: false,
    errorText: "",
    noticeText: "",
    copiedFingerprint: false,
    onRefresh: vi.fn(),
    onOpenPairing: vi.fn(),
    onCancelPairing: vi.fn(),
    onClearOpenCode: vi.fn(),
    onApprovePending: vi.fn(),
    onDenyPending: vi.fn(),
    onSetPolicy: vi.fn(),
    onRequestRevoke: vi.fn(),
    onRequestDisconnect: vi.fn(),
    onTogglePause: vi.fn(),
    onToggleAutostart: vi.fn(),
    onCopyFingerprint: vi.fn()
  };

  it("可信电脑视图展示待处理配对与临时 6 位码倒计时、待审批风险提醒、当前使用与策略", () => {
    const html = renderToStaticMarkup(createElement(SecurityView, baseProps));
    expect(html).toContain("可信电脑");
    expect(html).toContain("连接记录");
    expect(html).toContain("设置");
    expect(html).toContain("192.168.88.49");
    expect(html).toContain("482910");
    expect(html).toContain("120 秒");
    /* 临时码剩余秒数仅显示一次，避免标题旁与提示框内重复 */
    expect((html.match(/剩余 120 秒/g) ?? []).length).toBe(1);
    expect(html).toContain("临时显示");
    expect(html).toContain("自动继续本次接入");
    expect(html).toContain("手动重试");
    expect(html).toContain("SanDisk USB 大容量存储");
    expect(html).toContain("卸载卷");
    expect(html).toContain("仅本次");
    expect(html).toContain("始终允许");
    expect(html).toContain("拒绝");
    expect(html).toContain("正在使用");
    expect(html).toContain("XBOX 360 手柄");
    expect(html).toContain("断开");
    expect(html).toContain("撤销信任");
    expect(html).toContain("每次询问");
    /* 策略子行优先显示本机匹配的接口 busid，不直接裸露内部 dev-pad-1 */
    expect(html).toContain("接口 7-3");
    expect(html).not.toContain(">dev-pad-1<");
  });

  /** Agent 不保存默认 ask。首次配对和恢复默认后，同一设备都应能直接修改授权。 */
  it("空策略电脑可调整已共享和使用中的设备，另一台电脑的显式策略独立保留", () => {
    const pad = { ...SAMPLE_LOCAL_DEVICES[0], allowed: false };
    const other = { ...pad, id: "dev-pad-2", busid: "7-4", state: "attached" as const };
    const html = renderToStaticMarkup(createElement(SecurityView, {
      ...baseProps,
      localDevices: [
        pad, other,
        { ...pad, id: "private", name: "未共享设备", state: "available" },
        { ...pad, id: "forced", name: "强制绑定设备", forced: true }
      ],
      status: {
        ...SAMPLE_STATUS, pending: [], active: [], pairing: [],
        peers: [
          { peer: "first", host: "192.168.88.12", policies: {} },
          { peer: "second", host: "192.168.88.203", policies: { "dev-pad-1": "always" } }
        ]
      }
    }));
    const controls = html.match(/<select\b[^>]*>.*?<\/select>/gs) ?? [];
    expect(controls).toHaveLength(4);
    expect(controls[0]).toContain("192.168.88.12");
    expect(controls[0]).toContain('value="ask" selected=""');
    expect(controls[0]).toContain('value="always">始终允许');
    expect(controls[0]).not.toContain('value="once"');
    expect(controls[1]).toContain("7-4");
    expect(controls[2]).toContain("192.168.88.203");
    expect(controls[2]).toContain('value="always" selected=""');
    expect(controls[3]).toContain('value="ask" selected=""');
    expect(html).not.toMatch(/未共享设备|强制绑定设备/);
  });

  /** 设备离线后仍可收回旧规则，只有 Agent 能核验的在场设备才能新增永久许可。 */
  it("保留离线设备已有的拒绝规则并禁用始终允许", () => {
    const html = renderToStaticMarkup(createElement(SecurityView, {
      ...baseProps,
      localDevices: [],
      status: {
        ...SAMPLE_STATUS, pending: [], active: [], pairing: [],
        peers: [{ peer: "first", host: "192.168.88.12", policies: { "dev-pad-1": "deny" } }]
      }
    }));
    expect(html).toContain('value="deny" selected=""');
    expect(html).toContain('value="ask">每次询问');
    expect(html).toMatch(/<option value="always" disabled="">始终允许/);
  });

  it("新电脑申请配对时若已有其他主机有效码，提示先取消旧码", () => {
    const html = renderToStaticMarkup(
      createElement(SecurityView, {
        ...baseProps,
        status: {
          ...SAMPLE_STATUS,
          pairing: ["192.168.88.55"],
          codeHost: "192.168.88.49"
        }
      })
    );
    expect(html).toContain("先取消当前");
  });

  it("连接记录视图按后端新到旧顺序直接展示中文 action，不再次反转", () => {
    const html = renderToStaticMarkup(
      createElement(SecurityView, { ...baseProps, section: "events" })
    );
    const iLatest = html.indexOf("已允许仅本次接入");
    const iMid = html.indexOf("已断开加密连接");
    const iOldest = html.indexOf("已完成设备配对");
    expect(iLatest).toBeGreaterThan(-1);
    expect(iMid).toBeGreaterThan(iLatest);
    expect(iOldest).toBeGreaterThan(iMid);
    expect(html).toContain("192.168.88.42");
    expect(html).toContain("7-3");
  });

  it("设置视图展示 guarded=false 警告、暂停结束会话但不撤销系统绑定与退出结束隧道说明", () => {
    const html = renderToStaticMarkup(
      createElement(SecurityView, {
        ...baseProps,
        section: "settings",
        status: { ...SAMPLE_STATUS, guarded: false, paused: true }
      })
    );
    expect(html).toContain("不能新建本机共享");
    expect(html).toContain("仍可接入远端设备或撤销现有授权");
    expect(html).toContain("会结束当前加密会话");
    expect(html).toContain("不会撤销已有系统绑定");
    expect(html).toContain("退出会结束加密隧道");
    expect(html).toContain("恢复安全共享");
    expect(html).toContain("登录自启");
  });

  it("设置视图退出说明随服务状态变化，服务未运行时不承诺退出语义", () => {
    const runningHtml = renderToStaticMarkup(
      createElement(SecurityView, {
        ...baseProps,
        section: "settings",
        serviceExitPolicy: "service_running"
      })
    );
    expect(runningHtml).toContain("退出桌面不会中断共享");
    expect(runningHtml).not.toContain("退出会结束加密隧道");

    const indeterminateHtml = renderToStaticMarkup(
      createElement(SecurityView, {
        ...baseProps,
        section: "settings",
        serviceExitPolicy: "service_indeterminate"
      })
    );
    expect(indeterminateHtml).not.toContain("退出会结束加密隧道");
    expect(indeterminateHtml).not.toContain("退出桌面不会中断共享");
    expect(indeterminateHtml).toContain("以服务实际状态为准");
  });

  it("仅 USB 接入审批时不显示配对码文案，并分别显示真实倒计时与批准后 60 秒期", () => {
    const now = 1_000_000;
    const onlyApprovalHtml = renderToStaticMarkup(
      createElement(SecurityView, {
        ...baseProps,
        openCodes: {},
        nowMs: now,
        status: {
          ...SAMPLE_STATUS,
          pairing: [],
          codeHost: null,
          codeExpiresAtMs: null,
          pending: [
            {
              peer: "peer-win-b-00112233",
              host: "192.168.88.42",
              id: "dev-disk-9",
              busid: "2-1",
              name: "SanDisk USB 大容量存储",
              expiresAtMs: now + 95_000
            }
          ],
          peers: [
            {
              peer: "peer-win-b-00112233",
              host: "192.168.88.42",
              policies: { "dev-pad-1": "once" },
              onceExpiresAtMs: { "dev-pad-1": now + 42_000 }
            }
          ]
        }
      })
    );
    expect(onlyApprovalHtml).not.toContain("临时配对码");
    expect(onlyApprovalHtml).not.toContain("120 秒");
    expect(onlyApprovalHtml).toContain("剩余 95 秒");
    expect(onlyApprovalHtml).toContain("剩余 42 秒");
    /* 单次许可已经在倒计时，下拉框不应在实际剩余秒数旁再显示固定的 60 秒。 */
    expect(onlyApprovalHtml).not.toContain("仅本次（60 秒）");
    const urgentSectionHtml = onlyApprovalHtml.split("正在使用")[0] ?? "";
    expect((urgentSectionHtml.match(/60 秒/g) ?? []).length).toBe(1);

    /* 旧 Agent 无 expiresAtMs 时不得伪造任何剩余秒数 */
    const legacyHtml = renderToStaticMarkup(
      createElement(SecurityView, {
        ...baseProps,
        openCodes: {},
        nowMs: now,
        status: {
          ...SAMPLE_STATUS,
          pairing: ["192.168.88.49"],
          pending: [
            {
              peer: "peer-win-b-00112233",
              host: "192.168.88.42",
              id: "dev-disk-9",
              busid: "2-1",
              name: "无计时手柄"
            }
          ]
        }
      })
    );
    expect(legacyHtml).not.toContain("剩余 120 秒");
    expect(legacyHtml).not.toContain("申请剩余");

    /* 刷新页面后后端保留 codeHost/codeExpiresAtMs 但内存无码值：显示剩余时间与重新生成引导 */
    const refreshedCodeHtml = renderToStaticMarkup(
      createElement(SecurityView, {
        ...baseProps,
        openCodes: {},
        nowMs: now,
        status: {
          ...SAMPLE_STATUS,
          pairing: [],
          pending: [],
          codeHost: "192.168.88.49",
          codeExpiresAtMs: now + 73_000
        }
      })
    );
    expect(refreshedCodeHtml).toContain("剩余 73 秒");
    expect(refreshedCodeHtml).toContain("重新生成");
    expect(refreshedCodeHtml).not.toContain("482910");

    /* 过期码与过期审批均禁用操作按钮，不允许对已移除申请重新生成 */
    const expiredHtml = renderToStaticMarkup(
      createElement(SecurityView, {
        ...baseProps,
        openCodes: {},
        nowMs: now,
        status: {
          ...SAMPLE_STATUS,
          pairing: ["192.168.88.49"],
          pairingExpiresAtMs: { "192.168.88.49": now - 1_000 },
          pending: [
            {
              peer: "peer-win-b-00112233",
              host: "192.168.88.42",
              id: "dev-disk-9",
              busid: "2-1",
              name: "过期手柄",
              expiresAtMs: now - 500
            }
          ]
        }
      })
    );
    expect(expiredHtml).toContain("已过期");
    expect(expiredHtml).toContain("disabled=\"\"");

    const expiredCodeHtml = renderToStaticMarkup(
      createElement(SecurityView, {
        ...baseProps,
        openCodes: {},
        nowMs: now,
        status: {
          ...SAMPLE_STATUS,
          pairing: [],
          pending: [],
          codeHost: "192.168.88.49",
          codeExpiresAtMs: now - 1_000
        }
      })
    );
    expect(expiredCodeHtml).toContain("临时码已过期");
    expect(expiredCodeHtml).toContain("disabled=\"\"");
    expect(expiredCodeHtml).not.toContain("重新生成</button>");
  });
});

describe("PairAssistantPanel 与 PeerVersion 0.4 安全文案", () => {
  it("PairAssistantPanel 分别支持申请配对成功反馈、等待审批更换电脑、拒绝与暂停独立文案", () => {
    const pairHtml = renderToStaticMarkup(
      createElement(PairAssistantPanel, {
        host: "192.168.88.21",
        mode: "pair_required",
        requested: true,
        busy: false,
        errorText: "",
        noticeText: "已向 192.168.88.21 发送配对申请。",
        onRequestPair: vi.fn(),
        onSubmitCode: vi.fn(),
        onRecheck: vi.fn(),
        onClearHost: vi.fn()
      })
    );
    expect(pairHtml).toContain("申请配对");
    expect(pairHtml).toContain("已向 192.168.88.21 发送配对申请。");
    expect(pairHtml).toContain("6 位配对码");
    expect(pairHtml).toContain("验证并配对");
    expect(pairHtml).toContain("不会自动退回明文");

    const approvalHtml = renderToStaticMarkup(
      createElement(PairAssistantPanel, {
        host: "192.168.88.21",
        mode: "approval_required",
        requested: false,
        busy: false,
        errorText: "",
        onRequestPair: vi.fn(),
        onSubmitCode: vi.fn(),
        onRecheck: vi.fn(),
        onClearHost: vi.fn()
      })
    );
    expect(approvalHtml).toContain("等待对方同意");
    expect(approvalHtml).toContain("无需重新扫描");
    expect(approvalHtml).toContain("0.4.1");
    expect(approvalHtml).toContain("更换电脑");
    expect(approvalHtml).not.toContain("查看安全管理");

    const waitingHtml = renderToStaticMarkup(
      createElement(PairAssistantPanel, {
        host: "192.168.88.21",
        mode: "waiting_approval",
        requested: false,
        busy: false,
        errorText: "",
        deviceLabel: "XBOX 360 手柄",
        waitStatus: "waiting",
        remainingSec: 112,
        onCancelWait: vi.fn(),
        onRequestPair: vi.fn(),
        onSubmitCode: vi.fn(),
        onRecheck: vi.fn()
      })
    );
    expect(waitingHtml).toContain("XBOX 360 手柄");
    expect(waitingHtml).toContain("自动接入");
    expect(waitingHtml).toContain("112 秒");
    expect(waitingHtml).toContain("取消");
    expect(waitingHtml).not.toContain("查看安全管理");

    const deniedHtml = renderToStaticMarkup(
      createElement(PairAssistantPanel, {
        host: "192.168.88.21",
        mode: "access_denied",
        requested: false,
        busy: false,
        errorText: "共享电脑已拒绝此设备的访问。",
        onRequestPair: vi.fn(),
        onSubmitCode: vi.fn(),
        onRecheck: vi.fn(),
        onClearHost: vi.fn()
      })
    );
    expect(deniedHtml).toContain("对方已拒绝访问");
    expect(deniedHtml).not.toContain("等待对方同意");

    const deniedWithList = renderToStaticMarkup(
      createElement(PairAssistantPanel, {
        host: "192.168.88.21",
        mode: "access_denied",
        requested: false,
        busy: false,
        hasDeviceList: true,
        errorText: "共享电脑已拒绝此设备的访问。",
        onRequestPair: vi.fn(),
        onSubmitCode: vi.fn(),
        onRecheck: vi.fn(),
        onClearHost: vi.fn()
      })
    );
    expect(deniedWithList).toContain("对方已拒绝访问");
    expect(deniedWithList).not.toContain("重新查找");

    const expiredWithList = renderToStaticMarkup(
      createElement(PairAssistantPanel, {
        host: "192.168.88.21",
        mode: "approval_expired",
        requested: false,
        busy: false,
        hasDeviceList: true,
        errorText: "",
        onRequestPair: vi.fn(),
        onSubmitCode: vi.fn(),
        onRecheck: vi.fn(),
        onClearHost: vi.fn()
      })
    );
    expect(expiredWithList).toContain("授权等待已超时");
    expect(expiredWithList).not.toContain("重新查找");

    const pausedHtml = renderToStaticMarkup(
      createElement(PairAssistantPanel, {
        host: "192.168.88.21",
        mode: "sharing_paused",
        requested: false,
        busy: false,
        errorText: "",
        onRequestPair: vi.fn(),
        onSubmitCode: vi.fn(),
        onRecheck: vi.fn(),
        onClearHost: vi.fn()
      })
    );
    expect(pausedHtml).toContain("对方已暂停安全共享");
    expect(pausedHtml).not.toContain("等待对方同意");

    const legacyHtml = renderToStaticMarkup(
      createElement(PairAssistantPanel, {
        host: "192.168.88.21",
        mode: "legacy_peer",
        requested: false,
        busy: false,
        errorText: "",
        onRequestPair: vi.fn(),
        onSubmitCode: vi.fn(),
        onRecheck: vi.fn(),
        onClearHost: vi.fn()
      })
    );
    expect(legacyHtml).toContain("升级");
    expect(legacyHtml).toContain("不会自动退回明文");
  });

  it("PeerVersion 在 0.4 安全模式下对 0.3 及以前仅提示升级，不再误说仍可查找和接入", () => {
    const legacy = renderToStaticMarkup(
      createElement(PeerVersion, {
        local: "0.4.0",
        remote: "0.3.1",
        requireSecurity: true,
        compact: true
      })
    );
    expect(legacy).toContain("升级");
    expect(legacy).toContain("0.4.0");
    expect(legacy).toContain("0.3.1");
    expect(legacy).not.toContain("仍可查找和接入");

    const unknown = renderToStaticMarkup(
      createElement(PeerVersion, {
        local: "0.4.0",
        remote: null,
        requireSecurity: true
      })
    );
    expect(unknown).toContain("未提供版本");
    expect(unknown).toContain("升级");
    expect(unknown).not.toContain("仍可查找和接入");

    const compatibleDiff = renderToStaticMarkup(
      createElement(PeerVersion, {
        local: "0.4.0",
        remote: "0.4.1",
        requireSecurity: true
      })
    );
    expect(compatibleDiff).toContain("版本不同");
    expect(compatibleDiff).toContain("0.4.0");
    expect(compatibleDiff).toContain("0.4.1");
    expect(compatibleDiff).not.toContain("需对方升级");
  });

  it("QuickStartView 在 guarded=false 时仅禁用新建共享并说明加密共享文案", () => {
    const html = renderToStaticMarkup(
      createElement(QuickStartView, {
        role: "share",
        devices: [
          {
            id: "d1",
            name: "测试手柄",
            busid: "1-2",
            vidPid: "045e:028e",
            allowed: true,
            forced: false,
            state: "available",
            client: null
          }
        ],
        selectedId: "d1",
        disabled: false,
        disableStartShare: true,
        disableStartShareReason: "当前共享端口隔离未就绪，不能新建本机共享。",
        requireSecurity: true,
        status: {
          platform: "WINDOWS",
          appVersion: "0.4.0",
          addresses: ["192.168.88.12"],
          hostTool: true,
          clientTool: true,
          connected: true,
          endpoint: "stdio://usbbridge-agent",
          protocolVersion: 1,
          note: ""
        },
        address: "",
        source: "",
        noClient: "",
        onSelect: vi.fn(),
        onRequest: vi.fn(),
        onAddress: vi.fn(),
        onSearch: vi.fn()
      })
    );
    expect(html).toContain("不能新建本机共享");
    expect(html).toContain("disabled=\"\"");
    expect(html).toContain("强制加密");
    expect(html).not.toContain("原生 USB/IP 未加密");
  });

  it("QuickStartView 在等待授权与正在接入态将选中设备状态与右侧按钮文案更新为等待同意/正在接入", () => {
    const waitingHtml = renderToStaticMarkup(
      createElement(QuickStartView, {
        role: "connect",
        devices: [
          {
            id: "d-wait",
            name: "测试手柄",
            busid: "1-2",
            vidPid: "045e:028e",
            allowed: true,
            forced: false,
            state: "remote",
            client: null
          }
        ],
        selectedId: "d-wait",
        disabled: true,
        approvalWaitDeviceId: "d-wait",
        approvalWaitStatus: "waiting",
        status: {
          platform: "WINDOWS",
          appVersion: "0.4.1",
          addresses: ["192.168.88.12"],
          hostTool: true,
          clientTool: true,
          connected: true,
          endpoint: "stdio://usbbridge-agent",
          protocolVersion: 1,
          note: ""
        },
        address: "192.168.88.51",
        source: "192.168.88.51",
        noClient: "",
        onSelect: vi.fn(),
        onRequest: vi.fn(),
        onAddress: vi.fn(),
        onSearch: vi.fn()
      })
    );
    expect(waitingHtml).toContain("等待同意");
    expect(waitingHtml).not.toContain("可接入");
    expect(waitingHtml).not.toContain("接入到本机");

    const resumingHtml = renderToStaticMarkup(
      createElement(QuickStartView, {
        role: "connect",
        devices: [
          {
            id: "d-wait",
            name: "测试手柄",
            busid: "1-2",
            vidPid: "045e:028e",
            allowed: true,
            forced: false,
            state: "remote",
            client: null
          }
        ],
        selectedId: "d-wait",
        disabled: true,
        approvalWaitDeviceId: "d-wait",
        approvalWaitStatus: "resuming",
        status: {
          platform: "WINDOWS",
          appVersion: "0.4.1",
          addresses: ["192.168.88.12"],
          hostTool: true,
          clientTool: true,
          connected: true,
          endpoint: "stdio://usbbridge-agent",
          protocolVersion: 1,
          note: ""
        },
        address: "192.168.88.51",
        source: "192.168.88.51",
        noClient: "",
        onSelect: vi.fn(),
        onRequest: vi.fn(),
        onAddress: vi.fn(),
        onSearch: vi.fn()
      })
    );
    expect(resumingHtml).toContain("正在接入");
    expect(resumingHtml).not.toContain("可接入");
  });
});
