/**
 * LendUSB 0.9.0 后台系统服务与无人值守自动共享纯逻辑模块。
 * 负责 64 位小写 hex 规则标识校验、六种设备状态语义映射、
 * Windows/Linux 未安装引导文案、旧版不支持错误判定以及服务操作错误引导。
 */
import type { ServiceDeviceState } from "../services/desktopV9";
import { ControlPlaneError, type Platform } from "../types/controlPlane";
import { describeControlError, type ErrorGuidance } from "./liveUx";

/** 规则/候选设备状态展示元信息。 */
export interface ServiceStateMeta {
  label: string;
  tone: "ok" | "accent" | "ready" | "warn" | "neutral";
}

/** 平台对应的系统服务手动安装引导信息。 */
export interface ServiceInstallGuide {
  command: string;
  summary: string;
}

/** 后台系统服务当前运行态的界面语义元数据（单一事实源）。 */
export interface ServiceRunStateMeta {
  isStandalone: boolean;
  isIndeterminate: boolean;
  installLabel: string;
  runLabel: string;
  runTone: "ok" | "warn";
  modeLabel: string;
  showInstallGuide: boolean;
  showControls: boolean;
  showRules: boolean;
  alertDetail: string;
}

/** 桌面退出时对共享会话影响的统一语义枚举。 */
export type ServiceExitPolicy = "desktop" | "service_running" | "service_indeterminate";

const RULE_ID_PATTERN = /^[0-9a-f]{64}$/;

/** 严格校验规则或候选设备 id 是否为 64 位小写十六进制。 */
export function isValidServiceRuleId(id: string): boolean {
  return RULE_ID_PATTERN.test(id.trim());
}

/** 将服务规则/候选设备状态映射为简洁中文标签与语义色。 */
export function formatServiceDeviceState(state: ServiceDeviceState): ServiceStateMeta {
  switch (state) {
    case "available":
      return { label: "可共享", tone: "ready" };
    case "shared":
      return { label: "已共享", tone: "accent" };
    case "attached":
      return { label: "使用中", tone: "ok" };
    case "offline":
      return { label: "已拔出", tone: "warn" };
    case "paused":
      return { label: "已暂停", tone: "warn" };
    case "blocked":
      return { label: "已阻止", tone: "neutral" };
  }
}

/**
 * 返回跨平台系统服务安装命令与准确权限说明。
 * Windows 需完整退出桌面并在默认安装目录以管理员执行（独立身份需重新配对）；
 * Linux 需完整退出桌面并由普通用户执行（使用非 root 账户）。
 */
export function getServiceInstallGuide(platform?: Platform | string | null): ServiceInstallGuide {
  if (platform === "WINDOWS") {
    return {
      command: ".\\lendusb.exe service install",
      summary:
        "请先完整退出桌面程序，然后以管理员身份打开终端，在默认安装目录执行下方命令（服务使用独立身份，安装后需重新配对并授权；后续服务管理同样需要管理员权限）。"
    };
  }
  if (platform === "LINUX") {
    return {
      command: "lendusb service install",
      summary:
        "请先完整退出桌面程序，然后由普通用户在终端执行下方命令（使用指定的非 root 账户运行，不要用 root 启动桌面）。"
    };
  }
  return {
    command: "",
    summary: "当前平台暂不支持后台系统服务，继续使用桌面模式即可。"
  };
}

/** 从未知错误中提取大写的 IPC 错误码与消息。 */
function extractErrorParts(reason: unknown): { code: string; message: string } {
  if (reason instanceof ControlPlaneError) {
    return {
      code: String(reason.code).toUpperCase(),
      message: reason.message.toUpperCase()
    };
  }
  if (reason && typeof reason === "object") {
    const obj = reason as { code?: unknown; message?: unknown };
    return {
      code: typeof obj.code === "string" ? obj.code.toUpperCase() : "",
      message: typeof obj.message === "string" ? obj.message.toUpperCase() : ""
    };
  }
  return { code: "", message: "" };
}

/** 判断错误是否为 SERVICE_UNAVAILABLE（后台系统服务暂不可达或未响应）。 */
export function isServiceUnavailableError(reason: unknown): boolean {
  return extractErrorParts(reason).code === "SERVICE_UNAVAILABLE";
}

/** 判断错误是否表示旧版 Agent 尚未实现 0.9.0 服务命令（用于静默兼容回退）。 */
export function isServiceUnsupportedError(reason: unknown): boolean {
  const { code, message } = extractErrorParts(reason);
  if (code === "UNSUPPORTED") return true;
  if (message.includes("UNKNOWN COMMAND") || message.includes("不支持该命令")) return true;
  return false;
}

