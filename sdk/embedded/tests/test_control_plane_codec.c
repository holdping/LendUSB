/*
 * C99 控制面 codec 的跨语言 fixture 测试。
 *
 * fixture 字节来自 tests/fixtures/control_plane 下的二进制文件。将数组内嵌到测试中，
 * 让 CTest 不依赖当前工作目录，也能验证嵌入式构建的可复现 wire bytes。
 */

#include <assert.h>
#include <stdint.h>
#include <string.h>

#include "usb_bridge_control_codec.h"

static const uint8_t hello_fixture[] = {
    0x0a, 0x01, 0x01, 0x12, 0x0f, 0x75, 0x73, 0x62, 0x62, 0x72, 0x69, 0x64,
    0x67, 0x65, 0x2d, 0x31, 0x2e, 0x30, 0x2e, 0x30, 0x1a, 0x10, 0x00, 0x11,
    0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd,
    0xee, 0xff, 0x20, 0x01, 0x2a, 0x06, 0x78, 0x38, 0x36, 0x5f, 0x36, 0x34,
    0x32, 0x01, 0x02, 0x3a, 0x20, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06,
    0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x12,
    0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e,
    0x1f
};

static const uint8_t claim_grant_fixture[] = {
    0x0a, 0x10, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19,
    0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x12, 0x10, 0x20, 0x21, 0x22, 0x23,
    0x24, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x2d, 0x2e, 0x2f,
    0x1a, 0x08, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x20, 0xfb,
    0xd0, 0x95, 0xff, 0xbc, 0x31, 0x2a, 0x0e, 0x74, 0x63, 0x70, 0x3a, 0x2f,
    0x2f, 0x68, 0x6f, 0x73, 0x74, 0x3a, 0x34, 0x34, 0x33, 0x32, 0x10, 0xa0,
    0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac,
    0xad, 0xae, 0xaf, 0x38, 0x03
};

static const uint8_t error_fixture[] = {
    0x08, 0x05, 0x10, 0x01, 0x18, 0xfa, 0x01, 0x22, 0x0d, 0x6c, 0x65, 0x61,
    0x73, 0x65, 0x2e, 0x65, 0x78, 0x70, 0x69, 0x72, 0x65, 0x64
};

static void test_hello_fixture(void) {
    /* 验证 C encoder 输出与 Python/Rust 共享 fixture 完全相同。 */
    ub_pb_hello_t message = {0};
    message.protocol_versions[0] = 1u;
    message.protocol_version_count = 1u;
    memcpy(message.agent_version, "usbbridge-1.0.0", 15u);
    message.agent_version_length = 15u;
    const uint8_t node_id[] = {0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77,
                               0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff};
    memcpy(message.node_id, node_id, sizeof(node_id));
    message.node_id_length = 16u;
    message.platform = 1u;
    memcpy(message.architecture, "x86_64", 6u);
    message.architecture_length = 6u;
    message.modes[0] = 2u;
    message.mode_count = 1u;
    for (size_t index = 0u; index < 32u; ++index) {
        message.nonce[index] = (uint8_t)index;
    }
    message.nonce_length = 32u;

    uint8_t encoded[256];
    size_t encoded_length = 0u;
    assert(ub_pb_encode_hello(&message, encoded, sizeof(encoded), &encoded_length) == UB_PB_OK);
    assert(encoded_length == sizeof(hello_fixture));
    assert(memcmp(encoded, hello_fixture, encoded_length) == 0);

    ub_pb_hello_t decoded = {0};
    assert(ub_pb_decode_hello(hello_fixture, sizeof(hello_fixture), &decoded) == UB_PB_OK);
    assert(decoded.platform == message.platform);
    assert(decoded.protocol_version_count == 1u && decoded.protocol_versions[0] == 1u);
    assert(decoded.mode_count == 1u && decoded.modes[0] == 2u);
    assert(decoded.node_id_length == 16u && memcmp(decoded.node_id, message.node_id, 16u) == 0);
}

