/*
 * protobuf-c 生成代码和固定内存手写 C99 codec 的 fixture 兼容性测试。
 * 生成类型负责 pack/unpack，手写 codec 和生成代码都必须复现相同的冻结 bytes。
 */

#include <assert.h>
#include <stdint.h>
#include <string.h>

#include "control-plane.pb-c.h"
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

static size_t pack_generated_hello(uint8_t *output) {
    /* 生成 HELLO 使用与 fixture 相同的字段值和 packed repeated enum。 */
    Usbbridge__Control__V1__Hello message;
    uint32_t protocol_versions[] = {1u};
    Usbbridge__Control__V1__Mode modes[] = {
        (Usbbridge__Control__V1__Mode)2
    };
    const uint8_t node_id[] = {
        0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77,
        0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff
    };
    const uint8_t nonce[] = {
        0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
        0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
        0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17,
        0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f
    };
    usbbridge__control__v1__hello__init(&message);
    message.n_protocol_versions = 1u;
    message.protocol_versions = protocol_versions;
    message.agent_version = (char *)"usbbridge-1.0.0";
    message.node_id.len = sizeof(node_id);
    message.node_id.data = (uint8_t *)node_id;
    message.platform = (Usbbridge__Control__V1__Platform)1;
    message.architecture = (char *)"x86_64";
    message.n_modes = 1u;
    message.modes = modes;
    message.nonce.len = sizeof(nonce);
    message.nonce.data = (uint8_t *)nonce;
    return usbbridge__control__v1__hello__pack(&message, output);
}

static size_t pack_generated_claim_grant(uint8_t *output) {
    /* 生成 CLAIM_GRANT 验证 uint64 timestamp 和 opaque token 的 wire bytes。 */
    Usbbridge__Control__V1__ClaimGrant message;
    const uint8_t device_id[] = {
        0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17,
        0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f
    };
    const uint8_t lease_id[] = {
        0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27,
        0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x2d, 0x2e, 0x2f
    };
    const uint8_t fencing_token[] = {1u, 2u, 3u, 4u, 5u, 6u, 7u, 8u};
    const uint8_t data_token[] = {
        0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
        0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xad, 0xae, 0xaf
    };
    usbbridge__control__v1__claim_grant__init(&message);
    message.device_id.len = sizeof(device_id);
    message.device_id.data = (uint8_t *)device_id;
    message.lease_id.len = sizeof(lease_id);
    message.lease_id.data = (uint8_t *)lease_id;
    message.fencing_token.len = sizeof(fencing_token);
    message.fencing_token.data = (uint8_t *)fencing_token;
    message.expires_at_unix_ms = 1700000000123ULL;
    message.data_endpoint = (char *)"tcp://host:443";
    message.data_token.len = sizeof(data_token);
    message.data_token.data = (uint8_t *)data_token;
    message.state = (Usbbridge__Control__V1__DeviceState)3;
    return usbbridge__control__v1__claim_grant__pack(&message, output);
}

static size_t pack_generated_error(uint8_t *output) {
    /* 生成 ERROR 验证嵌套 enum、bool 和 retry_after_ms。 */
    Usbbridge__Control__V1__Error message;
    usbbridge__control__v1__error__init(&message);
    message.code = (Usbbridge__Control__V1__Error__Code)5;
    message.retryable = 1;
    message.retry_after_ms = 250u;
    message.detail_id = (char *)"lease.expired";
    return usbbridge__control__v1__error__pack(&message, output);
}

