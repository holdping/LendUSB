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

/** 未识别的命令留给既有白名单，已识别但形状错误的命令不会降级。 */
pub(super) fn parse(command: &str, payload: &Value) -> Result<Option<Action>> {
    if !matches!(
        command,
        "SECURITY_STATUS"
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
        Action::FavoriteResolve { key } => digest(key),
        Action::FavoriteSet {
            key,
            enabled,
            auto_recover,
        } => digest(key) && (*enabled || !*auto_recover),
        Action::CheckApproval(a) | Action::CancelClaim(a) | Action::ResumeClaim(a) => {
            a.host.is_private() && digest(&a.id) && digest(&a.ticket)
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
