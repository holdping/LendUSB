/**
 * Tauri v2 构建脚本
 * 负责生成窗口能力清单、应用图标资源与编译期上下文。
 */
/** 候选包允许缺少公钥。配置错误时停止构建，防止将错误标识打入程序。 */
fn main() {
    println!("cargo:rerun-if-env-changed=LENDUSB_UPDATE_PUBLIC_KEY");
    if let Some(key) = std::env::var_os("LENDUSB_UPDATE_PUBLIC_KEY") {
        let key = key.to_str().expect("更新公钥应为十六进制文本");
        assert!(
            key.len() == 64
                && key.bytes().all(|b| b.is_ascii_hexdigit())
                && key.bytes().any(|b| b != b'0'),
            "更新公钥应为 32 字节的非零十六进制值"
        );
    }
    /* 纯服务构建同样验证发布公钥，但不读取窗口清单或生成 WebView 资源。 */
    #[cfg(feature = "desktop")]
    tauri_build::build()
}
