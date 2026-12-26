<div align="center">
  <img src="apps/portbridge-web/src-tauri/icons/128x128.png" alt="LendUSB Logo" width="88" height="88" />
  <h1>LendUSB</h1>
  <p>
    <strong>Keep it plugged in. Use it on another computer.</strong><br />
    Share USB devices on your LAN or through a self-hosted relay.
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-1.0.0--rc.1-2563eb?style=flat-square" alt="Version 1.0.0-rc.1" />
    <a href="https://github.com/holdping/LendUSB/actions/workflows/ci.yml"><img src="https://github.com/holdping/LendUSB/actions/workflows/ci.yml/badge.svg?branch=master" alt="LendUSB CI" /></a>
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

**LendUSB** lets you use a USB device plugged into another computer. Leave a development board on a Windows test bench and open its serial port from an Ubuntu laptop. Connect directly on a LAN or use a [self-hosted relay](docs/api/desktop-0.7.md) across networks.

> [!IMPORTANT]
> **Version 1.0.0-rc.1 is a release candidate for testing.** The [GitHub repository](https://github.com/holdping/LendUSB) hosts the source. No production-signed installer has been released. RC1 has no embedded production update key. See the [signature guide](docs/api/desktop-1.0.md) and [verification report](docs/verification/desktop-1.0.md).

**Start here**　[Two-computer walkthrough](docs/ui/quickstart-flow.md) · [Windows setup](docs/integration/windows-installer.md) · [Ubuntu setup](docs/integration/linux-setup.md) · [Service and CLI](docs/api/desktop-0.9.md)

## Screenshots

These RC1 screenshots follow one simulated serial board from host A to client B. All addresses and device details are examples. Only computer fingerprints are masked. Select an image to enlarge it.

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>1　Choose a device on A</strong>
      <p>Check the model and USB port, then start sharing.</p>
      <a href="docs/assets/screenshots/portbridge-share.png"><img src="docs/assets/screenshots/portbridge-share.png" alt="Host A selects a CH340 serial board in the local device list" /></a>
    </td>
    <td width="50%" valign="top">
      <strong>2　Request the device from B</strong>
      <p>Pair with A, select the board and choose Connect.</p>
      <a href="docs/assets/screenshots/portbridge-discovery.png"><img src="docs/assets/screenshots/portbridge-discovery.png" alt="Client B selects the board on port 3-2 from three remote devices" /></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>3　Approve access on A</strong>
      <p>Check the computer and device, then grant one-time or persistent access.</p>
      <a href="docs/assets/screenshots/portbridge-security.png"><img src="docs/assets/screenshots/portbridge-security.png" alt="Access request with a countdown and masked computer fingerprints" /></a>
    </td>
    <td width="50%" valign="top">
      <strong>4　Verify the session on B</strong>
      <p>Check the virtual port, throughput, connection path and latency.</p>
      <a href="docs/assets/screenshots/portbridge-connected.png"><img src="docs/assets/screenshots/portbridge-connected.png" alt="Serial board on an encrypted direct connection with transfer and recovery details" /></a>
    </td>
  </tr>
</table>

## Key Features

- **Per-device access.** Pair once to browse shared devices. The host can ask every time, always allow or deny each computer and device combination.
- **Device center.** Browse local, remote, saved and connected devices. Assign aliases, pin devices, run batch operations or reconnect from the same page.
- **Optional automation.** The host can enable [unattended sharing](docs/api/desktop-0.9.md) for eligible devices. The client separately controls [startup connections, availability triggers and recovery](docs/api/desktop-0.8.md) for each favorite.
- **Diagnostics.** Inspect drivers, isolation and service status, or export a redacted report. The About panel checks local Downloads for stable installers without downloading or running them.

## Platform Support & Status

| Platform | Capabilities | Verification scope |
| --- | --- | --- |
| Windows x64, build 18362 or later | Host via `usbipd-win`, client via `usbip-win2`, optional Windows service | Desktop build and installer preflight passed. RC1 service registration and hardware endurance tests are pending |
| Ubuntu 24.04 amd64 | Host via `usbip-host`, client via `vhci-hcd`, optional systemd service | Desktop and headless packages, isolated processes and simulated transfers tested |
| Ubuntu 24.04 arm64 | Packaging scripts support the architecture | [Debian package verification failed in the first CI run](https://github.com/holdping/LendUSB/actions/runs/51965095818/job/160667059010). Retest pending |
| macOS on Apple Silicon | Discovery, pairing, enumeration and userspace Rust SDK preview | No OS-level virtual USB attachment. Hardware verification pending |
| Linux NAS | Optional headless package or Compose with host USB/IP support | Isolated container startup and recovery tested. Physical NAS drivers remain unverified |

The [compatibility matrix](docs/verification/desktop-1.0.md#兼容性矩阵) covers 12 simulated transfers between Windows and Ubuntu using RC1 and 0.9.0 in both directions, directly and via a relay. Physical device compatibility depends on drivers and network conditions.

## Architecture

[![LendUSB architecture showing host and client drivers, local discovery, encrypted direct communication and an optional relay](docs/assets/lendusb-architecture.png)](docs/architecture/usb-bridge-architecture.html)

[Full-size diagram](docs/assets/lendusb-architecture.png) · [HTML diagram with export controls](docs/architecture/usb-bridge-architecture.html) · [Design notes](docs/architecture/usb-bridge-design.md)

Download the HTML file and open it in a browser. Use the **⋯** menu to copy the diagram or export PNG and PDF files. The diagram works offline. Exporting requires the external scripts to load.

| Channel | Purpose |
| --- | --- |
| UDP `43240` | Discover computers on the local subnet. Pairing and authentication establish identity |
| TCP `43241` | Pair on the LAN and establish direct connections. Paired peers use mutual TLS 1.3 for USB data |
| TCP `43242` | Default port of the optional self-hosted relay. Both agents connect outbound. The host controls device access |
| TCP `3240` | Native USB/IP stays isolated by Windows firewall rules or a private network namespace on Linux |

## Quick Start

### 1. Prepare both computers

Enable sharing on **host A**, where the device is plugged in, and client access on **computer B**, where you want to use it. The operating systems can differ. Start with an idle USB serial board or a gamepad.

**Windows x64.** Follow the [Windows installation guide](docs/integration/windows-installer.md) to build or obtain a trusted copy of `LendUSB-Setup-1.0.0-rc.1-x64.exe`. Select the roles and restart if prompted. The offline bundle is for local testing only.

**Ubuntu 24.04 amd64.** Follow the [Ubuntu guide](docs/integration/linux-setup.md) or use the `lendusb-ubuntu-24.04` test artifact from [this CI run](https://github.com/holdping/LendUSB/actions/runs/51965095818) while available. Run these commands as a regular user in the installer directory.

```bash
python3 -I ./LendUSB-Setup-1.0.0~rc.1-2-amd64.run --check
python3 -I ./LendUSB-Setup-1.0.0~rc.1-2-amd64.run --role both
```

Replace `both` with `share` or `connect` for a single role. Open **Runtime Status** and run diagnostics to confirm that the selected components are ready.

### 2. Pair, connect and release

1. **Share on A.** Close applications using the device. In Share Local Devices, verify the name and USB port, then confirm sharing.
2. **Pair from B.** In Connect Remote Devices, select A or enter its private IPv4 address. Approve pairing on A under Security, then enter the six-digit code on B within two minutes.
3. **Request access on B.** Select the device and connect. When approval is required, confirm the computer and device on A. B resumes the same request automatically.
4. **Verify and release on B.** Check the virtual port in Connected Devices and test it with a local application. Stop I/O, safely eject any mounted storage, then disconnect on B. Stop sharing on A when finished.

### 3. Optional service and CLI

Desktop mode is the default. For unattended operation, see the [service and CLI guide](docs/api/desktop-0.9.md). The Windows service requires the default installation directory and its own pairing. In service mode, connections can remain active after the desktop exits.

```bash
lendusb service status --json
lendusb status --json
lendusb devices
lendusb ports
```

The first command works when the service is stopped. The remaining commands require a running service. On Windows, run `.\lendusb.exe` from the installation directory in an elevated PowerShell session. Before upgrading, release devices and quit the tray application. If the Windows service is registered, run `.\lendusb.exe service remove` and re-enable it after upgrading.

## SDKs & Protocol Stack

### Userspace Rust USB SDK (Developer Preview)

`portbridge_lib::sdk` lets Rust applications enumerate and perform Control / Bulk / Interrupt transfers against authorized remote USB devices without virtual bus kernel drivers (isochronous transfers and OS virtual COM ports are not included).

```bash
cd apps/portbridge-web/src-tauri

# Replace the example address with the private IPv4 address of the paired host.
# 1. List the shared devices on that host
cargo run --example usb_descriptor -- 10.80.0.11

# 2. Replace DEVICE_ID with the full ID from the list to read the 18-byte descriptor.
cargo run --example usb_descriptor -- 10.80.0.11 "DEVICE_ID"
```

> Pair both machines in the desktop app first, then exit the client tray app and stop any service using the same identity store. Full API reference: [Userspace Rust USB SDK](docs/sdk/desktop-usb-0.6.md).

### Frozen Control Plane & Reference Implementations

| Component | Path | Highlights | Docs |
| :--- | :--- | :--- | :--- |
| **Control-Plane Schema** | [`schemas/control-plane.proto`](schemas/control-plane.proto) | Frozen Protobuf v3 field tags, enums & descriptor baseline | [Schema Notes](schemas/README.md) · [Protocol Spec](docs/api/control-plane-v0.md) |
| **Python P0 Simulator** | [`src/usb_bridge/`](src/usb_bridge) | 24-byte envelope, lease state machine, USB/IP wire codec & in-memory simulator | [Codec Reference](docs/api/control-plane-codec.md) |
| **Embedded C99 SDK** | [`sdk/embedded/`](sdk/embedded) | Zero heap allocation, non-blocking, caller-owned TX/RX buffers | [Embedded README](sdk/embedded/README.md) · [Design Doc](docs/sdk/embedded-sdk-design.md) |
| **Rust Control-Plane Codec** | [`sdk/rust/control_plane_codec/`](sdk/rust/control_plane_codec) | Std-only full schema codec with canonical encoding | [Rust Codec README](sdk/rust/control_plane_codec/README.md) |

> [!CAUTION]
> The P0 Python simulator uses JSON diagnostic payloads. The embedded C SDK defaults to a fixed binary profile. The Protobuf codecs have their own wire format. Use the same profile at both ends of each connection.

## Build & Verification

```bash
git clone https://github.com/holdping/LendUSB.git
cd LendUSB
```

### Prerequisites

- **Desktop builds** use Node.js 24 and stable Rust with `clippy` and `rustfmt`. Windows also needs Visual Studio C++ Build Tools and WebView2. Ubuntu needs `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libssl-dev`, `build-essential`, `pkg-config`.
- **Protocol and embedded tests** require Python 3.11+, CMake and a C99 compiler (GCC, Clang or MSVC).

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
cargo test --manifest-path src-tauri/Cargo.toml --locked --all-targets
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo build --manifest-path src-tauri/Cargo.toml --locked --release --features tauri/custom-protocol
cd ../..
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

[GitHub Actions](https://github.com/holdping/LendUSB/actions/workflows/ci.yml) runs [checks](.github/workflows/ci.yml) for notices, signature tooling, generated code and two platform matrices.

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
| [`docs/`](docs) | Architecture, desktop API specs and CLI, integration guides, SDK docs, troubleshooting & verification records |

## Documentation

The [documentation index](docs/README.md) is primarily in Simplified Chinese.

| Task | Guides |
| --- | --- |
| First connection | [Walkthrough](docs/ui/quickstart-flow.md) · [Windows](docs/integration/windows-installer.md) · [Ubuntu](docs/integration/linux-setup.md) |
| Everyday use | [Relay and invitations](docs/api/desktop-0.7.md) · [Automation](docs/api/desktop-0.8.md) · [Service and CLI](docs/api/desktop-0.9.md) |
| Integration | [Architecture](docs/architecture/usb-bridge-design.md) · [Protocol](docs/api/control-plane-v0.md) · [Rust SDK](docs/sdk/desktop-usb-0.6.md) · [Embedded SDK](docs/sdk/embedded-sdk-design.md) |
| Verification | [Update checks](docs/api/desktop-1.0.md) · [RC1 results](docs/verification/desktop-1.0.md) · [Service troubleshooting](docs/troubleshooting/service-0.9.md) · [Native USB/IP](docs/integration/linux-usbip.md) |

## Security, Contributing & License

- **Security & Trust Boundaries**: Keep raw USB/IP and the desktop listener private. For cross-network use, expose only the dedicated relay port. Do not share boot disks, actively writing storage media, your sole keyboard/mouse, or the network adapter carrying your remote session. See [SECURITY.md](SECURITY.md).
- **Contributing**: Issues, real-hardware test reports, and Pull Requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).
- The [MIT License](LICENSE) allows commercial use of LendUSB's own work. Retain the copyright and license notices. The Windows offline edition requires the matching source archive and a separate redistribution review. Ubuntu ships USB/IP tools with their corresponding source. Open **About → Open-source license** for offline terms. Under **Third-party components**, search by name or license and copy source URLs. When redistributing, retain the [third-party notices](THIRD_PARTY_LICENSES.md) and follow the [release checks](docs/verification/licenses.md).
