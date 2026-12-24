/**
 * 初始模拟数据，用于在无真实 usbbridge-agent 本地 IPC 进程时驱动前端工作台。
 * 状态枚举、TTL（默认 60s / 上限 3600s）、二态接口审计与随机 fencingToken 均对齐后端契约。
 */
import type {
  AuditLogEntry,
  DeviceRecord,
  NodeRecord,
  PolicyMatrix,
  UrbLogEntry
} from "../types/controlPlane";
import { CONTROL_PLANE_CONSTANTS } from "../types/controlPlane";

export const INITIAL_POLICIES: PolicyMatrix = {
  uart: true,
  bulk: true,
  printer: true,
  hid_boot: false,
  storage: false,
  composite: false
};

export const INITIAL_DEVICES: DeviceRecord[] = [
  {
    id: "dev-ft232",
    name: "FTDI FT232R USB UART",
    vendor: "Future Technology Devices",
    category: "uart",
    vidPid: "0403:6001",
    busId: "1-1.3",
    speedLabel: "Full Speed",
    origin: "local",
    nodeId: "node-linux",
    nodeName: "linux-bench-01",
    driverState: "ftdi_sio (已连接)",
    localDriverName: "ftdi_sio",
    localExported: false,
    protocolState: "SHAREABLE",
    owner: null,
    preferredMode: "TRANSPARENT",
    ttlSeconds: CONTROL_PLANE_CONSTANTS.DEFAULT_LEASE_TTL_SEC,
    ttlLabel: "TTL 60s（上限 3600s）",
    rttMs: 2.1,
    throughputKbps: 128,
    descriptorHash: "sha256:9c04...f12a",
    auditedDescriptorHash: null,
    allowMaskHex: null,
    overrideApproved: false,
    endpoints: [
      { addr: "EP 0x81 IN", type: "Bulk", maxPacketBytes: 64 },
      { addr: "EP 0x02 OUT", type: "Bulk", maxPacketBytes: 64 }
    ],
    note: "适合低速串口调试与固件日志采集，断线后不自动重放 OUT。"
  },
  {
    id: "dev-stlink",
    name: "STM32 ST-LINK/V2",
    vendor: "STMicroelectronics",
    category: "bulk",
    vidPid: "0483:3748",
    busId: "2-1.2",
    speedLabel: "Full Speed",
    origin: "remote",
    nodeId: "node-win",
    nodeName: "win-workstation",
    driverState: "WinUSB (已 Claim)",
    localDriverName: "WinUSB",
    localExported: true,
    protocolState: "ACTIVE",
    owner: "win-workstation",
    preferredMode: "TRANSPARENT",
    ttlSeconds: CONTROL_PLANE_CONSTANTS.DEFAULT_LEASE_TTL_SEC,
    ttlLabel: "TTL 60s（5s 心跳）",
    rttMs: 3.4,
    throughputKbps: 412,
    descriptorHash: "sha256:e411...08bc",
    auditedDescriptorHash: null,
    allowMaskHex: null,
    overrideApproved: false,
    endpoints: [
      { addr: "EP 0x81 IN", type: "Bulk", maxPacketBytes: 64 },
      { addr: "EP 0x02 OUT", type: "Bulk", maxPacketBytes: 64 },
      { addr: "EP 0x83 IN", type: "Bulk", maxPacketBytes: 64 }
    ],
    note: "当前由 win-workstation 独占持有；接管须由 Host 端协调释放或强制回收。"
  },
  {
    id: "dev-printer",
    name: "HP LaserJet P1102",
    vendor: "Hewlett-Packard",
    category: "printer",
    vidPid: "03f0:002a",
    busId: "1-2.4",
    speedLabel: "High Speed",
    origin: "remote",
    nodeId: "node-win",
    nodeName: "win-workstation",
    driverState: "USB Print (就绪)",
    localDriverName: "usblp",
    localExported: true,
    protocolState: "SHAREABLE",
    owner: null,
    preferredMode: "SDK",
    ttlSeconds: CONTROL_PLANE_CONSTANTS.DEFAULT_LEASE_TTL_SEC,
    ttlLabel: "TTL 60s（上限 3600s）",
    rttMs: 1.8,
    throughputKbps: 0,
    descriptorHash: "sha256:20f1...aa73",
    auditedDescriptorHash: null,
    allowMaskHex: null,
    overrideApproved: false,
    endpoints: [
      { addr: "EP 0x01 OUT", type: "Bulk", maxPacketBytes: 512 },
      { addr: "EP 0x81 IN", type: "Bulk", maxPacketBytes: 512 }
    ],
    note: "无状态打印队列设备，支持 SDK 与透明模式按平台切换。"
  },
  {
    id: "dev-keyboard",
    name: "Keychron K2 Keyboard",
    vendor: "Keychron",
    category: "hid_boot",
    vidPid: "05ac:024f",
    busId: "1-1.1",
    speedLabel: "Full Speed",
    origin: "local",
    nodeId: "node-linux",
    nodeName: "linux-bench-01",
    driverState: "usbhid (受保护)",
    localDriverName: "usbhid",
    localExported: false,
    protocolState: "BLOCKED",
    owner: null,
    preferredMode: "TRANSPARENT",
    ttlSeconds: 0,
    ttlLabel: "默认锁定",
    rttMs: null,
    throughputKbps: null,
    descriptorHash: "sha256:77b2...91f0",
    auditedDescriptorHash: null,
    allowMaskHex: null,
    overrideApproved: false,
    endpoints: [{ addr: "EP 0x81 IN", type: "Interrupt", maxPacketBytes: 8 }],
    note: "启动关键输入设备，默认锁定以防止远端断连后本机失去控制。"
  },
  {
    id: "dev-sandisk",
    name: "SanDisk Extreme 128GB",
    vendor: "SanDisk Corp.",
    category: "storage",
    vidPid: "0781:5580",
    busId: "3-1.4",
    speedLabel: "SuperSpeed",
    origin: "local",
    nodeId: "node-linux",
    nodeName: "linux-bench-01",
    driverState: "usb-storage (本地)",
    localDriverName: "usb-storage",
    localExported: false,
    protocolState: "BLOCKED",
    owner: null,
    preferredMode: "TRANSPARENT",
    ttlSeconds: 0,
    ttlLabel: "高危限制",
    rttMs: null,
    throughputKbps: null,
    descriptorHash: "sha256:c9a3...664e",
    auditedDescriptorHash: null,
    allowMaskHex: null,
    overrideApproved: false,
    endpoints: [
      { addr: "EP 0x81 IN", type: "Bulk", maxPacketBytes: 1024 },
      { addr: "EP 0x02 OUT", type: "Bulk", maxPacketBytes: 1024 }
    ],
    note: "大容量存储设备断线重连可能损坏文件系统，默认禁止导出，需输入 OVERRIDE 确认。"
  },
  {
    id: "dev-brio",
    name: "Logitech Brio 4K",
    vendor: "Logitech",
    category: "isoch",
    vidPid: "046d:085e",
    busId: "3-2.1",
    speedLabel: "SuperSpeed",
    origin: "remote",
    nodeId: "node-mac",
    nodeName: "macbook-pro-m3",
    driverState: "UVC / UAC (只读)",
    localDriverName: "uvcvideo",
    localExported: false,
    protocolState: "BLOCKED",
    owner: null,
    preferredMode: "SDK",
    ttlSeconds: 0,
    ttlLabel: "不可共享",
    rttMs: null,
    throughputKbps: null,
    descriptorHash: "sha256:14d8...3c11",
    auditedDescriptorHash: null,
    allowMaskHex: null,
    overrideApproved: false,
    readOnlyOnly: true,
    endpoints: [
      { addr: "EP 0x81 IN", type: "Isochronous", maxPacketBytes: 1024 },
      { addr: "EP 0x82 IN", type: "Isochronous", maxPacketBytes: 192 }
    ],
    note: "首版不开放等时音视频传输，避免高带宽抖动影响控制面心跳。"
  },
  {
    id: "dev-composite",
    name: "Composite Dev (CDC+MSC)",
    vendor: "Generic Lab MCU",
    category: "composite",
    vidPid: "1d6b:0104",
    busId: "1-4.2",
    speedLabel: "High Speed",
    origin: "local",
    nodeId: "node-linux",
    nodeName: "linux-bench-01",
    driverState: "cdc_acm + usb-storage",
    localDriverName: "cdc_acm",
    localExported: false,
    protocolState: "BLOCKED",
    owner: null,
    preferredMode: "SDK",
    ttlSeconds: 0,
    ttlLabel: "需逐接口审计",
    rttMs: null,
    throughputKbps: null,
    descriptorHash: "sha256:4a9c71e0...2e71",
    auditedDescriptorHash: null,
    allowMaskHex: null,
    overrideApproved: false,
    endpoints: [
      { addr: "EP 0x81 IN", type: "Interrupt", maxPacketBytes: 16 },
      { addr: "EP 0x82 IN", type: "Bulk", maxPacketBytes: 512 },
      { addr: "EP 0x03 OUT", type: "Bulk", maxPacketBytes: 512 },
      { addr: "EP 0x84 IN", type: "Bulk", maxPacketBytes: 512 },
      { addr: "EP 0x05 OUT", type: "Bulk", maxPacketBytes: 512 }
    ],
    interfaces: [
      {
        bInterfaceNumber: 0,
        name: "CDC Communications",
        classCode: "02/02/01",
        boundDriver: "cdc_acm",
        risk: "low",
        endpoints: "EP 0x81 IN (Interrupt 16 B)",
        decision: "allow",
        note: "串口控制信令接口，用于设备调试"
      },
      {
        bInterfaceNumber: 1,
        name: "CDC Data",
        classCode: "0A/00/00",
        boundDriver: "cdc_acm",
        risk: "low",
        endpoints: "EP 0x82 IN / EP 0x03 OUT (Bulk 512 B)",
        decision: "allow",
        note: "串口数据通道，断连时不自动重放 OUT"
      },
      {
        bInterfaceNumber: 2,
        name: "Mass Storage (BOT)",
        classCode: "08/06/50",
        boundDriver: "usb-storage",
        risk: "high",
        endpoints: "EP 0x84 IN / EP 0x05 OUT (Bulk 512 B)",
        decision: "isolate",
        note: "默认隔离以防断线重连损坏文件系统"
      }
    ],
    note: "同时包含串口与存储接口，须完成整机接口级审计（二态白名单仅 SDK 模式生效）。"
  },
  {
    id: "dev-jtag-offline",
    name: "CMSIS-DAP Probe",
    vendor: "ARM Debug Lab",
    category: "bulk",
    vidPid: "0d28:0204",
    busId: "2-1.8",
    speedLabel: "Full Speed",
    origin: "remote",
    nodeId: "node-win",
    nodeName: "win-workstation",
    driverState: "已拔出",
    localDriverName: "WinUSB",
    localExported: false,
    protocolState: "OFFLINE",
    owner: null,
    preferredMode: "SDK",
    ttlSeconds: 0,
    ttlLabel: "已离线",
    rttMs: null,
    throughputKbps: null,
    descriptorHash: "sha256:aa19...003f",
    auditedDescriptorHash: null,
    allowMaskHex: null,
    overrideApproved: false,
    endpoints: [{ addr: "EP 0x81 IN", type: "Interrupt", maxPacketBytes: 64 }],
    note: "物理设备已拔出，未完成请求已取消，请重新插入后再申请租约。"
  }
];

