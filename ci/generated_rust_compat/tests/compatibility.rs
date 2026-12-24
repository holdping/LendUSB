/*
 * CI 使用 prost 生成的 Rust 消息，验证它们能编码为冻结 fixture bytes，
 * 并能解码手写 Rust codec 产生的 bytes。
 */

use prost::Message;
use usb_bridge_control_codec::{
    encode_claim_grant, encode_error, encode_hello, ClaimGrant, DeviceState, ErrorCode,
    ErrorMessage, Hello, Mode, Platform,
};
use usb_bridge_generated_rust_compat::generated;

const HELLO_FIXTURE: &[u8] = include_bytes!("../../../tests/fixtures/control_plane/hello.bin");
const CLAIM_GRANT_FIXTURE: &[u8] =
    include_bytes!("../../../tests/fixtures/control_plane/claim_grant.bin");
const ERROR_FIXTURE: &[u8] = include_bytes!("../../../tests/fixtures/control_plane/error.bin");

#[test]
fn generated_hello_matches_handwritten_codec() {
    /* 生成 Rust 和手写 Rust 必须共享 packed enum、字段顺序和 bytes。 */
    let generated_message = generated::Hello {
        protocol_versions: vec![1],
        agent_version: String::from("usbbridge-1.0.0"),
        node_id: (0u8..16u8).map(|value| value * 0x11).collect(),
        platform: 1,
        architecture: String::from("x86_64"),
        modes: vec![2],
        nonce: (0u8..32u8).collect(),
    };
    assert_eq!(generated_message.encode_to_vec(), HELLO_FIXTURE);

    let handwritten_message = Hello {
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
    let handwritten_bytes = encode_hello(&handwritten_message).unwrap();
    assert_eq!(handwritten_bytes, HELLO_FIXTURE);
    assert_eq!(
        generated::Hello::decode(handwritten_bytes.as_slice()).unwrap(),
        generated_message
    );
}

#[test]
fn generated_claim_grant_matches_handwritten_codec() {
    /* 生成 Rust 必须保留 uint64 到期时间和 opaque fencing token。 */
    let generated_message = generated::ClaimGrant {
        device_id: (0x10u8..0x20u8).collect(),
        lease_id: (0x20u8..0x30u8).collect(),
        fencing_token: vec![1, 2, 3, 4, 5, 6, 7, 8],
        expires_at_unix_ms: 1_700_000_000_123,
        data_endpoint: String::from("tcp://host:443"),
        data_token: vec![
            0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xad,
            0xae, 0xaf,
        ],
        state: 3,
    };
    assert_eq!(generated_message.encode_to_vec(), CLAIM_GRANT_FIXTURE);

    let handwritten_message = ClaimGrant {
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
    let handwritten_bytes = encode_claim_grant(&handwritten_message).unwrap();
    assert_eq!(handwritten_bytes, CLAIM_GRANT_FIXTURE);
    assert_eq!(
        generated::ClaimGrant::decode(handwritten_bytes.as_slice()).unwrap(),
        generated_message
    );
}

#[test]
fn generated_error_matches_handwritten_codec() {
    /* 生成 Rust 必须使用嵌套 Error.Code 的固定编号和默认值规则。 */
    let generated_message = generated::Error {
        code: 5,
        retryable: true,
        retry_after_ms: 250,
        detail_id: String::from("lease.expired"),
    };
    assert_eq!(generated_message.encode_to_vec(), ERROR_FIXTURE);

    let handwritten_message = ErrorMessage {
        code: ErrorCode::StaleLease,
        retryable: true,
        retry_after_ms: 250,
        detail_id: String::from("lease.expired"),
    };
    let handwritten_bytes = encode_error(&handwritten_message).unwrap();
    assert_eq!(handwritten_bytes, ERROR_FIXTURE);
    assert_eq!(
        generated::Error::decode(handwritten_bytes.as_slice()).unwrap(),
        generated_message
    );
}