static void test_generated_pack_bytes(void) {
    /* 生成 C encoder、手写 C encoder 和共享 fixture 必须三方一致。 */
    uint8_t generated[256];
    uint8_t handwritten[256];
    size_t generated_length;
    size_t handwritten_length;

    generated_length = pack_generated_hello(generated);
    assert(generated_length == sizeof(hello_fixture));
    assert(memcmp(generated, hello_fixture, generated_length) == 0);

    ub_pb_hello_t hello = {0};
    hello.protocol_versions[0] = 1u;
    hello.protocol_version_count = 1u;
    memcpy(hello.agent_version, "usbbridge-1.0.0", 15u);
    hello.agent_version_length = 15u;
    memcpy(hello.node_id, hello_fixture + 22u, 16u);
    hello.node_id_length = 16u;
    hello.platform = 1u;
    memcpy(hello.architecture, "x86_64", 6u);
    hello.architecture_length = 6u;
    hello.modes[0] = 2u;
    hello.mode_count = 1u;
    for (size_t index = 0u; index < 32u; ++index) {
        hello.nonce[index] = (uint8_t)index;
    }
    hello.nonce_length = 32u;
    assert(ub_pb_encode_hello(&hello, handwritten, sizeof(handwritten),
                              &handwritten_length) == UB_PB_OK);
    assert(handwritten_length == generated_length);
    assert(memcmp(handwritten, generated, generated_length) == 0);

    generated_length = pack_generated_claim_grant(generated);
    assert(generated_length == sizeof(claim_grant_fixture));
    assert(memcmp(generated, claim_grant_fixture, generated_length) == 0);

    ub_pb_claim_grant_t claim_grant = {0};
    for (size_t index = 0u; index < 16u; ++index) {
        claim_grant.device_id[index] = (uint8_t)(0x10u + index);
        claim_grant.lease_id[index] = (uint8_t)(0x20u + index);
    }
    for (size_t index = 0u; index < 8u; ++index) {
        claim_grant.fencing_token[index] = (uint8_t)(index + 1u);
    }
    claim_grant.expires_at_unix_ms = 1700000000123ULL;
    memcpy(claim_grant.data_endpoint, "tcp://host:443", 14u);
    claim_grant.data_endpoint_length = 14u;
    for (size_t index = 0u; index < 16u; ++index) {
        claim_grant.data_token[index] = (uint8_t)(0xa0u + index);
    }
    claim_grant.data_token_length = 16u;
    claim_grant.state = 3u;
    assert(ub_pb_encode_claim_grant(&claim_grant, handwritten, sizeof(handwritten),
                                    &handwritten_length) == UB_PB_OK);
    assert(handwritten_length == generated_length);
    assert(memcmp(handwritten, generated, generated_length) == 0);

    generated_length = pack_generated_error(generated);
    assert(generated_length == sizeof(error_fixture));
    assert(memcmp(generated, error_fixture, generated_length) == 0);

    ub_pb_error_t error = {0};
    error.code = 5u;
    error.retryable = 1u;
    error.retry_after_ms = 250u;
    memcpy(error.detail_id, "lease.expired", 13u);
    error.detail_id_length = 13u;
    assert(ub_pb_encode_error(&error, handwritten, sizeof(handwritten),
                              &handwritten_length) == UB_PB_OK);
    assert(handwritten_length == generated_length);
    assert(memcmp(handwritten, generated, generated_length) == 0);
}

static void test_generated_unpack_bytes(void) {
    /* 生成 C decoder 必须能够读取手写 codec 生成的 fixture。 */
    Usbbridge__Control__V1__Hello *hello =
        usbbridge__control__v1__hello__unpack(NULL, sizeof(hello_fixture), hello_fixture);
    assert(hello != NULL);
    assert(hello->n_protocol_versions == 1u && hello->protocol_versions[0] == 1u);
    assert(hello->platform == 1);
    assert(hello->n_modes == 1u && hello->modes[0] == 2);
    usbbridge__control__v1__hello__free_unpacked(hello, NULL);

    Usbbridge__Control__V1__ClaimGrant *claim_grant =
        usbbridge__control__v1__claim_grant__unpack(
            NULL, sizeof(claim_grant_fixture), claim_grant_fixture);
    assert(claim_grant != NULL);
    assert(claim_grant->expires_at_unix_ms == 1700000000123ULL);
    assert(claim_grant->state == 3);
    usbbridge__control__v1__claim_grant__free_unpacked(claim_grant, NULL);

    Usbbridge__Control__V1__Error *error =
        usbbridge__control__v1__error__unpack(NULL, sizeof(error_fixture), error_fixture);
    assert(error != NULL);
    assert(error->code == 5 && error->retryable == 1 && error->retry_after_ms == 250u);
    usbbridge__control__v1__error__free_unpacked(error, NULL);
}

int main(void) {
    test_generated_pack_bytes();
    test_generated_unpack_bytes();
    return 0;
}
