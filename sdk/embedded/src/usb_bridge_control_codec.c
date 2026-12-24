/*
 * USB Bridge 控制面 Protobuf v3 的固定内存实现。
 *
 * 这里实现的是 schema 的最小 canonical subset，包含共享 fixture 和嵌入式
 * 状态机需要的消息。所有 reader 都先做边界检查，unknown field 只按 wire
 * type 跳过，避免把不可信网络字节交给业务状态机。
 */

#include "usb_bridge_control_codec.h"

#include <string.h>

typedef struct ub_pb_writer {
    uint8_t *data;
    size_t capacity;
    size_t length;
    ub_pb_result_t result;
} ub_pb_writer_t;

typedef struct ub_pb_reader {
    const uint8_t *data;
    size_t length;
    size_t offset;
} ub_pb_reader_t;

static void pb_writer_init(ub_pb_writer_t *writer, uint8_t *data, size_t capacity) {
    /* 初始化 writer，后续写入失败只记录一次错误。 */
    writer->data = data;
    writer->capacity = capacity;
    writer->length = 0u;
    writer->result = UB_PB_OK;
}

static void pb_write_raw(ub_pb_writer_t *writer, const uint8_t *data, size_t length) {
    /* 写入原始 bytes，禁止在容量不足时部分修改输出。 */
    if (writer->result != UB_PB_OK) {
        return;
    }
    if (length > writer->capacity - writer->length) {
        writer->result = UB_PB_ERR_BUFFER_TOO_SMALL;
        return;
    }
    if (length > 0u) {
        memcpy(writer->data + writer->length, data, length);
    }
    writer->length += length;
}

static void pb_write_varint(ub_pb_writer_t *writer, uint64_t value) {
    /* 以最短形式写入无符号 uint64 varint。 */
    uint8_t encoded[10u];
    size_t length = 0u;
    do {
        uint8_t byte = (uint8_t)(value & 0x7fu);
        value >>= 7u;
        if (value != 0u) {
            byte = (uint8_t)(byte | 0x80u);
        }
        encoded[length] = byte;
        length += 1u;
    } while (value != 0u && length < sizeof(encoded));
    if (value != 0u) {
        writer->result = UB_PB_ERR_MALFORMED;
        return;
    }
    pb_write_raw(writer, encoded, length);
}

static void pb_write_key(ub_pb_writer_t *writer, uint32_t field_number,
                         uint8_t wire_type) {
    /* 写入字段 key，并拒绝非法字段号或 wire type。 */
    if (field_number == 0u || field_number > 0x1fffffffu ||
        (wire_type != 0u && wire_type != 2u)) {
        writer->result = UB_PB_ERR_CONSTRAINT;
        return;
    }
    pb_write_varint(writer, ((uint64_t)field_number << 3u) | wire_type);
}

static void pb_write_bytes(ub_pb_writer_t *writer, uint32_t field_number,
                           const uint8_t *data, size_t length) {
    /* 写入 length-delimited 字段。 */
    pb_write_key(writer, field_number, 2u);
    pb_write_varint(writer, (uint64_t)length);
    pb_write_raw(writer, data, length);
}

static int pb_valid_utf8(const uint8_t *data, size_t length);

static void pb_write_string(ub_pb_writer_t *writer, uint32_t field_number,
                            const char *data, size_t length) {
    /* 字符串在 C 层按 UTF-8 bytes 传递，长度由调用方显式给出。 */
    if (!pb_valid_utf8((const uint8_t *)data, length)) {
        writer->result = UB_PB_ERR_CONSTRAINT;
        return;
    }
    pb_write_bytes(writer, field_number, (const uint8_t *)data, length);
}

static ub_pb_result_t pb_read_varint(ub_pb_reader_t *reader, uint64_t *value) {
    /* 读取 canonical varint，拒绝第十字节溢出和 overlong 表示。 */
    uint64_t result = 0u;
    for (size_t count = 0u; count < 10u; ++count) {
        if (reader->offset >= reader->length) {
            return UB_PB_ERR_MALFORMED;
        }
        const uint8_t byte = reader->data[reader->offset++];
        if (count == 9u && byte > 1u) {
            return UB_PB_ERR_MALFORMED;
        }
        result |= ((uint64_t)(byte & 0x7fu)) << (count * 7u);
        if ((byte & 0x80u) == 0u) {
            if (count > 0u && result < (UINT64_C(1) << (count * 7u))) {
                return UB_PB_ERR_MALFORMED;
            }
            *value = result;
            return UB_PB_OK;
        }
    }
    return UB_PB_ERR_MALFORMED;
}

static ub_pb_result_t pb_read_key(ub_pb_reader_t *reader, uint32_t *field_number,
                                  uint8_t *wire_type) {
    /* 读取 key 并校验字段号和受支持的 wire type。 */
    uint64_t key = 0u;
    ub_pb_result_t result = pb_read_varint(reader, &key);
    if (result != UB_PB_OK || key == 0u || (key >> 3u) > 0x1fffffffu) {
        return UB_PB_ERR_MALFORMED;
    }
    *field_number = (uint32_t)(key >> 3u);
    *wire_type = (uint8_t)(key & 0x07u);
    if (*wire_type != 0u && *wire_type != 1u && *wire_type != 2u &&
        *wire_type != 5u) {
        return UB_PB_ERR_MALFORMED;
    }
    return UB_PB_OK;
}

