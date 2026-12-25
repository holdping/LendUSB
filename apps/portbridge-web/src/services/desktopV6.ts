/**
 * PortBridge 0.6.0 跨平台扩展 IPC 适配器。
 * CONFIGURE_ROLES 仅限 Linux 主窗口经用户明确确认与系统授权后调用，不接受额外字段。
 */
import { ControlPlaneError } from "../types/controlPlane";
import { invokeAgentControlCall } from "./tauriClient";

/** Linux 角色安装/修复请求参数（两项至少选一）。 */
export interface ConfigureRolesRequest {
  share: boolean;
  connect: boolean;
}

/** 0.6.0 原生控制命令边界封装。 */
export const desktopV6 = {
  configureRoles: (request: ConfigureRolesRequest) => {
    const share = Boolean(request.share);
    const connect = Boolean(request.connect);
    if (!share && !connect) {
      return Promise.reject(
        new ControlPlaneError(
          "INVALID_ARGUMENT",
          false,
          "role-none-selected",
          "请至少选择共享或接入角色中的一项。"
        )
      );
    }
    return invokeAgentControlCall<boolean>("CONFIGURE_ROLES", { share, connect });
  }
};
