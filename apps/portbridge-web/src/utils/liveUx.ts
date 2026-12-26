/**
 * LendUSB 正式桌面端（Live 模式）UX 辅助逻辑模块
 * 负责私网 IPv4 即时校验、五级状态视觉语义映射、情境风险提示、
 * 结构化错误恢复建议、设备检索排序以及本地偏好持久化。
 * 注意：本模块仅提供展示与辅助引导，绝不放宽或拦截原生 Agent 的设备准入判定。
 */
import type { UsbDevice } from "../services/desktopAgent";
import { ControlPlaneError } from "../types/controlPlane";

/** 设备列表快捷状态筛选枚举 */
export type LiveDeviceFilter = "all" | "active" | "ready" | "offline";

/** 设备状态视觉语义色层级 */
export type LiveStatusTone = "ok" | "accent" | "ready" | "warn" | "neutral";

/** 设备状态展示元信息 */
export interface LiveStatusPresentation {
  label: string;
  tone: LiveStatusTone;
}

/** 情境风险提示条目（仅提示用户操作前核对，不禁用操作） */
export interface DeviceRiskHint {
  title: string;
  detail: string;
  severity: "warn" | "info";
}

/** 私网地址即时校验结果 */
export interface AddressValidation {
  valid: boolean;
  normalized: string;
  message: string;
}

/** 结构化错误恢复指引 */
export interface ErrorGuidance {
  title: string;
  actionHint: string;
  code: string | null;
  detailId: string | null;
  retryable: boolean;
}

const RECENT_HOSTS_KEY = "portbridge.recent_hosts.v1";
const THEME_PREF_KEY = "portbridge.theme.v1";
const MAX_RECENT_HOSTS = 5;

/**
 * 校验并规范化用户输入的远端主机地址。
 * 严格对齐 docs/api/desktop-agent.md：仅接受 RFC1918 私网 IPv4，且不允许连接本机自身地址。
 */
export function validatePrivateIpv4(input: string, localAddresses: string[] = []): AddressValidation {
  const normalized = input.trim();
  if (!normalized) {
    return { valid: false, normalized: "", message: "" };
  }
  if (/^https?:\/\//i.test(normalized)) {
    return {
      valid: false,
      normalized,
      message: "请直接输入 IPv4 地址（例如 192.168.1.20），不要包含 http:// 前缀。"
    };
  }
  if (normalized.includes(":")) {
    return {
      valid: false,
      normalized,
      message: "请只输入 IPv4 地址，无需填写 :3240 端口。"
    };
  }
  const parts = normalized.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) {
    return {
      valid: false,
      normalized,
      message: "请输入完整的私网 IPv4 地址，例如 192.168.88.21。"
    };
  }
  const nums = parts.map((part) => Number(part));
  if (nums.some((n) => n < 0 || n > 255) || parts.some((part) => part.length > 1 && part.startsWith("0"))) {
    return {
      valid: false,
      normalized,
      message: "IPv4 网段数值需在 0–255 之间且不含多余前导零。"
    };
  }
  const [a, b] = nums;
  if (a === 240) {
    return {
      valid: false,
      normalized,
      message: "这是内部中继引用标识，不能手动输入；请从「我的电脑」中选择对应电脑。"
    };
  }
  const isPrivate =
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168);
  if (!isPrivate) {
    return {
      valid: false,
      normalized,
      message: "仅支持局域网私网地址（10.x、172.16–31.x 或 192.168.x）。"
    };
  }
  if (localAddresses.includes(normalized)) {
    return {
      valid: false,
      normalized,
      message: "这是本机地址，请输入另一台共享设备的电脑 IPv4。"
    };
  }
  return { valid: true, normalized, message: "" };
}

/**
 * 将设备当前状态映射为可读文案与五级语义色：
 * 正在使用(ok) / 已共享(accent) / 可共享或可接入(ready) / 离线或强制绑定(warn) / 只读或未就绪(neutral)
 */
export function getDeviceStatusPresentation(device: UsbDevice): LiveStatusPresentation {
  if (device.state === "unavailable") {
    return { label: "驱动未就绪", tone: "neutral" };
  }
  if (device.forced) {
    return { label: "需检查驱动", tone: "warn" };
  }
  if (device.state === "offline") {
    return { label: "已拔出 · 保留共享", tone: "warn" };
  }
  if (device.state === "attached") {
    return { label: "正在使用", tone: "ok" };
  }
  if (device.state === "shared") {
    return { label: "已共享", tone: "accent" };
  }
  if (!device.allowed) {
    return { label: "仅查看", tone: "neutral" };
  }
  return device.state === "remote"
    ? { label: "可接入", tone: "ready" }
    : { label: "可共享", tone: "ready" };
}

/**
 * 根据原生 Agent 回读的设备状态计算唯一允许的主操作按钮文案。
 * 严格遵循：强制绑定与未放行设备不提供新建共享/接入；已共享与离线记录可停止/取消登记。
 */
