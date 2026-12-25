# LendUSB embedded SDK（原 USB Bridge）

这是一个 C99、无堆内存、非阻塞的嵌入式客户端状态机参考实现。

## 文件

- `include/usb_bridge_embedded.h` 公共接口和状态码
- `include/usb_bridge_control_codec.h` 固定内存 Protobuf codec 接口
- `src/usb_bridge_control_codec.c` Protobuf wire codec 实现
- `src/usb_bridge_embedded.c` 固定内存实现
- `tests/test_embedded_sdk.c` GCC 端到端状态机测试
- `tests/test_control_plane_codec.c` 跨语言 fixture 兼容测试

## 编译和运行

```powershell
gcc -std=c99 -Wall -Wextra -Werror -Isdk/embedded/include `
  sdk/embedded/src/usb_bridge_control_codec.c `
  sdk/embedded/src/usb_bridge_embedded.c `
  sdk/embedded/tests/test_embedded_sdk.c `
  -o sdk/embedded/tests/test_embedded_sdk.exe
./sdk/embedded/tests/test_embedded_sdk.exe
```

SDK 要求调用方提供 TX/RX buffer。发送回调必须在返回前消费整帧，不能阻塞等待响应。网络接收可以按任意大小分片调用 `ub_client_feed`。

Protobuf codec 的共享 fixture 位于 [`tests/fixtures/control_plane`](../../tests/fixtures/control_plane)。CMake 构建会同时运行状态机测试和 `usb_bridge_control_codec_test`。

完整设计见 [`docs/sdk/embedded-sdk-design.md`](../../docs/sdk/embedded-sdk-design.md)。
