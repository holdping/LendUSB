/*
 * USB Bridge 控制面 Protobuf codec 的 Rust 参考实现。
 *
 * 该 crate 不依赖 prost 或 protobuf runtime，便于在没有网络和生成器的
 * 环境中运行 fixture 测试。编码按字段号升序输出，解码忽略合法未知字段。
 */

#![forbid(unsafe_code)]

use std::fmt;

const MAX_MESSAGE_BYTES: usize = 1 << 20;
const MAX_STRING_BYTES: usize = 256;
const MAX_REPEATED_VALUES: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodecError(&'static str);

impl CodecError {
    /* 创建固定字符串错误，避免 codec 在嵌入式测试中分配诊断文本。 */
    fn new(message: &'static str) -> Self {
        Self(message)
    }
}

impl fmt::Display for CodecError {
    /* 让 cargo test 的断言输出可读错误。 */
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.0)
    }
}

impl std::error::Error for CodecError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum Platform {
    /* Platform 的数值与 control-plane.proto 固定。 */
    Linux = 1,
    Windows = 2,
    Macos = 3,
    Embedded = 4,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum Mode {
    /* Mode 的数值与 control-plane.proto 固定。 */
    Transparent = 1,
    Sdk = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum DeviceState {
    /* DeviceState 的数值与 control-plane.proto 固定。 */
    Shareable = 1,
    Reserved = 2,
    Active = 3,
    Blocked = 4,
    Offline = 5,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum ErrorCode {
    /* Error.Code 的数值一旦发布不得重排。 */
    Unauthenticated = 1,
    PermissionDenied = 2,
    NotFound = 3,
    AlreadyClaimed = 4,
    StaleLease = 5,
    Unsupported = 6,
    InvalidArgument = 7,
    ResourceExhausted = 8,
    DeviceGone = 9,
    DriverBusy = 10,
    TransferFailed = 11,
    TransportUnavailable = 12,
    Internal = 13,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hello {
    /* HELLO 的 required-by-contract 字段集合。 */
    pub protocol_versions: Vec<u32>,
    pub agent_version: String,
    pub node_id: Vec<u8>,
    pub platform: Platform,
    pub architecture: String,
    pub modes: Vec<Mode>,
    pub nonce: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaimGrant {
    /* CLAIM_GRANT 的租约身份和一次性 data token。 */
    pub device_id: Vec<u8>,
    pub lease_id: Vec<u8>,
    pub fencing_token: Vec<u8>,
    pub expires_at_unix_ms: u64,
    pub data_endpoint: String,
    pub data_token: Vec<u8>,
    pub state: DeviceState,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ErrorMessage {
    /* ERROR 的机器可读字段。 */
    pub code: ErrorCode,
    pub retryable: bool,
    pub retry_after_ms: u32,
    pub detail_id: String,
}

fn encode_varint(mut value: u64, output: &mut Vec<u8>) {
    /* 输出最短形式的无符号 varint。 */
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        output.push(byte);
        if value == 0 {
            return;
        }
    }
}

fn decode_varint(data: &[u8], offset: &mut usize) -> Result<u64, CodecError> {
    /* 读取并校验 canonical varint，避免十字节整数溢出。 */
    let start = *offset;
    let mut value = 0u64;
    for count in 0..10usize {
        let byte = *data
            .get(*offset)
            .ok_or_else(|| CodecError::new("truncated varint"))?;
        *offset += 1;
        if count == 9 && byte > 1 {
            return Err(CodecError::new("varint exceeds uint64"));
        }
        value |= u64::from(byte & 0x7f) << (count * 7);
        if byte & 0x80 == 0 {
            let mut canonical = Vec::new();
            encode_varint(value, &mut canonical);
            if data.get(start..*offset) != Some(canonical.as_slice()) {
                return Err(CodecError::new("non-canonical varint"));
            }
            return Ok(value);
        }
    }
    Err(CodecError::new("varint is too long"))
}

fn push_key(field: u32, wire: u8, output: &mut Vec<u8>) -> Result<(), CodecError> {
    /* 写入字段 key，只接受本 crate 使用的三种 wire type。 */
    if field == 0 || field > 0x1fff_ffff || !matches!(wire, 0 | 2) {
        return Err(CodecError::new("invalid field key"));
    }
    encode_varint((u64::from(field) << 3) | u64::from(wire), output);
    Ok(())
}

fn push_varint_field(field: u32, value: u64, output: &mut Vec<u8>) -> Result<(), CodecError> {
    /* 写入 varint 字段。 */
    push_key(field, 0, output)?;
    encode_varint(value, output);
    Ok(())
}

fn push_bytes_field(field: u32, value: &[u8], output: &mut Vec<u8>) -> Result<(), CodecError> {
    /* 写入 length-delimited bytes 字段。 */
    if value.len() > MAX_MESSAGE_BYTES {
        return Err(CodecError::new("bytes field exceeds maximum length"));
    }
    push_key(field, 2, output)?;
    encode_varint(value.len() as u64, output);
    output.extend_from_slice(value);
    Ok(())
}

fn push_string_field(field: u32, value: &str, output: &mut Vec<u8>) -> Result<(), CodecError> {
    /* 检查 UTF-8 字节长度后写入字符串字段。 */
    if value.len() > MAX_STRING_BYTES {
        return Err(CodecError::new("string field exceeds maximum length"));
    }
    push_bytes_field(field, value.as_bytes(), output)
}

fn packed_u32(values: &[u32]) -> Vec<u8> {
    /* 生成 repeated uint32/enum 的 packed payload。 */
    let mut payload = Vec::new();
    for value in values {
        encode_varint(u64::from(*value), &mut payload);
    }
    payload
}

fn parse_fields<F>(data: &[u8], mut visitor: F) -> Result<(), CodecError>
where
    F: FnMut(u32, u8, &[u8], Option<u64>) -> Result<(), CodecError>,
{
    /* 逐字段解析并把未知字段的原始 bytes 交给 visitor 跳过。 */
    if data.len() > MAX_MESSAGE_BYTES {
        return Err(CodecError::new("message exceeds maximum length"));
    }
    let mut offset = 0usize;
    while offset < data.len() {
        let key = decode_varint(data, &mut offset)?;
        let field = (key >> 3) as u32;
        let wire = (key & 7) as u8;
        if field == 0 || !matches!(wire, 0 | 1 | 2 | 5) {
            return Err(CodecError::new("invalid field wire type"));
        }
        match wire {
            0 => {
                let value = decode_varint(data, &mut offset)?;
                visitor(field, wire, &[], Some(value))?;
            }
            1 => {
                let end = offset
                    .checked_add(8)
                    .ok_or_else(|| CodecError::new("length overflow"))?;
                let bytes = data
                    .get(offset..end)
                    .ok_or_else(|| CodecError::new("truncated fixed64"))?;
                offset = end;
                visitor(field, wire, bytes, None)?;
            }
            2 => {
                let length64 = decode_varint(data, &mut offset)?;
                if length64 > usize::MAX as u64 {
                    return Err(CodecError::new("length does not fit usize"));
                }
                let length = length64 as usize;
                if length > MAX_MESSAGE_BYTES {
                    return Err(CodecError::new("length-delimited field is too large"));
                }
                let end = offset
                    .checked_add(length)
                    .ok_or_else(|| CodecError::new("length overflow"))?;
                let bytes = data
                    .get(offset..end)
                    .ok_or_else(|| CodecError::new("truncated bytes field"))?;
                offset = end;
                visitor(field, wire, bytes, None)?;
            }
            5 => {
                let end = offset
                    .checked_add(4)
                    .ok_or_else(|| CodecError::new("length overflow"))?;
                let bytes = data
                    .get(offset..end)
                    .ok_or_else(|| CodecError::new("truncated fixed32"))?;
                offset = end;
                visitor(field, wire, bytes, None)?;
            }
            _ => return Err(CodecError::new("unsupported wire type")),
        }
    }
    Ok(())
}

fn packed_values(data: &[u8]) -> Result<Vec<u32>, CodecError> {
    /* 解码 packed repeated 数值，并拒绝 uint32 之外的值。 */
    let mut values = Vec::new();
    let mut offset = 0usize;
    while offset < data.len() {
        let value = decode_varint(data, &mut offset)?;
        if value > u64::from(u32::MAX) {
            return Err(CodecError::new("packed value exceeds uint32"));
        }
        values.push(value as u32);
    }
    Ok(values)
}

fn platform_from(value: u64) -> Result<Platform, CodecError> {
    /* 将 wire enum 转为强类型并拒绝 unspecified/unknown。 */
    match value {
        1 => Ok(Platform::Linux),
        2 => Ok(Platform::Windows),
        3 => Ok(Platform::Macos),
        4 => Ok(Platform::Embedded),
        _ => Err(CodecError::new("unknown platform")),
    }
}

fn mode_from(value: u32) -> Result<Mode, CodecError> {
    /* 将 Mode wire enum 转为强类型。 */
    match value {
        1 => Ok(Mode::Transparent),
        2 => Ok(Mode::Sdk),
        _ => Err(CodecError::new("unknown mode")),
    }
}

fn state_from(value: u64) -> Result<DeviceState, CodecError> {
    /* 将 DeviceState wire enum 转为强类型。 */
    match value {
        1 => Ok(DeviceState::Shareable),
        2 => Ok(DeviceState::Reserved),
        3 => Ok(DeviceState::Active),
        4 => Ok(DeviceState::Blocked),
        5 => Ok(DeviceState::Offline),
        _ => Err(CodecError::new("unknown device state")),
    }
}

fn error_code_from(value: u64) -> Result<ErrorCode, CodecError> {
    /* 将 Error.Code wire enum 转为强类型。 */
    match value {
        1 => Ok(ErrorCode::Unauthenticated),
        2 => Ok(ErrorCode::PermissionDenied),
        3 => Ok(ErrorCode::NotFound),
        4 => Ok(ErrorCode::AlreadyClaimed),
        5 => Ok(ErrorCode::StaleLease),
        6 => Ok(ErrorCode::Unsupported),
        7 => Ok(ErrorCode::InvalidArgument),
        8 => Ok(ErrorCode::ResourceExhausted),
        9 => Ok(ErrorCode::DeviceGone),
        10 => Ok(ErrorCode::DriverBusy),
        11 => Ok(ErrorCode::TransferFailed),
        12 => Ok(ErrorCode::TransportUnavailable),
        13 => Ok(ErrorCode::Internal),
        _ => Err(CodecError::new("unknown error code")),
    }
}

fn validate_hello(message: &Hello) -> Result<(), CodecError> {
    /* 执行 HELLO 的必填、排序和固定长度检查。 */
    if message.protocol_versions.is_empty()
        || message.protocol_versions.len() > MAX_REPEATED_VALUES
        || message.protocol_versions.iter().any(|value| *value == 0)
        || message
            .protocol_versions
            .windows(2)
            .any(|pair| pair[1] > pair[0])
        || message.agent_version.is_empty()
        || message.agent_version.len() > 64
        || !(16..=32).contains(&message.node_id.len())
        || message.architecture.is_empty()
        || message.architecture.len() > 32
        || message.modes.is_empty()
        || message.modes.len() > MAX_REPEATED_VALUES
        || message.nonce.len() != 32
    {
        return Err(CodecError::new("HELLO constraint failed"));
    }
    Ok(())
}

pub fn encode_hello(message: &Hello) -> Result<Vec<u8>, CodecError> {
    /* 以 canonical field order 编码 HELLO。 */
    validate_hello(message)?;
    let modes: Vec<u32> = message.modes.iter().map(|mode| *mode as u32).collect();
    let mut output = Vec::new();
    push_bytes_field(1, &packed_u32(&message.protocol_versions), &mut output)?;
    push_string_field(2, &message.agent_version, &mut output)?;
    push_bytes_field(3, &message.node_id, &mut output)?;
    push_varint_field(4, message.platform as u64, &mut output)?;
    push_string_field(5, &message.architecture, &mut output)?;
    push_bytes_field(6, &packed_u32(&modes), &mut output)?;
    push_bytes_field(7, &message.nonce, &mut output)?;
    Ok(output)
}

pub fn decode_hello(data: &[u8]) -> Result<Hello, CodecError> {
    /* 解码 HELLO，unknown field 会自然落入 visitor 的忽略分支。 */
    let mut versions = Vec::new();
    let mut agent_version: Option<String> = None;
    let mut node_id: Option<Vec<u8>> = None;
    let mut platform: Option<Platform> = None;
    let mut architecture: Option<String> = None;
    let mut modes = Vec::new();
    let mut nonce: Option<Vec<u8>> = None;
    parse_fields(data, |field, wire, bytes, scalar| {
        match field {
            1 => {
                if wire == 2 {
                    versions.extend(packed_values(bytes)?);
                } else if wire == 0 {
                    let value = scalar.ok_or_else(|| CodecError::new("missing scalar"))?;
                    if value > u64::from(u32::MAX) {
                        return Err(CodecError::new("protocol version exceeds uint32"));
                    }
                    versions.push(value as u32);
                } else {
                    return Err(CodecError::new("protocol_versions wire mismatch"));
                }
                if versions.len() > MAX_REPEATED_VALUES {
                    return Err(CodecError::new("too many protocol versions"));
                }
            }
            2 => {
                if wire != 2 {
                    return Err(CodecError::new("agent_version wire mismatch"));
                }
                agent_version = Some(
                    String::from_utf8(bytes.to_vec())
                        .map_err(|_| CodecError::new("invalid UTF-8"))?,
                );
            }
            3 => {
                if wire != 2 {
                    return Err(CodecError::new("node_id wire mismatch"));
                }
                node_id = Some(bytes.to_vec());
            }
            4 => {
                if wire != 0 {
                    return Err(CodecError::new("platform wire mismatch"));
                }
                platform = Some(platform_from(
                    scalar.ok_or_else(|| CodecError::new("missing platform"))?,
                )?);
            }
            5 => {
                if wire != 2 {
                    return Err(CodecError::new("architecture wire mismatch"));
                }
                architecture = Some(
                    String::from_utf8(bytes.to_vec())
                        .map_err(|_| CodecError::new("invalid UTF-8"))?,
                );
            }
            6 => {
                let values = if wire == 2 {
                    packed_values(bytes)?
                } else if wire == 0 {
                    let value = scalar.ok_or_else(|| CodecError::new("missing mode"))?;
                    if value > u64::from(u32::MAX) {
                        return Err(CodecError::new("mode exceeds uint32"));
                    }
                    vec![value as u32]
                } else {
                    return Err(CodecError::new("modes wire mismatch"));
                };
                for value in values {
                    modes.push(mode_from(value)?);
                }
                if modes.len() > MAX_REPEATED_VALUES {
                    return Err(CodecError::new("too many modes"));
                }
            }
            7 => {
                if wire != 2 {
                    return Err(CodecError::new("nonce wire mismatch"));
                }
                nonce = Some(bytes.to_vec());
            }
            _ => {}
        }
        Ok(())
    })?;
    let message = Hello {
        protocol_versions: versions,
        agent_version: agent_version
            .ok_or_else(|| CodecError::new("HELLO missing agent_version"))?,
        node_id: node_id.ok_or_else(|| CodecError::new("HELLO missing node_id"))?,
        platform: platform.ok_or_else(|| CodecError::new("HELLO missing platform"))?,
        architecture: architecture.ok_or_else(|| CodecError::new("HELLO missing architecture"))?,
        modes,
        nonce: nonce.ok_or_else(|| CodecError::new("HELLO missing nonce"))?,
    };
    validate_hello(&message)?;
    Ok(message)
}

fn validate_claim_grant(message: &ClaimGrant) -> Result<(), CodecError> {
    /* 执行 CLAIM_GRANT 的身份和 token 长度检查。 */
    if message.device_id.len() != 16
        || message.lease_id.len() != 16
        || message.fencing_token.len() != 8
        || message.data_endpoint.is_empty()
        || message.data_endpoint.len() > MAX_STRING_BYTES
        || message.data_token.is_empty()
        || message.data_token.len() > 64
    {
        return Err(CodecError::new("CLAIM_GRANT constraint failed"));
    }
    Ok(())
}

pub fn encode_claim_grant(message: &ClaimGrant) -> Result<Vec<u8>, CodecError> {
    /* 以 canonical field order 编码 CLAIM_GRANT。 */
    validate_claim_grant(message)?;
    let mut output = Vec::new();
    push_bytes_field(1, &message.device_id, &mut output)?;
    push_bytes_field(2, &message.lease_id, &mut output)?;
    push_bytes_field(3, &message.fencing_token, &mut output)?;
    push_varint_field(4, message.expires_at_unix_ms, &mut output)?;
    push_string_field(5, &message.data_endpoint, &mut output)?;
    push_bytes_field(6, &message.data_token, &mut output)?;
    push_varint_field(7, message.state as u64, &mut output)?;
    Ok(output)
}

pub fn decode_claim_grant(data: &[u8]) -> Result<ClaimGrant, CodecError> {
    /* 解码 CLAIM_GRANT 并忽略未知字段。 */
    let mut device_id = None;
    let mut lease_id = None;
    let mut fencing_token = None;
    let mut expires_at_unix_ms = None;
    let mut data_endpoint = None;
    let mut data_token = None;
    let mut state = None;
    parse_fields(data, |field, wire, bytes, scalar| {
        match field {
            1 | 2 | 3 | 6 => {
                if wire != 2 {
                    return Err(CodecError::new("CLAIM_GRANT bytes wire mismatch"));
                }
                match field {
                    1 => device_id = Some(bytes.to_vec()),
                    2 => lease_id = Some(bytes.to_vec()),
                    3 => fencing_token = Some(bytes.to_vec()),
                    _ => data_token = Some(bytes.to_vec()),
                }
            }
            4 => {
                if wire != 0 {
                    return Err(CodecError::new("expires_at wire mismatch"));
                }
                expires_at_unix_ms = scalar;
            }
            5 => {
                if wire != 2 {
                    return Err(CodecError::new("data_endpoint wire mismatch"));
                }
                data_endpoint = Some(
                    String::from_utf8(bytes.to_vec())
                        .map_err(|_| CodecError::new("invalid UTF-8"))?,
                );
            }
            7 => {
                if wire != 0 {
                    return Err(CodecError::new("state wire mismatch"));
                }
                state = Some(state_from(
                    scalar.ok_or_else(|| CodecError::new("missing state"))?,
                )?);
            }
            _ => {}
        }
        Ok(())
    })?;
    let message = ClaimGrant {
        device_id: device_id.ok_or_else(|| CodecError::new("missing device_id"))?,
        lease_id: lease_id.ok_or_else(|| CodecError::new("missing lease_id"))?,
        fencing_token: fencing_token.ok_or_else(|| CodecError::new("missing fencing_token"))?,
        expires_at_unix_ms: expires_at_unix_ms.ok_or_else(|| CodecError::new("missing expiry"))?,
        data_endpoint: data_endpoint.ok_or_else(|| CodecError::new("missing endpoint"))?,
        data_token: data_token.ok_or_else(|| CodecError::new("missing data_token"))?,
        state: state.ok_or_else(|| CodecError::new("missing state"))?,
    };
    validate_claim_grant(&message)?;
    Ok(message)
}

pub fn encode_error(message: &ErrorMessage) -> Result<Vec<u8>, CodecError> {
    /* 以 canonical field order 编码 ERROR，并省略默认值。 */
    if message.detail_id.len() > 128 || (message.retry_after_ms != 0 && !message.retryable) {
        return Err(CodecError::new("ERROR constraint failed"));
    }
    let mut output = Vec::new();
    push_varint_field(1, message.code as u64, &mut output)?;
    if message.retryable {
        push_varint_field(2, 1, &mut output)?;
    }
    if message.retry_after_ms != 0 {
        push_varint_field(3, u64::from(message.retry_after_ms), &mut output)?;
    }
    if !message.detail_id.is_empty() {
        push_string_field(4, &message.detail_id, &mut output)?;
    }
    Ok(output)
}

pub fn decode_error(data: &[u8]) -> Result<ErrorMessage, CodecError> {
    /* 解码 ERROR 并验证 retry_after_ms 组合约束。 */
    let mut code = None;
    let mut retryable = false;
    let mut retry_after_ms = 0u32;
    let mut detail_id = String::new();
    parse_fields(data, |field, wire, bytes, scalar| {
        match field {
            1 | 2 | 3 => {
                if wire != 0 {
                    return Err(CodecError::new("ERROR scalar wire mismatch"));
                }
                let value = scalar.ok_or_else(|| CodecError::new("missing ERROR scalar"))?;
                match field {
                    1 => code = Some(error_code_from(value)?),
                    2 => {
                        if value > 1 {
                            return Err(CodecError::new("retryable must be bool"));
                        }
                        retryable = value != 0;
                    }
                    _ => {
                        if value > u64::from(u32::MAX) {
                            return Err(CodecError::new("retry_after exceeds uint32"));
                        }
                        retry_after_ms = value as u32;
                    }
                }
            }
            4 => {
                if wire != 2 {
                    return Err(CodecError::new("detail_id wire mismatch"));
                }
                detail_id = String::from_utf8(bytes.to_vec())
                    .map_err(|_| CodecError::new("invalid UTF-8"))?;
            }
            _ => {}
        }
        Ok(())
    })?;
    if retry_after_ms != 0 && !retryable {
        return Err(CodecError::new("retry_after requires retryable"));
    }
    Ok(ErrorMessage {
        code: code.ok_or_else(|| CodecError::new("ERROR missing code"))?,
        retryable,
        retry_after_ms,
        detail_id,
    })
}

/*
 * 以下结构覆盖 control-plane.proto 中尚未在首批 fixture 暴露的消息。
 * 所有 encoder 都复用上面的 wire reader/writer，确保字段顺序、varint 和
 * unknown-field 行为与 HELLO、CLAIM_GRANT、ERROR 完全一致。
 */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum Capability {
    /* Capability 的数值与冻结 schema 一一对应。 */
    Control = 1,
    Bulk = 2,
    Interrupt = 3,
    Isochronous = 4,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Limits {
    /* HELLO_ACK 的嵌套资源限制。 */
    pub max_payload_bytes: u32,
    pub max_inflight_urbs: u32,
    pub max_transfer_bytes: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelloAck {
    /* HELLO_ACK 的协商结果和资源限制。 */
    pub selected_version: u32,
    pub server_node_id: Vec<u8>,
    pub requires_auth: bool,
    pub limits: Limits,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Auth {
    /* AUTH 的主体、配对材料和设备过滤器。 */
    pub principal_id: String,
    pub pairing_token: Vec<u8>,
    pub certificate_fingerprint: Vec<u8>,
    pub requested_device_ids: Vec<Vec<u8>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthResult {
    /* AUTH_RESULT 的认证结果。 */
    pub accepted: bool,
    pub principal_id: String,
    pub policy_version: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceSummary {
    /* DEVICE_LIST 中的脱敏设备摘要。 */
    pub device_id: Vec<u8>,
    pub display_name: String,
    pub vendor_id: u32,
    pub product_id: u32,
    pub capabilities: Vec<Capability>,
    pub state: DeviceState,
    pub descriptor_hash: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceListResult {
    /* DEVICE_LIST_RESULT 的重复设备摘要。 */
    pub devices: Vec<DeviceSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Claim {
    /* CLAIM 的设备、模式、租约时长和能力请求。 */
    pub device_id: Vec<u8>,
    pub mode: Mode,
    pub requested_ttl_sec: u32,
    pub capabilities: Vec<Capability>,
    pub client_nonce: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenData {
    /* OPEN_DATA 的一次性数据通道凭据。 */
    pub lease_id: Vec<u8>,
    pub fencing_token: Vec<u8>,
    pub data_token: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DataReady {
    /* DATA_READY 的通道状态。 */
    pub ready: bool,
    pub device_id: Vec<u8>,
    pub state: DeviceState,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Heartbeat {
    /* HEARTBEAT 的租约身份和队列观测值。 */
    pub lease_id: Vec<u8>,
    pub fencing_token: Vec<u8>,
    pub sent_at_unix_ms: u64,
    pub inflight_urbs: u32,
    pub queue_depth: u32,
    pub rtt_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeartbeatAck {
    /* HEARTBEAT_ACK 的续租结果。 */
    pub accepted: bool,
    pub expires_at_unix_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Release {
    /* RELEASE 的租约身份。 */
    pub lease_id: Vec<u8>,
    pub fencing_token: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Released {
    /* RELEASED 的释放结果。 */
    pub released: bool,
}

fn validate_utf8_string(value: &str, maximum: usize, allow_empty: bool) -> Result<(), CodecError> {
    /* 检查字符串的 UTF-8 字节长度和是否允许空值。 */
    if (!allow_empty && value.is_empty()) || value.len() > maximum {
        return Err(CodecError::new("string constraint failed"));
    }
    Ok(())
}

fn validate_bytes(value: &[u8], minimum: usize, maximum: usize) -> Result<(), CodecError> {
    /* 检查 bytes 字段长度范围。 */
    if value.len() < minimum || value.len() > maximum {
        return Err(CodecError::new("bytes constraint failed"));
    }
    Ok(())
}

fn scalar_u32(value: Option<u64>) -> Result<u32, CodecError> {
    /* 将 wire scalar 安全缩窄到 uint32。 */
    let value = value.ok_or_else(|| CodecError::new("missing uint32 scalar"))?;
    if value > u64::from(u32::MAX) {
        return Err(CodecError::new("uint32 scalar overflow"));
    }
    Ok(value as u32)
}

fn scalar_bool(value: Option<u64>) -> Result<bool, CodecError> {
    /* 将 wire scalar 转为 bool，拒绝 0/1 之外的值。 */
    match value.ok_or_else(|| CodecError::new("missing bool scalar"))? {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err(CodecError::new("bool scalar is not 0 or 1")),
    }
}

fn capability_from(value: u32) -> Result<Capability, CodecError> {
    /* 将 Capability wire enum 转为强类型。 */
    match value {
        1 => Ok(Capability::Control),
        2 => Ok(Capability::Bulk),
        3 => Ok(Capability::Interrupt),
        4 => Ok(Capability::Isochronous),
        _ => Err(CodecError::new("unknown capability")),
    }
}

fn encode_capabilities(values: &[Capability]) -> Result<Vec<u8>, CodecError> {
    /* 验证并编码 capability 的 packed payload。 */
    if values.len() > MAX_REPEATED_VALUES {
        return Err(CodecError::new("too many capabilities"));
    }
    Ok(packed_u32(
        &values
            .iter()
            .map(|value| *value as u32)
            .collect::<Vec<u32>>(),
    ))
}

fn decode_capabilities(data: &[u8]) -> Result<Vec<Capability>, CodecError> {
    /* 解码 packed capability 并验证每个枚举值。 */
    let values = packed_values(data)?;
    if values.len() > MAX_REPEATED_VALUES {
        return Err(CodecError::new("too many capabilities"));
    }
    values.into_iter().map(capability_from).collect()
}

fn encode_limits_value(message: &Limits) -> Result<Vec<u8>, CodecError> {
    /* 编码 Limits 嵌套 message，省略默认 uint32 字段。 */
    let mut output = Vec::new();
    if message.max_payload_bytes != 0 {
        push_varint_field(1, u64::from(message.max_payload_bytes), &mut output)?;
    }
    if message.max_inflight_urbs != 0 {
        push_varint_field(2, u64::from(message.max_inflight_urbs), &mut output)?;
    }
    if message.max_transfer_bytes != 0 {
        push_varint_field(3, u64::from(message.max_transfer_bytes), &mut output)?;
    }
    Ok(output)
}

fn decode_limits_value(data: &[u8]) -> Result<Limits, CodecError> {
    /* 解码 Limits，并忽略未来追加的未知字段。 */
    let mut message = Limits {
        max_payload_bytes: 0,
        max_inflight_urbs: 0,
        max_transfer_bytes: 0,
    };
    parse_fields(data, |field, wire, _bytes, scalar| {
        if !(1..=3).contains(&field) {
            return Ok(());
        }
        if wire != 0 {
            return Err(CodecError::new("Limits wire mismatch"));
        }
        let value = scalar_u32(scalar)?;
        match field {
            1 => message.max_payload_bytes = value,
            2 => message.max_inflight_urbs = value,
            _ => message.max_transfer_bytes = value,
        }
        Ok(())
    })?;
    Ok(message)
}

pub fn encode_limits(message: &Limits) -> Result<Vec<u8>, CodecError> {
    /* 暴露 Limits message 的公共 codec 入口。 */
    encode_limits_value(message)
}

pub fn decode_limits(data: &[u8]) -> Result<Limits, CodecError> {
    /* 暴露 Limits message 的公共 decoder 入口。 */
    decode_limits_value(data)
}

pub fn encode_hello_ack(message: &HelloAck) -> Result<Vec<u8>, CodecError> {
    /* 以 canonical field order 编码 HELLO_ACK。 */
    if message.selected_version == 0 {
        return Err(CodecError::new("selected_version must be positive"));
    }
    validate_bytes(&message.server_node_id, 16, 32)?;
    let limits = encode_limits_value(&message.limits)?;
    let mut output = Vec::new();
    push_varint_field(1, u64::from(message.selected_version), &mut output)?;
    push_bytes_field(2, &message.server_node_id, &mut output)?;
    if message.requires_auth {
        push_varint_field(3, 1, &mut output)?;
    }
    push_bytes_field(4, &limits, &mut output)?;
    Ok(output)
}

pub fn decode_hello_ack(data: &[u8]) -> Result<HelloAck, CodecError> {
    /* 解码 HELLO_ACK 和嵌套 Limits。 */
    let mut selected_version = None;
    let mut server_node_id = None;
    let mut requires_auth = false;
    let mut limits = None;
    parse_fields(data, |field, wire, bytes, scalar| {
        match field {
            1 => {
                if wire != 0 {
                    return Err(CodecError::new("selected_version wire mismatch"));
                }
                selected_version = Some(scalar_u32(scalar)?);
            }
            2 => {
                if wire != 2 {
                    return Err(CodecError::new("server_node_id wire mismatch"));
                }
                server_node_id = Some(bytes.to_vec());
            }
            3 => {
                if wire != 0 {
                    return Err(CodecError::new("requires_auth wire mismatch"));
                }
                requires_auth = scalar_bool(scalar)?;
            }
            4 => {
                if wire != 2 {
                    return Err(CodecError::new("limits wire mismatch"));
                }
                limits = Some(decode_limits_value(bytes)?);
            }
            _ => {}
        }
        Ok(())
    })?;
    let message = HelloAck {
        selected_version: selected_version
            .ok_or_else(|| CodecError::new("HELLO_ACK missing version"))?,
        server_node_id: server_node_id
            .ok_or_else(|| CodecError::new("HELLO_ACK missing node id"))?,
        requires_auth,
        limits: limits.ok_or_else(|| CodecError::new("HELLO_ACK missing limits"))?,
    };
    if message.selected_version == 0 {
        return Err(CodecError::new("selected_version must be positive"));
    }
    validate_bytes(&message.server_node_id, 16, 32)?;
    Ok(message)
}

pub fn encode_auth(message: &Auth) -> Result<Vec<u8>, CodecError> {
    /* 以 canonical field order 编码 AUTH。 */
    validate_utf8_string(&message.principal_id, 128, false)?;
    validate_bytes(&message.pairing_token, 0, 64)?;
    if !message.certificate_fingerprint.is_empty() {
        validate_bytes(&message.certificate_fingerprint, 32, 32)?;
    }
    if message.requested_device_ids.len() > MAX_REPEATED_VALUES {
        return Err(CodecError::new("too many requested device ids"));
    }
    for device_id in &message.requested_device_ids {
        validate_bytes(device_id, 16, 16)?;
    }
    let mut output = Vec::new();
    push_string_field(1, &message.principal_id, &mut output)?;
    if !message.pairing_token.is_empty() {
        push_bytes_field(2, &message.pairing_token, &mut output)?;
    }
    if !message.certificate_fingerprint.is_empty() {
        push_bytes_field(3, &message.certificate_fingerprint, &mut output)?;
    }
    for device_id in &message.requested_device_ids {
        push_bytes_field(4, device_id, &mut output)?;
    }
    Ok(output)
}

pub fn decode_auth(data: &[u8]) -> Result<Auth, CodecError> {
    /* 解码 AUTH 的主体、token、指纹和重复设备 ID。 */
    let mut principal_id = None;
    let mut pairing_token = Vec::new();
    let mut certificate_fingerprint = Vec::new();
    let mut requested_device_ids = Vec::new();
    parse_fields(data, |field, wire, bytes, _scalar| {
        match field {
            1 => {
                if wire != 2 {
                    return Err(CodecError::new("principal_id wire mismatch"));
                }
                principal_id = Some(
                    String::from_utf8(bytes.to_vec())
                        .map_err(|_| CodecError::new("invalid UTF-8"))?,
                );
            }
            2 => {
                if wire != 2 {
                    return Err(CodecError::new("pairing_token wire mismatch"));
                }
                pairing_token = bytes.to_vec();
            }
            3 => {
                if wire != 2 {
                    return Err(CodecError::new("certificate_fingerprint wire mismatch"));
                }
                certificate_fingerprint = bytes.to_vec();
            }
            4 => {
                if wire != 2 || requested_device_ids.len() >= MAX_REPEATED_VALUES {
                    return Err(CodecError::new("requested_device_ids wire/count invalid"));
                }
                requested_device_ids.push(bytes.to_vec());
            }
            _ => {}
        }
        Ok(())
    })?;
    let message = Auth {
        principal_id: principal_id.ok_or_else(|| CodecError::new("AUTH missing principal"))?,
        pairing_token,
        certificate_fingerprint,
        requested_device_ids,
    };
    validate_utf8_string(&message.principal_id, 128, false)?;
    validate_bytes(&message.pairing_token, 0, 64)?;
    if !message.certificate_fingerprint.is_empty() {
        validate_bytes(&message.certificate_fingerprint, 32, 32)?;
    }
    for device_id in &message.requested_device_ids {
        validate_bytes(device_id, 16, 16)?;
    }
    Ok(message)
}

pub fn encode_auth_result(message: &AuthResult) -> Result<Vec<u8>, CodecError> {
    /* 编码 AUTH_RESULT，并省略 proto3 默认值。 */
    validate_utf8_string(&message.principal_id, 128, true)?;
    let mut output = Vec::new();
    if message.accepted {
        push_varint_field(1, 1, &mut output)?;
    }
    if !message.principal_id.is_empty() {
        push_string_field(2, &message.principal_id, &mut output)?;
    }
    if message.policy_version != 0 {
        push_varint_field(3, u64::from(message.policy_version), &mut output)?;
    }
    Ok(output)
}

pub fn decode_auth_result(data: &[u8]) -> Result<AuthResult, CodecError> {
    /* 解码 AUTH_RESULT。 */
    let mut accepted = false;
    let mut principal_id = String::new();
    let mut policy_version = 0u32;
    parse_fields(data, |field, wire, bytes, scalar| {
        match field {
            1 => {
                if wire != 0 {
                    return Err(CodecError::new("accepted wire mismatch"));
                }
                accepted = scalar_bool(scalar)?;
            }
            2 => {
                if wire != 2 {
                    return Err(CodecError::new("principal_id wire mismatch"));
                }
                principal_id = String::from_utf8(bytes.to_vec())
                    .map_err(|_| CodecError::new("invalid UTF-8"))?;
            }
            3 => {
                if wire != 0 {
                    return Err(CodecError::new("policy_version wire mismatch"));
                }
                policy_version = scalar_u32(scalar)?;
            }
            _ => {}
        }
        Ok(())
    })?;
    validate_utf8_string(&principal_id, 128, true)?;
    Ok(AuthResult {
        accepted,
        principal_id,
        policy_version,
    })
}

fn validate_device_summary(message: &DeviceSummary) -> Result<(), CodecError> {
    /* 检查设备摘要的身份、名称、能力和描述符摘要。 */
    validate_bytes(&message.device_id, 16, 16)?;
    validate_utf8_string(&message.display_name, 256, false)?;
    if message.capabilities.len() > MAX_REPEATED_VALUES {
        return Err(CodecError::new("too many device capabilities"));
    }
    for capability in &message.capabilities {
        capability_from(*capability as u32)?;
    }
    if !message.descriptor_hash.is_empty() {
        validate_bytes(&message.descriptor_hash, 1, 64)?;
    }
    Ok(())
}

pub fn encode_device_summary(message: &DeviceSummary) -> Result<Vec<u8>, CodecError> {
    /* 编码 DEVICE_SUMMARY。 */
    validate_device_summary(message)?;
    let mut output = Vec::new();
    push_bytes_field(1, &message.device_id, &mut output)?;
    push_string_field(2, &message.display_name, &mut output)?;
    if message.vendor_id != 0 {
        push_varint_field(3, u64::from(message.vendor_id), &mut output)?;
    }
    if message.product_id != 0 {
        push_varint_field(4, u64::from(message.product_id), &mut output)?;
    }
    if !message.capabilities.is_empty() {
        push_bytes_field(5, &encode_capabilities(&message.capabilities)?, &mut output)?;
    }
    push_varint_field(6, message.state as u64, &mut output)?;
    if !message.descriptor_hash.is_empty() {
        push_bytes_field(7, &message.descriptor_hash, &mut output)?;
    }
    Ok(output)
}

pub fn decode_device_summary(data: &[u8]) -> Result<DeviceSummary, CodecError> {
    /* 解码 DEVICE_SUMMARY。 */
    let mut device_id = None;
    let mut display_name = None;
    let mut vendor_id = 0u32;
    let mut product_id = 0u32;
    let mut capabilities = Vec::new();
    let mut state = None;
    let mut descriptor_hash = Vec::new();
    parse_fields(data, |field, wire, bytes, scalar| {
        match field {
            1 | 2 | 7 => {
                if wire != 2 {
                    return Err(CodecError::new("DEVICE_SUMMARY bytes wire mismatch"));
                }
                match field {
                    1 => device_id = Some(bytes.to_vec()),
                    2 => {
                        display_name = Some(
                            String::from_utf8(bytes.to_vec())
                                .map_err(|_| CodecError::new("invalid UTF-8"))?,
                        )
                    }
                    _ => descriptor_hash = bytes.to_vec(),
                }
            }
            5 => {
                if wire == 2 {
                    let segment = decode_capabilities(bytes)?;
                    if capabilities.len() + segment.len() > MAX_REPEATED_VALUES {
                        return Err(CodecError::new("too many device capabilities"));
                    }
                    capabilities.extend(segment);
                } else if wire == 0 {
                    if capabilities.len() >= MAX_REPEATED_VALUES {
                        return Err(CodecError::new("too many device capabilities"));
                    }
                    capabilities.push(capability_from(scalar_u32(scalar)?)?);
                } else {
                    return Err(CodecError::new("capabilities wire mismatch"));
                }
            }
            3 | 4 => {
                if wire != 0 {
                    return Err(CodecError::new("DEVICE_SUMMARY scalar wire mismatch"));
                }
                if field == 3 {
                    vendor_id = scalar_u32(scalar)?;
                } else {
                    product_id = scalar_u32(scalar)?;
                }
            }
            6 => {
                if wire != 0 {
                    return Err(CodecError::new("state wire mismatch"));
                }
                state = Some(state_from(
                    scalar.ok_or_else(|| CodecError::new("missing state"))?,
                )?);
            }
            _ => {}
        }
        Ok(())
    })?;
    let message = DeviceSummary {
        device_id: device_id.ok_or_else(|| CodecError::new("DEVICE_SUMMARY missing device id"))?,
        display_name: display_name
            .ok_or_else(|| CodecError::new("DEVICE_SUMMARY missing display name"))?,
        vendor_id,
        product_id,
        capabilities,
        state: state.ok_or_else(|| CodecError::new("DEVICE_SUMMARY missing state"))?,
        descriptor_hash,
    };
    validate_device_summary(&message)?;
    Ok(message)
}

pub fn encode_device_list_result(message: &DeviceListResult) -> Result<Vec<u8>, CodecError> {
    /* 编码 DEVICE_LIST_RESULT 的重复嵌套消息。 */
    if message.devices.len() > MAX_REPEATED_VALUES {
        return Err(CodecError::new("too many devices"));
    }
    let mut output = Vec::new();
    for device in &message.devices {
        push_bytes_field(1, &encode_device_summary(device)?, &mut output)?;
    }
    Ok(output)
}

pub fn decode_device_list_result(data: &[u8]) -> Result<DeviceListResult, CodecError> {
    /* 解码 DEVICE_LIST_RESULT。 */
    let mut devices = Vec::new();
    parse_fields(data, |field, wire, bytes, _scalar| {
        if field == 1 {
            if wire != 2 || devices.len() >= MAX_REPEATED_VALUES {
                return Err(CodecError::new("devices wire/count invalid"));
            }
            devices.push(decode_device_summary(bytes)?);
        }
        Ok(())
    })?;
    Ok(DeviceListResult { devices })
}

pub fn encode_claim(message: &Claim) -> Result<Vec<u8>, CodecError> {
    /* 编码 CLAIM。 */
    validate_bytes(&message.device_id, 16, 16)?;
    if message.requested_ttl_sec == 0 || message.requested_ttl_sec > 3600 {
        return Err(CodecError::new("requested_ttl_sec out of range"));
    }
    if message.capabilities.len() > MAX_REPEATED_VALUES {
        return Err(CodecError::new("too many claim capabilities"));
    }
    validate_bytes(&message.client_nonce, 32, 32)?;
    let mut output = Vec::new();
    push_bytes_field(1, &message.device_id, &mut output)?;
    push_varint_field(2, message.mode as u64, &mut output)?;
    push_varint_field(3, u64::from(message.requested_ttl_sec), &mut output)?;
    if !message.capabilities.is_empty() {
        push_bytes_field(4, &encode_capabilities(&message.capabilities)?, &mut output)?;
    }
    push_bytes_field(5, &message.client_nonce, &mut output)?;
    Ok(output)
}

pub fn decode_claim(data: &[u8]) -> Result<Claim, CodecError> {
    /* 解码 CLAIM。 */
    let mut device_id = None;
    let mut mode = None;
    let mut requested_ttl_sec = None;
    let mut capabilities = Vec::new();
    let mut client_nonce = None;
    parse_fields(data, |field, wire, bytes, scalar| {
        match field {
            1 | 5 => {
                if wire != 2 {
                    return Err(CodecError::new("CLAIM bytes wire mismatch"));
                }
                match field {
                    1 => device_id = Some(bytes.to_vec()),
                    _ => client_nonce = Some(bytes.to_vec()),
                }
            }
            4 => {
                if wire == 2 {
                    let segment = decode_capabilities(bytes)?;
                    if capabilities.len() + segment.len() > MAX_REPEATED_VALUES {
                        return Err(CodecError::new("too many claim capabilities"));
                    }
                    capabilities.extend(segment);
                } else if wire == 0 {
                    if capabilities.len() >= MAX_REPEATED_VALUES {
                        return Err(CodecError::new("too many claim capabilities"));
                    }
                    capabilities.push(capability_from(scalar_u32(scalar)?)?);
                } else {
                    return Err(CodecError::new("claim capabilities wire mismatch"));
                }
            }
            2 => {
                if wire != 0 {
                    return Err(CodecError::new("mode wire mismatch"));
                }
                mode = Some(mode_from(scalar_u32(scalar)?)?);
            }
            3 => {
                if wire != 0 {
                    return Err(CodecError::new("ttl wire mismatch"));
                }
                requested_ttl_sec = Some(scalar_u32(scalar)?);
            }
            _ => {}
        }
        Ok(())
    })?;
    let message = Claim {
        device_id: device_id.ok_or_else(|| CodecError::new("CLAIM missing device id"))?,
        mode: mode.ok_or_else(|| CodecError::new("CLAIM missing mode"))?,
        requested_ttl_sec: requested_ttl_sec.ok_or_else(|| CodecError::new("CLAIM missing ttl"))?,
        capabilities,
        client_nonce: client_nonce.ok_or_else(|| CodecError::new("CLAIM missing nonce"))?,
    };
    validate_bytes(&message.device_id, 16, 16)?;
    if message.requested_ttl_sec == 0 || message.requested_ttl_sec > 3600 {
        return Err(CodecError::new("requested_ttl_sec out of range"));
    }
    validate_bytes(&message.client_nonce, 32, 32)?;
    Ok(message)
}

pub fn encode_open_data(message: &OpenData) -> Result<Vec<u8>, CodecError> {
    /* 编码 OPEN_DATA。 */
    validate_bytes(&message.lease_id, 16, 16)?;
    validate_bytes(&message.fencing_token, 8, 8)?;
    validate_bytes(&message.data_token, 1, 64)?;
    let mut output = Vec::new();
    push_bytes_field(1, &message.lease_id, &mut output)?;
    push_bytes_field(2, &message.fencing_token, &mut output)?;
    push_bytes_field(3, &message.data_token, &mut output)?;
    Ok(output)
}

pub fn decode_open_data(data: &[u8]) -> Result<OpenData, CodecError> {
    /* 解码 OPEN_DATA。 */
    let mut lease_id = None;
    let mut fencing_token = None;
    let mut data_token = None;
    parse_fields(data, |field, wire, bytes, _scalar| {
        if !(1..=3).contains(&field) {
            return Ok(());
        }
        if wire != 2 {
            return Err(CodecError::new("OPEN_DATA wire mismatch"));
        }
        match field {
            1 => lease_id = Some(bytes.to_vec()),
            2 => fencing_token = Some(bytes.to_vec()),
            _ => data_token = Some(bytes.to_vec()),
        }
        Ok(())
    })?;
    let message = OpenData {
        lease_id: lease_id.ok_or_else(|| CodecError::new("OPEN_DATA missing lease"))?,
        fencing_token: fencing_token.ok_or_else(|| CodecError::new("OPEN_DATA missing fencing"))?,
        data_token: data_token.ok_or_else(|| CodecError::new("OPEN_DATA missing token"))?,
    };
    validate_bytes(&message.lease_id, 16, 16)?;
    validate_bytes(&message.fencing_token, 8, 8)?;
    validate_bytes(&message.data_token, 1, 64)?;
    Ok(message)
}

pub fn encode_data_ready(message: &DataReady) -> Result<Vec<u8>, CodecError> {
    /* 编码 DATA_READY。 */
    validate_bytes(&message.device_id, 16, 16)?;
    let mut output = Vec::new();
    if message.ready {
        push_varint_field(1, 1, &mut output)?;
    }
    push_bytes_field(2, &message.device_id, &mut output)?;
    push_varint_field(3, message.state as u64, &mut output)?;
    Ok(output)
}

pub fn decode_data_ready(data: &[u8]) -> Result<DataReady, CodecError> {
    /* 解码 DATA_READY。 */
    let mut ready = false;
    let mut device_id = None;
    let mut state = None;
    parse_fields(data, |field, wire, bytes, scalar| {
        match field {
            1 => {
                if wire != 0 {
                    return Err(CodecError::new("ready wire mismatch"));
                }
                ready = scalar_bool(scalar)?;
            }
            2 => {
                if wire != 2 {
                    return Err(CodecError::new("device_id wire mismatch"));
                }
                device_id = Some(bytes.to_vec());
            }
            3 => {
                if wire != 0 {
                    return Err(CodecError::new("state wire mismatch"));
                }
                state = Some(state_from(
                    scalar.ok_or_else(|| CodecError::new("missing state"))?,
                )?);
            }
            _ => {}
        }
        Ok(())
    })?;
    let message = DataReady {
        ready,
        device_id: device_id.ok_or_else(|| CodecError::new("DATA_READY missing device id"))?,
        state: state.ok_or_else(|| CodecError::new("DATA_READY missing state"))?,
    };
    validate_bytes(&message.device_id, 16, 16)?;
    Ok(message)
}

pub fn encode_heartbeat(message: &Heartbeat) -> Result<Vec<u8>, CodecError> {
    /* 编码 HEARTBEAT，观测计数器的零值按 proto3 默认值省略。 */
    validate_bytes(&message.lease_id, 16, 16)?;
    validate_bytes(&message.fencing_token, 8, 8)?;
    let mut output = Vec::new();
    push_bytes_field(1, &message.lease_id, &mut output)?;
    push_bytes_field(2, &message.fencing_token, &mut output)?;
    push_varint_field(3, message.sent_at_unix_ms, &mut output)?;
    if message.inflight_urbs != 0 {
        push_varint_field(4, u64::from(message.inflight_urbs), &mut output)?;
    }
    if message.queue_depth != 0 {
        push_varint_field(5, u64::from(message.queue_depth), &mut output)?;
    }
    if message.rtt_ms != 0 {
        push_varint_field(6, u64::from(message.rtt_ms), &mut output)?;
    }
    Ok(output)
}

pub fn decode_heartbeat(data: &[u8]) -> Result<Heartbeat, CodecError> {
    /* 解码 HEARTBEAT。 */
    let mut lease_id = None;
    let mut fencing_token = None;
    let mut sent_at_unix_ms = None;
    let mut inflight_urbs = 0u32;
    let mut queue_depth = 0u32;
    let mut rtt_ms = 0u32;
    parse_fields(data, |field, wire, bytes, scalar| {
        match field {
            1 | 2 => {
                if wire != 2 {
                    return Err(CodecError::new("HEARTBEAT bytes wire mismatch"));
                }
                if field == 1 {
                    lease_id = Some(bytes.to_vec());
                } else {
                    fencing_token = Some(bytes.to_vec());
                }
            }
            3 => {
                if wire != 0 {
                    return Err(CodecError::new("sent_at_unix_ms wire mismatch"));
                }
                sent_at_unix_ms =
                    Some(scalar.ok_or_else(|| CodecError::new("missing heartbeat timestamp"))?);
            }
            4..=6 => {
                if wire != 0 {
                    return Err(CodecError::new("HEARTBEAT counter wire mismatch"));
                }
                let value = scalar_u32(scalar)?;
                match field {
                    4 => inflight_urbs = value,
                    5 => queue_depth = value,
                    _ => rtt_ms = value,
                }
            }
            _ => {}
        }
        Ok(())
    })?;
    let message = Heartbeat {
        lease_id: lease_id.ok_or_else(|| CodecError::new("HEARTBEAT missing lease"))?,
        fencing_token: fencing_token.ok_or_else(|| CodecError::new("HEARTBEAT missing fencing"))?,
        sent_at_unix_ms: sent_at_unix_ms
            .ok_or_else(|| CodecError::new("HEARTBEAT missing timestamp"))?,
        inflight_urbs,
        queue_depth,
        rtt_ms,
    };
    validate_bytes(&message.lease_id, 16, 16)?;
    validate_bytes(&message.fencing_token, 8, 8)?;
    Ok(message)
}

pub fn encode_heartbeat_ack(message: &HeartbeatAck) -> Result<Vec<u8>, CodecError> {
    /* 编码 HEARTBEAT_ACK。 */
    let mut output = Vec::new();
    if message.accepted {
        push_varint_field(1, 1, &mut output)?;
    }
    if message.expires_at_unix_ms != 0 {
        push_varint_field(2, message.expires_at_unix_ms, &mut output)?;
    }
    Ok(output)
}

pub fn decode_heartbeat_ack(data: &[u8]) -> Result<HeartbeatAck, CodecError> {
    /* 解码 HEARTBEAT_ACK。 */
    let mut accepted = false;
    let mut expires_at_unix_ms = 0u64;
    parse_fields(data, |field, wire, _bytes, scalar| {
        match field {
            1 | 2 => {
                if wire != 0 {
                    return Err(CodecError::new("HEARTBEAT_ACK wire mismatch"));
                }
                let value =
                    scalar.ok_or_else(|| CodecError::new("missing heartbeat ack scalar"))?;
                if field == 1 {
                    if value > 1 {
                        return Err(CodecError::new("accepted is not bool"));
                    }
                    accepted = value != 0;
                } else {
                    expires_at_unix_ms = value;
                }
            }
            _ => {}
        }
        Ok(())
    })?;
    Ok(HeartbeatAck {
        accepted,
        expires_at_unix_ms,
    })
}

pub fn encode_release(message: &Release) -> Result<Vec<u8>, CodecError> {
    /* 编码 RELEASE。 */
    validate_bytes(&message.lease_id, 16, 16)?;
    validate_bytes(&message.fencing_token, 8, 8)?;
    let mut output = Vec::new();
    push_bytes_field(1, &message.lease_id, &mut output)?;
    push_bytes_field(2, &message.fencing_token, &mut output)?;
    Ok(output)
}

pub fn decode_release(data: &[u8]) -> Result<Release, CodecError> {
    /* 解码 RELEASE。 */
    let mut lease_id = None;
    let mut fencing_token = None;
    parse_fields(data, |field, wire, bytes, _scalar| {
        if !(1..=2).contains(&field) {
            return Ok(());
        }
        if wire != 2 {
            return Err(CodecError::new("RELEASE wire mismatch"));
        }
        if field == 1 {
            lease_id = Some(bytes.to_vec());
        } else {
            fencing_token = Some(bytes.to_vec());
        }
        Ok(())
    })?;
    let message = Release {
        lease_id: lease_id.ok_or_else(|| CodecError::new("RELEASE missing lease"))?,
        fencing_token: fencing_token.ok_or_else(|| CodecError::new("RELEASE missing fencing"))?,
    };
    validate_bytes(&message.lease_id, 16, 16)?;
    validate_bytes(&message.fencing_token, 8, 8)?;
    Ok(message)
}

pub fn encode_released(message: &Released) -> Result<Vec<u8>, CodecError> {
    /* 编码 RELEASED，并省略 false 默认值。 */
    let mut output = Vec::new();
    if message.released {
        push_varint_field(1, 1, &mut output)?;
    }
    Ok(output)
}

pub fn decode_released(data: &[u8]) -> Result<Released, CodecError> {
    /* 解码 RELEASED。 */
    let mut released = false;
    parse_fields(data, |field, wire, _bytes, scalar| {
        if field == 1 {
            if wire != 0 {
                return Err(CodecError::new("released wire mismatch"));
            }
            released = scalar_bool(scalar)?;
        }
        Ok(())
    })?;
    Ok(Released { released })
}