export const INITIAL_NODES: NodeRecord[] = [
  {
    id: "node-linux",
    name: "linux-bench-01",
    os: "Linux x64 (6.8)",
    role: "Host + Client",
    addr: "192.168.10.21:3240",
    fingerprint: "SHA256:9f3c...a81e",
    latency: "0.4 ms (本机)",
    modeSupport: "透明 vhci + SDK",
    x: 34,
    y: 82
  },
  {
    id: "node-relay",
    name: "lan-relay-01",
    os: "Linux arm64",
    role: "Relay（私有转发）",
    addr: "192.168.10.10:8443",
    fingerprint: "SHA256:41be...7c02",
    latency: "1.2 ms",
    modeSupport: "TLS 1.3 over TCP",
    x: 304,
    y: 82
  },
  {
    id: "node-win",
    name: "win-workstation",
    os: "Windows 11 x64",
    role: "Client + Host",
    addr: "192.168.10.45:3240",
    fingerprint: "SHA256:c0d4...19f7",
    latency: "3.4 ms",
    modeSupport: "UDE + WinUSB",
    x: 574,
    y: 24
  },
  {
    id: "node-mac",
    name: "macbook-pro-m3",
    os: "macOS 15 arm64",
    role: "Client（SDK 模式）",
    addr: "192.168.10.68:3240",
    fingerprint: "SHA256:7aa2...e509",
    latency: "2.8 ms",
    modeSupport: "仅 SDK（待签名）",
    x: 574,
    y: 140
  }
];

