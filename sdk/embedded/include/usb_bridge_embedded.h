#ifndef USB_BRIDGE_EMBEDDED_H
#define USB_BRIDGE_EMBEDDED_H

/* USB Bridge 嵌入式 SDK 的公共 C99 接口。 */

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define UB_PROTOCOL_VERSION ((uint16_t)1u)
#define UB_HEADER_SIZE ((size_t)24u)
#define UB_ID_BYTES ((size_t)16u)
#define UB_MAX_PRINCIPAL_BYTES ((size_t)64u)
#define UB_MAX_PAIRING_TOKEN_BYTES ((size_t)64u)
#define UB_MAX_PAYLOAD_BYTES ((size_t)256u)
#define UB_MIN_BUFFER_BYTES (UB_HEADER_SIZE + UB_MAX_PAYLOAD_BYTES)

/* 消息数值与 P0 Python 模拟器保持一致。 */
typedef enum ub_message_kind {
    UB_MESSAGE_HELLO = 1,
    UB_MESSAGE_HELLO_ACK = 2,
    UB_MESSAGE_AUTH = 3,
    UB_MESSAGE_AUTH_RESULT = 4,
    UB_MESSAGE_DEVICE_LIST = 5,
    UB_MESSAGE_DEVICE_LIST_RESULT = 6,
    UB_MESSAGE_CLAIM = 7,
    UB_MESSAGE_CLAIM_GRANT = 8,
    UB_MESSAGE_OPEN_DATA = 9,
    UB_MESSAGE_DATA_READY = 10,
    UB_MESSAGE_HEARTBEAT = 11,
    UB_MESSAGE_RELEASE = 12,
    UB_MESSAGE_RELEASED = 13,
    UB_MESSAGE_ERROR = 14
} ub_message_kind_t;

typedef enum ub_result {
    UB_OK = 0,
    UB_INCOMPLETE = 1,
    UB_ERR_INVALID_ARGUMENT = -1,
    UB_ERR_BUFFER_TOO_SMALL = -2,
    UB_ERR_PROTOCOL = -3,
    UB_ERR_TRANSPORT = -4,
    UB_ERR_NOT_READY = -5,
    UB_ERR_BUSY = -6,
    UB_ERR_STALE_LEASE = -7,
    UB_ERR_AUTH = -8,
    UB_ERR_EXPIRED = -9
} ub_result_t;

typedef enum ub_client_state {
    UB_STATE_RESET = 0,
    UB_STATE_HELLO_SENT = 1,
    UB_STATE_AUTH_SENT = 2,
    UB_STATE_READY = 3,
    UB_STATE_CLAIMING = 4,
    UB_STATE_ACTIVE = 5,
    UB_STATE_RELEASING = 6,
    UB_STATE_ERROR = 7
} ub_client_state_t;

typedef enum ub_mode {
    UB_MODE_TRANSPARENT = 1,
    UB_MODE_SDK = 2
} ub_mode_t;

/* transport.send 必须在调用期间消费 data，返回 0 表示已接受。 */
typedef int (*ub_transport_send_fn)(void *context, const uint8_t *data, size_t length);

typedef struct ub_transport {
    void *context;
    ub_transport_send_fn send;
} ub_transport_t;

typedef void (*ub_state_callback_fn)(void *context, ub_client_state_t state);
typedef void (*ub_error_callback_fn)(void *context, ub_result_t result, uint16_t wire_code);

typedef struct ub_callbacks {
    void *context;
    ub_state_callback_fn on_state;
    ub_error_callback_fn on_error;
} ub_callbacks_t;

typedef struct ub_client_config {
    ub_transport_t transport;
    ub_callbacks_t callbacks;
    uint8_t *tx_buffer;
    size_t tx_capacity;
    uint8_t *rx_buffer;
    size_t rx_capacity;
    const char *principal;
    size_t principal_length;
    const uint8_t *pairing_token;
    size_t pairing_token_length;
    uint32_t heartbeat_interval_ms;
} ub_client_config_t;

typedef struct ub_client {
    ub_transport_t transport;
    ub_callbacks_t callbacks;
    uint8_t *tx_buffer;
    size_t tx_capacity;
    uint8_t *rx_buffer;
    size_t rx_capacity;
    size_t rx_used;
    char principal[UB_MAX_PRINCIPAL_BYTES + 1u];
    uint8_t pairing_token[UB_MAX_PAIRING_TOKEN_BYTES];
    uint8_t pairing_token_length;
    uint32_t heartbeat_interval_ms;
    uint64_t request_id;
    uint64_t last_heartbeat_at_ms;
    uint64_t lease_expires_at_ms;
    uint64_t fencing_token;
    uint32_t lease_ttl_ms;
    uint8_t device_id[UB_ID_BYTES];
    uint8_t lease_id[UB_ID_BYTES];
    ub_mode_t mode;
    ub_client_state_t state;
} ub_client_t;

/* 初始化客户端，所有 buffer 和 callback 的生命周期必须覆盖客户端使用期。 */
ub_result_t ub_client_init(ub_client_t *client, const ub_client_config_t *config);

/* 开始 HELLO/AUTH 握手，函数不会阻塞等待网络响应。 */
ub_result_t ub_client_start(ub_client_t *client);

/* 把任意大小的已接收网络分片交给客户端，完整帧会被立即消费。 */
ub_result_t ub_client_feed(ub_client_t *client, const uint8_t *data, size_t length);

/* 根据当前时间发送心跳，或在租约已过期时返回 UB_ERR_STALE_LEASE。 */
ub_result_t ub_client_poll(ub_client_t *client, uint64_t now_ms);

/* 申请一个设备的独占租约。device_id 必须为 16 字节稳定身份。 */
ub_result_t ub_client_claim(ub_client_t *client, const uint8_t device_id[UB_ID_BYTES],
                            ub_mode_t mode, uint32_t ttl_ms);

/* 请求释放当前租约，收到 RELEASED 后回到 READY。 */
ub_result_t ub_client_release(ub_client_t *client);

/* 返回当前状态，便于主循环和 UI 读取。 */
ub_client_state_t ub_client_state(const ub_client_t *client);

#ifdef __cplusplus
}
#endif

#endif