static ub_pb_result_t pb_read_bytes(ub_pb_reader_t *reader, const uint8_t **data,
                                    size_t *length) {
    /* 读取 length-delimited 字段，返回指向输入 buffer 的只读视图。 */
    uint64_t length64 = 0u;
    ub_pb_result_t result = pb_read_varint(reader, &length64);
    if (result != UB_PB_OK || length64 > UB_PB_MAX_MESSAGE_BYTES ||
        length64 > (uint64_t)(reader->length - reader->offset)) {
        return UB_PB_ERR_MALFORMED;
    }
    *length = (size_t)length64;
    *data = reader->data + reader->offset;
    reader->offset += *length;
    return UB_PB_OK;
}

static ub_pb_result_t pb_skip_field(ub_pb_reader_t *reader, uint8_t wire_type) {
    /* 跳过未知字段，保证新字段不会破坏旧 decoder 的 framing。 */
    if (wire_type == 0u) {
        uint64_t ignored = 0u;
        return pb_read_varint(reader, &ignored);
    }
    if (wire_type == 1u) {
        if (reader->length - reader->offset < 8u) {
            return UB_PB_ERR_MALFORMED;
        }
        reader->offset += 8u;
        return UB_PB_OK;
    }
    if (wire_type == 2u) {
        const uint8_t *ignored_data = NULL;
        size_t ignored_length = 0u;
        return pb_read_bytes(reader, &ignored_data, &ignored_length);
    }
    if (wire_type == 5u) {
        if (reader->length - reader->offset < 4u) {
            return UB_PB_ERR_MALFORMED;
        }
        reader->offset += 4u;
        return UB_PB_OK;
    }
    return UB_PB_ERR_MALFORMED;
}

static ub_pb_result_t pb_copy_bytes(uint8_t *destination, size_t capacity,
                                    const uint8_t *source, size_t length,
                                    size_t *written, size_t minimum,
                                    size_t maximum) {
    /* 复制 bytes 字段并执行固定范围检查。 */
    if (length < minimum || length > maximum || length > capacity) {
        return UB_PB_ERR_CONSTRAINT;
    }
    if (length > 0u) {
        memcpy(destination, source, length);
    }
    *written = length;
    return UB_PB_OK;
}

static int pb_valid_utf8(const uint8_t *data, size_t length) {
    /* 检查 Protobuf string 的 UTF-8 合法性，拒绝 overlong 和 surrogate。 */
    size_t index = 0u;
    while (index < length) {
        const uint8_t first = data[index];
        if (first <= 0x7fu) {
            index += 1u;
        } else if (first >= 0xc2u && first <= 0xdfu) {
            if (index + 1u >= length || (data[index + 1u] & 0xc0u) != 0x80u) {
                return 0;
            }
            index += 2u;
        } else if (first >= 0xe0u && first <= 0xefu) {
            if (index + 2u >= length || (data[index + 1u] & 0xc0u) != 0x80u ||
                (data[index + 2u] & 0xc0u) != 0x80u ||
                (first == 0xe0u && data[index + 1u] < 0xa0u) ||
                (first == 0xedu && data[index + 1u] >= 0xa0u)) {
                return 0;
            }
            index += 3u;
        } else if (first >= 0xf0u && first <= 0xf4u) {
            if (index + 3u >= length || (data[index + 1u] & 0xc0u) != 0x80u ||
                (data[index + 2u] & 0xc0u) != 0x80u ||
                (data[index + 3u] & 0xc0u) != 0x80u ||
                (first == 0xf0u && data[index + 1u] < 0x90u) ||
                (first == 0xf4u && data[index + 1u] > 0x8fu)) {
                return 0;
            }
            index += 4u;
        } else {
            return 0;
        }
    }
    return 1;
}

static ub_pb_result_t pb_copy_string(char *destination, size_t capacity,
                                     const uint8_t *source, size_t length,
                                     size_t *written, size_t minimum,
                                     size_t maximum) {
    /* 复制 UTF-8 字符串并追加 C 终止符，拒绝缓冲区外写入。 */
    if (length < minimum || length > maximum || length + 1u > capacity ||
        !pb_valid_utf8(source, length)) {
        return UB_PB_ERR_CONSTRAINT;
    }
    if (length > 0u) {
        memcpy(destination, source, length);
    }
    destination[length] = '\0';
    *written = length;
    return UB_PB_OK;
}

static int pb_valid_platform(uint32_t value) {
    /* 检查 Platform enum 的冻结值。 */
    return value >= 1u && value <= 4u;
}

static int pb_valid_mode(uint32_t value) {
    /* 检查 Mode enum 的冻结值。 */
    return value == 1u || value == 2u;
}

static int pb_valid_state(uint32_t value) {
    /* 检查 DeviceState enum 的冻结值。 */
    return value >= 1u && value <= 5u;
}

static int pb_valid_capability(uint32_t value) {
    /* 检查 Capability enum 的冻结值。 */
    return value >= 1u && value <= 4u;
}

static int pb_valid_error_code(uint32_t value) {
    /* 检查 Error.Code enum 的冻结值。 */
    return value >= 1u && value <= 13u;
}

