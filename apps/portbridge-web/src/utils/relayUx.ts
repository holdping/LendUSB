/**
 * LendUSB 0.7.0 远程电脑与自建中继前端纯函数模块。
 * 负责识别并隔离 240.x.y.z 内部中继引用、校验中继地址/密钥/邀请/别名、
 * 稳定排序已配对电脑以及映射安全可读的中继错误引导（严禁回显密钥或邀请码）。
 */
import type { Computer } from "../services/desktopV7";
import { ControlPlaneError } from "../types/controlPlane";
import { formatPlatformLabel } from "./platformUx";

/** 中继参数校验结果。 */
export interface RelayFieldValidation {
  valid: boolean;
  normalized: string;
  message: string;
}

/** 结构化中继操作错误提示。 */
export interface RelayErrorGuidance {
  title: string;
  actionHint: string;
  code: string | null;
}

/** 中继操作语境分类，用于输出精准下一步指引。 */
export type RelayErrorContext =
  | "configure"
  | "disable"
  | "status"
  | "invite"
  | "cancel"
  | "join"
  | "update"
  | "probe";

const RELAY_KEY_PATTERN = /^[0-9a-f]{64}$/;
const RELAY_INVITE_PATTERN = /^LU7-[0-9a-f]{64}-[0-9a-f]{32}$/;
const CONTROL_OR_BIDI_PATTERN = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const IPV4_STRICT_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const DNS_LABEL_PATTERN = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const MAX_PEER_ALIAS_LEN = 40;

/**
 * 判断 host 是否为 240.x.y.z 内部中继引用标识。
 * 仅做严格 IPv4 段值校验，避免把非法字符串误判为引用。
 */
export function isRelayRefHost(host: string | null | undefined): boolean {
  if (typeof host !== "string") return false;
  const trimmed = host.trim();
  const match = trimmed.match(IPV4_STRICT_PATTERN);
  if (!match) return false;
  const parts = [match[1], match[2], match[3], match[4]];
  if (parts.some((p) => p.length > 1 && p.startsWith("0"))) return false;
  const nums = parts.map((p) => Number(p));
  return nums[0] === 240 && nums.every((n) => n >= 0 && n <= 255);
}

/** 格式化指纹前 8 位作为短标识，避免在窄屏暴露完整 64 位摘要。 */
export function formatShortPeerId(peer: string | null | undefined): string {
  const clean = typeof peer === "string" ? peer.trim() : "";
  if (!clean) return "未知指纹";
  return clean.slice(0, 8);
}

/**
 * 返回电脑的界面主展示名：优先使用本机别名；未设别名且为 240.x.y.z 引用时
 * 使用「中继电脑 + 短指纹」，严禁将内部引用当作真实地址展示。
 */
export function formatComputerDisplayName(
  computer: Pick<Computer, "peer" | "host" | "alias">
): string {
  const alias = computer.alias.trim();
  if (alias) return alias;
  if (isRelayRefHost(computer.host)) {
    return `中继电脑 ${formatShortPeerId(computer.peer)}`;
  }
  return computer.host.trim() || `电脑 ${formatShortPeerId(computer.peer)}`;
}

/**
 * 将任意 host 转换为界面安全展示标签：
 * 若匹配已配对电脑且设置了别名则优先展示别名；
 * 若为 240.x.y.z 内部引用，即使无别名也替换为短指纹或通用中文标识，绝不裸露引用值。
 */
export function formatPeerHostLabel(
  host: string | null | undefined,
  computers: ReadonlyArray<Pick<Computer, "peer" | "host" | "alias">> = []
): string {
  if (typeof host !== "string") return "";
  const trimmed = host.trim();
  if (!trimmed) return "";
  const matched = computers.find((item) => item.host === trimmed);
  if (matched) {
    const alias = matched.alias.trim();
    if (alias) return alias;
    if (isRelayRefHost(trimmed)) {
      return `中继电脑 ${formatShortPeerId(matched.peer)}`;
    }
  }
  if (isRelayRefHost(trimmed)) {
    return "已配对中继电脑";
  }
  return trimmed;
}

/**
 * 将错误消息或状态文本中偶然出现的 240.x.y.z 内部引用替换为对应的别名或短指纹，
 * 避免原始报错报文破坏各页面电脑身份展示的一致性。
 */
export function maskRelayRefs(
  text: string,
  computers: ReadonlyArray<Pick<Computer, "peer" | "host" | "alias">> = []
): string {
  if (!text) return text;
  return text.replace(/(?<![\d.])(240\.\d{1,3}\.\d{1,3}\.\d{1,3})(?![\d.])/g, (candidate) =>
    isRelayRefHost(candidate) ? formatPeerHostLabel(candidate, computers) : candidate
  );
}

