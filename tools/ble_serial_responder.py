#!/usr/bin/env python3
"""UART responder for testing the mini program through a transparent BLE module."""

from __future__ import annotations

import argparse
import glob
import json
import logging
import signal
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

import serial

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tools.ble_hardware_simulator import (
    FRAME_HEADER_SIZE,
    FRAME_OVERHEAD,
    MAX_FRAME_PAYLOAD_SIZE,
    REQUEST_SOF,
    RESPONSE_SOF,
    SOF,
    ProtocolSimulator,
    build_frame,
    decode_frame,
)


LOGGER = logging.getLogger("ble-serial-responder")


class FrameStream:
    """Reassemble protocol frames from arbitrary UART or BLE chunks."""

    def __init__(self, sof: bytes = b"") -> None:
        self.sofs = tuple(bytes(sof)) if sof else (REQUEST_SOF, RESPONSE_SOF)
        if not self.sofs or any(not 0 <= value <= 0xFF for value in self.sofs):
            raise ValueError("SOF must be exactly one byte")
        self.buffer = bytearray()

    def feed(self, chunk: bytes) -> list[bytes]:
        if chunk:
            self.buffer.extend(chunk)
        frames: list[bytes] = []
        while self.buffer:
            starts = [self.buffer.find(bytes([value])) for value in self.sofs]
            candidates = [value for value in starts if value >= 0]
            start = min(candidates) if candidates else -1
            if start < 0:
                self.buffer.clear()
                break
            if start:
                del self.buffer[:start]
            if len(self.buffer) < FRAME_HEADER_SIZE:
                break
            payload_length = int.from_bytes(self.buffer[9:11], "big")
            if payload_length > MAX_FRAME_PAYLOAD_SIZE:
                del self.buffer[0]
                continue
            total_length = FRAME_OVERHEAD + payload_length
            if len(self.buffer) < total_length:
                break
            frames.append(bytes(self.buffer[:total_length]))
            del self.buffer[:total_length]
        return frames


@dataclass
class JsonLineLog:
    path: Optional[Path]

    def write(self, event: str, **details: Any) -> None:
        record = {
            "time": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "event": event,
            **details,
        }
        line = json.dumps(record, ensure_ascii=False, separators=(",", ":"))
        print(line, flush=True)
        if self.path:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8") as stream:
                stream.write(line + "\n")


def discover_serial_port(explicit_port: str = "") -> str:
    if explicit_port:
        return explicit_port
    candidates: list[str] = []
    for pattern in (
        "/dev/cu.usbserial-*",
        "/dev/cu.wchusbserial*",
        "/dev/ttyUSB*",
        "/dev/ttyACM*",
    ):
        candidates.extend(glob.glob(pattern))
    candidates = sorted(set(candidates))
    if not candidates:
        raise RuntimeError("未发现USB串口，请通过 --port 指定设备")
    if len(candidates) > 1:
        LOGGER.warning("发现多个串口，默认选择 %s；全部候选：%s", candidates[0], ", ".join(candidates))
    return candidates[0]


def write_fragmented(port: serial.Serial, frame: bytes, chunk_size: int, gap_ms: int) -> None:
    size = max(1, int(chunk_size))
    for offset in range(0, len(frame), size):
        port.write(frame[offset:offset + size])
        port.flush()
        if gap_ms > 0 and offset + size < len(frame):
            time.sleep(gap_ms / 1000)


def disable_control_lines(port: serial.Serial) -> None:
    for name in ("dtr", "rts"):
        try:
            setattr(port, name, False)
        except (OSError, serial.SerialException):
            LOGGER.debug("串口不支持%s控制线，继续使用当前状态", name.upper())