static ub_pb_result_t pb_encode_packed_u32(const uint32_t *values, size_t count,
                                           uint8_t *out, size_t capacity,
                                           size_t *written) {
    /* 先编码 packed payload，再由外层 writer 添加字段 key 和长度。 */
    ub_pb_writer_t writer;
    pb_writer_init(&writer, out, capacity);
    for (size_t index = 0u; index < count; ++index) {
        pb_write_varint(&writer, values[index]);
    }
    *written = writer.length;
    return writer.result;
}

static ub_pb_result_t pb_decode_packed_u32(const uint8_t *data, size_t length,
                                           uint32_t *values, size_t capacity,
                                           size_t *count) {
    /* 解析 packed uint32/enum，并拒绝超出调用方数组的重复字段。 */
    ub_pb_reader_t reader = {data, length, 0u};
    size_t used = 0u;
    while (reader.offset < reader.length) {
        uint64_t value = 0u;
        ub_pb_result_t result = pb_read_varint(&reader, &value);
        if (result != UB_PB_OK || value > UINT32_MAX || used >= capacity) {
            return result == UB_PB_OK ? UB_PB_ERR_CONSTRAINT : result;
        }
        values[used] = (uint32_t)value;
        used += 1u;
    }
    *count = used;
    return UB_PB_OK;
}

static ub_pb_result_t pb_finish_writer(const ub_pb_writer_t *writer,
                                       size_t *written) {
    /* 统一返回 writer 结果和已生成长度。 */
    *written = writer->length;
    return writer->result;
}

ub_pb_result_t ub_pb_encode_hello(const ub_pb_hello_t *message, uint8_t *out,
                                  size_t capacity, size_t *written) {
    /* 编码 HELLO 的所有必填字段，repeated 数字使用 packed 形式。 */
    if (message == NULL || out == NULL || written == NULL ||
        message->protocol_version_count == 0u ||
        message->protocol_version_count > UB_PB_MAX_REPEATED_VALUES ||
        message->agent_version_length == 0u || message->agent_version_length > 64u ||
        message->node_id_length < 16u || message->node_id_length > 32u ||
        !pb_valid_platform(message->platform) || message->architecture_length == 0u ||
        message->architecture_length > 32u || message->mode_count == 0u ||
        message->mode_count > UB_PB_MAX_REPEATED_VALUES || message->nonce_length != 32u) {
        return UB_PB_ERR_CONSTRAINT;
    }
    for (size_t index = 0u; index < message->protocol_version_count; ++index) {
        if (message->protocol_versions[index] == 0u ||
            (index > 0u && message->protocol_versions[index] >
                                message->protocol_versions[index - 1u])) {
            return UB_PB_ERR_CONSTRAINT;
        }
    }
    for (size_t index = 0u; index < message->mode_count; ++index) {
        if (!pb_valid_mode(message->modes[index])) {
            return UB_PB_ERR_CONSTRAINT;
        }
    }
    uint8_t packed_versions[80u];
    uint8_t packed_modes[80u];
    size_t packed_versions_length = 0u;
    size_t packed_modes_length = 0u;
    ub_pb_result_t result = pb_encode_packed_u32(
        message->protocol_versions, message->protocol_version_count,
        packed_versions, sizeof(packed_versions), &packed_versions_length);
    if (result != UB_PB_OK) {
        return result;
    }
    result = pb_encode_packed_u32(message->modes, message->mode_count, packed_modes,
                                  sizeof(packed_modes), &packed_modes_length);
    if (result != UB_PB_OK) {
        return result;
    }
    ub_pb_writer_t writer;
    pb_writer_init(&writer, out, capacity);
    pb_write_bytes(&writer, 1u, packed_versions, packed_versions_length);
    pb_write_string(&writer, 2u, message->agent_version, message->agent_version_length);
    pb_write_bytes(&writer, 3u, message->node_id, message->node_id_length);
    pb_write_key(&writer, 4u, 0u);
    pb_write_varint(&writer, message->platform);
    pb_write_string(&writer, 5u, message->architecture, message->architecture_length);
    pb_write_bytes(&writer, 6u, packed_modes, packed_modes_length);
    pb_write_bytes(&writer, 7u, message->nonce, message->nonce_length);
    return pb_finish_writer(&writer, written);
}

