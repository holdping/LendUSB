cmake_minimum_required(VERSION 3.20)
project(usb_bridge_embedded C)

add_library(usb_bridge_embedded STATIC
    src/usb_bridge_control_codec.c
    src/usb_bridge_embedded.c
)

target_include_directories(usb_bridge_embedded PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/include
)

set_target_properties(usb_bridge_embedded PROPERTIES
    C_STANDARD 99
    C_STANDARD_REQUIRED YES
    C_EXTENSIONS NO
)

add_executable(usb_bridge_embedded_test
    tests/test_embedded_sdk.c
)

target_link_libraries(usb_bridge_embedded_test PRIVATE usb_bridge_embedded)

add_executable(usb_bridge_control_codec_test
    tests/test_control_plane_codec.c
)

target_link_libraries(usb_bridge_control_codec_test PRIVATE usb_bridge_embedded)

enable_testing()
add_test(NAME usb_bridge_embedded_test COMMAND usb_bridge_embedded_test)
add_test(NAME usb_bridge_control_codec_test COMMAND usb_bridge_control_codec_test)
