<div align="center">
  <img src="apps/portbridge-web/src-tauri/icons/128x128.png" alt="LendUSB Logo" width="88" height="88" />
  <h1>LendUSB</h1>
  <p>
    <strong>Keep it plugged in. Use it on another computer.</strong><br />
    Share USB devices on your LAN or through a self-hosted relay.
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-1.0.0--rc.1-2563eb?style=flat-square" alt="Version 1.0.0-rc.1" />
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-0f766e?style=flat-square" alt="Platforms" />
    <img src="https://img.shields.io/badge/desktop-Tauri%202%20%2B%20Rust%20%2B%20React%2019-ea580c?style=flat-square" alt="Desktop Stack" />
    <img src="https://img.shields.io/badge/protocol-Protobuf%20v3%20%2B%20TLS%201.3-7c3aed?style=flat-square" alt="Protocol" />
    <img src="https://img.shields.io/badge/embedded-C99%20No--Alloc-475569?style=flat-square" alt="Embedded C99" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-16a34a?style=flat-square" alt="License: MIT" /></a>
  </p>
  <p>
    <a href="README.md">简体中文</a> · <strong>English</strong>
  </p>
  <p>
    <a href="#screenshots">Screenshots</a> ·
    <a href="#key-features">Features</a> ·
    <a href="#platform-support--status">Platform Support</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#sdks--protocol-stack">SDKs &amp; Protocol</a> ·
    <a href="#build--verification">Build &amp; Test</a> ·
    <a href="#documentation">Docs</a>
  </p>
</div>

---

**LendUSB** (formerly **PortBridge / USB Bridge**) is a cross-platform encrypted USB sharing desktop application, control-plane protocol suite, and multi-language SDK for direct LAN connections and optional self-hosted relaying.

Standard USB/IP exposes attached hardware over plaintext TCP `3240` without peer authentication, per-device authorization, or host port isolation. LendUSB builds on top of native USB/IP drivers with a **resident security agent, explicit pairing & per-device approval workflow, mutual TLS 1.3 tunneling, a userspace Rust USB SDK, and a frozen cross-language Protobuf control plane**—making it safer and more practical to lend serial debuggers, dev boards, gamepads, printers, and other USB peripherals across LAN machines.

> [!NOTE]
> **LendUSB 1.0.0-rc.1 is a local release candidate.** The About panel checks the file digest and publisher signature of stable installers in Downloads separately. This build has no production code signature or embedded production update key. The rehearsal used a disposable test key. See the [verification guide](docs/api/desktop-1.0.md), [test results](docs/verification/desktop-1.0.md) and [optional service setup](docs/api/desktop-0.9.md).

## Screenshots

These screenshots show LendUSB 0.6.0 with simulated devices and connection data.

<table>
  <tr>
    <td width="50%">
      <img src="docs/assets/screenshots/portbridge-discovery.png" alt="Cross-platform LAN discovery" />
      <p align="center"><sub><strong>Cross-Platform LAN Discovery (v0.6.0)</strong>: Platform/architecture detection (Windows, Linux, ARM64, macOS) and legacy compatibility alerts</sub></p>
    </td>
    <td width="50%">
      <img src="docs/assets/screenshots/portbridge-security.png" alt="Security management and approval" />
      <p align="center"><sub><strong>Security &amp; Per-Device Approval</strong>: 6-digit SPAKE2 pairing code, per-device approval (Once / Always), and trusted peers</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/assets/screenshots/portbridge-connected.png" alt="Connected devices and transfer metrics" />
      <p align="center"><sub><strong>Connected Devices &amp; Transfer Monitor</strong>: Live RX/TX throughput, TLS encryption state, TCP RTT, favorites &amp; auto-recovery</sub></p>
    </td>
    <td width="50%">
      <img src="docs/assets/screenshots/portbridge-status-dark.png" alt="Dark mode and Linux role setup" />
      <p align="center"><sub><strong>Dark Mode &amp; Runtime Diagnostics (v0.6.0)</strong>: Read-only environment check, Linux polkit role setup &amp; redacted report export</sub></p>
    </td>
  </tr>
</table>

## Key Features

- **Remote computers** — Configure both desktops with the same relay address and deployment key under Security → Settings. Send a single-use invitation valid for 120 seconds, then select the paired computer to browse devices. Attachment still requires device approval. The desktop tries a direct connection first and shows the active route and USB request latency. [Deployment and IPC reference](docs/api/desktop-0.7.md) (Chinese).

