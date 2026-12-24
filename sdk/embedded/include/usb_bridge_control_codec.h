#ifndef USB_BRIDGE_CONTROL_CODEC_H
#define USB_BRIDGE_CONTROL_CODEC_H

/*
 * USB Bridge 控制面 Protobuf v3 的固定内存 C99 codec。
 *
 * 该接口只使用调用方提供的 buffer，不依赖 protobuf runtime 或堆分配。
 * 字段编号、枚举数值和 canonical encoding 与 schemas/control-plane.proto
 * 以及 Python/Rust fixture 保持一致。
 */

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define UB_PB_MAX_MESSAGE_BYTES ((size_t)1048576u)
#define UB_PB_MAX_NODE_ID_BYTES ((size_t)32u)
#define UB_PB_MAX_STRING_BYTES ((size_t)256u)
#define UB_PB_MAX_AGENT_VERSION_BYTES ((size_t)64u)
#define UB_PB_MAX_TOKEN_BYTES ((size_t)64u)
#define UB_PB_MAX_REPEATED_VALUES ((size_t)8u)

typedef enum ub_pb_result {
    UB_PB_OK = 0,
    UB_PB_ERR_INVALID_ARGUMENT = -1,
    UB_PB_ERR_BUFFER_TOO_SMALL = -2,
    UB_PB_ERR_MALFORMED = -3,
    UB_PB_ERR_CONSTRAINT = -4
} ub_pb_result_t;

typedef struct ub_pb_hello {
    uint32_t protocol_versions[UB_PB_MAX_REPEATED_VALUES];
    size_t protocol_version_count;
    char agent_version[UB_PB_MAX_AGENT_VERSION_BYTES + 1u];
    size_t agent_version_length;
    uint8_t node_id[UB_PB_MAX_NODE_ID_BYTES];
    size_t node_id_length;
    uint32_t platform;
    char architecture[UB_PB_MAX_STRING_BYTES + 1u];
    size_t architecture_length;
    uint32_t modes[UB_PB_MAX_REPEATED_VALUES];
    size_t mode_count;
    uint8_t nonce[32u];
    size_t nonce_length;
} ub_pb_hello_t;

typedef struct ub_pb_claim_grant {
    uint8_t device_id[16u];
    uint8_t lease_id[16u];
    uint8_t fencing_token[8u];
    uint64_t expires_at_unix_ms;
    char data_endpoint[UB_PB_MAX_STRING_BYTES + 1u];
    size_t data_endpoint_length;
    uint8_t data_token[UB_PB_MAX_TOKEN_BYTES];
    size_t data_token_length;
    uint32_t state;
} ub_pb_claim_grant_t;

typedef struct ub_pb_error {
    uint32_t code;
    uint8_t retryable;
    uint32_t retry_after_ms;
    char detail_id[129u];
    size_t detail_id_length;
} ub_pb_error_t;

typedef struct ub_pb_auth {
    char principal_id[129u];
    size_t principal_id_length;
    uint8_t pairing_token[UB_PB_MAX_TOKEN_BYTES];
    size_t pairing_token_length;
    uint8_t certificate_fingerprint[32u];
    size_t certificate_fingerprint_length;
} ub_pb_auth_t;

typedef struct ub_pb_claim {
    uint8_t device_id[16u];
    uint32_t mode;
    uint32_t requested_ttl_sec;
    uint32_t capabilities[UB_PB_MAX_REPEATED_VALUES];
    size_t capability_count;
    uint8_t client_nonce[32u];
    size_t client_nonce_length;
} ub_pb_claim_t;

typedef struct ub_pb_heartbeat {
    uint8_t lease_id[16u];
    uint8_t fencing_token[8u];
    uint64_t sent_at_unix_ms;
    uint32_t inflight_urbs;
    uint32_t queue_depth;
    uint32_t rtt_ms;
} ub_pb_heartbeat_t;

typedef struct ub_pb_release {
    uint8_t lease_id[16u];
    uint8_t fencing_token[8u];
} ub_pb_release_t;

typedef struct ub_pb_hello_ack {
    uint32_t selected_version;
    uint8_t server_node_id[UB_PB_MAX_NODE_ID_BYTES];
    size_t server_node_id_length;
    uint8_t requires_auth;
    uint32_t max_payload_bytes;
    uint32_t max_inflight_urbs;
    uint32_t max_transfer_bytes;
} ub_pb_hello_ack_t;

typedef struct ub_pb_auth_result {
    uint8_t accepted;
    char principal_id[129u];
    size_t principal_id_length;
    uint32_t policy_version;
} ub_pb_auth_result_t;

typedef struct ub_pb_heartbeat_ack {
    uint8_t accepted;
    uint64_t expires_at_unix_ms;
} ub_pb_heartbeat_ack_t;

typedef struct ub_pb_released {
    uint8_t released;
} ub_pb_released_t;

/* 编码和解码共享 fixture 覆盖的冻结消息。 */
ub_pb_result_t ub_pb_encode_hello(const ub_pb_hello_t *message, uint8_t *out,
                                  size_t capacity, size_t *written);
ub_pb_result_t ub_pb_decode_hello(const uint8_t *data, size_t length,
                                  ub_pb_hello_t *message);
ub_pb_result_t ub_pb_encode_claim_grant(const ub_pb_claim_grant_t *message,
                                        uint8_t *out, size_t capacity,
                                        size_t *written);
ub_pb_result_t ub_pb_decode_claim_grant(const uint8_t *data, size_t length,
                                        ub_pb_claim_grant_t *message);
ub_pb_result_t ub_pb_encode_error(const ub_pb_error_t *message, uint8_t *out,
                                  size_t capacity, size_t *written);
ub_pb_result_t ub_pb_decode_error(const uint8_t *data, size_t length,
                                  ub_pb_error_t *message);

/* 编解码嵌入式 SDK 实际使用的控制面请求和响应。 */
ub_pb_result_t ub_pb_encode_auth(const ub_pb_auth_t *message, uint8_t *out,
                                 size_t capacity, size_t *written);
ub_pb_result_t ub_pb_encode_claim(const ub_pb_claim_t *message, uint8_t *out,
                                  size_t capacity, size_t *written);
ub_pb_result_t ub_pb_encode_heartbeat(const ub_pb_heartbeat_t *message,
                                      uint8_t *out, size_t capacity,
                                      size_t *written);
ub_pb_result_t ub_pb_encode_release(const ub_pb_release_t *message, uint8_t *out,
                                    size_t capacity, size_t *written);
ub_pb_result_t ub_pb_decode_hello_ack(const uint8_t *data, size_t length,
                                      ub_pb_hello_ack_t *message);
ub_pb_result_t ub_pb_decode_auth_result(const uint8_t *data, size_t length,
                                        ub_pb_auth_result_t *message);
ub_pb_result_t ub_pb_decode_heartbeat_ack(const uint8_t *data, size_t length,
                                          ub_pb_heartbeat_ack_t *message);
ub_pb_result_t ub_pb_decode_released(const uint8_t *data, size_t length,
                                     ub_pb_released_t *message);

#ifdef __cplusplus
}
#endif

#endif
