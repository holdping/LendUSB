/**
 * PortBridge 根应用组件
 * 统一通过 PortBridgeIpcClient 调度全部写操作，提供异步 pending 锁、错误码反馈、
 * 焦点受限弹窗/Sheet 与高危策略二次确认门禁。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AccessMode,
  ActiveView,
  AuditLogEntry,
  BindScope,
  DevicePrimaryActionKind,
  DeviceRecord,
  InterfaceAuditSubmission,
  LocalRole,
  Platform,
  PolicyMatrix
} from "./types/controlPlane";
import { CONTROL_PLANE_CONSTANTS } from "./types/controlPlane";
import {
  INITIAL_AUDITS,
  INITIAL_DEVICES,
  INITIAL_NODES,
  INITIAL_POLICIES,
  INITIAL_URB_LOGS
} from "./data/mockFixtures";
import { createMockAgentClient } from "./services/ipcClient";
import { getTauriRuntimeInfo } from "./services/tauriClient";
import {
  CATEGORY_LABELS,
  HIGH_RISK_POLICY_KEYS,
  PLATFORM_CAPABILITIES,
  formatAuditTarget,
  formatErrorFeedback,
  formatTtlLabel,
  resolveDeviceAllowMask,
  resolveEffectiveMode
} from "./utils/policy";
import { BrandIcon, CloseIcon, NavIcon } from "./components/Icons";
import { DevicesView } from "./components/DevicesView";
import { QuickStartView } from "./components/QuickStartView";
import { InterfaceAuditDrawer } from "./components/InterfaceAuditDrawer";
import {
  DiagnosticsView,
  NodesView,
  SecurityView,
  SettingsView
} from "./components/SecondaryViews";
import type { QuickStartRole } from "./utils/quickStart";

interface ModalState {
  title: string;
  body: string;
  confirmLabel: string;
  confirmTone: "primary" | "danger";
  requireOverrideText: boolean;
  isPairNode?: boolean;
  onConfirm: (extra?: { nodeName: string; nodeAddr: string }) => Promise<void> | void;
}

/** 格式化当前本地时间 HH:mm:ss */
function nowTimeLabel(): string {
  const now = new Date();
  return [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

/** 渲染完整 PortBridge 桌面控制台 */
export function App() {
  const ipc = useMemo(() => createMockAgentClient(), []);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const focusTimerRef = useRef<number | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const prevModalFocusRef = useRef<HTMLElement | null>(null);

  const [activeView, setActiveView] = useState<ActiveView>("quickstart");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [platform, setPlatform] = useState<Platform>("MACOS");
  const [devices, setDevices] = useState<DeviceRecord[]>(INITIAL_DEVICES);
  const [nodes, setNodes] = useState(INITIAL_NODES);
  const [policies, setPolicies] = useState<PolicyMatrix>(INITIAL_POLICIES);
  const [audits, setAudits] = useState<AuditLogEntry[]>(INITIAL_AUDITS);
  const [urbLogs, setUrbLogs] = useState(INITIAL_URB_LOGS);

  const [selectedDeviceId, setSelectedDeviceId] = useState("dev-composite");
  const [selectedNodeId, setSelectedNodeId] = useState("node-linux");
  const [diagDeviceId, setDiagDeviceId] = useState("dev-stlink");
  const [recoveryHold, setRecoveryHold] = useState(false);
  const [tlsStrict, setTlsStrict] = useState(true);
  const [rateLimitEnabled, setRateLimitEnabled] = useState(true);
  const [autoRebind, setAutoRebind] = useState(true);
  const [localRole, setLocalRole] = useState<LocalRole>("both");
  const [bindScope, setBindScope] = useState<BindScope>("lan");
  const [quickStartRole, setQuickStartRole] = useState<QuickStartRole>("share");

  const [isBusy, setIsBusy] = useState(false);
  const [auditDrawerDevice, setAuditDrawerDevice] = useState<DeviceRecord | null>(null);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [modalChecked, setModalChecked] = useState(false);
  const [modalText, setModalText] = useState("");
  const [pairName, setPairName] = useState("lab-pi5-02");
  const [pairAddr, setPairAddr] = useState("192.168.10.88:3240");
  const [toast, setToast] = useState<string | null>(null);

  const isOverlayOpen = Boolean(auditDrawerDevice || modal);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  /* 在 Tauri v2 桌面壳内运行时，按原生平台自动初始化视角与 macOS 透明侧栏留白 */
  useEffect(() => {
    let active = true;
    void getTauriRuntimeInfo()
      .then((info) => {
        if (!active || !info) return;
        setPlatform(info.platform);
        if (info.platform === "MACOS") {
          document.documentElement.classList.add("is-tauri-macos");
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
      }
    };
  }, []);

  /** 管理确认弹窗焦点进入、Tab 焦点陷阱与关闭回焦 */
  useEffect(() => {
    if (!modal) return undefined;
    prevModalFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    focusTimerRef.current = window.setTimeout(() => {
      const target = modalRef.current?.querySelector<HTMLElement>("input, button:not([disabled])");
      target?.focus();
    }, 0);

    const onModalKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setModal(null);
        return;
      }
      if (event.key !== "Tab" || !modalRef.current) return;
      const focusables = modalRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled])'
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onModalKey, true);
    return () => {
      window.removeEventListener("keydown", onModalKey, true);
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
      }
      prevModalFocusRef.current?.focus();
    };
  }, [modal]);

  /** 全局快捷键：弹窗/抽屉打开或处于输入框/修饰键组合时忽略 */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isOverlayOpen) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setActiveView("devices");
        focusTimerRef.current = window.setTimeout(() => searchRef.current?.focus(), 0);
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const tag = document.activeElement?.tagName || "";
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      const map: Record<string, ActiveView> = {
        "0": "quickstart",
        "1": "devices",
        "2": "nodes",
        "3": "diagnostics",
        "4": "security",
        "5": "settings"
      };
      if (map[event.key]) {
        setActiveView(map[event.key]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOverlayOpen]);

  /** 可安全重置旧定时器的轻量提示函数 */
  const notify = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  /** 追加一条结构化审计日志 */
  const appendAudit = useCallback(
    (code: string, target: string, result: string, detail: string) => {
      setAudits((prev) => [
        {
          time: nowTimeLabel(),
          code,
          target,
          actor: PLATFORM_CAPABILITIES[platform].hostName,
          result,
          detail
        },
        ...prev
      ]);
    },
    [platform]
  );

  /** 稳定引用供审计抽屉 useEffect 依赖 */
  const closeAuditDrawer = useCallback(() => {
    setAuditDrawerDevice(null);
  }, []);

  /** 统一异步 IPC 守卫：加锁防止双击重入并映射错误码与 detail_id */
  const runIpcAction = useCallback(
    async (task: () => Promise<void>) => {
      if (isBusy) return;
      setIsBusy(true);
      try {
        await task();
      } catch (error) {
        notify(formatErrorFeedback(error));
      } finally {
        setIsBusy(false);
      }
    },
    [isBusy, notify]
  );

  /** 切换单设备偏好接入模式并写审计 */
  const handleModeChange = (deviceId: string, mode: AccessMode) => {
    const dev = devices.find((d) => d.id === deviceId);
    if (!dev) return;
    setDevices((prev) =>
      prev.map((d) => (d.id === deviceId ? { ...d, preferredMode: mode } : d))
    );
    appendAudit(
      "MODE_SWITCH",
      formatAuditTarget(dev),
      "已更新",
      `接入模式切换为 ${mode === "TRANSPARENT" ? "透明模式" : "SDK 模式"}`
    );
    notify(`已切换接入模式为 ${mode === "TRANSPARENT" ? "透明模式" : "SDK 模式"}`);
  };

  /** 提交接口级安全审计结论（通过 IPC 复核指纹与 allow_mask） */
  const handleSaveAudit = async (submission: InterfaceAuditSubmission) => {
    const dev = devices.find((d) => d.id === submission.deviceId);
    if (!dev) return;
    await runIpcAction(async () => {
      await ipc.submitInterfaceAudit(dev, submission);
      const allowedCount = submission.interfaces.filter((i) => i.decision === "allow").length;
      setDevices((prev) =>
        prev.map((d) => {
          if (d.id !== submission.deviceId) return d;
          return {
            ...d,
            interfaces: submission.interfaces,
            auditedDescriptorHash: submission.descriptorHash,
            allowMaskHex: submission.allowMaskHex,
            overrideApproved: allowedCount > 0,
            localExported: allowedCount > 0 ? d.localExported : false,
            protocolState: allowedCount > 0 ? "SHAREABLE" : "BLOCKED",
            ttlLabel: allowedCount > 0 ? `已审计 (${submission.allowMaskHex})` : "全部接口已隔离"
          };
        })
      );
      appendAudit(
        "INTERFACE_AUDIT",
        formatAuditTarget(dev),
        submission.highRiskAcknowledged ? "人工覆写" : allowedCount > 0 ? "通过" : "已阻止",
        `整机审计放行 ${allowedCount}/${submission.interfaces.length} 个接口，allow_mask=${submission.allowMaskHex}`
      );
      setAuditDrawerDevice(null);
      notify(`接口审计已保存（allow_mask=${submission.allowMaskHex}）`);
    });
  };

  /** 打开二次确认弹窗的统一辅助方法 */
  const openGuardModal = (config: ModalState) => {
    setModalChecked(false);
    setModalText("");
    setModal(config);
  };

  /** 处理设备检查器主按钮动作（全部经由 PortBridgeIpcClient 执行） */
  const handlePrimaryAction = (device: DeviceRecord, action: DevicePrimaryActionKind) => {
    if (action === "audit_drawer") {
      setAuditDrawerDevice(device);
      return;
    }
    if (action === "override") {
      openGuardModal({
        title: "确认覆写默认安全策略",
        body: `${device.note} 解锁后仅作为受限短租约（TTL 60s），断连不会自动重放 OUT。`,
        confirmLabel: "确认解锁并记录审计",
        confirmTone: "danger",
        requireOverrideText: true,
        onConfirm: async () => {
          await runIpcAction(async () => {
            await ipc.overridePolicy(device, modalText, modalChecked);
            setDevices((prev) =>
              prev.map((d) =>
                d.id === device.id
                  ? {
                      ...d,
                      overrideApproved: true,
                      protocolState: "SHAREABLE",
                      ttlSeconds: CONTROL_PLANE_CONSTANTS.DEFAULT_LEASE_TTL_SEC,
                      ttlLabel: formatTtlLabel(CONTROL_PLANE_CONSTANTS.DEFAULT_LEASE_TTL_SEC)
                    }
                  : d
              )
            );
            appendAudit("POLICY_OVERRIDE", formatAuditTarget(device), "人工覆写", "输入 OVERRIDE 解锁默认限制");
            notify(`已解锁 ${device.name}`);
          });
        }
      });
      return;
    }
    if (action === "export") {
      void runIpcAction(async () => {
        await ipc.exportDevice(device, policies);
        setDevices((prev) =>
          prev.map((d) =>
            d.id === device.id
              ? {
                  ...d,
                  localExported: true,
                  driverState: "usbip_host (已导出)",
                  protocolState: "SHAREABLE"
                }
              : d
          )
        );
        appendAudit("DEVICE_EXPORT", formatAuditTarget(device), "完成", "已解绑本地驱动并进入可申请租约状态");
        notify(`已导出 ${device.name}`);
      });
      return;
    }
    if (action === "unexport") {
      void runIpcAction(async () => {
        await ipc.unexportDevice(device);
        setDevices((prev) =>
          prev.map((d) =>
            d.id === device.id
              ? {
                  ...d,
                  localExported: false,
                  driverState: `${d.localDriverName} (已恢复)`,
                  protocolState: "SHAREABLE"
                }
              : d
          )
        );
        appendAudit("REBIND_DRIVER", formatAuditTarget(device), "完成", `已停止导出并恢复本地驱动 ${device.localDriverName}`);
        notify(`已停止导出并恢复 ${device.localDriverName}`);
      });
      return;
    }
    if (action === "mount") {
      void runIpcAction(async () => {
        const effectiveMode = resolveEffectiveMode(platform, device.preferredMode);
        const allowMask = resolveDeviceAllowMask(device);
        const grant = await ipc.claimDevice(
          device,
          platform,
          effectiveMode,
          CONTROL_PLANE_CONSTANTS.DEFAULT_LEASE_TTL_SEC,
          allowMask
        );
        setDevices((prev) =>
          prev.map((d) =>
            d.id === device.id
              ? {
                  ...d,
                  protocolState: "ACTIVE",
                  owner: PLATFORM_CAPABILITIES[platform].hostName,
                  lease: grant,
                  ttlSeconds: grant.ttlSeconds,
                  ttlLabel: `TTL ${grant.ttlSeconds}s（5s 心跳）`
                }
              : d
          )
        );
        appendAudit(
          "CLAIM_GRANT",
          formatAuditTarget(device),
          "允许",
          `mode=${effectiveMode}, fencing=${grant.fencingToken.slice(0, 12)}...`
        );
        notify(`已以 ${effectiveMode === "SDK" ? "SDK" : "透明"} 模式挂载 ${device.name}`);
      });
      return;
    }
    if (action === "release") {
      void runIpcAction(async () => {
        await ipc.releaseDevice(device, device.lease?.leaseId, device.lease?.fencingToken);
        setDevices((prev) =>
          prev.map((d) =>
            d.id === device.id
              ? {
                  ...d,
                  protocolState: "SHAREABLE",
                  owner: null,
                  lease: undefined,
                  ttlLabel: formatTtlLabel(CONTROL_PLANE_CONSTANTS.DEFAULT_LEASE_TTL_SEC)
                }
              : d
          )
        );
        if (diagDeviceId === device.id) {
          setRecoveryHold(false);
        }
        appendAudit("RELEASE", formatAuditTarget(device), "完成", "已取消未完成请求并释放独占租约");
        notify(`已安全释放 ${device.name}`);
      });
      return;
    }
    if (action === "revoke") {
      openGuardModal({
        title: "Host 强制回收独占租约",
        body: `当前持有者：${device.owner || "未知节点"}。强制回收仅限 Host 本机执行，会发送 UNLINK 并中断远端 URB。`,
        confirmLabel: "强制回收租约",
        confirmTone: "danger",
        requireOverrideText: false,
        onConfirm: async () => {
          await runIpcAction(async () => {
            await ipc.revokeLease(device, device.origin === "local");
            setDevices((prev) =>
              prev.map((d) =>
                d.id === device.id
                  ? { ...d, protocolState: "SHAREABLE", owner: null, lease: undefined }
                  : d
              )
            );
            appendAudit("FORCE_REVOKE", formatAuditTarget(device), "已回收", "Host 管理员强制回收独占租约");
            notify(`已回收 ${device.name} 的租约`);
          });
        }
      });
    }
  };

  /** 切换类别准入策略（高危开启须 OVERRIDE；关闭自动撤销对应覆写） */
  const handleRequestTogglePolicy = (key: keyof PolicyMatrix, nextValue: boolean) => {
    if (nextValue && HIGH_RISK_POLICY_KEYS.includes(key)) {
      openGuardModal({
        title: `确认放开「${CATEGORY_LABELS[key]}」全局准入`,
        body: "开启高危类别不会跳过复合设备的逐接口指纹审计，但会扩大可导出范围。",
        confirmLabel: "确认变更并记录审计",
        confirmTone: "danger",
        requireOverrideText: true,
        onConfirm: async () => {
          await runIpcAction(async () => {
            await ipc.updatePolicy(key, true, modalText);
            setPolicies((prev) => ({ ...prev, [key]: true }));
            appendAudit("POLICY_UPDATE", CATEGORY_LABELS[key], "人工覆写", "输入 OVERRIDE 开启高危类别全局准入");
            notify(`已放开 ${CATEGORY_LABELS[key]}`);
          });
        }
      });
      return;
    }

    void runIpcAction(async () => {
      await ipc.updatePolicy(key, nextValue);
      setPolicies((prev) => ({ ...prev, [key]: nextValue }));
      if (!nextValue) {
        setDevices((prev) =>
          prev.map((d) => {
            if (d.category !== key) return d;
            return {
              ...d,
              overrideApproved: false,
              auditedDescriptorHash: d.category === "composite" ? null : d.auditedDescriptorHash,
              allowMaskHex: d.category === "composite" ? null : d.allowMaskHex,
              localExported: d.protocolState === "ACTIVE" ? d.localExported : false,
              protocolState: d.protocolState === "ACTIVE" ? d.protocolState : "BLOCKED"
            };
          })
        );
      }
      appendAudit(
        "POLICY_UPDATE",
        CATEGORY_LABELS[key],
        nextValue ? "已放开" : "已阻止",
        nextValue ? "更新默认准入策略为允许" : "关闭策略并自动撤销对应设备覆写授权"
      );
      notify(`已${nextValue ? "放开" : "阻止"}${CATEGORY_LABELS[key]}`);
    });
  };

  /** 切换传输安全开关（关闭时须显式二次确认并写高危审计） */
  const handleRequestToggleSecurityFlag = (flag: "tlsStrict" | "rateLimitEnabled", nextValue: boolean) => {
    const label = flag === "tlsStrict" ? "TLS 1.3 强校验" : "协议边界限流";
    if (!nextValue) {
      openGuardModal({
        title: `确认降级「${label}」`,
        body:
          flag === "tlsStrict"
            ? "关闭 TLS 1.3 强校验仅限隔离网调试，严禁在公共或不可信网络使用。"
            : "关闭协议边界限流可能导致恶意 URB 耗尽 Host 内存。",
        confirmLabel: "确认降级并记录审计",
        confirmTone: "danger",
        requireOverrideText: false,
        onConfirm: async () => {
          await runIpcAction(async () => {
            await ipc.updateSecurityFlag(flag, false, modalChecked);
            if (flag === "tlsStrict") setTlsStrict(false);
            else setRateLimitEnabled(false);
            appendAudit("SECURITY_DOWNGRADE", label, "已降级", "管理员显式确认在隔离环境降级安全开关");
            notify(`警告：已降级 ${label}`);
          });
        }
      });
      return;
    }

    void runIpcAction(async () => {
      await ipc.updateSecurityFlag(flag, true, true);
      if (flag === "tlsStrict") setTlsStrict(true);
      else setRateLimitEnabled(true);
      appendAudit("SECURITY_RESTORE", label, "通过", "已重新启用安全防护");
      notify(`已启用 ${label}`);
    });
  };

  const diagDevice = devices.find((d) => d.id === diagDeviceId) || null;
  const canSimulateDisconnect = Boolean(
    diagDevice && (diagDevice.protocolState === "ACTIVE" || diagDevice.protocolState === "RESERVED")
  );

  const titles: Record<ActiveView, string> = {
    quickstart: "快速开始",
    devices: "设备工作台",
    nodes: "节点与拓扑",
    diagnostics: "传输诊断",
    security: "策略与审计",
    settings: "系统设置"
  };

  const canConfirmModal = modal
    ? modal.isPairNode
      ? pairName.trim().length > 0 && pairAddr.trim().length > 0
      : modalChecked && (!modal.requireOverrideText || modalText.trim().toUpperCase() === "OVERRIDE")
    : false;

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="主导航">
        <div className="brand">
          <div className="brand-mark">
            <BrandIcon />
          </div>
          <div>
            <div className="brand-title">PortBridge</div>
            <div className="brand-sub">USB Bridge · v1.1.1</div>
          </div>
        </div>

        <nav className="nav-list">
          {(
            [
              ["quickstart", "快速开始", ""],
              ["devices", "设备", String(devices.length)],
              ["nodes", "节点", String(nodes.length)],
              ["diagnostics", "诊断", ""],
              ["security", "策略", ""],
              ["settings", "设置", ""]
            ] as const
          ).map(([view, label, count]) => (
            <button
              key={view}
              type="button"
              className="nav-item"
              aria-current={activeView === view ? "page" : undefined}
              onClick={() => setActiveView(view)}
            >
              <NavIcon view={view} />
              <span>{label}</span>
              {count ? <span className="nav-count">{count}</span> : null}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-host-name">{PLATFORM_CAPABILITIES[platform].hostName}</div>
          <div className="sidebar-proto">{PLATFORM_CAPABILITIES[platform].capSummary}</div>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar" data-tauri-drag-region>
          <h1 className="page-title">{titles[activeView]}</h1>
          <div className="topbar-right">
            <div className="segmented" role="group" aria-label="模拟本机平台视角">
              {(["MACOS", "LINUX", "WINDOWS"] as const).map((os) => (
                <button
                  key={os}
                  type="button"
                  className="seg-option"
                  aria-pressed={platform === os}
                  onClick={() => setPlatform(os)}
                >
                  {PLATFORM_CAPABILITIES[os].label}
                </button>
              ))}
            </div>

            <div className="segmented" role="group" aria-label="外观材质切换">
              <button
                type="button"
                className="seg-option"
                aria-pressed={theme === "light"}
                onClick={() => setTheme("light")}
              >
                浅色
              </button>
              <button
                type="button"
                className="seg-option"
                aria-pressed={theme === "dark"}
                onClick={() => setTheme("dark")}
              >
                深色
              </button>
            </div>

            {activeView === "devices" ? (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={isBusy}
                onClick={() => {
                  void runIpcAction(async () => {
                    await ipc.refreshBus();
                    notify(`已完成总线枚举刷新（${devices.length} 台设备）`);
                  });
                }}
              >
                刷新总线
              </button>
            ) : null}

            {activeView === "nodes" ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setPairName("lab-pi5-02");
                  setPairAddr("192.168.10.88:3240");
                  openGuardModal({
                    title: "配对新节点",
                    body: "核验对端 mTLS 证书指纹后加入私有拓扑（仅限可信私有网段）。",
                    confirmLabel: "验证并加入",
                    confirmTone: "primary",
                    requireOverrideText: false,
                    isPairNode: true,
                    onConfirm: async (extra) => {
                      await runIpcAction(async () => {
                        const created = await ipc.pairNode(
                          extra?.nodeName || pairName,
                          extra?.nodeAddr || pairAddr,
                          "SHA256:b8e1...310a"
                        );
                        setNodes((prev) => [...prev, created]);
                        setSelectedNodeId(created.id);
                        appendAudit("NODE_PAIR", `${created.name} (${created.addr})`, "通过", "完成配对与指纹绑定");
                        notify(`已配对节点 ${created.name}`);
                      });
                    }
                  });
                }}
              >
                配对新节点
              </button>
            ) : null}

            {activeView === "diagnostics" ? (
              <button
                type="button"
                className={recoveryHold || !canSimulateDisconnect ? "btn btn-secondary" : "btn btn-primary"}
                disabled={recoveryHold || !canSimulateDisconnect}
                onClick={() => {
                  if (!diagDevice) return;
                  setRecoveryHold(true);
                  setUrbLogs((prev) => [
                    {
                      deviceId: diagDevice.id,
                      time: `${nowTimeLabel()}.004`,
                      seq: "10482",
                      direction: "Host → Client",
                      command: "UNLINK",
                      endpoint: "EP 0x81 IN",
                      length: "0 B",
                      status: "TIMEOUT (-110)"
                    },
                    ...prev
                  ]);
                  appendAudit("LINK_INTERRUPTED", formatAuditTarget(diagDevice), "已阻止", "心跳超过 15s 超时，暂停自动重连");
                  notify("已进入断连待人工确认状态");
                }}
              >
                {recoveryHold ? "已处于断连态" : canSimulateDisconnect ? "模拟断线恢复" : "请选择活跃会话"}
              </button>
            ) : null}

            {activeView === "security" ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => notify(`已导出 ${audits.length} 条审计记录摘要`)}
              >
                导出审计摘要
              </button>
            ) : null}
          </div>
        </header>

        <div className="demo-banner" role="status">
          <span className="demo-banner-dot" aria-hidden="true" />
          <span>当前使用演示数据，真实 USB/IP 操作需要连接本地 Agent。</span>
        </div>

        {recoveryHold ? (
          <div className="recovery-banner" role="status">
            <span>会话心跳超时（&gt;15s），已取消未完成 OUT 请求并暂停自动重连。</span>
            <button type="button" className="btn btn-secondary" onClick={() => setActiveView("diagnostics")}>
              前往处理
            </button>
          </div>
        ) : null}

        {activeView === "quickstart" ? (
          <QuickStartView
            platform={platform}
            role={quickStartRole}
            devices={devices}
            nodes={nodes}
            policies={policies}
            selectedDeviceId={selectedDeviceId}
            selectedNodeId={selectedNodeId}
            isBusy={isBusy}
            onRoleChange={setQuickStartRole}
            onSelectDevice={setSelectedDeviceId}
            onSelectNode={setSelectedNodeId}
            onStart={(device, action, role) => {
              if (role === "share" && action === "export") {
                handlePrimaryAction(device, "export");
                return;
              }
              if (role === "connect" && action === "mount") {
                handlePrimaryAction(device, "mount");
                return;
              }
              notify("当前设备已经完成这一步，无需重复操作");
            }}
            onOpenDevices={() => setActiveView("devices")}
          />
        ) : null}

        {activeView === "devices" ? (
          <DevicesView
            devices={devices}
            selectedDeviceId={selectedDeviceId}
            platform={platform}
            policies={policies}
            recoveryHold={recoveryHold}
            diagDeviceId={diagDeviceId}
            isBusy={isBusy}
            searchInputRef={searchRef}
            onSelectDevice={setSelectedDeviceId}
            onModeChange={handleModeChange}
            onPrimaryAction={handlePrimaryAction}
            onOpenAuditDrawer={setAuditDrawerDevice}
            onJumpDiagnostics={(id) => {
              setDiagDeviceId(id);
              setActiveView("diagnostics");
            }}
          />
        ) : null}

        {activeView === "nodes" ? (
          <NodesView
            nodes={nodes}
            selectedNodeId={selectedNodeId}
            onSelectNode={setSelectedNodeId}
          />
        ) : null}

        {activeView === "diagnostics" ? (
          <DiagnosticsView
            devices={devices}
            diagDeviceId={diagDeviceId}
            recoveryHold={recoveryHold}
            tlsStrict={tlsStrict}
            urbLogs={urbLogs}
            isBusy={isBusy}
            onSelectDiagDevice={setDiagDeviceId}
            onRecover={() => {
              if (!diagDevice) return;
              void runIpcAction(async () => {
                const effMode = resolveEffectiveMode(platform, diagDevice.preferredMode);
                const grant = await ipc.reconnectSession(
                  diagDevice,
                  platform,
                  effMode,
                  CONTROL_PLANE_CONSTANTS.DEFAULT_LEASE_TTL_SEC,
                  resolveDeviceAllowMask(diagDevice)
                );
                setRecoveryHold(false);
                setDevices((prev) =>
                  prev.map((d) =>
                    d.id === diagDevice.id
                      ? { ...d, lease: grant, protocolState: "ACTIVE", ttlLabel: `TTL ${grant.ttlSeconds}s（重新枚举）` }
                      : d
                  )
                );
                appendAudit(
                  "MANUAL_RECONNECT",
                  formatAuditTarget(diagDevice),
                  "已恢复",
                  `重新 CLAIM 获取新 fencing=${grant.fencingToken.slice(0, 12)}...，未重放旧 OUT 请求`
                );
                notify("已重新建立租约并提示重新枚举设备");
              });
            }}
            onForceRelease={() => {
              if (!diagDevice) return;
              void runIpcAction(async () => {
                await ipc.releaseDevice(diagDevice, diagDevice.lease?.leaseId, diagDevice.lease?.fencingToken);
                setRecoveryHold(false);
                setDevices((prev) =>
                  prev.map((d) =>
                    d.id === diagDevice.id ? { ...d, protocolState: "SHAREABLE", owner: null, lease: undefined } : d
                  )
                );
                appendAudit("RECOVERY_RELEASE", formatAuditTarget(diagDevice), "完成", "断连后人工安全释放租约");
                notify("已安全释放断连租约");
              });
            }}
            onCopySummary={() => {
              const summary = `PortBridge | platform=${platform} | tls13=${tlsStrict} | recoveryHold=${recoveryHold} | device=${diagDevice?.vidPid || "none"}`;
              if (navigator.clipboard?.writeText) {
                navigator.clipboard.writeText(summary).catch(() => {});
              }
              notify("已复制排障摘要到剪贴板");
            }}
          />
        ) : null}

        {activeView === "security" ? (
          <SecurityView
            policies={policies}
            tlsStrict={tlsStrict}
            rateLimitEnabled={rateLimitEnabled}
            audits={audits}
            onRequestTogglePolicy={handleRequestTogglePolicy}
            onRequestToggleSecurityFlag={handleRequestToggleSecurityFlag}
          />
        ) : null}

        {activeView === "settings" ? (
          <SettingsView
            theme={theme}
            localRole={localRole}
            bindScope={bindScope}
            autoRebind={autoRebind}
            onChangeTheme={setTheme}
            onChangeRole={(role) => {
              setLocalRole(role);
              notify("已更新本机运行角色");
            }}
            onChangeBindScope={(scope) => {
              setBindScope(scope);
              notify("已更新监听范围");
            }}
            onToggleRebind={(val) => {
              setAutoRebind(val);
              notify(val ? "退出时自动 rebind 原驱动" : "已关闭退出自动 rebind");
            }}
          />
        ) : null}
      </div>

      <InterfaceAuditDrawer
        device={auditDrawerDevice}
        auditor={PLATFORM_CAPABILITIES[platform].hostName}
        isSaving={isBusy}
        onClose={closeAuditDrawer}
        onSave={(submission) => {
          void handleSaveAudit(submission);
        }}
      />

      {modal ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-modal-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !isBusy) {
              setModal(null);
            }
          }}
        >
          <div className="modal-dialog" ref={modalRef}>
            <div className="modal-head">
              <h3 id="confirm-modal-title">{modal.title}</h3>
              <button
                type="button"
                className="btn-icon"
                aria-label="关闭弹窗"
                disabled={isBusy}
                onClick={() => setModal(null)}
              >
                <CloseIcon />
              </button>
            </div>
            <div className="modal-body">
              <div className={modal.confirmTone === "danger" ? "notice-box notice-danger" : "notice-box notice-info"}>
                {modal.body}
              </div>

              {modal.isPairNode ? (
                <>
                  <label style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "13px" }}>
                    <span>节点名称</span>
                    <input
                      className="field-input"
                      type="text"
                      value={pairName}
                      onChange={(event) => setPairName(event.target.value)}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "13px" }}>
                    <span>节点地址</span>
                    <input
                      className="field-input mono"
                      type="text"
                      value={pairAddr}
                      onChange={(event) => setPairAddr(event.target.value)}
                    />
                  </label>
                </>
              ) : (
                <>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={modalChecked}
                      onChange={(event) => setModalChecked(event.target.checked)}
                    />
                    <span>我已了解上述风险，并确认写入审计日志。</span>
                  </label>
                  {modal.requireOverrideText ? (
                    <label style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "13px" }}>
                      <span>
                        请输入 <span className="mono">OVERRIDE</span> 以继续
                      </span>
                      <input
                        className="field-input mono"
                        type="text"
                        value={modalText}
                        placeholder="OVERRIDE"
                        onChange={(event) => setModalText(event.target.value)}
                      />
                    </label>
                  ) : null}
                </>
              )}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-secondary" disabled={isBusy} onClick={() => setModal(null)}>
                取消
              </button>
              <button
                type="button"
                className={modal.confirmTone === "danger" ? "btn btn-danger" : "btn btn-primary"}
                disabled={!canConfirmModal || isBusy}
                onClick={() => {
                  const confirmFn = modal.onConfirm;
                  setModal(null);
                  void confirmFn({ nodeName: pairName, nodeAddr: pairAddr });
                }}
              >
                {modal.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {toast ? (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      ) : null}
    </div>
  );
}