/** 判断字符串是否为合法 IPv4 或域名主机名（不含协议和端口）。 */
function isValidHostNameOrIpv4(host: string): boolean {
  if (!host || host.length > 253) return false;
  const ipv4Match = host.match(IPV4_STRICT_PATTERN);
  if (ipv4Match) {
    const parts = [ipv4Match[1], ipv4Match[2], ipv4Match[3], ipv4Match[4]];
    if (parts.some((p) => p.length > 1 && p.startsWith("0"))) return false;
    return parts.every((p) => Number(p) >= 0 && Number(p) <= 255);
  }
  if (/^\d+(?:\.\d+)*$/.test(host)) return false;
  const labels = host.split(".");
  return labels.every((label) => DNS_LABEL_PATTERN.test(label));
}

/** 校验自建中继地址（DNS 或 IPv4 加冒号与端口 1 至 65535，拒绝协议前缀）。 */
export function validateRelayEndpoint(input: string): RelayFieldValidation {
  const normalized = input.trim();
  if (!normalized) {
    return { valid: false, normalized: "", message: "" };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(normalized)) {
    return {
      valid: false,
      normalized,
      message: "请直接填写域名或 IPv4 加端口（例如 relay.example.com:43242），不要包含协议前缀。"
    };
  }
  if (/\s/.test(normalized)) {
    return {
      valid: false,
      normalized,
      message: "中继地址不能包含空格。"
    };
  }
  const sepIndex = normalized.lastIndexOf(":");
  if (sepIndex <= 0 || sepIndex === normalized.length - 1 || normalized.indexOf(":") !== sepIndex) {
    return {
      valid: false,
      normalized,
      message: "请使用「域名或 IPv4:端口」格式，例如 relay.example.com:43242。"
    };
  }
  const host = normalized.slice(0, sepIndex);
  const portText = normalized.slice(sepIndex + 1);
  if (!/^\d{1,5}$/.test(portText) || (portText.length > 1 && portText.startsWith("0"))) {
    return {
      valid: false,
      normalized,
      message: "端口需为 1 至 65535 之间的整数。"
    };
  }
  const port = Number(portText);
  if (port < 1 || port > 65535) {
    return {
      valid: false,
      normalized,
      message: "端口需在 1 至 65535 之间。"
    };
  }
  if (!isValidHostNameOrIpv4(host)) {
    return {
      valid: false,
      normalized,
      message: "请输入有效的域名或 IPv4 地址。"
    };
  }
  return { valid: true, normalized, message: "" };
}

/** 校验自建中继访问密钥（严格限定 64 位小写十六进制）。 */
export function validateRelayKey(input: string): RelayFieldValidation {
  const normalized = input.trim();
  if (!normalized) {
    return { valid: false, normalized: "", message: "" };
  }
  if (!RELAY_KEY_PATTERN.test(normalized)) {
    return {
      valid: false,
      normalized,
      message: "访问密钥需为 64 位小写十六进制字符。"
    };
  }
  return { valid: true, normalized, message: "" };
}

/** 校验一次性邀请码（LU7-64位小写hex-32位小写hex）。 */
export function validateRelayInvite(input: string): RelayFieldValidation {
  const normalized = input.trim();
  if (!normalized) {
    return { valid: false, normalized: "", message: "" };
  }
  if (!RELAY_INVITE_PATTERN.test(normalized)) {
    return {
      valid: false,
      normalized,
      message: "邀请格式不正确，应为 LU7- 开头、由三段短横线连接的完整邀请码。"
    };
  }
  return { valid: true, normalized, message: "" };
}

/** 校验已配对电脑别名（允许空串清除，最多 40 字符，禁止控制字符与双向覆盖符）。 */
export function validatePeerAlias(input: string): RelayFieldValidation {
  const normalized = input.trim();
  if (CONTROL_OR_BIDI_PATTERN.test(input)) {
    return {
      valid: false,
      normalized,
      message: "别名不能包含换行或控制字符。"
    };
  }
  if (Array.from(normalized).length > MAX_PEER_ALIAS_LEN) {
    return {
      valid: false,
      normalized,
      message: `别名最多 ${MAX_PEER_ALIAS_LEN} 个字符。`
    };
  }
  return { valid: true, normalized, message: "" };
}

/** 稳定排序已配对电脑列表：星标收藏优先，同组保留原顺序。 */
export function sortComputers(list: ReadonlyArray<Computer>): Computer[] {
  return [...list].sort((a, b) => Number(b.favorite) - Number(a.favorite));
}

