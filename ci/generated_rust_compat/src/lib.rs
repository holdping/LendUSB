/*
 * CI 专用生成 Rust 模块。手写 codec 仍是嵌入式参考实现，
 * prost 输出用于校验相同的 schema bytes。
 */

#![forbid(unsafe_code)]

pub mod generated {
    include!(concat!(env!("OUT_DIR"), "/usbbridge.control.v1.rs"));
}