- **Encrypted Sharing Without Plaintext Exposure**
  - First-time LAN pairing via a 6-digit SPAKE2 code, followed by self-signed mutual TLS 1.3 tunneling over TCP `43241`. Native plaintext TCP `3240` is never exposed to the LAN.
  - Paired peers may enumerate available devices, while actual attachment requires explicit per-device host approval ("Once" or "Always") with countdown continuation.
  - Linux hosts run each import inside an isolated network namespace with a private `usbipd`; Windows hosts apply external TCP `3240` firewall isolation during installation.
- **Desktop Experience Built for Daily Use (LendUSB)**
  - Automatic LAN discovery (UDP `43240`) and direct private IPv4 entry with peer platform, CPU architecture, and version compatibility hints.
  - Persistent favorites across restarts, system tray quick actions, live throughput/cumulative traffic/RTT telemetry, and one-click reconnect after voluntary disconnect.
  - Opt-in network drop auto-recovery (disabled by default; requires both peers upgraded, "Always allow" active, and explicit per-device opt-in) plus one-click redacted diagnostic JSON export (`LendUSB-diagnostics-*.json`).
- **Dual Access Modes: Transparent Virtual Bus + Userspace SDK**
  - **Transparent Mode (Windows / Linux)**: Integrates with `usbipd-win`, `usbip-win2`, and Linux kernel `usbip-host` / `vhci-hcd` so the client OS loads standard device drivers seamlessly.
  - **Userspace SDK Mode (Rust, including macOS target)**: `portbridge_lib::sdk` enables direct Control, Bulk, and Interrupt transfers against authorized remote devices without installing virtual USB kernel drivers.
- **Frozen Protocol & Cross-Language Codecs**
  - Frozen `schemas/control-plane.proto` backed by zero-external-generator reference codecs in Python, no-alloc C99 (embedded SDK), and pure-std Rust, continuously verified against shared wire fixtures in CI.

## Platform Support & Status

| Platform | Host (Share) | Client (Connect) | Distribution | Verification Status | Notes |
| :--- | :---: | :---: | :--- | :--- | :--- |
| **Windows x64** (`10.0.18362+`) | Transparent (`usbipd-win`) | Transparent (`usbip-win2`) | Online / offline (local testing) / portable app | 0.5.0 dual-machine hardware verified; 0.6.0 simulated interop passing | Both installers verify dependencies and isolate TCP 3240 |
| **Ubuntu 24.04** (`amd64` / `arm64`) | Transparent (`usbip-host`) | Transparent (`vhci-hcd`) | `.deb` package / self-contained installer | 0.6.0 build, package checks, isolated service & simulated interop passing; physical USB pending | On-demand `polkit` role setup and per-import netns isolation |
| **macOS** (`Apple Silicon`) | Not yet supported | Userspace Rust SDK (preview) | Build from source | Included in `macos-15` CI matrix; real hardware pending | Desktop UI supports discovery, pairing & enumeration; no transparent virtual mount |
| **Embedded / Protocol Stack** | — | C99 state machine / multi-language codecs | CMake / Cargo / Python | Verified in `ubuntu` / `windows` / `macos` CI | Zero heap allocation, caller-owned buffers, shared Protobuf wire fixtures |

## Architecture

```mermaid
flowchart LR
    subgraph Host["Host Machine (Sharing)"]
        HUI["LendUSB Desktop UI"]
        HAgent["Resident Security Agent<br/>Pairing / Approval / Lease"]
        HIso["Isolated Import Layer<br/>Win Firewall Isolation / Linux netns"]
        HDrv["Native Host Driver<br/>usbipd-win / usbip-host"]
        HDev["Physical USB Device"]
        HUI -->|"Local IPC"| HAgent
        HAgent -->|"Verified Forward"| HIso
        HIso --> HDrv
        HDrv --> HDev
    end

    subgraph LAN["Trusted LAN / Private Network"]
        Disc["UDP 43240<br/>PB-LAN3 LAN Discovery"]
        Tls["TCP 43241<br/>SPAKE2 Pairing + mTLS 1.3"]
    end

    subgraph Client["Client Machine (Connecting)"]
        CUI["LendUSB Desktop UI"]
        CAgent["Resident Security Agent<br/>Favorites / Telemetry / Recovery"]
        CDrv["Transparent Mode<br/>usbip-win2 / vhci-hcd"]
        CSdk["Userspace Rust SDK<br/>portbridge_lib::sdk"]
        CApp["OS Apps / Serial Tools / Custom Apps"]
        CUI -->|"Local IPC"| CAgent
        CAgent -->|"Loopback Proxy"| CDrv
        CDrv --> CApp
        CSdk --> CApp
    end

    HAgent <--> Disc
    Disc <--> CAgent
    HAgent <--> Tls
    Tls <--> CAgent
    Tls <-->|"Driverless Access"| CSdk
```

