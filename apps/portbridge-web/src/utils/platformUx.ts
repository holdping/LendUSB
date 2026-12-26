/**
 * LendUSB 0.6.0 跨平台能力矩阵、版本兼容判定与发现元数据纯函数模块。
 * 作为安全能力、设备中心、SDK 验证模式与 Linux 角色配置的单一判定来源；
 * 严格禁止将未实现加密互通的 Linux 0.5 及以下版本误判为安全端。
 */
import type { LanHost } from "../services/desktopV2";
import type { TauriAgentIpcStatus } from "../services/tauriClient";
import { ControlPlaneError, type Platform } from "../types/controlPlane";
import { describeControlError, type ErrorGuidance } from "./liveUx";

/** 顶层导航页面标识枚举。 */
export type NavPageKey = "share" | "connect" | "ports" | "security" | "status";

/** 发现行据实状态描述（未认证应答绝不标记为已配对或已信任）。 */
export interface HostStatusInfo {
  label: string;
  incompatible: boolean;
  tone: "warn" | "neutral";
  detail: string;
}

/** 完整解析后的 SemVer 2.0.0 版本信息（不含构建元数据优先级）。 */
interface ParsedFullSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

/** 解析语义化版本号前缀为 [major, minor, patch]；无效返回 null。 */
export function parsePlatformSemver(raw?: string | null): [number, number, number] | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().replace(/^v/i, "");
  const match = clean.match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? "0")];
}

/** 严格解析完整 SemVer 2.0.0（支持预发布标签并忽略 +build 构建元数据）。 */
function parseFullSemver(raw?: string | null): ParsedFullSemver | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().replace(/^v/i, "");
  const match = clean.match(/^(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  const prerelease = match[4] ? match[4].split(".") : [];
  if (prerelease.some((part) => !part)) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3] ?? "0"),
    prerelease
  };
}

/** 判断版本字符串是否包含预发布候选标签（如 1.0.0-rc.1）。 */
export function isPrereleaseVersion(raw?: string | null): boolean {
  const parsed = parseFullSemver(raw);
  return Boolean(parsed && parsed.prerelease.length > 0);
}

/**
 * 按 SemVer 2.0.0 规则比较两个版本号：a > b 返回正数，a < b 返回负数，相等或无法解析返回 0。
 * 正式版（无预发布标签）严格高于同核心版本的候选版（如 1.0.0 > 1.0.0-rc.1）。
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseFullSemver(a);
  const pb = parseFullSemver(b);
  if (!pa || !pb) return 0;

  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  const preA = pa.prerelease;
  const preB = pb.prerelease;
  if (preA.length === 0 && preB.length === 0) return 0;
  if (preA.length === 0) return 1;
  if (preB.length === 0) return -1;

  const len = Math.max(preA.length, preB.length);
  for (let i = 0; i < len; i += 1) {
    const segA = preA[i];
    const segB = preB[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;
    if (segA === segB) continue;

    const numA = /^\d+$/.test(segA);
    const numB = /^\d+$/.test(segB);
    if (numA && numB) {
      return Number(segA) - Number(segB);
    }
    if (numA !== numB) {
      return numA ? -1 : 1;
    }
    return segA < segB ? -1 : 1;
  }
  return 0;
}

/** 判断版本号是否 >= 指定 [major, minor]。 */
function isAtLeast(raw: string | null | undefined, minMajor: number, minMinor: number): boolean {
  const parsed = parsePlatformSemver(raw);
  if (!parsed) return false;
  const [major, minor] = parsed;
  if (major !== minMajor) return major > minMajor;
  return minor >= minMinor;
}

/** 判断是否为 macOS SDK 验证模式（隐藏本机共享、透明挂载、驱动配置与自动恢复）。 */
export function isSdkOnlyMode(
  status?: Pick<TauriAgentIpcStatus, "platform" | "sdkOnly"> | null
): boolean {
  if (!status) return false;
  return status.sdkOnly === true || status.platform === "MACOS";
}

/**
 * 判断本机是否启用安全共享（配对与加密授权）：
 * 优先采用 Agent 显式上报的 secureAgent；旧端缺省时仅兼容 Windows >= 0.4.0，
 * 严禁将缺省 secureAgent 的 Linux 0.5 误判为安全端。
 */
export function isSecurityEnabledV6(
  status?: Pick<TauriAgentIpcStatus, "platform" | "appVersion" | "secureAgent"> | null,
  fallbackVersion?: string
): boolean {
  if (!status) return false;
  if (typeof status.secureAgent === "boolean") {
    return status.secureAgent;
  }
  return status.platform === "WINDOWS" && isAtLeast(status.appVersion ?? fallbackVersion, 0, 4);
}

/**
 * 判断本机是否启用设备中心（收藏、实时监控、断网恢复、托盘菜单联动）：
 * macOS sdkOnly 始终关闭；Windows 沿用 0.5+ 常驻；Linux 须为 0.6+ 常驻且 secureAgent=true。
 */
export function isDeviceCenterEnabledV6(
  status?: Pick<
    TauriAgentIpcStatus,
    "platform" | "appVersion" | "resident" | "secureAgent" | "sdkOnly"
  > | null,
  fallbackVersion?: string
): boolean {
  if (!status || !status.resident || isSdkOnlyMode(status)) return false;
  const version = status.appVersion ?? fallbackVersion;
  if (status.platform === "WINDOWS") {
    return isAtLeast(version, 0, 5);
  }
  if (status.platform === "LINUX") {
    return status.secureAgent === true && isAtLeast(version, 0, 6);
  }
  return false;
}

