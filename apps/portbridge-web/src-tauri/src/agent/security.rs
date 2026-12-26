/*!
 * 安全管理管道与网络协议分离。所有桌面平台及单帧入口先执行相同的严格校验。
 */
use super::{fail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::Ipv4Addr;

/** 临时批准仅供一次导入，不能序列化为跨会话的永久批准。 */
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Policy {
    Ask,
    Once,
    Always,
    Deny,
}

/** 只对原始私网目标及完整设备摘要续接。票据只在当前申请有效期内使用。 */
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ApprovalRef {
    pub host: Ipv4Addr,
    pub id: String,
    pub ticket: String,
}

/** 安全设置从不接受客户端提供的证书、程序路径、规则或自由文本。 */
#[derive(Deserialize)]
#[serde(
    tag = "command",
    content = "payload",
    rename_all = "SCREAMING_SNAKE_CASE",
    deny_unknown_fields
)]
pub(super) enum Action {
    RelayStatus {},
    RelayTest {},
    /** 自动操作仅引用 Agent 已确认的收藏，全部偏好都须明确给出。 */
    FavoriteAutomation {
        key: String,
        #[serde(rename = "onStartup")]
        on_startup: bool,
        #[serde(rename = "onOnline")]
        on_online: bool,
        #[serde(rename = "autoRecover")]
        auto_recover: bool,
        #[serde(rename = "allowRelay")]
        allow_relay: bool,
    },
    CancelAutomation {
        key: String,
    },
    RelayConfigure {
        endpoint: String,
        key: String,
    },
    RelayDisable {},
    RelayInvite {},
    RelayCancel {},
    RelayJoin {
        invite: String,
    },
    PeerProbe {
        peer: String,
    },
    PeerUpdate {
        peer: String,
        alias: String,
        favorite: bool,
    },
    DeviceCenter {},
    ExportDiagnostics {},
    FavoriteSet {
        key: String,
        enabled: bool,
        #[serde(rename = "autoRecover")]
        auto_recover: bool,
    },
    FavoriteResolve {
        key: String,
    },
    SecurityStatus {},
    CheckApproval(ApprovalRef),
    CancelClaim(ApprovalRef),
    ResumeClaim(ApprovalRef),
    PairRequest {
        host: Ipv4Addr,
    },
    PairOpen {
        host: Ipv4Addr,
    },
    PairCancel {
        host: Ipv4Addr,
    },
    PairConnect {
        host: Ipv4Addr,
        code: String,
    },
    SetPolicy {
        peer: String,
        id: String,
        policy: Policy,
    },
    RevokePeer {
        peer: String,
    },
    EndSession {
        peer: String,
        id: String,
    },
    PauseSharing {
        paused: bool,
    },
    SetAutostart {
        enabled: bool,
    },
}

/** 物理设备摘要和证书指纹均是小写 SHA-256，禁止通配符或前缀匹配。 */
pub(super) fn digest(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

/** 240/8 仅为本进程保留的证书引用，不能直接用于 IP 拨号或主机发现。 */
pub(super) fn target(ip: Ipv4Addr) -> bool {
    ip.is_private() || ip.octets()[0] == 240
}

/** 配置只接受主机和非零 TCP 端口，不接受 URI、凭据或额外选项。 */
pub(super) fn endpoint_ok(value: &str) -> bool {
    let Some((name, port)) = value.rsplit_once(':') else {
        return false;
    };
    name.len() <= 253
        && name.split('.').all(|part| {
            (1..=63).contains(&part.len())
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        && port.len() <= 5
        && port.bytes().all(|b| b.is_ascii_digit())
        && port.parse::<u16>().is_ok_and(|p| p > 0)
}

/** 分离目标路由和一次性口令。后者不交给中继服务器。 */
pub(super) fn invitation(value: &str) -> Option<(&str, &str)> {
    let (route, secret) = value.strip_prefix("LU7-")?.split_once('-')?;
    (digest(route)
        && secret.len() == 32
        && secret
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()))
    .then_some((route, secret))
}

/** 未识别的命令留给既有白名单，已识别但形状错误的命令不会降级。 */
pub(super) fn parse(command: &str, payload: &Value) -> Result<Option<Action>> {
    if !matches!(
        command,
        "RELAY_STATUS"
            | "RELAY_TEST"
            | "FAVORITE_AUTOMATION"
            | "CANCEL_AUTOMATION"
            | "RELAY_CONFIGURE"
            | "RELAY_DISABLE"
            | "RELAY_INVITE"
            | "RELAY_CANCEL"
            | "RELAY_JOIN"
            | "PEER_PROBE"
            | "PEER_UPDATE"
            | "SECURITY_STATUS"
            | "DEVICE_CENTER"
            | "EXPORT_DIAGNOSTICS"
            | "FAVORITE_SET"
            | "FAVORITE_RESOLVE"
            | "CHECK_APPROVAL"
            | "CANCEL_CLAIM"
            | "RESUME_CLAIM"
            | "PAIR_REQUEST"
            | "PAIR_OPEN"
            | "PAIR_CANCEL"
            | "PAIR_CONNECT"
            | "SET_POLICY"
            | "END_SESSION"
            | "REVOKE_PEER"
            | "PAUSE_SHARING"
            | "SET_AUTOSTART"
    ) {
        return Ok(None);
    }
    let bad = || fail("INVALID_ARGUMENT", "请检查配对码、电脑地址和设备选择。");
    if !payload.is_object() || payload.get("host").is_some_and(|h| !h.is_string()) {
        return Err(bad());
    }
    let action: Action =
        serde_json::from_value(json!({"command":command,"payload":payload})).map_err(|_| bad())?;
    let valid = match &action {
        Action::RelayConfigure { endpoint, key } => endpoint_ok(endpoint) && digest(key),
        Action::RelayJoin { invite } => invitation(invite).is_some(),
        Action::PeerProbe { peer } => digest(peer),
        Action::PeerUpdate { peer, alias, .. } => {
            digest(peer) && alias.chars().count() <= 40 && !alias.chars().any(char::is_control)
        }
        Action::FavoriteResolve { key }
        | Action::FavoriteAutomation { key, .. }
        | Action::CancelAutomation { key } => digest(key),
        Action::FavoriteSet {
            key,
            enabled,
            auto_recover,
        } => digest(key) && (*enabled || !*auto_recover),
        Action::CheckApproval(a) | Action::CancelClaim(a) | Action::ResumeClaim(a) => {
            target(a.host) && digest(&a.id) && digest(&a.ticket)
        }
        Action::PairConnect { host, code } => {
            host.is_private() && code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit())
        }
        Action::PairOpen { host } | Action::PairRequest { host } | Action::PairCancel { host } => {
            host.is_private()
        }
        Action::SetPolicy { peer, id, .. } | Action::EndSession { peer, id } => {
            digest(peer) && digest(id)
        }
        Action::RevokePeer { peer } => digest(peer),
        _ => true,
    };
    if !valid {
        return Err(bad());
    }
    Ok(Some(action))
}