- **Ports & Trust Boundaries**: UDP `43240` is scoped to directly attached private subnets for discovery only and never establishes trust. All pairing, device listing, approvals, and USB transfers run over mutual TLS 1.3 on TCP `43241`.
- **Least Privilege**: The desktop WebView never invokes external driver binaries directly; all hardware operations pass through the resident Agent with identity, port ownership, and explicit user confirmation checks.

## Quick Start

### 1. Install the Desktop App

#### Windows x64

Run the x64 installer as an administrator on both machines. Select Share, Connect, or both. Both editions use the same upgrade and uninstall records.

- **Online standard** `LendUSB-Setup-1.0.0-rc.1-x64.exe` (also `LendUSB-Setup-x64.exe`) downloads missing components from their publishers.
- **Offline full** `LendUSB-Setup-1.0.0-rc.1-x64-Offline.exe` includes both driver installers and the standalone WebView2 x64 installer. This build is for local testing only. Redistribution rights and a clean offline installation still need verification.

- **Host** installs `usbipd-win` and blocks external TCP `3240` traffic.
- **Client** installs `usbip-win2` virtual USB drivers and required runtimes.
- See [Windows Installer](docs/integration/windows-installer.md) and [Windows Secure Install](docs/integration/windows-secure-install.md) *(Chinese)*.

> [!IMPORTANT]
> Before upgrading an existing Windows installation (including earlier PortBridge builds), disconnect active sessions, stop sharing, and exit LendUSB (or PortBridge on older releases) from the system tray. The Windows service requires the default installation directory and a separate pairing. If enabled, run `.\lendusb.exe service remove` from that directory in an elevated terminal before upgrading, then re-enable the service.

#### Ubuntu 24.04 (`amd64` / `arm64`)

Download the single-file installer, release active devices, and quit any older tray instance. Run as a regular user (substitute `LendUSB-Setup-1.0.0~rc.1-2-arm64.run` on ARM64) to install and configure roles with a single system authorization:

```bash
python3 -I ./LendUSB-Setup-1.0.0~rc.1-2-amd64.run --role both
```

If you install the standalone `.deb` (`lendusb_1.0.0~rc.1-2_amd64.deb` / `lendusb_1.0.0~rc.1-2_arm64.deb`) directly, enable host/client roles from Diagnostics afterwards. See [Ubuntu 0.6 Desktop Guide](docs/integration/linux-desktop-0.6.md) and [Ubuntu One-Click Setup](docs/integration/linux-setup.md) *(Chinese)*.

### 2. Pair & Share in 4 Steps

1. **Share on Host**: Open *Share Local Devices*, pick an idle test device (e.g., a USB serial board or gamepad), verify VID:PID & bus ID, and click *Start Sharing*.
2. **Pair from Client**: Open *Connect Remote Devices*, pick the discovered host or enter its private IPv4, request pairing, and enter the 6-digit code shown on Host's *Security* page within 2 minutes.
3. **Request & Approve Attachment**: List remote devices and click *Connect*; approve on the Host as *Once* or *Always allow*.
4. **Verify & Safely Release**: Confirm the virtual port and OS driver in *Connected Devices*. When finished, close apps using the device, disconnect on Client, and stop sharing on Host.

To grant access in advance, open *Security → Trusted Computers* on the host. Verify the computer fingerprint and USB port, then change *Ask every time* to *Always allow*. This applies only to the selected computer and device.

Full walkthrough & device risk matrix: [Quick Start Flow](docs/ui/quickstart-flow.md).

### 3. Native CLI Preflight (Optional)

When debugging raw Linux / Windows USB/IP links directly, use the bundled preflight CLI:

```bash
# Linux Host preflight
PYTHONPATH=src python3 -m usb_bridge.linux_usbip_preflight --role host --peer <CLIENT_IP>

# Linux Client preflight
PYTHONPATH=src python3 -m usb_bridge.linux_usbip_preflight --role client --peer <HOST_IP>
```

Guides: [Linux Native USB/IP](docs/integration/linux-usbip.md) · [Windows Host + WSL Client](docs/integration/windows-usbip.md) · [Windows-to-Windows Native USB/IP](docs/integration/windows-windows-usbip.md).

## SDKs & Protocol Stack

### Userspace Rust USB SDK (Developer Preview)

`portbridge_lib::sdk` lets Rust applications enumerate and perform Control / Bulk / Interrupt transfers against authorized remote USB devices without virtual bus kernel drivers (isochronous transfers and OS virtual COM ports are not included):

```bash
cd apps/portbridge-web/src-tauri

# Replace the example address with the private IPv4 address of the paired host.
# 1. List the shared devices on that host
cargo run --example usb_descriptor -- 192.168.88.21

# 2. Claim device permission and read the 18-byte standard device descriptor
cargo run --example usb_descriptor -- 192.168.88.21 <DEVICE_ID>
```

> Pair both machines in the desktop app first, and quit the Client tray app to release the local identity lock. Full API reference: [Userspace Rust USB SDK](docs/sdk/desktop-usb-0.6.md).

### Frozen Control Plane & Reference Implementations

| Component | Path | Highlights | Docs |
| :--- | :--- | :--- | :--- |
| **Control-Plane Schema** | [`schemas/control-plane.proto`](schemas/control-plane.proto) | Frozen Protobuf v3 field tags, enums & descriptor baseline | [Schema Notes](schemas/README.md) · [Protocol Spec](docs/api/control-plane-v0.md) |
| **Python P0 Simulator** | [`src/usb_bridge/`](src/usb_bridge) | 24-byte envelope, lease state machine, USB/IP wire codec & in-memory simulator | [Codec Reference](docs/api/control-plane-codec.md) |
| **Embedded C99 SDK** | [`sdk/embedded/`](sdk/embedded) | Zero heap allocation, non-blocking, caller-owned TX/RX buffers | [Embedded README](sdk/embedded/README.md) · [Design Doc](docs/sdk/embedded-sdk-design.md) |
| **Rust Control-Plane Codec** | [`sdk/rust/control_plane_codec/`](sdk/rust/control_plane_codec) | Std-only full schema codec with canonical encoding | [Rust Codec README](sdk/rust/control_plane_codec/README.md) |

> [!CAUTION]
> **Profile Isolation**: The P0 Python simulator uses JSON diagnostic payloads and the embedded C SDK defaults to a fixed binary profile, whereas production control channels negotiate the Protobuf profile. Never mix profiles on the same connection.

## Build & Verification

### Prerequisites

- **Desktop App**: Node.js 24+, Rust 1.77+ (with `clippy` and `rustfmt`). Windows also needs Visual Studio C++ Build Tools and WebView2; Ubuntu needs `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libssl-dev`, `build-essential`, `pkg-config`.
- **Protocol & Embedded**: Python 3.11+, CMake, and a C99 compiler (GCC / Clang / MSVC).

### Desktop App (LendUSB)

```bash
cd apps/portbridge-web

# Frontend dependencies, unit tests, typecheck & production build
npm ci
npm test
npm run typecheck
npm run build

# Rust Agent, encrypted sessions & SDK checks + release build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml --all-targets
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
npm run tauri:build -- --no-bundle
```

Platform packaging scripts live in `packaging/windows/` (`Build.ps1`, `Verify.ps1`) and `packaging/linux/` (`build.sh`, `verify.sh`). See [apps/portbridge-web/README.md](apps/portbridge-web/README.md) for local dev and Playwright UI regression commands.

### Python, Embedded C99 & Rust Codec Tests

```bash
# Python tests & P0 simulator
PYTHONPATH=src python3 -m unittest discover -s tests -v
PYTHONPATH=src python3 -m usb_bridge

# Embedded C99 state machine & cross-language Protobuf fixture tests
cmake -S sdk/embedded -B build/embedded
cmake --build build/embedded --config Release
ctest --test-dir build/embedded --output-on-failure -C Release

# Rust control-plane codec tests
cargo test --manifest-path sdk/rust/control_plane_codec/Cargo.toml --all-targets
```