ub_pb_result_t ub_pb_decode_hello(const uint8_t *data, size_t length,
                                  ub_pb_hello_t *message) {
    /* 解码 HELLO，unknown field 按 wire type 跳过。 */
    if (data == NULL || message == NULL || length > UB_PB_MAX_MESSAGE_BYTES) {
        return UB_PB_ERR_INVALID_ARGUMENT;
    }
    memset(message, 0, sizeof(*message));
    ub_pb_reader_t reader = {data, length, 0u};
    while (reader.offset < reader.length) {
        uint32_t field = 0u;
        uint8_t wire = 0u;
        ub_pb_result_t result = pb_read_key(&reader, &field, &wire);
        if (result != UB_PB_OK) {
            return result;
        }
        if (field == 1u) {
            if (wire == 2u) {
                const uint8_t *payload = NULL;
                size_t payload_length = 0u;
                result = pb_read_bytes(&reader, &payload, &payload_length);
                if (result != UB_PB_OK) {
                    return result;
                }
                size_t added = 0u;
                result = pb_decode_packed_u32(
                    payload, payload_length,
                    message->protocol_versions + message->protocol_version_count,
                    UB_PB_MAX_REPEATED_VALUES - message->protocol_version_count, &added);
                if (result != UB_PB_OK) {
                    return result;
                }
                message->protocol_version_count += added;
            } else if (wire == 0u) {
                uint64_t value = 0u;
                result = pb_read_varint(&reader, &value);
                if (result != UB_PB_OK || value > UINT32_MAX ||
                    message->protocol_version_count >= UB_PB_MAX_REPEATED_VALUES) {
                    return result == UB_PB_OK ? UB_PB_ERR_CONSTRAINT : result;
                }
                message->protocol_versions[message->protocol_version_count++] = (uint32_t)value;
            } else {
                return UB_PB_ERR_MALFORMED;
            }
        } else if (field == 2u || field == 5u) {
            if (wire != 2u) {
                return UB_PB_ERR_MALFORMED;
            }
            const uint8_t *payload = NULL;
            size_t payload_length = 0u;
            result = pb_read_bytes(&reader, &payload, &payload_length);
            if (result != UB_PB_OK) {
                return result;
            }
            if (field == 2u) {
                result = pb_copy_string(message->agent_version,
                                        sizeof(message->agent_version), payload,
                                        payload_length, &message->agent_version_length,
                                        1u, 64u);
            } else {
                result = pb_copy_string(message->architecture,
                                        sizeof(message->architecture), payload,
                                        payload_length, &message->architecture_length,
                                        1u, 32u);
            }
            if (result != UB_PB_OK) {
                return result;
            }
        } else if (field == 3u || field == 7u) {
            if (wire != 2u) {
                return UB_PB_ERR_MALFORMED;
            }
            const uint8_t *payload = NULL;
            size_t payload_length = 0u;
            result = pb_read_bytes(&reader, &payload, &payload_length);
            if (result != UB_PB_OK) {
                return result;
            }
            if (field == 3u) {
                result = pb_copy_bytes(message->node_id, sizeof(message->node_id), payload,
                                       payload_length, &message->node_id_length, 16u, 32u);
            } else {
                result = pb_copy_bytes(message->nonce, sizeof(message->nonce), payload,
                                       payload_length, &message->nonce_length, 32u, 32u);
            }
            if (result != UB_PB_OK) {
                return result;
            }
        } else if (field == 4u) {
            if (wire != 0u) {
                return UB_PB_ERR_MALFORMED;
            }
            uint64_t value = 0u;
            result = pb_read_varint(&reader, &value);
            if (result != UB_PB_OK || value > UINT32_MAX || !pb_valid_platform((uint32_t)value)) {
                return result == UB_PB_OK ? UB_PB_ERR_CONSTRAINT : result;
            }
            message->platform = (uint32_t)value;
        } else if (field == 6u) {
            if (wire == 2u) {
                const uint8_t *payload = NULL;
                size_t payload_length = 0u;
                result = pb_read_bytes(&reader, &payload, &payload_length);
                if (result != UB_PB_OK) {
                    return result;
                }
                size_t added = 0u;
                result = pb_decode_packed_u32(
                    payload, payload_length, message->modes + message->mode_count,
                    UB_PB_MAX_REPEATED_VALUES - message->mode_count, &added);
                if (result != UB_PB_OK) {
                    return result;
                }
                message->mode_count += added;
            } else if (wire == 0u) {
                uint64_t value = 0u;
                result = pb_read_varint(&reader, &value);
                if (result != UB_PB_OK || value > UINT32_MAX ||
                    message->mode_count >= UB_PB_MAX_REPEATED_VALUES) {
                    return result == UB_PB_OK ? UB_PB_ERR_CONSTRAINT : result;
                }
                message->modes[message->mode_count++] = (uint32_t)value;
            } else {
                return UB_PB_ERR_MALFORMED;
            }
        } else {
            result = pb_skip_field(&reader, wire);
            if (result != UB_PB_OK) {
                return result;
            }
        }
    }
    if (message->protocol_version_count == 0u || message->agent_version_length == 0u ||
        message->node_id_length < 16u || !pb_valid_platform(message->platform) ||
        message->architecture_length == 0u || message->mode_count == 0u ||
        message->nonce_length != 32u) {
        return UB_PB_ERR_CONSTRAINT;
    }
    for (size_t index = 0u; index < message->protocol_version_count; ++index) {
        if (message->protocol_versions[index] == 0u ||
            (index > 0u && message->protocol_versions[index] >
                                message->protocol_versions[index - 1u])) {
            return UB_PB_ERR_CONSTRAINT;
        }
    }
    for (size_t index = 0u; index < message->mode_count; ++index) {
        if (!pb_valid_mode(message->modes[index])) {
            return UB_PB_ERR_CONSTRAINT;
        }
    }
    return UB_PB_OK;
}

ub_pb_result_t ub_pb_encode_claim_grant(const ub_pb_claim_grant_t *message,
                                        uint8_t *out, size_t capacity,
                                        size_t *written) {
    /* 编码 CLAIM_GRANT，fencing token 作为 8 字节 opaque bytes 保持端序稳定。 */
    if (message == NULL || out == NULL || written == NULL ||
        message->data_endpoint_length == 0u || message->data_endpoint_length > 256u ||
        message->data_token_length == 0u || message->data_token_length > 64u ||
        !pb_valid_state(message->state)) {
        return UB_PB_ERR_CONSTRAINT;
    }
    ub_pb_writer_t writer;
    pb_writer_init(&writer, out, capacity);
    pb_write_bytes(&writer, 1u, message->device_id, 16u);
    pb_write_bytes(&writer, 2u, message->lease_id, 16u);
    pb_write_bytes(&writer, 3u, message->fencing_token, 8u);
    pb_write_key(&writer, 4u, 0u);
    pb_write_varint(&writer, message->expires_at_unix_ms);
    pb_write_string(&writer, 5u, message->data_endpoint, message->data_endpoint_length);
    pb_write_bytes(&writer, 6u, message->data_token, message->data_token_length);
    pb_write_key(&writer, 7u, 0u);
    pb_write_varint(&writer, message->state);
    return pb_finish_writer(&writer, written);
}

