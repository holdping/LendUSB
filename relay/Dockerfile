# 独立构建中继，仅复制锁定的 Rust 包和源码，不带入本机凭据。
# 运行时使用非特权用户，不需要桌面、驱动或宿主网络权限。
FROM rust:1-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src/ src/
RUN cargo build --locked --release
FROM debian:bookworm-slim
COPY --from=build /src/target/release/lendusb-relay /usr/local/bin/lendusb-relay
USER 65532:65532
EXPOSE 43242/tcp
ENTRYPOINT ["/usr/local/bin/lendusb-relay"]
