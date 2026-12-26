/**
 * LendUSB 0.8.0 桌面设备自动接入、中继连通性测试与本地更新检查 IPC 封装。
 * 严格对齐 docs/api/desktop-0.8.md：全部参数必填且不附带多余字段，
 * 收藏键严格校验 64 位小写十六进制；更新检查仅只读扫描本机下载目录且不执行安装包。
 */
import type { DeviceCenter, SavedDevice } from "./desktopV5";
import { invokeAgentControlCall } from "./tauriClient";

/** 收藏设备的自动接入运行状态枚举。 */
export type FavoriteAutomationState =
  | "off"
  | "watching"
  | "checking"
  | "waiting"
  | "connected"
  | "stopped"
  | "manual";

/** FAVORITE_AUTOMATION 请求载荷（全部字段必填）。 */
export interface FavoriteAutomationPrefs {
  key: string;
  onStartup: boolean;
  onOnline: boolean;
  autoRecover: boolean;
  allowRelay: boolean;
}

/** RELAY_TEST 返回的独立建连及握手耗时（毫秒）。 */
export interface RelayTestResult {
  latencyMs: number;
}

/** CHECK_UPDATE 返回的发布签名校验状态枚举（缺省按 missing 未验证处理）。 */
export type UpdateSignatureStatus = "valid" | "invalid" | "missing" | "unconfigured";

/** CHECK_UPDATE 返回的本机下载目录安装包信息（verified 仅表示 SHA-256 摘要匹配）。 */
export interface LocalUpdateInfo {
  version: string;
  filename: string;
  verified: boolean;
  notes: string;
  signature?: UpdateSignatureStatus;
}

const KEY_HEX_PATTERN = /^[0-9a-f]{64}$/;

/** 断言收藏键为合法 64 位小写十六进制摘要，禁止传入 IP、端口或设备名。 */
function assertFavoriteKey(key: string): string {
  const clean = key.trim();
  if (!KEY_HEX_PATTERN.test(clean)) {
    throw new Error("无效的收藏设备标识");
  }
  return clean;
}

/**
 * 判断收藏快照是否包含完整的 0.8.0 自动接入字段。
 * 旧版（0.7.1 及以前）缺失这些字段时，前端必须隐藏新选项并保留手动接入。
 */
export function hasFavoriteAutomationFields(
  fav: SavedDevice
): fav is SavedDevice & {
  onStartup: boolean;
  onOnline: boolean;
  allowRelay: boolean;
  automation: FavoriteAutomationState;
} {
  return (
    typeof fav.onStartup === "boolean" &&
    typeof fav.onOnline === "boolean" &&
    typeof fav.allowRelay === "boolean" &&
    typeof fav.automation === "string"
  );
}

/** LendUSB 0.8.0 新增桌面 IPC 调用集。 */
export const desktopV8 = {
  /** 更新收藏设备的四个独立自动接入开关，返回完整 DeviceCenter 快照（不直接发起接入）。 */
  setAutomation: (prefs: FavoriteAutomationPrefs) =>
    invokeAgentControlCall<DeviceCenter>("FAVORITE_AUTOMATION", {
      key: assertFavoriteKey(prefs.key),
      onStartup: prefs.onStartup,
      onOnline: prefs.onOnline,
      autoRecover: prefs.autoRecover,
      allowRelay: prefs.allowRelay
    }),
  /** 停止该收藏设备当前的自动尝试，保留收藏与偏好，不断开已连接设备。 */
  cancelAutomation: (key: string) =>
    invokeAgentControlCall<DeviceCenter>("CANCEL_AUTOMATION", {
      key: assertFavoriteKey(key)
    }),
  /** 使用已配置的中继服务器与密钥执行独立认证握手测试，不生成邀请。 */
  relayTest: () => invokeAgentControlCall<RelayTestResult>("RELAY_TEST", {}),
  /** 仅只读检查系统下载目录中的更新安装包信息，不联网下载也不执行安装包。 */
  checkUpdate: () => invokeAgentControlCall<LocalUpdateInfo | null>("CHECK_UPDATE", {})
};