ub_pb_result_t ub_pb_decode_claim_grant(const uint8_t *data, size_t length,
                                        ub_pb_claim_grant_t *message) {
    /* 解码 CLAIM_GRANT 并校验所有身份字段的固定长度。 */
    if (data == NULL || message == NULL || length > UB_PB_MAX_MESSAGE_BYTES) {
        return UB_PB_ERR_INVALID_ARGUMENT;
    }
    memset(message, 0, sizeof(*message));
    ub_pb_reader_t reader = {data, length, 0u};
    size_t copied_length = 0u;
    uint8_t seen_device_id = 0u;
    uint8_t seen_lease_id = 0u;
    uint8_t seen_fencing_token = 0u;
    uint8_t seen_expiry = 0u;
    uint8_t seen_endpoint = 0u;
    uint8_t seen_data_token = 0u;
    uint8_t seen_state = 0u;
    while (reader.offset < reader.length) {
        uint32_t field = 0u;
        uint8_t wire = 0u;
        ub_pb_result_t result = pb_read_key(&reader, &field, &wire);
        if (result != UB_PB_OK) {
            return result;
        }
        if (field == 1u || field == 2u || field == 3u || field == 6u || field == 5u) {
            if (wire != 2u) {
                return UB_PB_ERR_MALFORMED;
            }
            const uint8_t *payload = NULL;
            size_t payload_length = 0u;
            result = pb_read_bytes(&reader, &payload, &payload_length);
            if (result != UB_PB_OK) {
                return result;
            }
            if (field == 1u) {
                result = pb_copy_bytes(message->device_id, sizeof(message->device_id), payload,
                                       payload_length, &copied_length, 16u, 16u);
                seen_device_id = 1u;
            } else if (field == 2u) {
                result = pb_copy_bytes(message->lease_id, sizeof(message->lease_id), payload,
                                       payload_length, &copied_length, 16u, 16u);
                seen_lease_id = 1u;
            } else if (field == 3u) {
                result = pb_copy_bytes(message->fencing_token, sizeof(message->fencing_token),
                                       payload, payload_length, &copied_length, 8u, 8u);
                seen_fencing_token = 1u;
            } else if (field == 6u) {
                result = pb_copy_bytes(message->data_token, sizeof(message->data_token), payload,
                                       payload_length, &message->data_token_length, 1u, 64u);
                seen_data_token = 1u;
            } else {
                result = pb_copy_string(message->data_endpoint,
                                        sizeof(message->data_endpoint), payload,
                                        payload_length, &message->data_endpoint_length, 1u, 256u);
                seen_endpoint = 1u;
            }
            if (result != UB_PB_OK) {
                return result;
            }
        } else if (field == 4u || field == 7u) {
            if (wire != 0u) {
                return UB_PB_ERR_MALFORMED;
            }
            uint64_t value = 0u;
            result = pb_read_varint(&reader, &value);
            if (result != UB_PB_OK) {
                return result == UB_PB_OK ? UB_PB_ERR_CONSTRAINT : result;
            }
            if (field == 4u) {
                message->expires_at_unix_ms = value;
                seen_expiry = 1u;
            } else {
                if (value > UINT32_MAX || !pb_valid_state((uint32_t)value)) {
                    return UB_PB_ERR_CONSTRAINT;
                }
                message->state = (uint32_t)value;
                seen_state = 1u;
            }
        } else {
            result = pb_skip_field(&reader, wire);
            if (result != UB_PB_OK) {
                return result;
            }
        }
    }
    if (seen_device_id == 0u || seen_lease_id == 0u || seen_fencing_token == 0u ||
        seen_expiry == 0u || seen_endpoint == 0u || seen_data_token == 0u ||
        seen_state == 0u || message->data_endpoint_length == 0u ||
        message->data_token_length == 0u || !pb_valid_state(message->state)) {
        return UB_PB_ERR_CONSTRAINT;
    }
    return UB_PB_OK;
}

ub_pb_result_t ub_pb_encode_error(const ub_pb_error_t *message, uint8_t *out,
                                  size_t capacity, size_t *written) {
    /* 编码 ERROR，并省略 proto3 默认值。 */
    if (message == NULL || out == NULL || written == NULL ||
        !pb_valid_error_code(message->code) || message->retryable > 1u ||
        (message->retry_after_ms != 0u && message->retryable == 0u) ||
        message->detail_id_length > 128u) {
        return UB_PB_ERR_CONSTRAINT;
    }
    ub_pb_writer_t writer;
    pb_writer_init(&writer, out, capacity);
    pb_write_key(&writer, 1u, 0u);
    pb_write_varint(&writer, message->code);
    if (message->retryable != 0u) {
        pb_write_key(&writer, 2u, 0u);
        pb_write_varint(&writer, 1u);
    }
    if (message->retry_after_ms != 0u) {
        pb_write_key(&writer, 3u, 0u);
        pb_write_varint(&writer, message->retry_after_ms);
    }
    if (message->detail_id_length > 0u) {
        pb_write_string(&writer, 4u, message->detail_id, message->detail_id_length);
    }
    return pb_finish_writer(&writer, written);
}