/** 判断错误是否表示旧版 Agent 不支持 0.7 中继 IPC 命令（用于静默降级）。 */
export function isRelayUnsupportedError(reason: unknown): boolean {
  if (reason instanceof ControlPlaneError) {
    const codeUpper = String(reason.code).toUpperCase();
    const msgUpper = reason.message.toUpperCase();
    if (codeUpper === "UNSUPPORTED") return true;
    if (msgUpper.includes("UNKNOWN COMMAND") || msgUpper.includes("不支持该命令")) return true;
  } else if (reason && typeof reason === "object") {
    const obj = reason as { code?: unknown; message?: unknown };
    const codeUpper = typeof obj.code === "string" ? obj.code.toUpperCase() : "";
    const msgUpper = typeof obj.message === "string" ? obj.message.toUpperCase() : "";
    if (codeUpper === "UNSUPPORTED" || msgUpper.includes("UNKNOWN COMMAND")) return true;
  }
  return false;
}

/** 格式化探测结果中的连接路径文字。 */
export function formatConnectionPathLabel(path?: "direct" | "relay" | null): string {
  if (path === "direct") return "直连";
  if (path === "relay") return "中继";
  return "";
}

/** 格式化探测返回的对端平台与版本摘要。 */
export function formatProbePeerMeta(platform?: string | null, appVersion?: string | null): string {
  const parts: string[] = [];
  const platLabel = formatPlatformLabel(platform);
  if (platLabel) parts.push(platLabel);
  const ver = typeof appVersion === "string" ? appVersion.trim().replace(/^v/i, "") : "";
  if (ver) parts.push(`v${ver}`);
  return parts.join(" · ");
}

/**
 * 将中继或远程电脑操作异常映射为安全、可执行的中文指引。
 * 绝不回显原始访问密钥、邀请码或底层敏感报文。
 */
export function describeRelayError(
  reason: unknown,
  context: RelayErrorContext
): RelayErrorGuidance {
  let codeRaw = "";
  let messageRaw = "";
  if (reason instanceof ControlPlaneError) {
    codeRaw = String(reason.code).toUpperCase();
    messageRaw = reason.message.toUpperCase();
  } else if (reason && typeof reason === "object") {
    const obj = reason as { code?: unknown; message?: unknown };
    codeRaw = typeof obj.code === "string" ? obj.code.toUpperCase() : "";
    messageRaw = typeof obj.message === "string" ? obj.message.toUpperCase() : "";
  }
  const combined = `${codeRaw} ${messageRaw}`;

  if (combined.includes("PAIR_REQUIRED")) {
    return {
      title: context === "join" ? "邀请已过期或身份不符" : "需要先完成电脑配对",
      actionHint:
        context === "join"
          ? "该一次性邀请可能已过期、已使用或与对方身份不符，请对方重新生成邀请后再试。"
          : "当前电脑尚未建立有效配对信任，请通过局域网或新邀请重新配对。",
      code: "PAIR_REQUIRED"
    };
  }
  if (combined.includes("SECURITY_UNAVAILABLE")) {
    return {
      title: context === "invite" ? "暂无法生成跨网邀请" : "中继或受保护存储未就绪",
      actionHint:
        context === "invite"
          ? "请先在中继设置中保存配置并确认已完成登记，然后再生成邀请。"
          : "请确认本机安全存储可用且已完成中继登记；如已配置请稍候刷新状态核对。",
      code: "SECURITY_UNAVAILABLE"
    };
  }
  if (combined.includes("INVALID_ARGUMENT")) {
    const hintMap: Record<RelayErrorContext, string> = {
      configure: "请核对中继地址（域名或 IPv4:端口）和 64 位小写十六进制访问密钥。",
      disable: "当前操作参数无效，请刷新状态后再试。",
      status: "读取中继状态失败，请刷新重试。",
      invite: "生成邀请失败，请确认中继配置有效。",
      cancel: "取消邀请失败，请刷新核对当前状态。",
      join: "请粘贴完整的 LU7- 一次性邀请码后重试。",
      update: "别名最多 40 个字符且不能包含控制字符。",
      probe: "目标电脑标识无效，请刷新列表后重试。"
    };
    return {
      title: "输入参数不符合要求",
      actionHint: hintMap[context],
      code: "INVALID_ARGUMENT"
    };
  }
  if (combined.includes("TRANSPORT_UNAVAILABLE")) {
    return {
      title: context === "probe" ? "探测失败（不代表已撤销授权）" : "网络连接暂不可用",
      actionHint:
        context === "probe"
          ? "未能联系到该电脑，对方可能已休眠、离线或中继网络波动；可稍后重新探测。"
          : "无法连接自建中继或对端电脑，请检查网络、中继地址和端口是否可达。",
      code: "TRANSPORT_UNAVAILABLE"
    };
  }
  if (context === "probe") {
    return {
      title: "探测失败（不代表已撤销授权）",
      actionHint: "当前未能确认对方在线状态，请稍后重试探测或检查双方网络。",
      code: codeRaw || null
    };
  }
  return {
    title: "操作未完成",
    actionHint: "请先刷新状态核对当前配置，若持续失败请检查本机与中继服务运行情况。",
    code: codeRaw || null
  };
}