def run_responder(args: argparse.Namespace) -> int:
    port_name = discover_serial_port(args.port)
    simulator = ProtocolSimulator()
    if args.preauthorized:
        simulator.bound = True
        simulator.authorized = True
        simulator.pairing_ready = False
        simulator.apply_vehicle_delta({"authorization": "已授权"})

    recorder = JsonLineLog(Path(args.log).expanduser().resolve() if args.log else None)
    parser = FrameStream()
    running = True

    def stop(_signum: int, _frame: Any) -> None:
        nonlocal running
        running = False

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)

    with serial.Serial(
        port=port_name,
        baudrate=args.baud,
        bytesize=serial.EIGHTBITS,
        parity=serial.PARITY_NONE,
        stopbits=serial.STOPBITS_ONE,
        timeout=0.1,
        write_timeout=3,
        xonxoff=False,
        rtscts=False,
        dsrdtr=False,
    ) as uart:
        disable_control_lines(uart)
        recorder.write(
            "serial.open",
            port=port_name,
            baud=args.baud,
            settings="8-N-1",
            preauthorized=bool(args.preauthorized),
        )
        handled = 0
        while running:
            chunk = uart.read(max(1, uart.in_waiting or 1))
            if not chunk:
                continue
            recorder.write("serial.rx.chunk", bytes=len(chunk), hex=chunk.hex().upper())
            for frame in parser.feed(chunk):
                frame_hex = frame.hex().upper()
                try:
                    request = decode_frame(frame)
                    recorder.write(
                        "protocol.request",
                        command=request.get("command"),
                        commandCode=request.get("commandCode"),
                        seq=request.get("seq"),
                        payload=request.get("payload"),
                        frameHex=frame_hex,
                    )
                    response = simulator.handle(request)
                    response_frame = build_frame(response)
                    write_fragmented(uart, response_frame, args.tx_chunk_size, args.tx_gap_ms)
                    recorder.write(
                        "protocol.response",
                        command=response.get("command"),
                        commandCode=response.get("commandCode"),
                        seq=response.get("seq"),
                        code=response.get("code"),
                        payload=response.get("payload"),
                        vehicleDelta=response.get("vehicleDelta"),
                        frameHex=response_frame.hex().upper(),
                    )
                    handled += 1
                    if args.once or (args.max_requests and handled >= args.max_requests):
                        running = False
                except Exception as exc:
                    recorder.write("protocol.invalid", error=str(exc), frameHex=frame_hex)

        recorder.write("serial.close", handledRequests=handled)
    return 0


def run_self_test() -> int:
    from tools.ble_hardware_simulator import COMMANDS

    request = build_frame({
        "type": "command",
        "command": "system.ping",
        "commandCode": COMMANDS["system.ping"]["messageType"],
        "subCommand": COMMANDS["system.ping"]["subCommand"],
        "deviceIdentifierHex": "A1B2C3",
        "payload": {},
    })
    parser = FrameStream()
    fragments = [b"noise", request[:3], request[3:6], request[6:]]
    frames: list[bytes] = []
    for fragment in fragments:
        frames.extend(parser.feed(fragment))
    if frames != [request]:
        raise AssertionError("分片重组失败")

    simulator = ProtocolSimulator()
    response = simulator.handle(decode_frame(frames[0]))
    response_frame = build_frame(response)
    response_parser = FrameStream()
    decoded_frames = response_parser.feed(response_frame[:5]) + response_parser.feed(response_frame[5:])
    decoded = decode_frame(response_frame)
    if decoded_frames != [response_frame] or decoded.get("code") != 0:
        raise AssertionError("回复编码或重组失败")
    print(json.dumps({"ok": True, "requestBytes": len(request), "responseBytes": len(response_frame)}))
    return 0


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="通过USB串口为透明BLE模块模拟车盒协议回复")
    parser.add_argument("--port", default="", help="串口设备，默认自动发现")
    parser.add_argument("--baud", type=int, default=9600, help="串口波特率，默认9600")
    parser.add_argument("--tx-chunk-size", type=int, default=20, help="串口回包分片大小")
    parser.add_argument("--tx-gap-ms", type=int, default=8, help="串口回包分片间隔")
    parser.add_argument("--log", default="logs/ble-serial-responder.jsonl", help="JSONL日志路径，空值表示不写文件")
    parser.add_argument("--preauthorized", action="store_true", help="跳过绑定登录，仅用于业务命令调试")
    parser.add_argument("--once", action="store_true", help="处理一条完整请求后退出")
    parser.add_argument("--max-requests", type=int, default=0, help="处理指定数量请求后退出，0表示持续运行")
    parser.add_argument("--self-test", action="store_true", help="运行分片与编解码自检")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    try:
        return run_self_test() if args.self_test else run_responder(args)
    except (RuntimeError, serial.SerialException) as exc:
        print(f"串口模拟器启动失败：{exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