export const INITIAL_URB_LOGS: UrbLogEntry[] = [
  { deviceId: "dev-stlink", time: "02:41:08.114", seq: "10482", direction: "Host → Client", command: "RET_SUBMIT", endpoint: "EP 0x81 IN", length: "64 B", status: "OK (0)" },
  { deviceId: "dev-stlink", time: "02:41:08.111", seq: "10482", direction: "Client → Host", command: "SUBMIT", endpoint: "EP 0x81 IN", length: "64 B", status: "SENT" },
  { deviceId: "dev-stlink", time: "02:41:07.884", seq: "10481", direction: "Host → Client", command: "RET_SUBMIT", endpoint: "EP 0x02 OUT", length: "32 B", status: "OK (0)" },
  { deviceId: "dev-stlink", time: "02:41:07.880", seq: "10481", direction: "Client → Host", command: "SUBMIT", endpoint: "EP 0x02 OUT", length: "32 B", status: "SENT" },
  { deviceId: "dev-stlink", time: "02:41:06.420", seq: "10480", direction: "Client → Host", command: "UNLINK", endpoint: "EP 0x83 IN", length: "0 B", status: "ABORTED (-104)" },
  { deviceId: "dev-ft232", time: "02:40:12.020", seq: "2041", direction: "Host → Client", command: "RET_SUBMIT", endpoint: "EP 0x81 IN", length: "16 B", status: "OK (0)" }
];