### Continuous Integration

GitHub Actions (`.github/workflows/ci.yml`) runs two matrices:

- **Desktop matrix**: `windows-2025`, `ubuntu-24.04`, `ubuntu-24.04-arm`, and `macos-15` (UI tests, Rust `fmt`/`test`/`clippy`/release build, plus Linux `.deb` build & dry-run apt verification).
- **Codec compatibility matrix**: `ubuntu-24.04`, `windows-2025`, and `macos-15` (Protobuf descriptor diff check, generated Python/Rust/`protobuf-c` cross-verification against handwritten codecs, C99 CMake tests, and Python unit tests).

## Repository Structure

| Directory | Purpose |
| :--- | :--- |
| [`relay/`](relay) | Standalone Rust relay and Docker Compose deployment |
| [`apps/portbridge-web/`](apps/portbridge-web) | LendUSB desktop app (React 19 + TypeScript UI and Tauri 2 / Rust resident Agent, TLS tunnel & userspace SDK; directory name retained for compatibility) |
| [`packaging/`](packaging) | Windows (Inno Setup driver installer, firewall isolation) and Linux (`.deb`, systemd sockets, polkit role configurator) |
| [`schemas/`](schemas) | Frozen Protobuf v3 control-plane schema (`control-plane.proto`) and descriptor baseline |
| [`sdk/embedded/`](sdk/embedded) | No-alloc C99 embedded client state machine and Protobuf wire codec |
| [`sdk/rust/control_plane_codec/`](sdk/rust/control_plane_codec) | Std-only Rust control-plane Protobuf codec crate |
| [`src/usb_bridge/`](src/usb_bridge) | Python P0 protocol simulator, lease state machine, and Linux / Windows USB/IP CLI adapters & preflight |
| [`tests/`](tests) | Python test suite and cross-language shared wire fixtures (`tests/fixtures/control_plane/`) |
| [`ci/`](ci) | Schema descriptor diff checker and generated-code compatibility probes |
| [`docs/`](docs) | Architecture, desktop API specs (`0.2`–`0.6`), integration guides, SDK docs, troubleshooting & verification records |

## Documentation

Browse the full documentation index at [**docs/README.md**](docs/README.md) *(primarily written in Simplified Chinese)*:

- **Getting Started**: [Quick Start](docs/ui/quickstart-flow.md) · [Windows Installer](docs/integration/windows-installer.md) · [Ubuntu 0.6 Desktop Guide](docs/integration/linux-desktop-0.6.md)
- **Architecture & Protocol**: [Architecture Design](docs/architecture/usb-bridge-design.md) · [Control Plane v1](docs/api/control-plane-v0.md) · [Protobuf Codec](docs/api/control-plane-codec.md)
- **Desktop API & SDK**: [Desktop API 0.6](docs/api/desktop-0.6.md) · [Desktop API 0.5](docs/api/desktop-0.5.md) · [Security Boundaries 0.4](docs/api/desktop-0.4.md) · [Userspace Rust USB SDK](docs/sdk/desktop-usb-0.6.md) · [Embedded C99 SDK](docs/sdk/embedded-sdk-design.md)
- **Verification & Troubleshooting**: [0.6.0 Verification](docs/verification/desktop-0.6.md) · [0.5.0 Windows Verification](docs/verification/windows-0.5.md) · [Linux 0.6 Troubleshooting](docs/troubleshooting/desktop-linux-0.6.md)

## Security, Contributing & License

- **Security & Trust Boundaries**: Keep raw USB/IP and the desktop listener private. For cross-network use, expose only the dedicated relay port. Do not share boot disks, actively writing storage media, your sole keyboard/mouse, or the network adapter carrying your remote session. See [SECURITY.md](SECURITY.md).
- **Contributing**: Issues, real-hardware test reports, and Pull Requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).
- The [MIT License](LICENSE) allows commercial use of LendUSB's own work. Retain the copyright and license notices. The Windows offline edition requires the matching source archive and a separate redistribution review. Ubuntu ships USB/IP tools with their corresponding source. Open **About → Open-source license** for offline terms. Under **Third-party components**, search by name or license and copy source URLs. When redistributing, retain the [third-party notices](THIRD_PARTY_LICENSES.md) and follow the [release checks](docs/verification/licenses.md).
