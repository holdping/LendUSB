/**
 * 局域网自动发现面板组件。
 * 由父容器在进入接入页时触发首次发现，本组件为纯受控展示组件：
 * 候选地址仅供用户点击以查找设备，绝不自动发起接入或作为身份认证凭据。
 */
import type { LanHost } from "../services/desktopV2";
import { APP_VERSION } from "../services/desktopV3";
import { PeerVersion } from "./ReleaseInfo";
import "../styles/desktopV2.css";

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

/** 渲染紧凑的局域网候选电脑列表、对端版本提示与重新扫描入口。 */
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
            {hosts.map((item) => (
              <button
                key={item.host}
                type="button"
                className="pbv2-host-row"
                disabled={disabled}
                aria-label={`查找 ${item.name} (${item.host}) 上的设备`}
                onClick={() => onPickHost(item.host)}
              >
                <span className="pbr-host-row-body">
                  <span className="pbr-host-row-main">
                    <span className="pbv2-host-name" title={item.name}>
                      {item.name}
                    </span>
                    <span className="pbv2-host-ip pbv2-mono">{item.host}</span>
                  </span>
                  <PeerVersion
                    local={localVersion}
                    remote={item.appVersion}
                    requireSecurity={requireSecurity}
                    compact
                  />
                </span>
              </button>
            ))}
          </div>
          <p className="pbv2-note">点击候选地址仅用于查找设备，不会自动接入。名称仅供辨认，不作为身份认证凭据。</p>
        </>
      )}
    </section>
  );
}
