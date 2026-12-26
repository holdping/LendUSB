/**
 * LendUSB 0.4.0 Windows 安全共享前端辅助逻辑模块。
 * 集中处理版本门槛、配对码校验、安全错误码映射、脱敏展示、中文操作记录与倒计时格式化。
 * 所有判定仅作界面展示与操作引导，实际加密、隔离与授权裁决均以本地 Agent 为准。
 */
import type { AccessPolicy, DeviceAccess, SecurityStatus } from "../services/desktopV4";
import type { UsbDevice } from "../services/desktopAgent";
import type { TauriAgentIpcStatus } from "../services/tauriClient";
import { ControlPlaneError } from "../types/controlPlane";
import { describeControlError } from "./liveUx";
import { isSecurityEnabledV6, parsePlatformSemver } from "./platformUx";

/** 语义化安全错误分类，驱动界面展示对应的可操作引导。 */
export type SecurityErrorKind =
  | "PAIR_REQUIRED"
  | "APPROVAL_REQUIRED"
  | "APPROVAL_EXPIRED"
  | "SECURITY_UNAVAILABLE"
  | "GUARD_UNAVAILABLE"
  | "PAIR_CODE_INVALID"
  | "PAIR_EXPIRED"
  | "SHARING_PAUSED"
  | "ACCESS_DENIED"
  | "OTHER";

/** 结构化安全错误指引结果。 */
export interface SecurityErrorInfo {
  kind: SecurityErrorKind;
  title: string;
  actionHint: string;
  code: string | null;
  detailId: string | null;
  retryable: boolean;
  canRequestPair: boolean;
  shouldWaitManualRetry: boolean;
  isSecurityUnavailable: boolean;
}

/** 解析版本号前缀为 [major, minor, patch]；无效输入返回 null。 */
export function parseSemver(raw?: string | null): [number, number, number] | null {
  return parsePlatformSemver(raw);
}

/** 判断版本号是否 >= 0.4.0。 */
export function isAtLeastV04(raw?: string | null): boolean {
  const parsed = parseSemver(raw);
  if (!parsed) return false;
  const [major, minor] = parsed;
  return major > 0 || minor >= 4;
}

/** 复用跨平台能力矩阵：支持 Windows 0.4+、Linux 0.6+ 以及显式上报 secureAgent=true 的端。 */
export function isSecurityEnabled(
  status?: Pick<TauriAgentIpcStatus, "platform" | "appVersion" | "secureAgent"> | null,
  fallbackVersion?: string
): boolean {
  return isSecurityEnabledV6(status, fallbackVersion);
}

/** 判断对端是否为已知的 0.3 及以前版本；未知或缺失版本返回 false 避免武断判旧。 */
export function isLegacyPeerForSecurity(
  localVersion: string,
  remoteVersion?: string | null,
  enabled?: boolean
): boolean {
  const active = enabled ?? isAtLeastV04(localVersion);
  if (!active) return false;
  const remote = parseSemver(remoteVersion);
  if (!remote) return false;
  return remote[0] === 0 && remote[1] < 4;
}

/** 配对码严格限定为 6 位 ASCII 数字。 */
export function isValidPairingCode(code: string): boolean {
  return /^\d{6}$/.test(code);
}

/** 计算距过期时间戳的剩余整秒数（下限为 0）。 */
export function resolvePendingCountdown(expiresAtMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000));
}

/** 格式化临时配对码倒计时文本。 */
export function formatCountdown(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "已过期";
  return `${Math.ceil(seconds)} 秒`;
}

/** 严格按本机 Unix 毫秒截止时间计算剩余整秒数；缺失或非法时间返回 null，绝不伪造倒计时。 */
export function resolveDeadlineRemaining(
  expiresAtMs: number | null | undefined,
  nowMs: number
): number | null {
  if (typeof expiresAtMs !== "number" || !Number.isFinite(expiresAtMs) || expiresAtMs <= 0) {
    return null;
  }
  return Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000));
}

/** 计算临时码的权威截止时间：后端提供 codeExpiresAtMs 时以其为准，仅旧 Agent 缺省时回退内存态。 */
export function getEffectiveCodeExpiresAt(
  status: SecurityStatus | null | undefined,
  host: string,
  openCodes: Record<string, { code: string; expiresAt: number }>
): number | null {
  if (status && "codeExpiresAtMs" in status) {
    if (
      status.codeHost === host &&
      typeof status.codeExpiresAtMs === "number" &&
      Number.isFinite(status.codeExpiresAtMs) &&
      status.codeExpiresAtMs > 0
    ) {
      return status.codeExpiresAtMs;
    }
    return null;
  }
  if (status && "codeHost" in status && status.codeHost !== host) {
    return null;
  }
  const local = openCodes[host];
  return local && Number.isFinite(local.expiresAt) && local.expiresAt > 0 ? local.expiresAt : null;
}

