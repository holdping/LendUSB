/** 0.5 IPC 验收。固定消息边界，禁止把发现、报告或收藏操作错误转成接入。 */
import { expect, it, vi } from "vitest";
import { desktopV5 } from "./desktopV5";
import * as bridge from "./tauriClient";

/** 使用真实适配器与替代管道核对字段及顺序。 */
it("0.5 收藏操作仅传稳定键，默认不开启自动恢复，导出不接受路径", async () => {
  const call = vi.spyOn(bridge, "invokeAgentControlCall").mockResolvedValue({ favorites: [], sessions: [] });
  const key = "a".repeat(64);
  try {
    await desktopV5.center();
    await desktopV5.save(key, true, false);
    await desktopV5.save(key, true, true);
    await desktopV5.resolve(key);
    await desktopV5.save(key, false, false);
    await desktopV5.report();
    expect(call.mock.calls).toEqual([
      ["DEVICE_CENTER", {}],
      ["FAVORITE_SET", { key, enabled: true, autoRecover: false }],
      ["FAVORITE_SET", { key, enabled: true, autoRecover: true }],
      ["FAVORITE_RESOLVE", { key }],
      ["FAVORITE_SET", { key, enabled: false, autoRecover: false }],
      ["EXPORT_DIAGNOSTICS", {}]
    ]);
  } finally {
    call.mockRestore();
  }
});