export function getDeviceActionLabel(device: UsbDevice | undefined, canShare: boolean): string {
  if (!device || device.forced) return "";
  if (device.state === "offline") return canShare ? "取消离线共享" : "";
  if (device.state === "shared") return canShare ? "停止共享" : "";
  if (!device.allowed) return "";
  if (device.state === "remote") return "接入到本机";
  if (device.state === "available") return canShare ? "开始共享" : "";
  return "";
}

/**
 * 为筛选后的设备计算排序权重，确保正在共享/使用中和可操作设备排在前列，离线与只读设备靠后。
 */
function getDeviceSortRank(device: UsbDevice, canShare: boolean): number {
  if (device.state === "attached") return 5;
  if (device.state === "shared") return 4;
  if (getDeviceActionLabel(device, canShare) && device.state !== "offline") return 3;
  if (device.state === "offline") return 2;
  return 1;
}

/**
 * 按搜索关键词与状态分组筛选并稳定排序 USB 设备列表。
 */
export function filterAndSortLiveDevices(
  devices: UsbDevice[],
  query: string,
  filter: LiveDeviceFilter,
  canShare: boolean
): UsbDevice[] {
  const normalizedQuery = query.trim().toLowerCase();
  return [...devices]
    .filter((device) => {
      if (filter === "active" && device.state !== "shared" && device.state !== "attached") {
        return false;
      }
      if (filter === "ready") {
        const isReady =
          !device.forced &&
          device.allowed &&
          (device.state === "available" || device.state === "remote");
        if (!isReady) return false;
      }
      if (filter === "offline" && device.state !== "offline") {
        return false;
      }
      if (normalizedQuery) {
        const haystack = `${device.name} ${device.vidPid} ${device.busid}`.toLowerCase();
        if (!haystack.includes(normalizedQuery)) return false;
      }
      return true;
    })
    .sort((a, b) => getDeviceSortRank(b, canShare) - getDeviceSortRank(a, canShare));
}

/**
 * 基于设备名称特征生成操作前情境安全检查提示。
 * 仅作风险提醒帮助用户核对（对齐 quickstart-flow.md），绝不限制或屏蔽任何设备操作。
 */
export function getDeviceRiskHints(device: UsbDevice, role: "share" | "connect"): DeviceRiskHint[] {
  const hints: DeviceRiskHint[] = [];
  const name = device.name;

  if (/键盘|鼠标|输入设备|keyboard|mouse|\bhid\b|receiver|接收器|蓝牙|bluetooth|无线|wifi|wi-fi|ethernet|网卡|lan/i.test(name)) {
    hints.push({
      severity: "warn",
      title: "注意保留备用操控或网络通道",
      detail:
        role === "share"
          ? "不要共享当前唯一的键鼠、网卡或远程控制所依赖的接收器，否则远端接入后本机将失去控制。"
          : "接入后本机将接收该输入或网络设备，请确认来源主机与物理设备完全可信。"
    });
  }

  if (/存储|磁盘|硬盘|读卡器|u\s*盘|storage|disk|mass\s*storage|flash|card\s*reader/i.test(name)) {
    hints.push({
      severity: "warn",
      title: "存储设备请先安全卸载卷",
      detail:
        role === "share"
          ? "避开系统盘和存有重要数据的介质；开始共享前请在本机停止读写并安全卸载卷。"
          : "使用结束后请先在本机安全弹出/卸载卷再断开连接，异常断连可能导致文件系统损坏。"
    });
  }

  if (/摄像|视频|相机|麦克风|音频|声卡|camera|webcam|video|audio|mic|microphone|headset/i.test(name)) {
    hints.push({
      severity: "info",
      title: "核对隐私范围与实时稳定性",
      detail: "音视频外设涉及麦克风或画面采集，请在可信局域网内使用并在接入后通过实际应用验证同步质量。"
    });
  }

  if (/复合|composite/i.test(name)) {
    hints.push({
      severity: "info",
      title: "复合设备将按整机移交全部接口",
      detail: "同一个物理设备的多个子接口会一并转移，请核对 VID:PID、接口编号并在接入端确认原厂驱动。"
    });
  }

  return hints;
}

/** 描述本地 Agent 错误时的上下文（区分只读枚举与可能已生效的写入操作）。 */
export interface ControlErrorOptions {
  readOnly?: boolean;
  source?: "local" | "ports" | "remote";
}

/**
 * 将本地 Agent 错误映射为可读标题与下一步可执行恢复建议（严格对齐 docs/api/desktop-agent.md）。
 * 只读枚举遇到 TRANSPORT_UNAVAILABLE / TRANSFER_FAILED 时引导检查 USB 总线或运行状态，
 * 写入操作仍保留「可能已生效、不要直接重试写入」的不确定性警示。
 */