/** 返回未过期的配对申请或有效临时码主机列表（旧 Agent 无时间戳时保留）。 */
export function getActivePairingHosts(
  status: SecurityStatus | null | undefined,
  openCodes: Record<string, { code: string; expiresAt: number }> = {},
  nowMs: number = Date.now()
): string[] {
  if (!status) return [];
  const list: string[] = [];
  for (const host of status.pairing) {
    const exp = status.pairingExpiresAtMs?.[host];
    const rem = resolveDeadlineRemaining(exp, nowMs);
    if (rem === null || rem > 0) {
      list.push(host);
    }
  }
  if ("codeExpiresAtMs" in status) {
    if (status.codeHost) {
      const rem = resolveDeadlineRemaining(status.codeExpiresAtMs, nowMs);
      if (rem !== null && rem > 0) list.push(status.codeHost);
    }
  } else {
    const backendCodeHost = "codeHost" in status ? status.codeHost ?? null : undefined;
    for (const [host, item] of Object.entries(openCodes)) {
      if (item.expiresAt > nowMs && (backendCodeHost === undefined || backendCodeHost === host)) {
        list.push(host);
      }
    }
  }
  return Array.from(new Set(list));
}

/** 返回未过期的 USB 接入审批项（旧 Agent 缺失 expiresAtMs 时保留）。 */
export function getActivePendingItems(
  status: SecurityStatus | null | undefined,
  nowMs: number = Date.now()
): DeviceAccess[] {
  if (!status) return [];
  return status.pending.filter((item) => {
    const rem = resolveDeadlineRemaining(item.expiresAtMs, nowMs);
    return rem === null || rem > 0;
  });
}

/** 判断是否存在任意需要每秒刷新倒计时的绝对截止时间。 */
export function hasAnyActiveSecurityDeadline(
  status: SecurityStatus | null | undefined,
  openCodes: Record<string, { code: string; expiresAt: number }>
): boolean {
  if (Object.keys(openCodes).length > 0) return true;
  if (!status) return false;
  if (typeof status.codeExpiresAtMs === "number" && Number.isFinite(status.codeExpiresAtMs)) {
    return true;
  }
  if (status.pairingExpiresAtMs && Object.values(status.pairingExpiresAtMs).some((v) => typeof v === "number")) {
    return true;
  }
  if (status.pending.some((item) => typeof item.expiresAtMs === "number")) {
    return true;
  }
  return status.peers.some(
    (peer) => peer.onceExpiresAtMs && Object.values(peer.onceExpiresAtMs).some((v) => typeof v === "number")
  );
}

/** 统计当前需要用户立即处理的未过期配对申请、有效临时码与设备接入审批总数。 */
export function getPendingActionCount(
  status?: SecurityStatus | null,
  nowMs: number = Date.now(),
  openCodes: Record<string, { code: string; expiresAt: number }> = {}
): number {
  if (!status) return 0;
  return getActivePairingHosts(status, openCodes, nowMs).length + getActivePendingItems(status, nowMs).length;
}

/** 将长证书指纹缩写为首 8 尾 8 便于核对，完整值通过 title 或复制获取。 */
export function formatFingerprint(fp: string): string {
  const clean = fp.trim();
  if (clean.length <= 20) return clean;
  return `${clean.slice(0, 8)}…${clean.slice(-8)}`;
}

/** 将设备授权策略值映射为清晰中文。 */
export function formatPolicyLabel(policy: AccessPolicy): string {
  switch (policy) {
    case "ask":
      return "每次询问";
    case "once":
      return "仅本次（60 秒）";
    case "always":
      return "始终允许";
    case "deny":
      return "拒绝";
  }
}