/** 判断是否显示 Linux 角色安装/修复管理面板。 */
export function isRoleSetupAvailable(
  status?: Pick<TauriAgentIpcStatus, "platform" | "roleSetup"> | null
): boolean {
  return Boolean(status && status.platform === "LINUX" && status.roleSetup === true);
}

/** 计算当前平台允许展示的主导航页顺序。 */
export function getVisiblePagesForPlatform(
  status?: Pick<
    TauriAgentIpcStatus,
    "platform" | "appVersion" | "secureAgent" | "sdkOnly"
  > | null,
  fallbackVersion?: string
): NavPageKey[] {
  const sec = isSecurityEnabledV6(status, fallbackVersion);
  if (isSdkOnlyMode(status)) {
    return sec ? ["connect", "security", "status"] : ["connect", "status"];
  }
  return sec
    ? ["share", "connect", "ports", "security", "status"]
    : ["share", "connect", "ports", "status"];
}

/** 格式化平台名称；未知平台返回空字符串隐藏。 */
export function formatPlatformLabel(platform?: Platform | string | null): string {
  switch (platform) {
    case "WINDOWS":
      return "Windows";
    case "LINUX":
      return "Linux";
    case "MACOS":
      return "macOS";
    default:
      return "";
  }
}

/** 严格过滤系统版本字段，仅保留纯数字与点号，拒绝主机名或字母泄漏。 */
export function formatOsVersionDigits(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  const clean = raw.trim();
  if (!/^\d+(?:\.\d+)*$/.test(clean)) return "";
  return clean;
}

/**
 * 判定对端在安全模式下是否为旧版不兼容：
 * Linux < 0.6.0 未实现加密互通；Windows < 0.4.0 无安全共享；未知平台 < 0.4.0 视为旧版。
 */
export function isLegacyPeerForPlatform(
  localVersion: string,
  remote?: { appVersion?: string | null; platform?: Platform | string | null },
  requireSecurity?: boolean
): boolean {
  const active = requireSecurity ?? isAtLeast(localVersion, 0, 4);
  if (!active || !remote?.appVersion) return false;
  const parsed = parsePlatformSemver(remote.appVersion);
  if (!parsed) return false;
  if (remote.platform === "LINUX") {
    return !isAtLeast(remote.appVersion, 0, 6);
  }
  return !isAtLeast(remote.appVersion, 0, 4);
}

/** 结合平台与版本生成发现行据实状态文案（严禁将未认证应答标注为已配对/已信任）。 */
export function formatHostStatus(
  host: Pick<LanHost, "appVersion" | "platform">,
  localVersion: string,
  requireSecurity: boolean
): HostStatusInfo {
  const remoteRaw = host.appVersion?.trim() ?? "";
  if (!remoteRaw) {
    return {
      label: "未提供版本",
      incompatible: false,
      tone: "neutral",
      detail: requireSecurity ? "请确认对端版本支持加密共享，不会自动退回明文" : "可点击查找设备"
    };
  }
  if (isLegacyPeerForPlatform(localVersion, host, requireSecurity)) {
    const minVer = host.platform === "LINUX" ? "0.6.0" : "0.4.0";
    return {
      label: "旧版不兼容",
      incompatible: true,
      tone: "warn",
      detail:
        host.platform === "LINUX"
          ? `旧版 Linux 不支持加密互通，请升级至 ${minVer} 以上`
          : `需升级至 ${minVer} 以上，不会自动退回明文`
    };
  }
  const cleanRemote = remoteRaw.replace(/^v/i, "");
  const cleanLocal = localVersion.trim().replace(/^v/i, "");
  if (cleanLocal && cleanRemote !== cleanLocal) {
    return {
      label: "版本不同",
      incompatible: false,
      tone: "warn",
      detail: requireSecurity ? "仍可查找并配对" : "仍可查找和接入"
    };
  }
  return {
    label: "可查找",
    incompatible: false,
    tone: "neutral",
    detail: ""
  };
}

/** 将 Linux CONFIGURE_ROLES 失败原因映射为可执行引导（绝不引导使用 root 启动桌面）。 */
export function describeConfigureRoleError(reason: unknown): ErrorGuidance {
  const base = describeControlError(reason);
  if (reason instanceof ControlPlaneError) {
    if (reason.message.toUpperCase().includes("SECURITY_UNAVAILABLE")) {
      return {
        ...base,
        actionHint: "安全环境未就绪，请先点击「一键诊断」查看环境明细。"
      };
    }
    switch (reason.code) {
      case "PERMISSION_DENIED":
        return {
          ...base,
          title: "未完成系统授权",
          actionHint: "授权已取消或被拒绝，系统配置未修改。需要时可再次点击配置并完成系统授权。"
        };
      case "INVALID_ARGUMENT":
        return {
          ...base,
          actionHint: "请至少选择「共享本机设备」或「接入远程设备」中的一项后再试。"
        };
      case "UNSUPPORTED":
        return {
          ...base,
          actionHint: "当前系统未检测到可用的角色配置工具，请确认已通过安装包安装完整组件。"
        };
      case "DRIVER_BUSY":
        return {
          ...base,
          actionHint: "角色配置或设备操作正在进行，请稍候完成后再试。"
        };
      default:
        break;
    }
  }
  return base;
}
