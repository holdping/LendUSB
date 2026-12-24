/* USB Bridge 嵌入式 SDK 的固定内存状态机实现。 */

#include "usb_bridge_embedded.h"

#include <string.h>

static void ub_write_u16(uint8_t *out, uint16_t value) {
    /* 以 network byte order 写入 16 位整数。 */
    out[0] = (uint8_t)(value >> 8u);
    out[1] = (uint8_t)value;
}

static void ub_write_u32(uint8_t *out, uint32_t value) {
    /* 以 network byte order 写入 32 位整数。 */
    out[0] = (uint8_t)(value >> 24u);
    out[1] = (uint8_t)(value >> 16u);
    out[2] = (uint8_t)(value >> 8u);
    out[3] = (uint8_t)value;
}

static void ub_write_u64(uint8_t *out, uint64_t value) {
    /* 以 network byte order 写入 64 位整数。 */
    for (size_t index = 0u; index < 8u; ++index) {
        out[index] = (uint8_t)(value >> (56u - index * 8u));
    }
}

static uint16_t ub_read_u16(const uint8_t *data) {
    /* 以 network byte order 读取 16 位整数。 */
    return (uint16_t)(((uint16_t)data[0] << 8u) | data[1]);
}

static uint32_t ub_read_u32(const uint8_t *data) {
    /* 以 network byte order 读取 32 位整数。 */
    return ((uint32_t)data[0] << 24u) | ((uint32_t)data[1] << 16u) |
           ((uint32_t)data[2] << 8u) | data[3];
}

static uint64_t ub_read_u64(const uint8_t *data) {
    /* 以 network byte order 读取 64 位整数。 */
    uint64_t value = 0u;
    for (size_t index = 0u; index < 8u; ++index) {
        value = (value << 8u) | data[index];
    }
    return value;
}

static void ub_notify_state(ub_client_t *client, ub_client_state_t state) {
    /* 更新状态并通知上层，回调为空时保持纯状态机行为。 */
    client->state = state;
    if (client->callbacks.on_state != NULL) {
        client->callbacks.on_state(client->callbacks.context, state);
    }
}

static void ub_notify_error(ub_client_t *client, ub_result_t result, uint16_t wire_code) {
    /* 把协议错误交给应用，同时进入 ERROR 状态。 */
    ub_notify_state(client, UB_STATE_ERROR);
    if (client->callbacks.on_error != NULL) {
        client->callbacks.on_error(client->callbacks.context, result, wire_code);
    }
}

static ub_result_t ub_send_message(ub_client_t *client, ub_message_kind_t kind,
                                   const uint8_t *payload, size_t payload_length) {
    /* 构造固定 envelope 并通过 transport callback 发送，禁止内部阻塞。 */
    if (payload_length > UB_MAX_PAYLOAD_BYTES ||
        client->tx_capacity < UB_HEADER_SIZE + payload_length ||
        client->transport.send == NULL) {
        return UB_ERR_BUFFER_TOO_SMALL;
    }
    if (client->request_id == UINT64_MAX) {
        return UB_ERR_PROTOCOL;
    }
    uint8_t *frame = client->tx_buffer;
    frame[0] = 'U';
    frame[1] = 'S';
    frame[2] = 'B';
    frame[3] = 'X';
    ub_write_u16(frame + 4u, UB_PROTOCOL_VERSION);
    ub_write_u16(frame + 6u, (uint16_t)kind);
    ub_write_u32(frame + 8u, 0u);
    ub_write_u64(frame + 12u, client->request_id + 1u);
    ub_write_u32(frame + 20u, (uint32_t)payload_length);
    if (payload_length > 0u) {
        memcpy(frame + UB_HEADER_SIZE, payload, payload_length);
    }
    client->request_id += 1u;
    if (client->transport.send(client->transport.context, frame,
                               UB_HEADER_SIZE + payload_length) != 0) {
        return UB_ERR_TRANSPORT;
    }
    return UB_OK;
}