/** 常见安全事件动作枚举到中文描述映射表（忽略大小写与连字符差异）。 */
const EVENT_ACTION_LABELS: Record<string, string> = {
  pair_request: "收到配对申请",
  pair_requested: "收到配对申请",
  pair_open: "已生成临时配对码",
  pair_opened: "已生成临时配对码",
  pair_cancel: "已拒绝或取消配对",
  pair_cancelled: "已拒绝或取消配对",
  pair_canceled: "已拒绝或取消配对",
  pair_reject: "已拒绝配对申请",
  pair_rejected: "已拒绝配对申请",
  pair_connect: "已完成设备配对",
  paired: "已完成设备配对",
  pair_ok: "已完成设备配对",
  pair_success: "已完成设备配对",
  pair_failed: "配对未通过",
  pair_expired: "配对码已过期",
  approval_required: "等待授权审批",
  approval_requested: "申请接入设备",
  access_request: "申请接入设备",
  claim_pending: "申请接入设备",
  pending: "申请接入设备",
  access_approved: "已同意接入",
  approve: "已同意接入",
  approved: "已同意接入",
  allow: "已同意接入",
  allowed: "已同意接入",
  once: "已允许仅本次接入",
  access_denied: "已拒绝接入",
  deny: "已拒绝接入",
  denied: "已拒绝接入",
  claim: "已建立加密连接",
  session_open: "已建立加密连接",
  session_started: "已建立加密连接",
  connected: "已建立加密连接",
  attached: "已建立加密连接",
  end_session: "已断开加密连接",
  session_end: "已断开加密连接",
  session_ended: "已断开加密连接",
  disconnect: "已断开加密连接",
  disconnected: "已断开加密连接",
  release: "已断开加密连接",
  released: "已断开加密连接",
  set_policy: "已更新授权策略",
  policy_set: "已更新授权策略",
  policy_changed: "已更新授权策略",
  policy_updated: "已更新授权策略",
  revoke_peer: "已撤销电脑信任",
  peer_revoked: "已撤销电脑信任",
  revoke: "已撤销电脑信任",
  revoked: "已撤销电脑信任",
  pause_sharing: "已暂停安全共享",
  sharing_paused: "已暂停安全共享",
  pause: "已暂停安全共享",
  paused: "已暂停安全共享",
  resume_sharing: "已恢复安全共享",
  sharing_resumed: "已恢复安全共享",
  resume: "已恢复安全共享",
  resumed: "已恢复安全共享",
  autostart_on: "已开启登录自启",
  autostart_enabled: "已开启登录自启",
  autostart_off: "已关闭登录自启",
  autostart_disabled: "已关闭登录自启",
  set_autostart: "已更新登录自启",
  guard_unavailable: "端口隔离不可用",
  guard_lost: "端口隔离不可用",
  security_unavailable: "安全通道不可用",
  security_error: "安全通道异常",
  error: "安全通道异常"
};

/** 将连接记录中的 action 字段转换为清晰中文，未知值保留原文便于排查。 */
export function formatSecurityEventAction(action: string): string {
  const clean = action.trim();
  if (!clean) return "安全事件";
  if (/[\u4e00-\u9fff]/.test(clean)) return clean;
  const key = clean.toLowerCase().replace(/-/g, "_");
  return EVENT_ACTION_LABELS[key] ?? `安全事件（${clean}）`;
}

/** 将 Unix 秒时间戳格式化为本地 MM-DD HH:mm:ss。 */
export function formatSecurityEventTime(unixSeconds: number): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return "时间未知";
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return "时间未知";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 按后端返回的 codeHost 字段对账内存临时配对码；旧响应不含该字段时保留现有态。 */
export function reconcileOpenCodes<T>(
  openCodes: Record<string, T>,
  snapshot: { codeHost?: string | null }
): Record<string, T> {
  if (!("codeHost" in snapshot)) return openCodes;
  const activeHost = snapshot.codeHost ?? null;
  const keys = Object.keys(openCodes);
  if (keys.length === 0) return openCodes;
  if (!activeHost) return {};
  if (keys.length === 1 && keys[0] === activeHost) return openCodes;
  return activeHost in openCodes ? { [activeHost]: openCodes[activeHost] } : {};
}