static void test_claim_grant_fixture(void) {
    /* 验证 64 位 timestamp 和 opaque fencing token 的 endian-independent wire format。 */
    ub_pb_claim_grant_t message = {0};
    for (size_t index = 0u; index < 16u; ++index) {
        message.device_id[index] = (uint8_t)(0x10u + index);
        message.lease_id[index] = (uint8_t)(0x20u + index);
    }
    for (size_t index = 0u; index < 8u; ++index) {
        message.fencing_token[index] = (uint8_t)(index + 1u);
    }
    message.expires_at_unix_ms = 1700000000123ULL;
    memcpy(message.data_endpoint, "tcp://host:443", 14u);
    message.data_endpoint_length = 14u;
    for (size_t index = 0u; index < 16u; ++index) {
        message.data_token[index] = (uint8_t)(0xa0u + index);
    }
    message.data_token_length = 16u;
    message.state = 3u;

    uint8_t encoded[256];
    size_t encoded_length = 0u;
    assert(ub_pb_encode_claim_grant(&message, encoded, sizeof(encoded), &encoded_length) == UB_PB_OK);
    assert(encoded_length == sizeof(claim_grant_fixture));
    assert(memcmp(encoded, claim_grant_fixture, encoded_length) == 0);

    ub_pb_claim_grant_t decoded = {0};
    assert(ub_pb_decode_claim_grant(claim_grant_fixture, sizeof(claim_grant_fixture), &decoded) == UB_PB_OK);
    assert(memcmp(decoded.device_id, message.device_id, 16u) == 0);
    assert(memcmp(decoded.lease_id, message.lease_id, 16u) == 0);
    assert(decoded.expires_at_unix_ms == message.expires_at_unix_ms);
    assert(decoded.state == 3u);
    assert(memcmp(decoded.fencing_token, message.fencing_token, 8u) == 0);
}

static void test_error_fixture(void) {
    /* 验证错误码稳定性、默认值省略和 retry_after_ms 约束。 */
    ub_pb_error_t message = {0};
    message.code = 5u;
    message.retryable = 1u;
    message.retry_after_ms = 250u;
    memcpy(message.detail_id, "lease.expired", 13u);
    message.detail_id_length = 13u;

    uint8_t encoded[128];
    size_t encoded_length = 0u;
    assert(ub_pb_encode_error(&message, encoded, sizeof(encoded), &encoded_length) == UB_PB_OK);
    assert(encoded_length == sizeof(error_fixture));
    assert(memcmp(encoded, error_fixture, encoded_length) == 0);

    ub_pb_error_t decoded = {0};
    assert(ub_pb_decode_error(error_fixture, sizeof(error_fixture), &decoded) == UB_PB_OK);
    assert(decoded.code == 5u && decoded.retryable == 1u && decoded.retry_after_ms == 250u);
    assert(decoded.detail_id_length == 13u);
}

static void test_unknown_and_malformed(void) {
    /* 未知字段必须忽略，非法 varint 必须在 codec 边界拒绝。 */
    uint8_t with_unknown[sizeof(hello_fixture) + 4u];
    memcpy(with_unknown, hello_fixture, sizeof(hello_fixture));
    with_unknown[sizeof(hello_fixture) + 0u] = 0x9a;
    with_unknown[sizeof(hello_fixture) + 1u] = 0x06;
    with_unknown[sizeof(hello_fixture) + 2u] = 0x01;
    with_unknown[sizeof(hello_fixture) + 3u] = 0x78;
    ub_pb_hello_t decoded = {0};
    assert(ub_pb_decode_hello(with_unknown, sizeof(with_unknown), &decoded) == UB_PB_OK);

    const uint8_t malformed[] = {0x08, 0x80, 0x80, 0x80, 0x80, 0x80,
                                 0x80, 0x80, 0x80, 0x80, 0x02};
    ub_pb_error_t error = {0};
    assert(ub_pb_decode_error(malformed, sizeof(malformed), &error) == UB_PB_ERR_MALFORMED);

    const uint8_t missing_claim_field[] = {0x1a, 0x08, 0x01, 0x02, 0x03, 0x04,
                                           0x05, 0x06, 0x07, 0x08};
    ub_pb_claim_grant_t claim = {0};
    assert(ub_pb_decode_claim_grant(missing_claim_field, sizeof(missing_claim_field), &claim) ==
           UB_PB_ERR_CONSTRAINT);
}

int main(void) {
    test_hello_fixture();
    test_claim_grant_fixture();
    test_error_fixture();
    test_unknown_and_malformed();
    return 0;
}