static ub_result_t ub_send_auth(ub_client_t *client) {
    /* 编码 principal 和 pairing token，启动认证阶段。 */
    const size_t principal_length = strlen(client->principal);
    const size_t payload_length = 2u + principal_length + client->pairing_token_length;
    if (principal_length > UB_MAX_PRINCIPAL_BYTES || payload_length > UB_MAX_PAYLOAD_BYTES) {
        return UB_ERR_INVALID_ARGUMENT;
    }
    uint8_t payload[UB_MAX_PAYLOAD_BYTES];
    payload[0] = (uint8_t)principal_length;
    memcpy(payload + 1u, client->principal, principal_length);
    payload[1u + principal_length] = client->pairing_token_length;
    memcpy(payload + 2u + principal_length, client->pairing_token,
           client->pairing_token_length);
    return ub_send_message(client, UB_MESSAGE_AUTH, payload, payload_length);
}

static ub_result_t ub_process_frame(ub_client_t *client, const uint8_t *frame,
                                    size_t frame_length) {
    /* 校验一帧并推进握手或租约状态，所有状态转换集中在此 seam。 */
    if (frame_length < UB_HEADER_SIZE ||
        frame[0] != 'U' || frame[1] != 'S' || frame[2] != 'B' || frame[3] != 'X' ||
        ub_read_u16(frame + 4u) != UB_PROTOCOL_VERSION) {
        return UB_ERR_PROTOCOL;
    }
    const ub_message_kind_t kind = (ub_message_kind_t)ub_read_u16(frame + 6u);
    const uint32_t payload_length = ub_read_u32(frame + 20u);
    if (payload_length > UB_MAX_PAYLOAD_BYTES ||
        frame_length != UB_HEADER_SIZE + (size_t)payload_length) {
        return UB_ERR_PROTOCOL;
    }
    const uint8_t *payload = frame + UB_HEADER_SIZE;
    if (kind == UB_MESSAGE_HELLO_ACK) {
        if (client->state != UB_STATE_HELLO_SENT) {
            return UB_ERR_PROTOCOL;
        }
        const ub_result_t result = ub_send_auth(client);
        if (result == UB_OK) {
            ub_notify_state(client, UB_STATE_AUTH_SENT);
        }
        return result;
    }
    if (kind == UB_MESSAGE_AUTH_RESULT) {
        if (client->state != UB_STATE_AUTH_SENT || payload_length < 1u) {
            return UB_ERR_PROTOCOL;
        }
        if (payload[0] == 0u) {
            ub_notify_error(client, UB_ERR_AUTH, 0u);
            return UB_ERR_AUTH;
        }
        ub_notify_state(client, UB_STATE_READY);
        return UB_OK;
    }
    if (kind == UB_MESSAGE_CLAIM_GRANT) {
        if (client->state != UB_STATE_CLAIMING || payload_length < 49u ||
            memcmp(payload, client->device_id, UB_ID_BYTES) != 0) {
            return UB_ERR_PROTOCOL;
        }
        memcpy(client->lease_id, payload + UB_ID_BYTES, UB_ID_BYTES);
        client->fencing_token = ub_read_u64(payload + 32u);
        client->lease_expires_at_ms = ub_read_u64(payload + 40u);
        ub_notify_state(client, UB_STATE_ACTIVE);
        return UB_OK;
    }
    if (kind == UB_MESSAGE_HEARTBEAT) {
        if (client->state != UB_STATE_ACTIVE || payload_length < 9u) {
            return UB_ERR_PROTOCOL;
        }
        if (payload[0] == 0u) {
            ub_notify_error(client, UB_ERR_STALE_LEASE, 0u);
            return UB_ERR_STALE_LEASE;
        }
        client->lease_expires_at_ms = ub_read_u64(payload + 1u);
        return UB_OK;
    }
    if (kind == UB_MESSAGE_RELEASED) {
        if (client->state != UB_STATE_RELEASING || payload_length < 1u) {
            return UB_ERR_PROTOCOL;
        }
        if (payload[0] == 0u) {
            ub_notify_error(client, UB_ERR_STALE_LEASE, 0u);
            return UB_ERR_STALE_LEASE;
        }
        memset(client->lease_id, 0, sizeof(client->lease_id));
        client->fencing_token = 0u;
        client->last_heartbeat_at_ms = 0u;
        client->lease_expires_at_ms = 0u;
        ub_notify_state(client, UB_STATE_READY);
        return UB_OK;
    }
    if (kind == UB_MESSAGE_ERROR) {
        if (payload_length < 2u) {
            return UB_ERR_PROTOCOL;
        }
        const uint16_t wire_code = ub_read_u16(payload);
        ub_notify_error(client, UB_ERR_PROTOCOL, wire_code);
        return UB_ERR_PROTOCOL;
    }
    return UB_ERR_PROTOCOL;
}