export const INITIAL_AUDITS: AuditLogEntry[] = [
  {
    time: "02:39:12",
    code: "CLAIM_GRANT",
    target: "0483:3748 (2-1.2)",
    actor: "win-workstation",
    result: "允许",
    detail: "以透明模式获取整机独占租约，TTL 60s（5s 心跳续租）"
  },
  {
    time: "02:37:44",
    code: "POLICY_BLOCK",
    target: "0781:5580 (3-1.4)",
    actor: "linux-bench-01",
    result: "已阻止",
    detail: "大容量存储默认禁止导出，防止异常断线损坏文件系统"
  },
  {
    time: "02:35:08",
    code: "TLS_VERIFY",
    target: "macbook-pro-m3",
    actor: "lan-relay-01",
    result: "通过",
    detail: "mTLS 证书指纹校验通过，模式受限于 SDK Client"
  }
];

export const DEVICE_LATENCY_SERIES: Record<string, number[]> = {
  "dev-stlink": [2.4, 2.8, 2.6, 3.1, 3.5, 3.2, 2.9, 3.4, 4.1, 3.6, 3.3, 3.4],
  "dev-ft232": [1.6, 1.9, 1.8, 2.0, 2.2, 1.9, 2.1, 2.0, 2.3, 2.1, 1.9, 2.1],
  "dev-printer": [1.4, 1.5, 1.6, 1.8, 1.7, 1.9, 1.6, 1.8, 1.7, 1.8, 1.7, 1.8]
};