ub_pb_result_t ub_pb_decode_error(const uint8_t *data, size_t length,
                                  ub_pb_error_t *message) {
    /* 解码 ERROR，并对 retry_after_ms 与 retryable 的组合做约束检查。 */
    if (data == NULL || message == NULL || length > UB_PB_MAX_MESSAGE_BYTES) {
        return UB_PB_ERR_INVALID_ARGUMENT;
    }
    memset(message, 0, sizeof(*message));
    ub_pb_reader_t reader = {data, length, 0u};
    while (reader.offset < reader.length) {
        uint32_t field = 0u;
        uint8_t wire = 0u;
        ub_pb_result_t result = pb_read_key(&reader, &field, &wire);
        if (result != UB_PB_OK) {
            return result;
        }
        if (field == 1u || field == 2u || field == 3u) {
            if (wire != 0u) {
                return UB_PB_ERR_MALFORMED;
            }
            uint64_t value = 0u;
            result = pb_read_varint(&reader, &value);
            if (result != UB_PB_OK || value > UINT32_MAX) {
                return result == UB_PB_OK ? UB_PB_ERR_CONSTRAINT : result;
            }
            if (field == 1u) {
                if (!pb_valid_error_code((uint32_t)value)) {
                    return UB_PB_ERR_CONSTRAINT;
                }
                message->code = (uint32_t)value;
            } else if (field == 2u) {
                if (value > 1u) {
                    return UB_PB_ERR_CONSTRAINT;
                }
                message->retryable = (uint8_t)value;
            } else {
                message->retry_after_ms = (uint32_t)value;
            }
        } else if (field == 4u) {
            if (wire != 2u) {
                return UB_PB_ERR_MALFORMED;
            }
            const uint8_t *payload = NULL;
            size_t payload_length = 0u;
            result = pb_read_bytes(&reader, &payload, &payload_length);
            if (result != UB_PB_OK) {
                return result;
            }
            result = pb_copy_string(message->detail_id, sizeof(message->detail_id), payload,
                                    payload_length, &message->detail_id_length, 0u, 128u);
            if (result != UB_PB_OK) {
                return result;
            }
        } else {
            result = pb_skip_field(&reader, wire);
            if (result != UB_PB_OK) {
                return result;
            }
        }
    }
    if (!pb_valid_error_code(message->code) ||
        (message->retry_after_ms != 0u && message->retryable == 0u)) {
        return UB_PB_ERR_CONSTRAINT;
    }
    return UB_PB_OK;
}

ub_pb_result_t ub_pb_encode_auth(const ub_pb_auth_t *message, uint8_t *out,
                                 size_t capacity, size_t *written) {
    /* 编码 AUTH，certificate fingerprint 允许在 pairing bootstrap 阶段省略。 */
    if (message == NULL || out == NULL || written == NULL ||
        message->principal_id_length == 0u || message->principal_id_length > 128u ||
        message->pairing_token_length > 64u ||
        (message->certificate_fingerprint_length != 0u &&
         message->certificate_fingerprint_length != 32u)) {
        return UB_PB_ERR_CONSTRAINT;
    }
    ub_pb_writer_t writer;
    pb_writer_init(&writer, out, capacity);
    pb_write_string(&writer, 1u, message->principal_id, message->principal_id_length);
    if (message->pairing_token_length > 0u) {
        pb_write_bytes(&writer, 2u, message->pairing_token, message->pairing_token_length);
    }
    if (message->certificate_fingerprint_length > 0u) {
        pb_write_bytes(&writer, 3u, message->certificate_fingerprint,
                       message->certificate_fingerprint_length);
    }
    return pb_finish_writer(&writer, written);
}

ub_pb_result_t ub_pb_encode_claim(const ub_pb_claim_t *message, uint8_t *out,
                                  size_t capacity, size_t *written) {
    /* 编码 CLAIM，client_nonce 由上层提供 32 字节相关性 nonce。 */
    if (message == NULL || out == NULL || written == NULL || message->mode == 0u ||
        !pb_valid_mode(message->mode) || message->requested_ttl_sec == 0u ||
        message->requested_ttl_sec > 3600u ||
        message->capability_count > UB_PB_MAX_REPEATED_VALUES ||
        message->client_nonce_length != 32u) {
        return UB_PB_ERR_CONSTRAINT;
    }
    for (size_t index = 0u; index < message->capability_count; ++index) {
        if (!pb_valid_capability(message->capabilities[index])) {
            return UB_PB_ERR_CONSTRAINT;
        }
    }
    ub_pb_writer_t writer;
    pb_writer_init(&writer, out, capacity);
    pb_write_bytes(&writer, 1u, message->device_id, 16u);
    pb_write_key(&writer, 2u, 0u);
    pb_write_varint(&writer, message->mode);
    pb_write_key(&writer, 3u, 0u);
    pb_write_varint(&writer, message->requested_ttl_sec);
    if (message->capability_count > 0u) {
        uint8_t packed[80u];
        size_t packed_length = 0u;
        ub_pb_result_t result = pb_encode_packed_u32(
            message->capabilities, message->capability_count, packed, sizeof(packed),
            &packed_length);
        if (result != UB_PB_OK) {
            return result;
        }
        pb_write_bytes(&writer, 4u, packed, packed_length);
    }
    pb_write_bytes(&writer, 5u, message->client_nonce, message->client_nonce_length);
    return pb_finish_writer(&writer, written);
}