ub_result_t ub_client_init(ub_client_t *client, const ub_client_config_t *config) {
    /* 复制不敏感配置到固定结构体，并清零所有租约状态。 */
    if (client == NULL || config == NULL || config->tx_buffer == NULL ||
        config->rx_buffer == NULL || config->tx_capacity < UB_MIN_BUFFER_BYTES ||
        config->rx_capacity < UB_MIN_BUFFER_BYTES || config->transport.send == NULL ||
        config->principal == NULL || config->principal_length == 0u ||
        config->principal_length > UB_MAX_PRINCIPAL_BYTES ||
        config->pairing_token == NULL || config->pairing_token_length == 0u ||
        config->pairing_token_length > UB_MAX_PAIRING_TOKEN_BYTES) {
        return UB_ERR_INVALID_ARGUMENT;
    }
    memset(client, 0, sizeof(*client));
    client->transport = config->transport;
    client->callbacks = config->callbacks;
    client->tx_buffer = config->tx_buffer;
    client->tx_capacity = config->tx_capacity;
    client->rx_buffer = config->rx_buffer;
    client->rx_capacity = config->rx_capacity;
    memcpy(client->principal, config->principal, config->principal_length);
    client->principal[config->principal_length] = '\0';
    memcpy(client->pairing_token, config->pairing_token, config->pairing_token_length);
    client->pairing_token_length = (uint8_t)config->pairing_token_length;
    client->heartbeat_interval_ms = config->heartbeat_interval_ms == 0u
                                        ? 5000u
                                        : config->heartbeat_interval_ms;
    client->state = UB_STATE_RESET;
    return UB_OK;
}

ub_result_t ub_client_start(ub_client_t *client) {
    /* 发送 HELLO 并进入 HELLO_SENT，不等待网络响应。 */
    if (client == NULL) {
        return UB_ERR_INVALID_ARGUMENT;
    }
    if (client->state != UB_STATE_RESET) {
        return UB_ERR_BUSY;
    }
    uint8_t payload[4] = {UB_PROTOCOL_VERSION, 0u, 0u, (uint8_t)UB_MODE_SDK};
    const ub_result_t result = ub_send_message(client, UB_MESSAGE_HELLO, payload, sizeof(payload));
    if (result == UB_OK) {
        ub_notify_state(client, UB_STATE_HELLO_SENT);
    }
    return result;
}

ub_result_t ub_client_feed(ub_client_t *client, const uint8_t *data, size_t length) {
    /* 追加接收分片并逐帧调用状态机，拒绝超过 caller buffer 的输入。 */
    if (client == NULL || (length > 0u && data == NULL)) {
        return UB_ERR_INVALID_ARGUMENT;
    }
    if (length > client->rx_capacity - client->rx_used) {
        return UB_ERR_BUFFER_TOO_SMALL;
    }
    memcpy(client->rx_buffer + client->rx_used, data, length);
    client->rx_used += length;
    while (client->rx_used >= UB_HEADER_SIZE) {
        const uint32_t payload_length = ub_read_u32(client->rx_buffer + 20u);
        if (payload_length > UB_MAX_PAYLOAD_BYTES) {
            return UB_ERR_PROTOCOL;
        }
        const size_t frame_length = UB_HEADER_SIZE + (size_t)payload_length;
        if (client->rx_used < frame_length) {
            return UB_INCOMPLETE;
        }
        const ub_result_t result = ub_process_frame(client, client->rx_buffer, frame_length);
        if (result != UB_OK) {
            return result;
        }
        client->rx_used -= frame_length;
        if (client->rx_used > 0u) {
            memmove(client->rx_buffer, client->rx_buffer + frame_length, client->rx_used);
        }
    }
    return client->rx_used > 0u ? UB_INCOMPLETE : UB_OK;
}

