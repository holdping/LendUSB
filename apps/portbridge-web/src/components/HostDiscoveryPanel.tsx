/**
 * 局域网自动发现面板组件。
 * 由父容器在进入接入页时触发首次发现，本组件为纯受控展示组件：
 * 候选行展示平台图标、名称、IP、版本、架构、纯数字系统版本及据实状态，
 * 绝不自动发起接入，也不把未认证发现应答当作已配对或可信依据。
 */
import type { LanHost } from "../services/desktopV2";
import { APP_VERSION } from "../services/desktopV3";
import {
  formatOsVersionDigits,
  formatPlatformLabel
} from "../utils/platformUx";
import { PlatformIcon } from "./Icons";
import { PeerVersion } from "./ReleaseInfo";
import "../styles/desktopV2.css";
import "../styles/platformV6.css";

/** HostDiscoveryPanel 属性定义（localVersion 默认为当前 APP_VERSION）。 */
export interface HostDiscoveryPanelProps {
  hosts: LanHost[] | null;
  state: "idle" | "scanning" | "error" | "ready";
  errorText: string;
  disabled: boolean;
  localVersion?: string;
  requireSecurity?: boolean;
  onScan: () => void;
  onPickHost: (host: string) => void;
}

/** 渲染紧凑的跨平台局域网候选电脑列表、兼容状态提示与重新扫描入口。 */
export function HostDiscoveryPanel({
  hosts,
  state,
  errorText,
  disabled,
  localVersion = APP_VERSION,
  requireSecurity,
  onScan,
  onPickHost
}: HostDiscoveryPanelProps) {
  const isScanning = state === "scanning";
  const scanLabel = isScanning ? "扫描中…" : state === "idle" ? "扫描局域网" : "重新扫描";
  const hasHosts = Boolean(hosts && hosts.length > 0 && state !== "error");

  return (
    <section className="pbv2-section" aria-label="局域网自动发现">
      <div className="pbv2-head">
        <div className="pbv2-title-group">
          <h4 className="pbv2-title">局域网自动发现</h4>
        </div>
        <button
          type="button"
          className="pbv2-btn"
          disabled={disabled || isScanning}
          onClick={onScan}
        >
          {scanLabel}
        </button>
      </div>

      {isScanning && (
        <p className="pbv2-empty" role="status">
          正在查找同网段可响应的电脑，也可以直接在上方地址栏手动输入私网 IPv4。
        </p>
      )}

      {state === "error" && (
        <div className="pbv2-alert" role="alert">
          <span>{errorText.trim() || "局域网自动发现失败，请检查网络连接。"}</span>
          <span className="pbv2-alert-hint">仍可在上方手动输入私网 IPv4 查找设备。</span>
        </div>
      )}

      {state === "ready" && hosts && hosts.length === 0 && (
        <p className="pbv2-empty" role="status">
          未发现可响应的电脑，请确认对方已打开 PortBridge，或在上方手动输入私网 IPv4。
        </p>
      )}

      {hasHosts && hosts && (
        <>
          <div className="pbv2-host-list" role="group" aria-label="可选择的局域网电脑">
            {hosts.map((item) => {
              const platformLabel = formatPlatformLabel(item.platform);
              const arch = item.arch?.trim() ?? "";
              const osVer = formatOsVersionDigits(item.osVersion);
              const metaParts = [platformLabel, osVer, arch].filter(Boolean);

              return (
                <button
                  key={item.host}
                  type="button"
                  className="pbv2-host-row"
                  disabled={disabled}
                  aria-label={`查找 ${item.name} (${item.host}) 上的设备`}
                  onClick={() => onPickHost(item.host)}
                >
                  <span className="pbp-host-wrap">
                    <span className="pbp-platform-icon">
                      <PlatformIcon platform={item.platform} />
                    </span>
                    <span className="pbr-host-row-body">
                      <span className="pbr-host-row-main">
                        <span className="pbv2-host-name" title={item.name}>
                          {item.name}
                        </span>
                        <span className="pbv2-host-ip pbv2-mono">{item.host}</span>
                      </span>
                      {metaParts.length > 0 && (
                        <span className="pbp-host-meta">
                          {metaParts.join(" · ")}
                        </span>
                      )}
                      <span className="pbp-host-status-row">
                        <PeerVersion
                          local={localVersion}
                          remote={item.appVersion}
                          remotePlatform={item.platform}
                          requireSecurity={requireSecurity}
                          compact
                        />
                      </span>
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          <p className="pbv2-note">
            点击候选地址仅用于查找设备，不会自动接入。名称仅供辨认，不作为身份认证凭据；发现信息未经身份认证，请以配对结果为准。
          </p>
        </>
      )}
    </section>
  );
}
