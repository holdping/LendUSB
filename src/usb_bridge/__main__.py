"""USB Bridge P0 模拟器命令行入口。"""

from .lease import DeviceDescriptor
from .simulator import P0Client, P0Host


def main() -> int:
    """运行一个认证、枚举、claim、心跳和 release 的本地演示。"""
    host = P0Host(auth_tokens={"demo-client": "demo-token"})
    host.add_device(
        DeviceDescriptor(
            device_id="demo-uart",
            display_name="Demo UART",
            vid=0x1209,
            pid=0x0001,
            capabilities=("CONTROL", "BULK"),
        )
    )
    client = P0Client(host, client_id="demo-client", auth_token="demo-token")
    client.connect()
    print("devices:", client.list_devices())
    lease = client.claim("demo-uart", ttl_seconds=30, now=100)
    safe_lease = {key: value for key, value in lease.items() if key not in {"lease_id", "fencing_token", "data_token"}}
    print("lease:", safe_lease)
    print("data_ready:", client.open_data(now=102))
    print("heartbeat:", client.heartbeat(now=105))
    print("release:", client.release(now=106))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