/** 从错误对象中提取规范化后的安全语义错误码；仅在 remote 上下文把 PERMISSION_DENIED 归为远端拒绝。 */
export function extractSecurityErrorKind(
  reason: unknown,
  options?: { remote?: boolean }
): SecurityErrorKind {
  let haystack = "";
  let code = "";
  if (reason instanceof ControlPlaneError) {
    code = reason.code;
    haystack = `${reason.code} ${reason.message} ${reason.detailId}`;
  } else if (reason && typeof reason === "object") {
    const obj = reason as { code?: unknown; message?: unknown; detailId?: unknown };
    if (typeof obj.code === "string") code = obj.code;
    haystack = [obj.code, obj.message, obj.detailId]
      .filter((v): v is string => typeof v === "string")
      .join(" ");
  } else if (typeof reason === "string") {
    haystack = reason;
  }

  const upper = haystack.toUpperCase();
  if (upper.includes("PAIR_REQUIRED")) return "PAIR_REQUIRED";
  if (upper.includes("APPROVAL_EXPIRED")) return "APPROVAL_EXPIRED";
  if (upper.includes("APPROVAL_REQUIRED")) return "APPROVAL_REQUIRED";
  if (upper.includes("GUARD_UNAVAILABLE")) return "GUARD_UNAVAILABLE";
  if (upper.includes("SECURITY_UNAVAILABLE")) return "SECURITY_UNAVAILABLE";
  if (upper.includes("PAIR_EXPIRED")) return "PAIR_EXPIRED";
  if (upper.includes("PAIR_CODE_INVALID") || upper.includes("PAIR_INVALID")) return "PAIR_CODE_INVALID";
  if (upper.includes("SHARING_PAUSED")) return "SHARING_PAUSED";
  /* 续接同时包含本机工具调用。兼容旧版 PortBridge 与新版 LendUSB 提权提示，避免误报远端拒绝。 */
  if (
    code === "PERMISSION_DENIED" &&
    (haystack.includes("请以管理员身份重新打开 PortBridge") ||
      haystack.includes("请以管理员身份重新打开 LendUSB"))
  ) {
    return "OTHER";
  }
  if (
    upper.includes("ACCESS_DENIED") ||
    haystack.includes("共享电脑已拒绝") ||
    haystack.includes("共享端拒绝") ||
    haystack.includes("已关联其他证书") ||
    (options?.remote === true && code.toUpperCase() === "PERMISSION_DENIED")
  ) {
    return "ACCESS_DENIED";
  }
  return "OTHER";
}

