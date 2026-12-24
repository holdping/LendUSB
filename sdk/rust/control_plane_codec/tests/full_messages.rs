/*
 * Rust 全量消息 round-trip 测试。
 *
 * compatibility.rs 负责共享 Python/C fixture 的 wire equality，本文件覆盖
 * schema 中其余消息的 encode/decode 和嵌套结构，确保全量 Rust API 可用。
 */

use usb_bridge_control_codec::{
    decode_auth, decode_auth_result, decode_claim, decode_data_ready, decode_device_list_result,
    decode_device_summary, decode_heartbeat, decode_heartbeat_ack, decode_hello_ack, decode_limits,
    decode_open_data, decode_release, decode_released, encode_auth, encode_auth_result,
    encode_claim, encode_data_ready, encode_device_list_result, encode_device_summary,
    encode_heartbeat, encode_heartbeat_ack, encode_hello_ack, encode_limits, encode_open_data,
    encode_release, encode_released, Auth, AuthResult, Capability, Claim, DataReady,
    DeviceListResult, DeviceState, DeviceSummary, Heartbeat, HeartbeatAck, HelloAck, Limits, Mode,
    OpenData, Release, Released,
};

fn assert_round_trip<T, E, D>(message: &T, encode: E, decode: D)
where
    T: Clone + std::fmt::Debug + PartialEq,
    E: Fn(&T) -> Result<Vec<u8>, usb_bridge_control_codec::CodecError>,
    D: Fn(&[u8]) -> Result<T, usb_bridge_control_codec::CodecError>,
{
    /* 统一检查 encode 后再 decode 能恢复完整结构。 */
    let bytes = encode(message).expect("encode should succeed");
    assert_eq!(decode(&bytes).expect("decode should succeed"), *message);
}

#[test]
fn all_schema_messages_round_trip() {
    /* 使用非默认值覆盖每个 schema message 的字段和嵌套结构。 */
    let limits = Limits {
        max_payload_bytes: 1 << 20,
        max_inflight_urbs: 64,
        max_transfer_bytes: 65536,
    };
    assert_round_trip(&limits, encode_limits, decode_limits);

    let hello_ack = HelloAck {
        selected_version: 1,
        server_node_id: (0x40u8..0x50u8).collect(),
        requires_auth: true,
        limits: limits.clone(),
    };
    assert_round_trip(&hello_ack, encode_hello_ack, decode_hello_ack);

    let auth = Auth {
        principal_id: String::from("client-a"),
        pairing_token: vec![0x01, 0x02, 0x03],
        certificate_fingerprint: vec![0x55; 32],
        requested_device_ids: vec![(0x10u8..0x20u8).collect()],
    };
    assert_round_trip(&auth, encode_auth, decode_auth);

    let auth_result = AuthResult {
        accepted: true,
        principal_id: String::from("client-a"),
        policy_version: 7,
    };
    assert_round_trip(&auth_result, encode_auth_result, decode_auth_result);

    let summary = DeviceSummary {
        device_id: (0x10u8..0x20u8).collect(),
        display_name: String::from("USB Sensor"),
        vendor_id: 0x1234,
        product_id: 0xabcd,
        capabilities: vec![Capability::Control, Capability::Bulk, Capability::Interrupt],
        state: DeviceState::Shareable,
        descriptor_hash: vec![0x66; 32],
    };
    assert_round_trip(&summary, encode_device_summary, decode_device_summary);
    let list = DeviceListResult {
        devices: vec![summary.clone()],
    };
    assert_round_trip(&list, encode_device_list_result, decode_device_list_result);

    let claim = Claim {
        device_id: summary.device_id.clone(),
        mode: Mode::Sdk,
        requested_ttl_sec: 300,
        capabilities: vec![Capability::Control, Capability::Bulk],
        client_nonce: vec![0x77; 32],
    };
    assert_round_trip(&claim, encode_claim, decode_claim);

    let open_data = OpenData {
        lease_id: (0x20u8..0x30u8).collect(),
        fencing_token: vec![1, 2, 3, 4, 5, 6, 7, 8],
        data_token: vec![0x88; 16],
    };
    assert_round_trip(&open_data, encode_open_data, decode_open_data);

    let data_ready = DataReady {
        ready: true,
        device_id: summary.device_id.clone(),
        state: DeviceState::Active,
    };
    assert_round_trip(&data_ready, encode_data_ready, decode_data_ready);

    let heartbeat = Heartbeat {
        lease_id: open_data.lease_id.clone(),
        fencing_token: open_data.fencing_token.clone(),
        sent_at_unix_ms: 1_700_000_000_999,
        inflight_urbs: 3,
        queue_depth: 4,
        rtt_ms: 12,
    };
    assert_round_trip(&heartbeat, encode_heartbeat, decode_heartbeat);

    let heartbeat_ack = HeartbeatAck {
        accepted: true,
        expires_at_unix_ms: 1_700_000_005_999,
    };
    assert_round_trip(&heartbeat_ack, encode_heartbeat_ack, decode_heartbeat_ack);

    let release = Release {
        lease_id: open_data.lease_id.clone(),
        fencing_token: open_data.fencing_token.clone(),
    };
    assert_round_trip(&release, encode_release, decode_release);

    let released = Released { released: true };
    assert_round_trip(&released, encode_released, decode_released);
}

#[test]
fn unknown_fields_are_ignored_for_nested_messages() {
    /* 未来字段追加到嵌套消息后，旧 Rust decoder 仍可读取已知字段。 */
    let message = AuthResult {
        accepted: true,
        principal_id: String::from("client-a"),
        policy_version: 7,
    };
    let mut bytes = encode_auth_result(&message).unwrap();
    bytes.extend_from_slice(&[0x9a, 0x06, 0x01, 0x78]);
    assert_eq!(decode_auth_result(&bytes).unwrap(), message);
}

#[test]
fn repeated_packed_capabilities_are_appended_across_segments() {
    /*
     * Protobuf 允许同一个 repeated packed 字段拆成多个 length-delimited
     * segment。Rust decoder 必须合并这些 segment，不能让后一个覆盖前一个。
     */
    let summary = DeviceSummary {
        device_id: (0x10u8..0x20u8).collect(),
        display_name: String::from("USB Sensor"),
        vendor_id: 0x1234,
        product_id: 0xabcd,
        capabilities: vec![Capability::Control, Capability::Bulk],
        state: DeviceState::Shareable,
        descriptor_hash: vec![0x66; 32],
    };
    let mut summary_bytes = encode_device_summary(&summary).unwrap();
    summary_bytes.extend_from_slice(&[0x2a, 0x01, Capability::Interrupt as u8]);
    let decoded_summary = decode_device_summary(&summary_bytes).unwrap();
    assert_eq!(
        decoded_summary.capabilities,
        vec![Capability::Control, Capability::Bulk, Capability::Interrupt]
    );

    let claim = Claim {
        device_id: summary.device_id,
        mode: Mode::Sdk,
        requested_ttl_sec: 300,
        capabilities: vec![Capability::Control, Capability::Bulk],
        client_nonce: vec![0x77; 32],
    };
    let mut claim_bytes = encode_claim(&claim).unwrap();
    claim_bytes.extend_from_slice(&[0x22, 0x01, Capability::Interrupt as u8]);
    let decoded_claim = decode_claim(&claim_bytes).unwrap();
    assert_eq!(
        decoded_claim.capabilities,
        vec![Capability::Control, Capability::Bulk, Capability::Interrupt]
    );
}
