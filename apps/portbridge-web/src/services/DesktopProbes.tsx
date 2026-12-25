/**
 * 将只读 Agent 请求绑定到展示组件。页面卸载即丢弃晚到结果，失败保留手工入口。
 */
import { useCallback, useEffect, useState } from "react";
import { HostDiscoveryPanel } from "../components/HostDiscoveryPanel";
import { DiagnosticsPanel } from "../components/DiagnosticsPanel";
import { describeControlError } from "../utils/liveUx";
import { describeV5Error } from "../utils/deviceCenterUx";
import { desktopV2, type LanHost } from "./desktopV2";
import { desktopV5 } from "./desktopV5";

/** 同一轮只读发现可跨短暂切页共享。完成后立即丢弃，绝不缓存过期主机。 */
let scanning: ReturnType<typeof desktopV2.discover> | undefined;
function scanOnce() {
  scanning ??= desktopV2.discover().finally(() => { scanning = undefined; });
  return scanning;
}

/** 单次挂载独立管理结果。诊断需点击，发现则在进入接入页时执行一次。 */
function useProbe<T>(read: () => Promise<T>, automatic: boolean) {
  const [generation, setGeneration] = useState(automatic ? 1 : 0);
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState("");
  const busy = generation > 0 && value === null && !error;
  useEffect(() => {
    if (!generation) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void read().then(result => {
        if (current) setValue(result);
      }, reason => {
        if (current) setError(describeControlError(reason).title || "探测失败，请重试。");
      });
    }, 0);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [read, generation]);
  /** 清除旧结果，避免将上次扫描的地址呈现为仍然在线。 */
  function run() {
    if (busy) return;
    setError("");
    setValue(null);
    setGeneration(n => n + 1);
  }
  return { value, busy, error, run };
}

/** 只把地址交还给正常的设备查找流程，可选透传平台元信息以识别旧版 Linux。 */
export function Discovery({
  disabled,
  pick,
  localVersion,
  requireSecurity
}: {
  disabled: boolean;
  pick: (host: string, platform?: LanHost["platform"]) => void;
  localVersion?: string;
  requireSecurity?: boolean;
}) {
  const query = useProbe(scanOnce, true);
  return (
    <HostDiscoveryPanel
      hosts={query.value}
      state={query.error ? "error" : query.busy ? "scanning" : "ready"}
      localVersion={localVersion}
      requireSecurity={requireSecurity}
      disabled={disabled}
      errorText={query.error}
      onScan={query.run}
      onPickHost={(host) => {
        const matched = query.value?.find((item) => item.host === host);
        pick(host, matched?.platform);
      }}
    />
  );
}

/** 不复用之前在接入页输入的地址，诊断按钮默认只检查本机；支持 refreshToken 触发角色配置后复查。 */
export function Diagnostics({
  disabled,
  canExportReport = false,
  refreshToken = 0
}: {
  disabled: boolean;
  canExportReport?: boolean;
  refreshToken?: number;
}) {
  const query = useProbe(desktopV2.diagnose, false);
  const runDiag = query.run;
  useEffect(() => {
    if (refreshToken > 0) {
      runDiag();
    }
    /* 仅在 refreshToken 递增时触发重跑，避免依赖 run 引用导致循环探测。 */
  }, [refreshToken]);
  const [exporting, setExporting] = useState(false);
  const [reportNotice, setReportNotice] = useState("");
  const [reportError, setReportError] = useState("");

  const handleExport = useCallback(async () => {
    if (exporting) return;
    setExporting(true);
    setReportNotice("");
    setReportError("");
    try {
      const result = await desktopV5.report();
      setReportNotice(
        `已导出脱敏报告到下载目录：${result.filename}（不含 IP、设备名、证书与 USB 数据）。`
      );
    } catch (reason) {
      const guidance = describeV5Error(reason, { context: "report" });
      const code = [guidance.code, guidance.detailId].filter(Boolean).join(" · ");
      setReportError(
        `${guidance.title}。${guidance.actionHint}${code ? `（${code}）` : ""}`
      );
    } finally {
      setExporting(false);
    }
  }, [exporting]);

  return (
    <DiagnosticsPanel
      checks={query.value}
      busy={query.busy}
      disabled={disabled}
      errorText={query.error}
      onRun={query.run}
      onExportReport={canExportReport ? () => void handleExport() : undefined}
      exporting={exporting}
      reportNotice={reportNotice}
      reportError={reportError}
    />
  );
}
