/*
 * CI 专用 prost-build 入口。生成的 Rust 源文件只写入 OUT_DIR，
 * 不作为生产 API 纳入仓库。
 */

use std::env;
use std::path::PathBuf;

fn main() {
    let manifest_dir = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let schema = manifest_dir.join("../../schemas/control-plane.proto");
    let include_dir = manifest_dir.join("../../schemas");
    println!("cargo:rerun-if-changed={}", schema.display());

    let mut config = prost_build::Config::new();
    config.out_dir(env::var_os("OUT_DIR").unwrap());
    config
        .compile_protos(&[schema], &[include_dir])
        .expect("protoc and prost-build must compile control-plane.proto");
}