/** 将 Agent 返回的安全错误转换为可读标题、可执行引导及流程标志。 */
export function describeSecurityError(
  reason: unknown,
  options?: { remote?: boolean; readOnly?: boolean; source?: "local" | "ports" | "remote" }
): SecurityErrorInfo {
  const kind = extractSecurityErrorKind(reason, options);
  const rawObj =
    reason && typeof reason === "object"
      ? (reason as { code?: unknown; detailId?: unknown; message?: unknown; retryable?: unknown })
      : null;
  const code = typeof rawObj?.code === "string" ? rawObj.code : null;
  const detailId = typeof rawObj?.detailId === "string" ? rawObj.detailId : null;
  const rawMessage = typeof rawObj?.message === "string" ? rawObj.message : "";

  switch (kind) {
    case "PAIR_REQUIRED":
      return {
        kind,
        title: "需要先完成配对",
        actionHint:
          "该电脑尚未与本机建立信任。请主动申请配对，在对方「安全管理」同意后输入 6 位配对码完成验证，再重新查找设备；不会自动退回明文。",
        code: code ?? "PAIR_REQUIRED",
        detailId,
        retryable: false,
        canRequestPair: true,
        shouldWaitManualRetry: false,
        isSecurityUnavailable: false
      };
    case "APPROVAL_REQUIRED":
      return {
        kind,
        title: "等待对方同意接入（旧版主机）",
        actionHint:
          "接入申请已发送到共享电脑。请等待对方在「安全管理」中同意后再次手动点击「接入到本机」，无需重新扫描或查找；建议两端更新至 0.4.1 以支持同意后自动接入。",
        code: code ?? "APPROVAL_REQUIRED",
        detailId,
        retryable: true,
        canRequestPair: false,
        shouldWaitManualRetry: true,
        isSecurityUnavailable: false
      };
    case "APPROVAL_EXPIRED":
      return {
        kind,
        title: "授权等待已超时",
        actionHint:
          "本次接入申请已超过 120 秒或已失效。请确认共享电脑在线后重新手动点击接入；本机不会自动重放请求。",
        code: code ?? "APPROVAL_EXPIRED",
        detailId,
        retryable: false,
        canRequestPair: false,
        shouldWaitManualRetry: false,
        isSecurityUnavailable: false
      };
    case "SECURITY_UNAVAILABLE":
      return {
        kind,
        title: "安全共享服务暂不可用",
        actionHint:
          "请检查安全监听状态、本机防火墙与端口隔离是否正常，可前往「安全管理」查看详情后重试；不会自动退回明文。",
        code: code ?? "SECURITY_UNAVAILABLE",
        detailId,
        retryable: false,
        canRequestPair: false,
        shouldWaitManualRetry: false,
        isSecurityUnavailable: true
      };
    case "GUARD_UNAVAILABLE":
      return {
        kind,
        title: "本机共享端口隔离未就绪",
        actionHint:
          "当前不能新建本机共享，避免绕过加密保护；仍可接入远端设备或撤销现有授权。请重启或修复服务后再试。",
        code: code ?? "GUARD_UNAVAILABLE",
        detailId,
        retryable: false,
        canRequestPair: false,
        shouldWaitManualRetry: false,
        isSecurityUnavailable: true
      };
    case "PAIR_CODE_INVALID":
      return {
        kind,
        title: "配对码不正确",
        actionHint: "请核对共享电脑临时显示的 6 位数字配对码后重试；多次失败可在对方重新同意生成新码。",
        code: code ?? "PAIR_CODE_INVALID",
        detailId,
        retryable: false,
        canRequestPair: true,
        shouldWaitManualRetry: false,
        isSecurityUnavailable: false
      };
    case "PAIR_EXPIRED":
      return {
        kind,
        title: "配对码已过期",
        actionHint: "临时配对码有效期为 120 秒。请在共享电脑重新点击同意生成新配对码后再验证。",
        code: code ?? "PAIR_EXPIRED",
        detailId,
        retryable: false,
        canRequestPair: true,
        shouldWaitManualRetry: false,
        isSecurityUnavailable: false
      };
    case "SHARING_PAUSED":
      return {
        kind,
        title: "对方已暂停安全共享",
        actionHint: "共享电脑当前已暂停接受新的加密连接，请在对方恢复安全共享后再手动查找或接入。",
        code: code ?? "SHARING_PAUSED",
        detailId,
        retryable: true,
        canRequestPair: false,
        shouldWaitManualRetry: true,
        isSecurityUnavailable: false
      };
    case "ACCESS_DENIED": {
      const certConflict = rawMessage.includes("已关联其他证书");
      return {
        kind,
        title: certConflict ? "该地址已关联其他证书" : "对方已拒绝访问",
        actionHint: certConflict
          ? "目标地址的电脑身份与本机已登记记录不一致。请先在「安全管理」核对并移除旧电脑记录后再重新配对。"
          : "共享电脑已拒绝此设备的访问。如需使用该设备，请联系共享电脑在「安全管理」中调整授权策略后再手动尝试。",
        code: code ?? "ACCESS_DENIED",
        detailId,
        retryable: false,
        canRequestPair: false,
        shouldWaitManualRetry: false,
        isSecurityUnavailable: false
      };
    }
    case "OTHER": {
      const fallback = describeControlError(reason, {
        readOnly: options?.readOnly,
        source: options?.source
      });
      return {
        kind,
        title: fallback.title,
        actionHint: fallback.actionHint,
        code: fallback.code,
        detailId: fallback.detailId,
        retryable: fallback.retryable,
        canRequestPair: false,
        shouldWaitManualRetry: false,
        isSecurityUnavailable: false
      };
    }
  }
}

/** 结合本机设备快照为授权记录解析设备名称，缺失时退回接口编号或短 ID。 */
export function resolveSecurityDeviceName(
  deviceId: string,
  fallbackName?: string,
  fallbackBusid?: string,
  localDevices?: UsbDevice[] | null
): string {
  if (fallbackName && fallbackName.trim()) return fallbackName.trim();
  const matched = localDevices?.find((item) => item.id === deviceId);
  if (matched) return matched.name;
  if (fallbackBusid && fallbackBusid.trim()) return `接口 ${fallbackBusid.trim()}`;
  return `设备 ${deviceId.slice(0, 8)}`;
}

/** 策略子行副文案优先显示本机匹配的接口编号，无匹配时回退缩写后的设备摘要。 */
export function resolveSecurityDeviceSubLabel(
  deviceId: string,
  localDevices?: UsbDevice[] | null
): string {
  const matched = localDevices?.find((item) => item.id === deviceId);
  if (matched?.busid) return `接口 ${matched.busid}`;
  return `标识 ${formatFingerprint(deviceId)}`;
}

/** 构造可供 getDeviceRiskHints 识别的最小 UsbDevice 视图，用于待审批设备风险提醒。 */
export function toRiskProbeDevice(access: DeviceAccess, localDevices?: UsbDevice[] | null): UsbDevice {
  const matched = localDevices?.find((item) => item.id === access.id);
  if (matched) return matched;
  return {
    id: access.id,
    name: access.name || access.busid || access.id,
    busid: access.busid,
    vidPid: "",
    allowed: true,
    forced: false,
    state: "available",
    client: null
  };
}
