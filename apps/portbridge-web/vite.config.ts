/**
 * Vite 构建与 Vitest 单元测试配置
 * 仅保留标准 React 插件与静态产物输出，便于后续集成至 Tauri v2 或桌面 WebView。
 */
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    /* 固定监听 IPv4 回环，避免 Windows 下仅绑定 ::1 导致 WebView2 访问 localhost 拒绝连接 */
    host: "127.0.0.1",
    port: 5173,
    strictPort: true
  },
  test: {
    environment: "node",
    /* 组件渲染测试包含 JSX，须与普通 TypeScript 测试一起纳入默认回归。 */
    include: ["src/**/*.test.{ts,tsx}"]
  }
});
