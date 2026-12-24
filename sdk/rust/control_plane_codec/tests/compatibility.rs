/*
 * Rust 端跨语言兼容测试。fixture 与 Python unittest 和 CTest 共用，任何一端
 * 改变 canonical field order 或 varint 表示都会同时触发失败。
 */

use usb_bridge_control_codec::{
    decode_claim_grant, decode_error, decode_hello, encode_claim_grant, encode_error, encode_hello,
    ClaimGrant, DeviceState, ErrorCode, ErrorMessage, Hello, Mode, Platform,
};

const HELLO_FIXTURE: &[u8] = include_bytes!("../../../../tests/fixtures/control_plane/hello.bin");
const CLAIM_GRANT_FIXTURE: &[u8] =
    include_bytes!("../../../../tests/fixtures/control_plane/claim_grant.bin");
const ERROR_FIXTURE: &[u8] = include_bytes!("../../../../tests/fixtures/control_plane/error.bin");

#[test]
fn hello_matches_shared_fixture() {
    /* HELLO 必须和 Python/C 的 canonical bytes 完全一致。 */
    let message = Hello {
        protocol_versions: vec![1],
        agent_version: String::from("usbbridge-1.0.0"),
        node_id: vec![
            0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd,
            0xee, 0xff,
        ],
        platform: Platform::Linux,
        architecture: String::from("x86_64"),
        modes: vec![Mode::Sdk],
        nonce: (0u8..32u8).collect(),
    };
    assert_eq!(encode_hello(&message).unwrap(), HELLO_FIXTURE);
    assert_eq!(decode_hello(HELLO_FIXTURE).unwrap(), message);
}

#[test]
fn claim_grant_matches_shared_fixture() {
    /* CLAIM_GRANT 的 opaque token 和 uint64 timestamp 必须跨语言稳定。 */
    let message = ClaimGrant {
        device_id: (0x10u8..0x20u8).collect(),
        lease_id: (0x20u8..0x30u8).collect(),
        fencing_token: vec![1, 2, 3, 4, 5, 6, 7, 8],
        expires_at_unix_ms: 1_700_000_000_123,
        data_endpoint: String::from("tcp://host:443"),
        data_token: vec![
            0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xad,
            0xae, 0xaf,
        ],
        state: DeviceState::Active,
    };
    assert_eq!(encode_claim_grant(&message).unwrap(), CLAIM_GRANT_FIXTURE);
    assert_eq!(decode_claim_grant(CLAIM_GRANT_FIXTURE).unwrap(), message);
}

#[test]
fn error_matches_shared_fixture() {
    /* ERROR 的枚举、重试字段和 detail_id 必须保持编号稳定。 */
    let message = ErrorMessage {
        code: ErrorCode::StaleLease,
        retryable: true,
        retry_after_ms: 250,
        detail_id: String::from("lease.expired"),
    };
    assert_eq!(encode_error(&message).unwrap(), ERROR_FIXTURE);
    assert_eq!(decode_error(ERROR_FIXTURE).unwrap(), message);
}

#[test]
fn unknown_field_and_bad_varint_are_handled() {
    /* 未知字段可忽略，十字节溢出 varint 必须拒绝。 */
    let mut with_unknown = HELLO_FIXTURE.to_vec();
    with_unknown.extend_from_slice(&[0x9a, 0x06, 0x01, 0x78]);
    assert_eq!(
        decode_hello(&with_unknown).unwrap(),
        decode_hello(HELLO_FIXTURE).unwrap()
    );
    assert!(
        decode_error(&[0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02]).is_err()
    );
}