ub_pb_result_t ub_pb_encode_heartbeat(const ub_pb_heartbeat_t *message,
                                      uint8_t *out, size_t capacity,
                                      size_t *written) {
    /* 编码 HEARTBEAT 的租约身份和观测计数器。 */
    if (message == NULL || out == NULL || written == NULL) {
        return UB_PB_ERR_INVALID_ARGUMENT;
    }
    ub_pb_writer_t writer;
    pb_writer_init(&writer, out, capacity);
    pb_write_bytes(&writer, 1u, message->lease_id, 16u);
    pb_write_bytes(&writer, 2u, message->fencing_token, 8u);
    pb_write_key(&writer, 3u, 0u);
    pb_write_varint(&writer, message->sent_at_unix_ms);
    if (message->inflight_urbs != 0u) {
        pb_write_key(&writer, 4u, 0u);
        pb_write_varint(&writer, message->inflight_urbs);
    }
    if (message->queue_depth != 0u) {
        pb_write_key(&writer, 5u, 0u);
        pb_write_varint(&writer, message->queue_depth);
    }
    if (message->rtt_ms != 0u) {
        pb_write_key(&writer, 6u, 0u);
        pb_write_varint(&writer, message->rtt_ms);
    }
    return pb_finish_writer(&writer, written);
}

ub_pb_result_t ub_pb_encode_release(const ub_pb_release_t *message, uint8_t *out,
                                    size_t capacity, size_t *written) {
    /* 编码 RELEASE 的 lease_id 和 fencing_token。 */
    if (message == NULL || out == NULL || written == NULL) {
        return UB_PB_ERR_INVALID_ARGUMENT;
    }
    ub_pb_writer_t writer;
    pb_writer_init(&writer, out, capacity);
    pb_write_bytes(&writer, 1u, message->lease_id, 16u);
    pb_write_bytes(&writer, 2u, message->fencing_token, 8u);
    return pb_finish_writer(&writer, written);
}

ub_pb_result_t ub_pb_decode_hello_ack(const uint8_t *data, size_t length,
                                      ub_pb_hello_ack_t *message) {
    /* 解码 HELLO_ACK，Limits 使用嵌套 message 的三个固定字段。 */
    if (data == NULL || message == NULL || length > UB_PB_MAX_MESSAGE_BYTES) {
        return UB_PB_ERR_INVALID_ARGUMENT;
    }
    memset(message, 0, sizeof(*message));
    ub_pb_reader_t reader = {data, length, 0u};
    while (reader.offset < reader.length) {
        uint32_t field = 0u;
        uint8_t wire = 0u;
        ub_pb_result_t result = pb_read_key(&reader, &field, &wire);
        if (result != UB_PB_OK) {
            return result;
        }
        if (field == 1u || field == 3u) {
            if (wire != 0u) {
                return UB_PB_ERR_MALFORMED;
            }
            uint64_t value = 0u;
            result = pb_read_varint(&reader, &value);
            if (result != UB_PB_OK || value > UINT32_MAX) {
                return result == UB_PB_OK ? UB_PB_ERR_CONSTRAINT : result;
            }
            if (field == 1u) {
                message->selected_version = (uint32_t)value;
            } else {
                if (value > 1u) {
                    return UB_PB_ERR_CONSTRAINT;
                }
                message->requires_auth = (uint8_t)value;
            }
        } else if (field == 2u) {
            if (wire != 2u) {
                return UB_PB_ERR_MALFORMED;
            }
            const uint8_t *payload = NULL;
            size_t payload_length = 0u;
            result = pb_read_bytes(&reader, &payload, &payload_length);
            if (result != UB_PB_OK) {
                return result;
            }
            result = pb_copy_bytes(message->server_node_id, sizeof(message->server_node_id),
                                   payload, payload_length, &message->server_node_id_length,
                                   1u, 32u);
            if (result != UB_PB_OK) {
                return result;
            }
        } else if (field == 4u) {
            if (wire != 2u) {
                return UB_PB_ERR_MALFORMED;
            }
            const uint8_t *payload = NULL;
            size_t payload_length = 0u;
            result = pb_read_bytes(&reader, &payload, &payload_length);
            if (result != UB_PB_OK) {
                return result;
            }
            ub_pb_reader_t limits = {payload, payload_length, 0u};
            while (limits.offset < limits.length) {
                uint32_t nested_field = 0u;
                uint8_t nested_wire = 0u;
                result = pb_read_key(&limits, &nested_field, &nested_wire);
                if (result != UB_PB_OK) {
                    return result;
                }
                if (nested_field >= 1u && nested_field <= 3u && nested_wire == 0u) {
                    uint64_t value = 0u;
                    result = pb_read_varint(&limits, &value);
                    if (result != UB_PB_OK || value > UINT32_MAX) {
                        return result == UB_PB_OK ? UB_PB_ERR_CONSTRAINT : result;
                    }
                    if (nested_field == 1u) {
                        message->max_payload_bytes = (uint32_t)value;
                    } else if (nested_field == 2u) {
                        message->max_inflight_urbs = (uint32_t)value;
                    } else {
                        message->max_transfer_bytes = (uint32_t)value;
                    }
                } else {
                    result = pb_skip_field(&limits, nested_wire);
                    if (result != UB_PB_OK) {
                        return result;
                    }
                }
            }
        } else {
            result = pb_skip_field(&reader, wire);
            if (result != UB_PB_OK) {
                return result;
            }
        }
    }
    if (message->selected_version == 0u || message->server_node_id_length == 0u) {
        return UB_PB_ERR_CONSTRAINT;
    }
    return UB_PB_OK;
}

