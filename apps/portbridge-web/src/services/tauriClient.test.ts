/**
 * Tauri v2 桥接辅助函数在非桌面 WebView 环境下的降级行为单元测试
 */
import { describe, expect, it } from "vitest";
import {
  getTauriAgentStatus,
  getTauriRuntimeInfo,
  invokeAgentControlCall,
  isTauriEnvironment
} from "./tauriClient";

describe("tauriClient browser fallback", () => {
  it("detects non-Tauri environment safely", async () => {
    expect(isTauriEnvironment()).toBe(false);
    expect(await getTauriRuntimeInfo()).toBeNull();
    expect(await getTauriAgentStatus()).toBeNull();
  });

  it("throws structured TRANSPORT_UNAVAILABLE outside Tauri", async () => {
    await expect(invokeAgentControlCall("DEVICE_LIST", {})).rejects.toMatchObject({
      name: "ControlPlaneError",
      code: "TRANSPORT_UNAVAILABLE",
      retryable: true,
      detailId: "web-no-tauri"
    });
  });
});
