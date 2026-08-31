#!/usr/bin/env python3
"""Run every protocol command through a transparent BLE/UART module."""

from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import json
import sys
import time
from pathlib import Path
from typing import Any, Optional

import serial
from bleak import BleakClient, BleakScanner

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tools.ble_hardware_simulator import (
    COMMANDS,
    ProtocolSimulator,
    build_frame,
    compute_auth_proof,
    decode_frame,
)
from tools.ble_serial_responder import FrameStream, disable_control_lines, discover_serial_port, write_fragmented


SERVICE_UUID = "0000ffe0-0000-1000-8000-00805f9b34fb"
DEFAULT_DEVICE_NAME = "WHEELTEC-IOS"


def normalize_uuid(value: str) -> str:
    return str(value or "").lower()


def make_request(command: str, payload: dict[str, Any]) -> bytes:
    meta = COMMANDS[command]
    return build_frame({
        "type": "command",
        "command": command,
        "commandCode": meta["messageType"],
        "subCommand": meta["subCommand"],
        "deviceIdentifierHex": "A1B2C3",
        "payload": payload,
    })


def make_status_notify(simulator: ProtocolSimulator) -> bytes:
    meta = COMMANDS["device.status"]
    state = simulator.state
    return build_frame({
        "type": "notify",
        "command": "device.status",
        "commandCode": meta["messageType"],
        "subCommand": meta["subCommand"],
        "deviceIdentifierHex": "A1B2C3",
        "code": 0,
        "payload": {"battery": 87, "rssi": -52, "lockState": state["lockState"]},
        "vehicleDelta": {
            key: state[key]
            for key in (
                "ambientOn", "ambientBrightness", "ambientMode", "ambientColor",
                "speakerStatus", "speakerVolume", "authorization",
            )
        },
    })


def command_payloads() -> list[tuple[str, dict[str, Any]]]:
    sound_bytes = bytes([0, 1, 2, 3, 4])
    checksum = hashlib.md5(sound_bytes).hexdigest()
    return [
        ("system.ping", {}),
        ("vehicle.unlock", {}),
        ("vehicle.lock", {}),
        ("vehicle.find", {}),
        ("proximity.config", {
            "proximityUnlockEnabled": True,
            "unlockPulseMs": 350,
            "unlockRepeatIntervalMs": 0,
            "unlockRepeatCount": 0,
            "lockPulseMs": 350,
            "lockRepeatIntervalMs": 0,
            "lockRepeatCount": 0,
            "lockActionDelayMs": 2000,
            "connectionDistance": 6,
            "unlockDistance": 80,
            "lockDistance": 90,
        }),
        ("ambient.switch", {"enabled": True}),
        ("ambient.mode", {"mode": "音乐律动", "hex": "#74B8FF", "value": 80}),
        ("ambient.color", {"hex": "#FF3366"}),
        ("ambient.brightness", {"value": 65}),
        ("ambient.zone", {"zone": "全车同步"}),
        ("ambient.linkage", {"ambientLinkage": {"rule": "welcome", "enabled": True, "color": "#74B8FF"}}),
        ("speaker.stop", {}),
        ("speaker.volume", {"volume": 70}),
        ("speaker.template", {"templateId": "voice-welcome", "templateName": "上车欢迎", "enabled": True}),
        ("voice.module", {"enabled": True}),
        ("voice.rule", {"templateId": "voice-welcome", "rule": "doorOpen", "state": True}),
        ("voice.content", {"templateId": "voice-welcome", "content": "欢迎上车", "templateName": "上车欢迎"}),
        ("data.start", {"fileName": "alert.mp3", "size": len(sound_bytes), "checksum": checksum, "chunkSize": 120}),
        ("data.chunk", {"sessionId": 1, "offset": 0, "data": base64.b64encode(sound_bytes).decode("ascii")}),
        ("data.finish", {"sessionId": 1, "size": len(sound_bytes), "checksum": checksum}),
        ("speaker.sound", {
            "source": "custom",
            "soundId": "custom-1",
            "soundName": "自定义音效1",
            "fileName": "alert.mp3",
            "templateId": "voice-welcome",
        }),
        ("speaker.play", {"preset": "自定义音效1", "source": "custom", "fileName": "alert.mp3"}),
    ]