ub_pb_result_t ub_pb_decode_auth_result(const uint8_t *data, size_t length,
                                        ub_pb_auth_result_t *message) {
    /* 解码 AUTH_RESULT，principal_id 作为 UTF-8 bytes 复制到固定数组。 */
    if (data == NULL || message == NULL || length > UB_PB_MAX_MESSAGE_BYTES) {
        return UB_PB_ERR_INVALID_ARGUMENT;
    }
    memset(message, 0, sizeof(*message));
    ub_pb_reader_t reader = {data, length, 0u};
    while (reader.offset < reader.length) {
        uint32_t field = 0u;
        uint8_t wire = 0u;
        ub_pb_result_t result = pb_read_key(&reader, &field, &wire);
        if (result != UB_PB_OK) {
            return result;
        }
        if (field == 1u || field == 3u) {
            if (wire != 0u) {
                return UB_PB_ERR_MALFORMED;
            }
            uint64_t value = 0u;
            result = pb_read_varint(&reader, &value);
            if (result != UB_PB_OK || value > UINT32_MAX) {
                return result == UB_PB_OK ? UB_PB_ERR_CONSTRAINT : result;
            }
            if (field == 1u) {
                if (value > 1u) {
                    return UB_PB_ERR_CONSTRAINT;
                }
                message->accepted = (uint8_t)value;
            } else {
                message->policy_version = (uint32_t)value;
            }
        } else if (field == 2u) {
            if (wire != 2u) {
                return UB_PB_ERR_MALFORMED;
            }
            const uint8_t *payload = NULL;
            size_t payload_length = 0u;
            result = pb_read_bytes(&reader, &payload, &payload_length);
            if (result != UB_PB_OK) {
                return result;
            }
            result = pb_copy_string(message->principal_id, sizeof(message->principal_id),
                                    payload, payload_length, &message->principal_id_length,
                                    0u, 128u);
            if (result != UB_PB_OK) {
                return result;
            }
        } else {
            result = pb_skip_field(&reader, wire);
            if (result != UB_PB_OK) {
                return result;
            }
        }
    }
    return UB_PB_OK;
}

ub_pb_result_t ub_pb_decode_heartbeat_ack(const uint8_t *data, size_t length,
                                          ub_pb_heartbeat_ack_t *message) {
    /* 解码 HEARTBEAT_ACK 的 accepted 和过期时间。 */
    if (data == NULL || message == NULL || length > UB_PB_MAX_MESSAGE_BYTES) {
        return UB_PB_ERR_INVALID_ARGUMENT;
    }
    memset(message, 0, sizeof(*message));
    ub_pb_reader_t reader = {data, length, 0u};
    while (reader.offset < reader.length) {
        uint32_t field = 0u;
        uint8_t wire = 0u;
        ub_pb_result_t result = pb_read_key(&reader, &field, &wire);
        if (result != UB_PB_OK) {
            return result;
        }
        if (field != 1u && field != 2u) {
            result = pb_skip_field(&reader, wire);
            if (result != UB_PB_OK) {
                return result;
            }
            continue;
        }
        if (wire != 0u) {
            return UB_PB_ERR_MALFORMED;
        }
        uint64_t value = 0u;
        result = pb_read_varint(&reader, &value);
        if (result != UB_PB_OK) {
            return result;
        }
        if (field == 1u) {
            if (value > 1u) {
                return UB_PB_ERR_CONSTRAINT;
            }
            message->accepted = (uint8_t)value;
        } else {
            message->expires_at_unix_ms = value;
        }
    }
    return UB_PB_OK;
}

ub_pb_result_t ub_pb_decode_released(const uint8_t *data, size_t length,
                                     ub_pb_released_t *message) {
    /* 解码 RELEASED，未知字段仍按公共 reader 规则跳过。 */
    if (data == NULL || message == NULL || length > UB_PB_MAX_MESSAGE_BYTES) {
        return UB_PB_ERR_INVALID_ARGUMENT;
    }
    memset(message, 0, sizeof(*message));
    ub_pb_reader_t reader = {data, length, 0u};
    while (reader.offset < reader.length) {
        uint32_t field = 0u;
        uint8_t wire = 0u;
        ub_pb_result_t result = pb_read_key(&reader, &field, &wire);
        if (result != UB_PB_OK) {
            return result;
        }
        if (field == 1u) {
            if (wire != 0u) {
                return UB_PB_ERR_MALFORMED;
            }
            uint64_t value = 0u;
            result = pb_read_varint(&reader, &value);
            if (result != UB_PB_OK || value > 1u) {
                return result == UB_PB_OK ? UB_PB_ERR_CONSTRAINT : result;
            }
            message->released = (uint8_t)value;
        } else {
            result = pb_skip_field(&reader, wire);
            if (result != UB_PB_OK) {
                return result;
            }
        }
    }
    return UB_PB_OK;
}