export function describeControlError(
  reason: unknown,
  options?: ControlErrorOptions
): ErrorGuidance {
  if (reason instanceof ControlPlaneError) {
    let actionHint = "请先刷新核对当前状态，若持续失败请保留下方诊断编号用于排查。";
    switch (reason.code) {
      case "INVALID_ARGUMENT":
      case "UNSUPPORTED":
        actionHint = "请核对私网 IPv4 地址、当前系统平台以及对应 USB/IP 工具的安装位置。";
        break;
      case "PERMISSION_DENIED":
        actionHint = "系统权限不足或工具签名校验未通过。Windows 请按需以管理员身份启动桌面程序，Linux 请确认当前用户有 usbip 操作权限。";
        break;
      case "DRIVER_BUSY":
      case "ALREADY_CLAIMED":
        actionHint = "设备正在被其他程序占用或存在驱动冲突。请先关闭占用程序，停止并发操作后再刷新。";
        break;
      case "DEVICE_GONE":
        actionHint = "设备身份、连接状态或虚拟端口归属已变化。请点击「立即刷新」并重新确认目标设备。";
        break;
      case "SERVICE_UNAVAILABLE":
        actionHint = options?.readOnly
          ? "后台系统服务暂未响应或无权访问（本次仅执行只读查询，未改动任何设备，也不代表规则已删除）。请前往「运行状态」检查服务状态、账户权限和版本。"
          : "后台系统服务当前未响应或无权访问。请先前往「运行状态」核对服务真实状态、账户权限和版本，不要直接重试写入。";
        break;
      case "VERSION_MISMATCH":
        actionHint = "命令行、桌面与后台服务版本不一致，请更新所有组件并重启服务后再试。";
        break;
      case "TRANSFER_FAILED":
      case "TRANSPORT_UNAVAILABLE":
        if (options?.readOnly) {
          if (options.source === "local" || reason.message.includes("USB 总线")) {
            actionHint =
              "未能读取本机 USB 总线（本次仅执行只读枚举，未改动任何设备）。请检查 USB 设备、系统总线与所需组件是否就绪，也可前往「运行状态」运行一键诊断排查。";
          } else if (options.source === "ports") {
            actionHint =
              "未能读取已接入端口（本次仅执行只读查询，未改动任何设备）。请前往「运行状态」检查驱动与服务后再点击「立即刷新」。";
          } else {
            actionHint =
              "未能完成只读查询（未执行任何写入操作）。请检查网络连接与对端状态，或前往「运行状态」排查后再点击「立即刷新」。";
          }
        } else {
          actionHint = "系统命令可能已经生效但未能完成状态回读。请先点击「立即刷新」核对实际状态，不要直接重试写入。";
        }
        break;
      case "RESOURCE_EXHAUSTED":
      case "INTERNAL":
        actionHint = "本地运行环境或设备输出超出限制。请保留诊断编号，刷新或重启 LendUSB 后再试。";
        break;
      default:
        break;
    }
    return {
      title: reason.message,
      actionHint,
      code: reason.code,
      detailId: reason.detailId,
      retryable: reason.retryable
    };
  }

  return {
    title: "未收到本地 Agent 的有效响应",
    actionHint: "请点击「立即刷新」重试；如仍无响应，请重新打开 LendUSB 桌面程序。",
    code: null,
    detailId: null,
    retryable: true
  };
}

/** 格式化“HH:MM:SS”同步时间戳，帮助用户确认快照是否为刚刚回读。 */
export function formatSyncTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 安全读取最近成功连接过的私网主机记录。 */
export function loadRecentHosts(): string[] {
  try {
    if (typeof window === "undefined" || !window.localStorage) return [];
    const raw = window.localStorage.getItem(RECENT_HOSTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string" && validatePrivateIpv4(item).valid)
      .slice(0, MAX_RECENT_HOSTS);
  } catch {
    return [];
  }
}

/** 将最新成功查找到的私网主机置顶保存，并限制历史数量。 */
export function saveRecentHost(host: string): string[] {
  const check = validatePrivateIpv4(host);
  if (!check.valid) return loadRecentHosts();
  const next = [check.normalized, ...loadRecentHosts().filter((item) => item !== check.normalized)].slice(
    0,
    MAX_RECENT_HOSTS
  );
  try {
    window.localStorage?.setItem(RECENT_HOSTS_KEY, JSON.stringify(next));
  } catch {
    /* 隐私模式或存储受限时忽略持久化失败 */
  }
  return next;
}

/** 从最近使用列表中移除指定主机。 */
export function removeRecentHost(host: string): string[] {
  const next = loadRecentHosts().filter((item) => item !== host);
  try {
    window.localStorage?.setItem(RECENT_HOSTS_KEY, JSON.stringify(next));
  } catch {
    /* 存储受限时忽略 */
  }
  return next;
}

/** 读取用户保存的外观主题；未设置时优先跟随系统深色模式。 */
export function loadThemePreference(): "light" | "dark" {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const saved = window.localStorage.getItem(THEME_PREF_KEY);
      if (saved === "light" || saved === "dark") return saved;
    }
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      if (window.matchMedia("(prefers-color-scheme: dark)").matches) return "dark";
    }
  } catch {
    /* SSR 或受限环境默认使用浅色 */
  }
  return "light";
}

/** 保存用户的外观主题偏好。 */
export function saveThemePreference(theme: "light" | "dark"): void {
  try {
    window.localStorage?.setItem(THEME_PREF_KEY, theme);
  } catch {
    /* 忽略受限存储异常 */
  }
}