class PhysicalProtocolTest:
    def __init__(self, args: argparse.Namespace) -> None:
        self.args = args
        self.simulator = ProtocolSimulator()
        self.results: list[dict[str, Any]] = []
        self.notification_parser = FrameStream()
        self.notification_queue: asyncio.Queue[bytes] = asyncio.Queue()
        self.uart_downlink_passes = 0
        self.uart_downlink_attempts = 0

    def on_notification(self, _characteristic: Any, data: bytearray) -> None:
        for frame in self.notification_parser.feed(bytes(data)):
            self.notification_queue.put_nowait(frame)

    async def wait_for_frame(self, timeout: float = 6.0) -> bytes:
        return await asyncio.wait_for(self.notification_queue.get(), timeout=timeout)

    async def write_ble_frame(self, client: BleakClient, characteristic: Any, frame: bytes) -> None:
        for offset in range(0, len(frame), self.args.ble_chunk_size):
            chunk = frame[offset:offset + self.args.ble_chunk_size]
            await client.write_gatt_char(characteristic, chunk, response=False)
            if offset + self.args.ble_chunk_size < len(frame):
                await asyncio.sleep(self.args.ble_gap_ms / 1000)

    async def capture_uart_request(self, uart: serial.Serial, expected: bytes) -> tuple[bool, bytes]:
        self.uart_downlink_attempts += 1
        transmission_seconds = len(expected) * 10 / max(1, self.args.baud)
        deadline = time.monotonic() + max(0.35, transmission_seconds + 0.25)
        captured = bytearray()
        while time.monotonic() < deadline:
            waiting = uart.in_waiting
            if waiting:
                captured.extend(uart.read(waiting))
                if expected in captured:
                    self.uart_downlink_passes += 1
                    return True, bytes(captured)
            await asyncio.sleep(0.02)
        return expected in captured, bytes(captured)

    async def transact(
        self,
        client: BleakClient,
        uart: serial.Serial,
        write_characteristic: Any,
        command: str,
        payload: dict[str, Any],
        label: str = "",
    ) -> dict[str, Any]:
        request_frame = make_request(command, payload)
        request = decode_frame(request_frame)
        response = self.simulator.handle(request)
        response_frame = build_frame(response)

        uart.reset_input_buffer()
        await self.write_ble_frame(client, write_characteristic, request_frame)
        uart_ok, uart_bytes = await self.capture_uart_request(uart, request_frame)

        write_fragmented(uart, response_frame, self.args.uart_chunk_size, self.args.uart_gap_ms)
        received_frame = await self.wait_for_frame()
        received = decode_frame(received_frame)
        response_ok = (
            received_frame == response_frame
            and received.get("command") == command
            and received.get("code") == response.get("code")
            and received.get("deviceIdentifierHex") == request.get("deviceIdentifierHex")
        )
        passed = uart_ok and response_ok
        result = {
            "step": len(self.results) + 1,
            "label": label or command,
            "command": command,
            "passed": passed,
            "requestBleWriteAccepted": True,
            "requestReachedUsbUartRx": uart_ok,
            "uartCapturedHex": uart_bytes.hex().upper(),
            "responseReachedBleNotify": response_ok,
            "code": received.get("code"),
            "requestHex": request_frame.hex().upper(),
            "responseHex": received_frame.hex().upper(),
            "payload": payload,
        }
        self.results.append(result)
        print(f"[{'PASS' if passed else 'FAIL'}] {result['step']:02d} {result['label']} code={result['code']} uart-rx={'yes' if uart_ok else 'no'}")
        return response

    async def notify_status(self, uart: serial.Serial) -> None:
        frame = make_status_notify(self.simulator)
        write_fragmented(uart, frame, self.args.uart_chunk_size, self.args.uart_gap_ms)
        received_frame = await self.wait_for_frame()
        received = decode_frame(received_frame)
        passed = received_frame == frame and received.get("command") == "device.status"
        self.results.append({
            "step": len(self.results) + 1,
            "label": "device.status主动上报",
            "command": "device.status",
            "passed": passed,
            "requestBleWriteAccepted": None,
            "requestReachedUsbUartRx": None,
            "responseReachedBleNotify": received_frame == frame,
            "code": received.get("code"),
            "requestHex": "",
            "responseHex": received_frame.hex().upper(),
            "payload": received.get("payload"),
        })
        print(f"[{'PASS' if passed else 'FAIL'}] {len(self.results):02d} device.status主动上报 code={received.get('code')}")

    async def run(self) -> dict[str, Any]:
        device = await BleakScanner.find_device_by_filter(
            lambda candidate, advertisement: (
                candidate.name == self.args.device_name
                or advertisement.local_name == self.args.device_name
                or (self.args.device_id and candidate.address == self.args.device_id)
            ),
            timeout=self.args.scan_timeout,
        )
        if device is None:
            raise RuntimeError(f"未发现蓝牙设备 {self.args.device_name}")

        serial_port = discover_serial_port(self.args.port)
        with serial.Serial(serial_port, self.args.baud, timeout=0.05, write_timeout=3) as uart:
            disable_control_lines(uart)
            async with BleakClient(device, timeout=15) as client:
                service = client.services.get_service(SERVICE_UUID)
                if service is None:
                    raise RuntimeError("设备未提供FFE0服务")
                writable = [item for item in service.characteristics if {"write", "write-without-response"} & set(item.properties)]
                notifiable = [item for item in service.characteristics if {"notify", "indicate"} & set(item.properties)]
                if not writable or not notifiable:
                    raise RuntimeError("FFE0服务缺少可写或可通知特征")
                combined = [item for item in writable if item in notifiable]
                write_characteristic = combined[0] if combined else writable[0]
                notify_characteristic = combined[0] if combined else notifiable[0]
                await client.start_notify(notify_characteristic, self.on_notification)
                await asyncio.sleep(0.2)

                bind_challenge = await self.transact(
                    client, uart, write_characteristic, "auth.challenge",
                    {"purpose": "bind", "timestamp": int(time.time() * 1000)},
                    "auth.challenge(bind)",
                )
                bind_payload = {
                    "deviceId": "physical-test-box",
                    "deviceName": "实体模块测试",
                    "challengeId": bind_challenge["payload"]["challengeId"],
                    "clientNonce": "physical-bind-client",
                    "timestamp": int(time.time() * 1000),
                }
                bind_payload["proof"] = compute_auth_proof(self.simulator.device_secret_hex, {
                    "purpose": "bind",
                    "deviceId": bind_payload["deviceId"],
                    "challengeId": bind_payload["challengeId"],
                    "deviceNonce": bind_challenge["payload"]["deviceNonce"],
                    "clientNonce": bind_payload["clientNonce"],
                    "timestamp": bind_payload["timestamp"],
                })
                await self.transact(client, uart, write_characteristic, "auth.bind", bind_payload)

                login_challenge = await self.transact(
                    client, uart, write_characteristic, "auth.challenge",
                    {"purpose": "login", "timestamp": int(time.time() * 1000)},
                    "auth.challenge(login)",
                )
                login_payload = {
                    "token": self.simulator.master_token,
                    "deviceId": "physical-test-box",
                    "challengeId": login_challenge["payload"]["challengeId"],
                    "clientNonce": "physical-login-client",
                    "timestamp": int(time.time() * 1000),
                }
                login_payload["proof"] = compute_auth_proof(self.simulator.device_secret_hex, {
                    "purpose": "login",
                    "deviceId": login_payload["deviceId"],
                    "challengeId": login_payload["challengeId"],
                    "deviceNonce": login_challenge["payload"]["deviceNonce"],
                    "clientNonce": login_payload["clientNonce"],
                    "timestamp": login_payload["timestamp"],
                })
                await self.transact(client, uart, write_characteristic, "auth.login", login_payload)
                await self.notify_status(uart)

                for command, payload in command_payloads():
                    await self.transact(client, uart, write_characteristic, command, payload)

                await client.stop_notify(notify_characteristic)
                characteristic_report = {
                    "service": str(service.uuid),
                    "write": str(write_characteristic.uuid),
                    "writeProperties": list(write_characteristic.properties),
                    "notify": str(notify_characteristic.uuid),
                    "notifyProperties": list(notify_characteristic.properties),
                    "combinedWriteNotify": write_characteristic == notify_characteristic,
                }

        unique_commands = sorted({item["command"] for item in self.results})
        return {
            "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "device": {"name": device.name, "identifier": device.address},
            "serial": {"port": serial_port, "baud": self.args.baud, "settings": "8-N-1"},
            "characteristics": characteristic_report,
            "summary": {
                "steps": len(self.results),
                "uniqueCommands": len(unique_commands),
                "passed": sum(1 for item in self.results if item["passed"]),
                "failed": sum(1 for item in self.results if not item["passed"]),
                "usbUartRxVerified": self.uart_downlink_passes,
                "usbUartRxAttempts": self.uart_downlink_attempts,
            },
            "commands": unique_commands,
            "results": self.results,
        }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="使用实体透明蓝牙模块逐条验证车盒协议")
    parser.add_argument("--device-name", default=DEFAULT_DEVICE_NAME)
    parser.add_argument("--device-id", default="")
    parser.add_argument("--scan-timeout", type=float, default=12)
    parser.add_argument("--port", default="")
    parser.add_argument("--baud", type=int, default=9600)
    parser.add_argument("--ble-chunk-size", type=int, default=20)
    parser.add_argument("--ble-gap-ms", type=int, default=30)
    parser.add_argument("--uart-chunk-size", type=int, default=20)
    parser.add_argument("--uart-gap-ms", type=int, default=12)
    parser.add_argument("--report", default="logs/physical-ble-protocol-report.json")
    return parser.parse_args()


async def async_main() -> int:
    args = parse_args()
    report = await PhysicalProtocolTest(args).run()
    report_path = Path(args.report).expanduser().resolve()
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report["summary"], ensure_ascii=False))
    print(f"report={report_path}")
    return 0 if report["summary"]["failed"] == 0 else 1


def main() -> int:
    try:
        return asyncio.run(async_main())
    except Exception as exc:
        print(f"实体蓝牙测试失败：{exc}")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
