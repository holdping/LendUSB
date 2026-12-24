#include <assert.h>
#include <stdint.h>
#include <string.h>

#include "usb_bridge_embedded.h"

typedef struct {
    uint8_t last_frame[512];
    size_t last_length;
    unsigned send_count;
} mock_transport_t;

static int mock_send(void *context, const uint8_t *data, size_t length) {
    mock_transport_t *mock = (mock_transport_t *)context;
    assert(length <= sizeof(mock->last_frame));
    memcpy(mock->last_frame, data, length);
    mock->last_length = length;
    mock->send_count += 1u;
    return 0;
}

static ub_message_kind_t last_kind(const mock_transport_t *mock) {
    return (ub_message_kind_t)((uint16_t)mock->last_frame[6] << 8u | mock->last_frame[7]);
}

static size_t build_frame(uint8_t *out, size_t capacity, ub_message_kind_t kind,
                          const uint8_t *payload, size_t payload_length) {
    assert(capacity >= UB_HEADER_SIZE + payload_length);
    out[0] = 'U'; out[1] = 'S'; out[2] = 'B'; out[3] = 'X';
    out[4] = 0u; out[5] = UB_PROTOCOL_VERSION;
    out[6] = (uint8_t)((uint16_t)kind >> 8u); out[7] = (uint8_t)kind;
    memset(out + 8u, 0, 12u);
    out[20] = (uint8_t)(payload_length >> 24u);
    out[21] = (uint8_t)(payload_length >> 16u);
    out[22] = (uint8_t)(payload_length >> 8u);
    out[23] = (uint8_t)payload_length;
    memcpy(out + UB_HEADER_SIZE, payload, payload_length);
    return UB_HEADER_SIZE + payload_length;
}

static size_t build_claim_grant(uint8_t *out, const uint8_t *device_id,
                                const uint8_t *lease_id, uint64_t fencing_token,
                                uint64_t expires_at_ms) {
    uint8_t payload[49];
    memset(payload, 0, sizeof(payload));
    memcpy(payload, device_id, UB_ID_BYTES);
    memcpy(payload + UB_ID_BYTES, lease_id, UB_ID_BYTES);
    for (size_t index = 0u; index < 8u; ++index) {
        payload[32u + index] = (uint8_t)(fencing_token >> (56u - index * 8u));
        payload[40u + index] = (uint8_t)(expires_at_ms >> (56u - index * 8u));
    }
    payload[48] = 3u;
    return build_frame(out, 128u, UB_MESSAGE_CLAIM_GRANT, payload, sizeof(payload));
}

int main(void) {
    uint8_t tx_buffer[512];
    uint8_t rx_buffer[512];
    uint8_t frame[128];
    uint8_t device_id[UB_ID_BYTES];
    uint8_t lease_id[UB_ID_BYTES];
    mock_transport_t mock = {0};
    ub_client_t client;
    ub_client_config_t config = {0};

    memset(device_id, 0x11, sizeof(device_id));
    memset(lease_id, 0x22, sizeof(lease_id));
    config.transport.context = &mock;
    config.transport.send = mock_send;
    config.tx_buffer = tx_buffer;
    config.tx_capacity = sizeof(tx_buffer);
    config.rx_buffer = rx_buffer;
    config.rx_capacity = sizeof(rx_buffer);
    config.principal = "embedded-node";
    config.principal_length = strlen(config.principal);
    config.pairing_token = (const uint8_t *)"pairing";
    config.pairing_token_length = 7u;
    config.heartbeat_interval_ms = 5000u;

    assert(ub_client_init(&client, &config) == UB_OK);
    assert(ub_client_state(&client) == UB_STATE_RESET);
    assert(ub_client_start(&client) == UB_OK);
    assert(ub_client_state(&client) == UB_STATE_HELLO_SENT);
    assert(last_kind(&mock) == UB_MESSAGE_HELLO);

    uint8_t empty_payload[1] = {0u};
    size_t length = build_frame(frame, sizeof(frame), UB_MESSAGE_HELLO_ACK, empty_payload, 0u);
    assert(ub_client_feed(&client, frame, 5u) == UB_INCOMPLETE);
    assert(ub_client_feed(&client, frame + 5u, length - 5u) == UB_OK);
    assert(ub_client_state(&client) == UB_STATE_AUTH_SENT);
    assert(last_kind(&mock) == UB_MESSAGE_AUTH);

    uint8_t accepted_payload[1] = {1u};
    length = build_frame(frame, sizeof(frame), UB_MESSAGE_AUTH_RESULT, accepted_payload, 1u);
    assert(ub_client_feed(&client, frame, length) == UB_OK);
    assert(ub_client_state(&client) == UB_STATE_READY);

    assert(ub_client_claim(&client, device_id, UB_MODE_SDK, 30000u) == UB_OK);
    assert(ub_client_state(&client) == UB_STATE_CLAIMING);
    assert(last_kind(&mock) == UB_MESSAGE_CLAIM);

    length = build_claim_grant(frame, device_id, lease_id, 0x0102030405060708ULL, 30000ULL);
    assert(ub_client_feed(&client, frame, length) == UB_OK);
    assert(ub_client_state(&client) == UB_STATE_ACTIVE);
    assert(ub_client_poll(&client, 10000ULL) == UB_OK);
    assert(ub_client_poll(&client, 26000ULL) == UB_OK);
    assert(last_kind(&mock) == UB_MESSAGE_HEARTBEAT);
    const unsigned heartbeat_count = mock.send_count;
    assert(ub_client_poll(&client, 26001ULL) == UB_OK);
    assert(mock.send_count == heartbeat_count);

    assert(ub_client_release(&client) == UB_OK);
    assert(ub_client_state(&client) == UB_STATE_RELEASING);
    length = build_frame(frame, sizeof(frame), UB_MESSAGE_RELEASED, accepted_payload, 1u);
    assert(ub_client_feed(&client, frame, length) == UB_OK);
    assert(ub_client_state(&client) == UB_STATE_READY);
    return 0;
}