/**
 * 解析后台系统服务当前运行态元信息：
 * 1. 未注册开机服务但独立前台服务正在运行（如 Linux lendusb serve / Compose）时，
 *    仅展示「独立服务运行中」与「未注册开机服务」，开放规则/候选操作并隐藏安装引导与启停控件；
 * 2. 已安装或托管但 running=false 时，若 reason 提示权限、未响应或版本不一致，
 *    严禁断言「已停止」，改为准确待核对文案。
 */
export function getServiceRunStateMeta(snapshot: {
  installed: boolean;
  running: boolean;
  managed: boolean;
  autoStart: boolean;
  reason: string;
}): ServiceRunStateMeta {
  if (!snapshot.installed && snapshot.running) {
    return {
      isStandalone: true,
      isIndeterminate: false,
      installLabel: "未注册开机服务",
      runLabel: "独立服务运行中",
      runTone: "ok",
      modeLabel: "服务模式（退出桌面不中断）",
      showInstallGuide: false,
      showControls: false,
      showRules: true,
      alertDetail: ""
    };
  }

  if (!snapshot.installed && !snapshot.running && !snapshot.managed) {
    return {
      isStandalone: false,
      isIndeterminate: false,
      installLabel: "未安装",
      runLabel: "未启用",
      runTone: "warn",
      modeLabel: "桌面模式",
      showInstallGuide: true,
      showControls: false,
      showRules: false,
      alertDetail: ""
    };
  }

  if (snapshot.running) {
    return {
      isStandalone: false,
      isIndeterminate: false,
      installLabel: "已配置",
      runLabel: "运行中",
      runTone: "ok",
      modeLabel: snapshot.managed ? "服务模式（退出桌面不中断）" : "桌面模式",
      showInstallGuide: false,
      showControls: snapshot.installed,
      showRules: true,
      alertDetail: ""
    };
  }

  const reason = snapshot.reason || "";
  const hasPerm = /权限|无权|permission|access\s*denied|eacces|eperm/i.test(reason);
  const hasUnresponsive = /未响应|不可达|不可用|超时|unavailable|timeout|timed?\s*out/i.test(reason);
  const hasMismatch = /版本不同|版本不一致|mismatch/i.test(reason);
  const isIndeterminate = hasPerm || hasUnresponsive || hasMismatch;

  let runLabel = "已停止";
  if (isIndeterminate) {
    if (hasPerm && hasUnresponsive) {
      runLabel = "未响应或无权限（待核对）";
    } else if (hasPerm) {
      runLabel = "权限受限（待核对）";
    } else if (hasMismatch) {
      runLabel = "版本不一致（待核对）";
    } else {
      runLabel = "暂未响应（待核对）";
    }
  }

  const alertDetail = isIndeterminate
    ? snapshot.installed
      ? "后台系统服务当前无法确认是否运行（暂未响应、权限不足或版本不一致）。即使下方规则列表为空，也不代表已配置的自动共享规则被删除；请先排查并点击「刷新服务状态」，确认未运行时可尝试点击「启动服务」。"
      : "独立后台服务当前无法确认是否运行（暂未响应、权限不足或版本不一致）。即使下方规则列表为空，也不代表已配置的自动共享规则被删除；请排查服务进程与权限后点击「刷新服务状态」。"
    : snapshot.installed
      ? "后台系统服务已停止。即使下方规则列表为空，也不代表已配置的自动共享规则被删除；可点击「启动服务」恢复后再次核对。"
      : "独立后台服务已停止。即使下方规则列表为空，也不代表已配置的自动共享规则被删除；请检查独立服务进程后点击「刷新服务状态」核对。";

  return {
    isStandalone: false,
    isIndeterminate,
    installLabel: snapshot.installed ? "已配置" : "未注册开机服务",
    runLabel,
    runTone: "warn",
    modeLabel: snapshot.managed
      ? isIndeterminate
        ? "服务模式（待核对）"
        : "服务模式（未运行）"
      : "桌面模式",
    showInstallGuide: false,
    showControls: snapshot.installed,
    showRules: true,
    alertDetail
  };
}

/** 依据服务快照推导统一退出语义（托管且未确认运行时不承诺保留或结束）。 */
export function getServiceExitPolicy(
  snapshot?: { managed: boolean; running: boolean } | null
): ServiceExitPolicy {
  if (!snapshot || !snapshot.managed) {
    return "desktop";
  }
  return snapshot.running ? "service_running" : "service_indeterminate";
}

