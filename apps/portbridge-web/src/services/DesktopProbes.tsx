/**
 * 将只读 Agent 请求绑定到展示组件。页面卸载即丢弃晚到结果，失败保留手工入口。
 */
import { useEffect, useState } from "react";
import { HostDiscoveryPanel } from "../components/HostDiscoveryPanel";
import { DiagnosticsPanel } from "../components/DiagnosticsPanel";
import { describeControlError } from "../utils/liveUx";
import { desktopV2 } from "./desktopV2";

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

/** 只把地址交还给正常的设备查找流程，不传入设备标识。 */
export function Discovery({
  disabled,
  pick,
  localVersion,
  requireSecurity
}: {
  disabled: boolean;
  pick: (host: string) => void;
  localVersion?: string;
  requireSecurity?: boolean;
}) {
  const query = useProbe(scanOnce, true);
  return <HostDiscoveryPanel hosts={query.value} state={query.error ? "error" : query.busy ? "scanning" : "ready"}
    localVersion={localVersion} requireSecurity={requireSecurity} disabled={disabled} errorText={query.error} onScan={query.run} onPickHost={pick} />;
}

/** 不复用之前在接入页输入的地址，诊断按钮默认只检查本机。 */
export function Diagnostics({ disabled }: { disabled: boolean }) {
  const query = useProbe(desktopV2.diagnose, false);
  return <DiagnosticsPanel checks={query.value} busy={query.busy} disabled={disabled}
    errorText={query.error} onRun={query.run} />;
}