ub_result_t ub_client_poll(ub_client_t *client, uint64_t now_ms) {
    /* 在租约接近到期时发送 heartbeat，过期后阻止继续使用设备。 */
    if (client == NULL) {
        return UB_ERR_INVALID_ARGUMENT;
    }
    if (client->state != UB_STATE_ACTIVE) {
        return UB_OK;
    }
    if (now_ms >= client->lease_expires_at_ms) {
        ub_notify_error(client, UB_ERR_EXPIRED, 0u);
        return UB_ERR_EXPIRED;
    }
    if (client->lease_expires_at_ms - now_ms > client->heartbeat_interval_ms) {
        return UB_OK;
    }
    if (client->last_heartbeat_at_ms != 0u &&
        now_ms >= client->last_heartbeat_at_ms &&
        now_ms - client->last_heartbeat_at_ms < client->heartbeat_interval_ms) {
        return UB_OK;
    }
    uint8_t payload[24];
    memcpy(payload, client->lease_id, UB_ID_BYTES);
    ub_write_u64(payload + UB_ID_BYTES, client->fencing_token);
    const ub_result_t result = ub_send_message(client, UB_MESSAGE_HEARTBEAT, payload, sizeof(payload));
    if (result == UB_OK) {
        client->last_heartbeat_at_ms = now_ms;
    }
    return result;
}

ub_result_t ub_client_claim(ub_client_t *client, const uint8_t device_id[UB_ID_BYTES],
                            ub_mode_t mode, uint32_t ttl_ms) {
    /* 编码设备 ID、模式和 TTL，进入 CLAIMING 状态。 */
    if (client == NULL || device_id == NULL || ttl_ms == 0u ||
        (mode != UB_MODE_SDK && mode != UB_MODE_TRANSPARENT)) {
        return UB_ERR_INVALID_ARGUMENT;
    }
    if (client->state != UB_STATE_READY) {
        return UB_ERR_NOT_READY;
    }
    uint8_t payload[21];
    memcpy(payload, device_id, UB_ID_BYTES);
    payload[UB_ID_BYTES] = (uint8_t)mode;
    ub_write_u32(payload + UB_ID_BYTES + 1u, ttl_ms);
    const ub_result_t result = ub_send_message(client, UB_MESSAGE_CLAIM, payload, sizeof(payload));
    if (result == UB_OK) {
        memcpy(client->device_id, device_id, UB_ID_BYTES);
        client->mode = mode;
        client->lease_ttl_ms = ttl_ms;
        client->last_heartbeat_at_ms = 0u;
        ub_notify_state(client, UB_STATE_CLAIMING);
    }
    return result;
}

ub_result_t ub_client_release(ub_client_t *client) {
    /* 编码当前租约并进入 RELEASING，等待 Host 的 RELEASED。 */
    if (client == NULL) {
        return UB_ERR_INVALID_ARGUMENT;
    }
    if (client->state != UB_STATE_ACTIVE) {
        return UB_ERR_NOT_READY;
    }
    uint8_t payload[24];
    memcpy(payload, client->lease_id, UB_ID_BYTES);
    ub_write_u64(payload + UB_ID_BYTES, client->fencing_token);
    const ub_result_t result = ub_send_message(client, UB_MESSAGE_RELEASE, payload, sizeof(payload));
    if (result == UB_OK) {
        ub_notify_state(client, UB_STATE_RELEASING);
    }
    return result;
}

ub_client_state_t ub_client_state(const ub_client_t *client) {
    /* 读取当前状态，空指针返回 ERROR 作为安全哨兵值。 */
    return client == NULL ? UB_STATE_ERROR : client->state;
}
