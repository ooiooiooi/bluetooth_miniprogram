#!/usr/bin/env python3
"""End-to-end test for the UART responder using a pseudo terminal."""

from __future__ import annotations

import argparse
import json
import os
import pty
import select
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tools.ble_hardware_simulator import COMMANDS, DEFAULT_ENCRYPTION_KEY_HEX, compute_auth_proof, decode_frame
from tools.ble_serial_responder import FrameStream
from tools.test_physical_ble_module import command_payloads, make_request


class SerialResponderIntegration:
    def __init__(self) -> None:
        self.master_fd, slave_fd = pty.openpty()
        self.slave_name = os.ttyname(slave_fd)
        self.parser = FrameStream()
        self.results: list[dict[str, Any]] = []
        self.process = subprocess.Popen(
            [
                sys.executable,
                str(REPO_ROOT / "tools/ble_serial_responder.py"),
                "--port", self.slave_name,
                "--max-requests", "28",
                "--log", "",
            ],
            cwd=REPO_ROOT,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )

    def close(self) -> None:
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.process.kill()
        os.close(self.master_fd)

    def send(self, frame: bytes, fragmented: bool = False, noise: bool = False) -> None:
        if noise:
            os.write(self.master_fd, b"\x00\x55noise")
        if not fragmented:
            os.write(self.master_fd, frame)
            return
        for chunk in (frame[:3], frame[3:6], frame[6:]):
            os.write(self.master_fd, chunk)
            time.sleep(0.015)

    def read_frame(self, timeout: float = 3.0) -> bytes:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            ready, _, _ = select.select([self.master_fd], [], [], 0.1)
            if not ready:
                continue
            for frame in self.parser.feed(os.read(self.master_fd, 4096)):
                return frame
        raise TimeoutError("等待串口模拟回复超时")

    def transact(
        self,
        command: str,
        payload: dict[str, Any],
        expected_code: int = 0,
        fragmented: bool = False,
        noise: bool = False,
        label: str = "",
    ) -> dict[str, Any]:
        request = make_request(command, payload)
        self.send(request, fragmented=fragmented, noise=noise)
        response_frame = self.read_frame()
        response = decode_frame(response_frame)
        request_decoded = decode_frame(request)
        passed = (
            response.get("command") == command
            and response.get("code") == expected_code
            and response.get("deviceIdentifierHex") == request_decoded.get("deviceIdentifierHex")
        )
        self.results.append({
            "label": label or command,
            "command": command,
            "expectedCode": expected_code,
            "actualCode": response.get("code"),
            "passed": passed,
            "requestHex": request.hex().upper(),
            "responseHex": response_frame.hex().upper(),
        })
        if not passed:
            raise AssertionError(f"{command} expected code {expected_code}, got {response.get('code')}")
        return response

    def run(self) -> dict[str, Any]:
        time.sleep(0.35)

        malformed = bytearray(make_request("system.ping", {}))
        malformed[-1] ^= 0xFF
        self.send(bytes(malformed), fragmented=True, noise=True)
        ready, _, _ = select.select([self.master_fd], [], [], 0.25)
        if ready:
            raise AssertionError("坏SUM16请求不应产生回复")

        self.transact("vehicle.unlock", {}, expected_code=4, fragmented=True, noise=True, label="未鉴权控车")

        bind_challenge = self.transact(
            "auth.challenge",
            {"purpose": "bind", "timestamp": int(time.time() * 1000)},
            label="auth.challenge(bind)",
        )
        bind_payload = {
            "deviceId": "serial-integration-box",
            "deviceName": "串口集成测试",
            "challengeId": bind_challenge["payload"]["challengeId"],
            "clientNonce": "serial-bind-client",
            "timestamp": int(time.time() * 1000),
        }
        bind_payload["proof"] = compute_auth_proof(DEFAULT_ENCRYPTION_KEY_HEX, {
            "purpose": "bind",
            "deviceId": bind_payload["deviceId"],
            "challengeId": bind_payload["challengeId"],
            "deviceNonce": bind_challenge["payload"]["deviceNonce"],
            "clientNonce": bind_payload["clientNonce"],
            "timestamp": bind_payload["timestamp"],
        })
        bind = self.transact("auth.bind", bind_payload)

        login_challenge = self.transact(
            "auth.challenge",
            {"purpose": "login", "timestamp": int(time.time() * 1000)},
            label="auth.challenge(login)",
        )
        login_payload = {
            "token": bind["vehicleDelta"]["masterToken"],
            "deviceId": "serial-integration-box",
            "challengeId": login_challenge["payload"]["challengeId"],
            "clientNonce": "serial-login-client",
            "timestamp": int(time.time() * 1000),
        }
        login_payload["proof"] = compute_auth_proof(DEFAULT_ENCRYPTION_KEY_HEX, {
            "purpose": "login",
            "deviceId": login_payload["deviceId"],
            "challengeId": login_payload["challengeId"],
            "deviceNonce": login_challenge["payload"]["deviceNonce"],
            "clientNonce": login_payload["clientNonce"],
            "timestamp": login_payload["timestamp"],
        })
        self.transact("auth.login", login_payload)

        for command, payload in command_payloads():
            self.transact(command, payload)

        self.transact("speaker.volume", {"volume": 9}, expected_code=3, label="音量下界失败")

        stdout, stderr = self.process.communicate(timeout=4)
        if self.process.returncode != 0:
            raise AssertionError(f"串口回复程序退出码{self.process.returncode}: {stderr}")
        logged_invalid = '"event":"protocol.invalid"' in stdout
        if not logged_invalid:
            raise AssertionError("坏SUM16请求未写入无效帧日志")

        unique_commands = sorted({item["command"] for item in self.results})
        expected_request_commands = sorted(set(COMMANDS) - {"device.status"})
        if unique_commands != expected_request_commands:
            raise AssertionError("串口请求命令覆盖不完整")

        return {
            "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "summary": {
                "transactions": len(self.results),
                "uniqueRequestCommands": len(unique_commands),
                "passed": sum(1 for item in self.results if item["passed"]),
                "failed": sum(1 for item in self.results if not item["passed"]),
                "malformedSumRejected": logged_invalid,
                "fragmentedRequestPassed": True,
            },
            "commands": unique_commands,
            "results": self.results,
        }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="串口协议自动回复进程集成测试")
    parser.add_argument("--report", default="logs/serial-responder-integration-report.json")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    test = SerialResponderIntegration()
    try:
        report = test.run()
        report_path = Path(args.report).expanduser().resolve()
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(report["summary"], ensure_ascii=False))
        print(f"report={report_path}")
        return 0
    except Exception as exc:
        print(f"串口回复集成测试失败：{exc}")
        return 1
    finally:
        test.close()


if __name__ == "__main__":
    raise SystemExit(main())
