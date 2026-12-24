"""比较 protoc 生成的 FileDescriptorSet 和仓库冻结的 descriptor 基线。

比较使用 deterministic protobuf bytes，保证字段编号、类型、枚举和消息集合
发生变化时 CI 失败。发生差异时同时输出 text-format diff，方便审阅 schema
变更的具体位置。
"""

from __future__ import annotations

import argparse
import difflib
from pathlib import Path
import sys

from google.protobuf import descriptor_pb2
from google.protobuf import text_format


def read_descriptor(path: Path) -> descriptor_pb2.FileDescriptorSet:
    """读取并解析一个完整的 FileDescriptorSet。"""
    descriptor = descriptor_pb2.FileDescriptorSet()
    descriptor.ParseFromString(path.read_bytes())
    return descriptor


def descriptor_bytes(descriptor: descriptor_pb2.FileDescriptorSet) -> bytes:
    """使用 deterministic protobuf serialization 生成比较 bytes。"""
    return descriptor.SerializeToString(deterministic=True)


def descriptor_text(descriptor: descriptor_pb2.FileDescriptorSet) -> str:
    """生成不包含 source location 的可审阅文本表示。"""
    return text_format.MessageToString(descriptor, as_utf8=True)


def verify_descriptor(expected_path: Path, actual_path: Path) -> None:
    """比较 descriptor 并在不一致时输出 unified diff。"""
    expected = read_descriptor(expected_path)
    actual = read_descriptor(actual_path)
    if descriptor_bytes(expected) == descriptor_bytes(actual):
        print(f"descriptor matches {expected_path}")
        return

    diff = difflib.unified_diff(
        descriptor_text(expected).splitlines(),
        descriptor_text(actual).splitlines(),
        fromfile=str(expected_path),
        tofile=str(actual_path),
        lineterm="",
    )
    sys.stderr.write("\n".join(diff) + "\n")
    raise AssertionError("generated descriptor differs from the frozen baseline")


def parse_arguments() -> argparse.Namespace:
    """解析 descriptor 基线和生成文件路径。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected", type=Path, required=True)
    parser.add_argument("--actual", type=Path, required=True)
    return parser.parse_args()


def main() -> int:
    """运行 descriptor diff 检查并返回 CI 退出码。"""
    arguments = parse_arguments()
    verify_descriptor(arguments.expected, arguments.actual)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