/** 按页面位置输出一致的退出说明，防止各视图对服务模式与桌面模式产生矛盾承诺。 */
export function getServiceExitSummary(
  policy: ServiceExitPolicy,
  scope: "sidebar" | "share" | "security" | "status_detail" | "status_notice"
): string {
  if (policy === "service_running") {
    switch (scope) {
      case "sidebar":
        return "服务模式：退出不中断共享";
      case "share":
        return "默认强制加密与按设备授权。当前使用后台系统服务模式，退出桌面不会中断共享；暂停安全共享不会撤销已有系统绑定。";
      case "security":
        return "当前使用后台系统服务模式，退出桌面不会中断共享；暂停不会撤销已有系统绑定，自动共享也不会自动批准新连接。";
      case "status_detail":
        return "关窗后在托盘运行；当前使用后台系统服务模式，退出桌面不会中断共享。";
      case "status_notice":
        return "默认强制加密与按设备授权。当前为后台系统服务模式，退出桌面不会中断共享";
    }
  }

  if (policy === "service_indeterminate") {
    switch (scope) {
      case "sidebar":
        return "服务状态待核对，请查看运行状态";
      case "share":
        return "默认强制加密与按设备授权。后台服务当前未确认运行，退出桌面后的共享状态以服务实际状态为准；暂停安全共享不会撤销已有系统绑定。";
      case "security":
        return "后台服务当前未确认运行，退出桌面后的共享状态以服务实际状态为准；暂停不会撤销已有系统绑定，请前往「运行状态」核对。";
      case "status_detail":
        return "关窗后在托盘运行。后台服务当前未确认运行，退出桌面后的共享状态以服务实际状态为准。";
      case "status_notice":
        return "默认强制加密与按设备授权。后台服务当前未确认运行，退出桌面后的共享状态以服务实际状态为准";
    }
  }

  switch (scope) {
    case "sidebar":
      return "退出会结束加密隧道";
    case "share":
      return "默认强制加密与按设备授权。暂停安全共享不会撤销已有系统绑定，退出会结束加密隧道。";
    case "security":
      return "退出会结束加密隧道；暂停不会撤销已有系统绑定，如需恢复连接请重新打开 LendUSB。";
    case "status_detail":
      return "关窗后在托盘运行。右键托盘图标可退出，退出会结束加密隧道（系统共享登记仍保留）。";
    case "status_notice":
      return "默认强制加密与按设备授权。关闭窗口不会停止托盘服务，退出会结束加密隧道";
  }
}

/** 将服务状态读取、启停控制及无人值守规则写入异常映射为可执行恢复建议。 */
export function describeServiceError(
  reason: unknown,
  context: "status" | "control" | "rule"
): ErrorGuidance {
  const base = describeControlError(reason, {
    readOnly: context === "status",
    source: "local"
  });
  const codeRaw = extractErrorParts(reason).code;

  if (codeRaw === "PERMISSION_DENIED") {
    return {
      ...base,
      title: base.title || "权限不足",
      actionHint:
        context === "control"
          ? "Windows 系统服务管理需要管理员权限；Linux 请确认当前非 root 用户具备服务控制权限。"
          : "当前账户无权修改无人值守自动共享规则，请确认运行身份与权限后再试。"
    };
  }
  if (codeRaw === "SERVICE_UNAVAILABLE") {
    return {
      ...base,
      title: base.title || "后台系统服务未响应",
      actionHint:
        context === "status"
          ? "后台服务暂未响应或无权访问（不代表已配置的规则被删除）。仍可在「运行状态」点击「刷新服务状态」核对，或检查当前账户权限与服务版本。"
          : "未能联系到后台系统服务，请检查服务状态、当前账户权限（Windows 需管理员）与版本后再刷新核对。"
    };
  }
  if (codeRaw === "VERSION_MISMATCH") {
    return {
      ...base,
      title: base.title || "服务版本不一致",
      actionHint: "命令行、桌面与后台服务版本不同，请更新全部组件并重启服务后再试。"
    };
  }
  if (codeRaw === "TRANSPORT_UNAVAILABLE") {
    return {
      ...base,
      title: base.title || "后台系统服务未响应",
      actionHint:
        context === "status"
          ? "暂时无法读取系统服务状态（不代表已配置的规则被删除）。服务停止期间仍可打开本页，可稍后点击「刷新」重试。"
          : "未能联系到后台系统服务，请先点击「刷新」核对服务真实状态后再操作。"
    };
  }
  if (codeRaw === "DEVICE_GONE") {
    return {
      ...base,
      title: base.title || "设备或规则已变化",
      actionHint: "设备已拔出或标识变更，请刷新服务状态后重新确认目标设备。"
    };
  }
  if (codeRaw === "INVALID_ARGUMENT") {
    return {
      ...base,
      title: base.title || "请求参数无效",
      actionHint: "请刷新服务状态后重试，若持续失败请保留诊断编号排查。"
    };
  }
  return base;
}
