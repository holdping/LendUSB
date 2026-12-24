/**
 * PortBridge 0.3.0 版本提示、恢复面板与发现面板版本集成测试。
 * 采用 Vitest 与 renderToStaticMarkup 验证渲染输出、无障碍属性及边界语义。
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { LanHost } from "../services/desktopV2";
import { APP_VERSION, type RecoveryItem } from "../services/desktopV3";
import {
  AppVersion,
  PeerVersion,
  RecoveryPanel,
  comparePeerVersion,
  getRecoveryStateMeta
} from "./ReleaseInfo";
import { HostDiscoveryPanel } from "./HostDiscoveryPanel";

describe("AppVersion", () => {
  it("展示版本号并支持 compact 样式且不重复拼接 v 前缀", () => {
    const normal = renderToStaticMarkup(<AppVersion version="0.3.0" />);
    const prefixed = renderToStaticMarkup(<AppVersion version="v0.3.0" compact />);
    expect(normal).toContain("v0.3.0");
    expect(normal).toContain("pbr-app-version");
    expect(prefixed).toContain("v0.3.0");
    expect(prefixed).not.toContain("vv0.3.0");
    expect(prefixed).toContain("pbr-app-version-compact");
  });

  it("空版本号不渲染占位文本", () => {
    expect(renderToStaticMarkup(<AppVersion version="   " />)).toBe("");
  });
});

describe("PeerVersion", () => {
  it("两端版本一致时判定 same 并展示版本", () => {
    expect(comparePeerVersion("0.3.0", "v0.3.0")).toEqual({
      kind: "same",
      localNorm: "0.3.0",
      remoteNorm: "0.3.0"
    });
    const html = renderToStaticMarkup(<PeerVersion local="0.3.0" remote="0.3.0" />);
    expect(html).toContain("0.3.0");
    expect(html).not.toContain("版本不同");
    expect(html).not.toContain("未提供版本");
    expect(html).not.toContain("仍可查找和接入");
  });

  it("已知版本不同时明确显示版本不同、两端版本与仍可查找和接入提示，不阻断操作", () => {
    expect(comparePeerVersion("0.3.0", "0.2.0").kind).toBe("diff");
    const html = renderToStaticMarkup(<PeerVersion local="0.3.0" remote="0.2.0" compact />);
    expect(html).toContain("<span>版本不同</span>");
    expect(html).toContain("0.3.0");
    expect(html).toContain("0.2.0");
    expect(html).toContain("仍可查找和接入");
    expect(html).toContain("pbr-peer-diff");
  });

  it("对端未上报版本时显示未提供版本且不误判为版本不同", () => {
    for (const remote of [undefined, null, "", "   "]) {
      expect(comparePeerVersion("0.3.0", remote).kind).toBe("unknown");
      const html = renderToStaticMarkup(<PeerVersion local="0.3.0" remote={remote} />);
      expect(html).toContain("未提供版本");
      expect(html).not.toContain("版本不同");
      expect(html).not.toContain("仍可查找和接入");
      expect(html).toContain("pbr-peer-unknown");
    }
  });
});

describe("RecoveryPanel", () => {
  const allItems: RecoveryItem[] = [
    { host: "192.168.88.21", busid: "1-2", port: 0, state: "checking" },
    { host: "192.168.88.42", busid: "1-3", port: 1, state: "offline" },
    { host: "192.168.88.43", busid: "1-4", port: 2, state: "missing" },
    { host: "192.168.88.44", busid: "2-1", port: 3, state: "changed" },
    { host: "192.168.88.45", busid: "2-2", port: 4, state: "ready" }
  ];

  it("空数组时不渲染任何内容", () => {
    const html = renderToStaticMarkup(
      <RecoveryPanel items={[]} disabled={false} onRetry={vi.fn()} onDismiss={vi.fn()} />
    );
    expect(html).toBe("");
  });

  it("完整映射五种恢复状态并提供重新查找与忽略按钮", () => {
    expect(getRecoveryStateMeta("checking").label).toBe("复查中");
    expect(getRecoveryStateMeta("offline").label).toBe("无法访问");
    expect(getRecoveryStateMeta("missing").label).toBe("未共享");
    expect(getRecoveryStateMeta("changed").label).toBe("身份或接口变化");
    expect(getRecoveryStateMeta("ready").label).toBe("可重新核对");

    const html = renderToStaticMarkup(
      <RecoveryPanel items={allItems} disabled={false} onRetry={vi.fn()} onDismiss={vi.fn()} />
    );
    expect(html).toContain("role=\"status\"");
    expect(html).toContain("192.168.88.21");
    expect(html).toContain("1-2");
    expect(html).toContain("端口 0");
    expect(html).toContain("复查中");
    expect(html).toContain("无法访问");
    expect(html).toContain("未共享");
    expect(html).toContain("身份或接口变化");
    expect(html).toContain("可重新核对");
    expect(html).toContain("重新查找");
    expect(html).toContain("忽略");
    expect(html).not.toContain("自动接入");
  });

  it("disabled 时禁用全部重新查找与忽略按钮", () => {
    const html = renderToStaticMarkup(
      <RecoveryPanel
        items={allItems.slice(0, 1)}
        disabled={true}
        onRetry={vi.fn()}
        onDismiss={vi.fn()}
      />
    );
    const disabledMatches = html.match(/disabled=""/g) ?? [];
    expect(disabledMatches.length).toBe(2);
  });

  it("通过 getDeviceLabel 仅展示历史名称并区分 changed 状态，突出重新查找主按钮", () => {
    const targetItems: RecoveryItem[] = [
      { host: "192.168.88.21", busid: "1-2", port: 0, state: "offline" },
      { host: "192.168.88.21", busid: "1-3", port: 1, state: "changed" },
      { host: "192.168.88.45", busid: "2-2", port: 4, state: "missing" }
    ];
    const longLabel = "客厅一号手柄（支持 Windows 的超长游戏控制器名称用于窄屏换行核对）";
    const getDeviceLabel = (item: RecoveryItem) => {
      if (item.host === "192.168.88.21" && item.busid === "1-2") return longLabel;
      if (item.host === "192.168.88.21" && item.busid === "1-3") return "旧串口转换器";
      return undefined;
    };
    const html = renderToStaticMarkup(
      <RecoveryPanel
        items={targetItems}
        disabled={false}
        getDeviceLabel={getDeviceLabel}
        onRetry={vi.fn()}
        onDismiss={vi.fn()}
      />
    );
    expect(html).toContain("pbr-recovery-row");
    expect(html).toContain("pbr-recovery-history");
    expect(html).toContain("最近记录");
    expect(html).toContain(longLabel);
    expect(html).toContain("上次接入");
    expect(html).toContain("仅作参考");
    expect(html).toContain("旧串口转换器");
    expect(html).toContain("192.168.88.45");
    expect(html).toContain("2-2");
    expect(html).toContain("端口 4");
    expect(html).toContain("pbr-btn-primary");
    expect(html).toContain("aria-label=\"重新查找 192.168.88.21（接口 1-2，端口 0）\"");
    expect(html).toContain("aria-label=\"忽略 192.168.88.21（接口 1-3，端口 1）的恢复提示\"");
    expect(html).not.toContain("自动接入");
  });

  it("无匹配记录时不渲染历史名称行且不串用其他接口", () => {
    const html = renderToStaticMarkup(
      <RecoveryPanel
        items={[{ host: "192.168.88.21", busid: "9-9", port: 5, state: "offline" }]}
        disabled={false}
        getDeviceLabel={(item) =>
          item.host === "192.168.88.21" && item.busid === "1-2" ? "不应串用的手柄" : undefined
        }
        onRetry={vi.fn()}
        onDismiss={vi.fn()}
      />
    );
    expect(html).not.toContain("pbr-recovery-history");
    expect(html).not.toContain("不应串用的手柄");
    expect(html).toContain("192.168.88.21");
    expect(html).toContain("9-9");
    expect(html).toContain("端口 5");
  });
});

describe("HostDiscoveryPanel version integration", () => {
  it("候选行渲染 PeerVersion 并默认使用 APP_VERSION 比较", () => {
    const hosts: LanHost[] = [
      { host: "192.168.88.21", name: "WIN-OLD", appVersion: "0.2.0" },
      { host: "192.168.88.42", name: "WIN-UNKNOWN", appVersion: null },
      { host: "192.168.88.43", name: "WIN-MATCH", appVersion: APP_VERSION }
    ];
    const html = renderToStaticMarkup(
      <HostDiscoveryPanel
        hosts={hosts}
        state="ready"
        errorText=""
        disabled={false}
        onScan={vi.fn()}
        onPickHost={vi.fn()}
      />
    );
    expect(html).toContain("WIN-OLD");
    expect(html).toContain("版本不同");
    expect(html).toContain(APP_VERSION);
    expect(html).toContain("0.2.0");
    expect(html).toContain("WIN-UNKNOWN");
    expect(html).toContain("未提供版本");
    expect(html).toContain("WIN-MATCH");
    expect(html).toContain(`查找 WIN-OLD (192.168.88.21) 上的设备`);
  });

  it("支持显式传入 localVersion 覆盖默认版本比较", () => {
    const hosts: LanHost[] = [
      { host: "192.168.88.60", name: "PEER", appVersion: "0.4.0" }
    ];
    const html = renderToStaticMarkup(
      <HostDiscoveryPanel
        hosts={hosts}
        state="ready"
        errorText=""
        disabled={false}
        localVersion="0.3.5"
        onScan={vi.fn()}
        onPickHost={vi.fn()}
      />
    );
    expect(html).toContain("版本不同");
    expect(html).toContain("0.3.5");
    expect(html).toContain("0.4.0");
  });
});
