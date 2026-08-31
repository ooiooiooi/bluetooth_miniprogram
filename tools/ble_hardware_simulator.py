#!/usr/bin/env python3
import asyncio
import base64
import binascii
import hashlib
import hmac
import json
import logging
import os
import re
import signal
import subprocess
import sys
import threading
import time
from copy import deepcopy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

try:
    from bless import BlessGATTCharacteristic, BlessServer
    from bless import GATTAttributePermissions, GATTCharacteristicProperties
except ImportError:
    print("Missing dependency: bless")
    print("Install with: python3 -m pip install bless")
    sys.exit(1)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
LOG_DIR = PROJECT_ROOT / "logs"
LOG_FILE = LOG_DIR / "ble-sim.log"
LOG_FORMAT = "[%(asctime)s] %(message)s"
WEB_HOST = os.environ.get("BLE_SIM_WEB_HOST", "127.0.0.1")
WEB_PORT = int(os.environ.get("BLE_SIM_WEB_PORT", "8787"))
WEB_PORT_RANGE = int(os.environ.get("BLE_SIM_WEB_PORT_RANGE", "20"))
CONSOLE_DIR = PROJECT_ROOT / "tools" / "ble_sim_console"
CONSOLE_INDEX_FILE = CONSOLE_DIR / "index.html"
MAX_ACTIVITY_LOGS = 200
ACTIVE_WEB_PORT = WEB_PORT

LOG_DIR.mkdir(parents=True, exist_ok=True)

logging.basicConfig(
    level=logging.INFO,
    format=LOG_FORMAT,
    handlers=[
        logging.StreamHandler(sys.stdout),
        logging.FileHandler(LOG_FILE, encoding="utf-8"),
    ],
)
logger = logging.getLogger("ble-hardware-simulator")

DEVICE_NAME = "CBSim"
SERVICE_UUID = "0000FFE0-0000-1000-8000-00805F9B34FB"
WRITE_UUID = "0000FFE1-0000-1000-8000-00805F9B34FB"
NOTIFY_UUID = "0000FFE2-0000-1000-8000-00805F9B34FB"
MASTER_TOKEN = "sim-master-token"
REQUEST_SOF = 0xEF
RESPONSE_SOF = 0xFE
SOF = bytes([REQUEST_SOF])
DEVICE_TYPE = 0x01
VENDOR_CODE = 0x01
FRAME_HEADER_SIZE = 11
FRAME_OVERHEAD = 13
XTEA_DELTA = 0x9E3779B9
XTEA_BLOCK_BYTES = 8
DEFAULT_ENCRYPTION_KEY_HEX = os.environ.get("BLE_SIM_ENCRYPTION_KEY_HEX", "A1B2C3D4E5F60718293A4B5C6D7E8F90")
CHALLENGE_TTL_SECONDS = 60
PAIRING_WINDOW_SECONDS = 60
MAX_SOUND_FILE_SIZE = 512 * 1024
MAX_FRAME_PAYLOAD_SIZE = 4096
NOTIFY_CHUNK_SIZE = max(1, min(244, int(os.environ.get("BLE_SIM_NOTIFY_CHUNK_SIZE", "20"))))
NOTIFY_CHUNK_INTERVAL_SECONDS = max(0.0, float(os.environ.get("BLE_SIM_NOTIFY_CHUNK_INTERVAL_MS", "12")) / 1000)
NOTIFY_RETRY_INTERVAL_SECONDS = 0.02
NOTIFY_RETRY_LIMIT = 50
RX_FRAGMENT_TTL_SECONDS = 3.0
AMBIENT_MODES = {"固定颜色", "呼吸渐变", "流水跑马", "音乐律动", "迎宾模式"}
AMBIENT_ZONES = {"全车同步", "主驾", "副驾", "后排"}
VOICE_RULE_KEYS = {"doorOpen", "doorClose", "lock", "unlock", "welcome", "turnLeft", "turnRight", "reverse"}
SPEAKER_SOURCES = {"preset", "cabin-mic", "karaoke-no-mic", "custom", "music"}

COMMANDS: Dict[str, Dict[str, Any]] = {
    "auth.challenge": {"messageType": 0x01, "subCommand": 0x01},
    "auth.bind": {"messageType": 0x01, "subCommand": 0x03},
    "auth.login": {"messageType": 0x01, "subCommand": 0x02},
    "system.ping": {"messageType": 0x08, "subCommand": 0x01},
    "vehicle.unlock": {"messageType": 0x02, "subCommand": 0x01},
    "vehicle.lock": {"messageType": 0x02, "subCommand": 0x04},
    "vehicle.find": {"messageType": 0x02, "subCommand": 0x03},
    "proximity.config": {"messageType": 0x07, "subCommand": 0x20},
    "ambient.mode": {"messageType": 0x07, "subCommand": 0x30},
    "ambient.color": {"messageType": 0x07, "subCommand": 0x31},
    "ambient.brightness": {"messageType": 0x07, "subCommand": 0x32},
    "ambient.switch": {"messageType": 0x07, "subCommand": 0x33},
    "ambient.zone": {"messageType": 0x07, "subCommand": 0x34},
    "ambient.linkage": {"messageType": 0x07, "subCommand": 0x35},
    "speaker.play": {"messageType": 0x02, "subCommand": 0x40},
    "speaker.stop": {"messageType": 0x02, "subCommand": 0x41},
    "speaker.volume": {"messageType": 0x07, "subCommand": 0x42},
    "speaker.template": {"messageType": 0x07, "subCommand": 0x43},
    "voice.module": {"messageType": 0x07, "subCommand": 0x44},
    "voice.rule": {"messageType": 0x07, "subCommand": 0x45},
    "voice.content": {"messageType": 0x07, "subCommand": 0x46},
    "speaker.sound": {"messageType": 0x07, "subCommand": 0x47},
    "data.start": {"messageType": 0x0B, "subCommand": 0x01},
    "data.chunk": {"messageType": 0x0B, "subCommand": 0x02},
    "data.finish": {"messageType": 0x0B, "subCommand": 0x03},
    "device.status": {"messageType": 0x06, "subCommand": 0x80},
}

WIRE_COMMANDS: Dict[tuple[int, int], str] = {
    (int(meta["messageType"]), int(meta["subCommand"])): name
    for name, meta in COMMANDS.items()
}

FIELD_DEFS: Dict[str, Dict[str, Any]] = {
    "timestamp": {"tag": 0x01, "kind": "uint64"},
    "token": {"tag": 0x02, "kind": "string"},
    "key": {"tag": 0x03, "kind": "string"},
    "deviceId": {"tag": 0x04, "kind": "string"},
    "deviceName": {"tag": 0x05, "kind": "string"},
    "authorization": {"tag": 0x06, "kind": "string"},
    "masterToken": {"tag": 0x07, "kind": "string"},
    "battery": {"tag": 0x08, "kind": "uint8"},
    "rssi": {"tag": 0x09, "kind": "int16"},
    "lockState": {"tag": 0x0A, "kind": "string"},
    "mode": {"tag": 0x10, "kind": "string"},
    "hex": {"tag": 0x11, "kind": "string"},
    "value": {"tag": 0x12, "kind": "uint8"},
    "enabled": {"tag": 0x13, "kind": "bool"},
    "zone": {"tag": 0x14, "kind": "string"},
    "rule": {"tag": 0x15, "kind": "string"},
    "state": {"tag": 0x16, "kind": "bool"},
    "text": {"tag": 0x20, "kind": "string"},
    "preset": {"tag": 0x21, "kind": "string"},
    "volume": {"tag": 0x22, "kind": "uint8"},
    "templateId": {"tag": 0x23, "kind": "string"},
    "templateName": {"tag": 0x24, "kind": "string"},
    "content": {"tag": 0x25, "kind": "string"},
    "soundId": {"tag": 0x26, "kind": "string"},
    "soundName": {"tag": 0x27, "kind": "string"},
    "fileName": {"tag": 0x28, "kind": "string"},
    "source": {"tag": 0x29, "kind": "string"},
    "live": {"tag": 0x2A, "kind": "bool"},
    "playerName": {"tag": 0x2B, "kind": "string"},
    "speakerStatus": {"tag": 0x2D, "kind": "string"},
    "ambientOn": {"tag": 0x2E, "kind": "bool"},
    "ambientBrightness": {"tag": 0x2F, "kind": "uint8"},
    "ambientMode": {"tag": 0x30, "kind": "string"},
    "ambientColor": {"tag": 0x31, "kind": "string"},
    "ambientZone": {"tag": 0x32, "kind": "string"},
    "speakerVolume": {"tag": 0x33, "kind": "uint8"},
    "selectedVoiceTemplateId": {"tag": 0x34, "kind": "string"},
    "customVoiceContent": {"tag": 0x35, "kind": "string"},
    "recentSpeakerPreset": {"tag": 0x36, "kind": "string"},
    "voiceModuleEnabled": {"tag": 0x37, "kind": "bool"},
    "ambientLinkage": {"tag": 0x38, "kind": "json"},
    "voiceRules": {"tag": 0x39, "kind": "json"},
    "speakerSound": {"tag": 0x3A, "kind": "json"},
    "purpose": {"tag": 0x3B, "kind": "string"},
    "challengeId": {"tag": 0x3C, "kind": "string"},
    "deviceNonce": {"tag": 0x3D, "kind": "string"},
    "clientNonce": {"tag": 0x3E, "kind": "string"},
    "proof": {"tag": 0x3F, "kind": "string"},
    "authMode": {"tag": 0x40, "kind": "string"},
    "pairingReady": {"tag": 0x41, "kind": "bool"},
    "size": {"tag": 0x42, "kind": "uint32"},
    "checksum": {"tag": 0x43, "kind": "string"},
    "chunkSize": {"tag": 0x44, "kind": "uint16"},
    "sessionId": {"tag": 0x45, "kind": "uint16"},
    "offset": {"tag": 0x46, "kind": "uint32"},
    "data": {"tag": 0x47, "kind": "string"},
    "proximityUnlockEnabled": {"tag": 0x48, "kind": "bool"},
    "unlockPulseMs": {"tag": 0x49, "kind": "uint16"},
    "unlockRepeatIntervalMs": {"tag": 0x4A, "kind": "uint16"},
    "unlockRepeatCount": {"tag": 0x4B, "kind": "uint8"},
    "lockPulseMs": {"tag": 0x4C, "kind": "uint16"},
    "lockRepeatIntervalMs": {"tag": 0x4D, "kind": "uint16"},
    "lockRepeatCount": {"tag": 0x4E, "kind": "uint8"},
    "lockActionDelayMs": {"tag": 0x4F, "kind": "uint16"},
    "connectionDistance": {"tag": 0x50, "kind": "uint8"},
    "unlockDistance": {"tag": 0x51, "kind": "uint8"},
    "lockDistance": {"tag": 0x52, "kind": "uint8"},
}
TAG_TO_FIELD = {spec["tag"]: name for name, spec in FIELD_DEFS.items()}

REQUEST_FIELD_MAP: Dict[str, List[str]] = {
    "auth.challenge": ["purpose", "timestamp"],
    "auth.bind": ["deviceId", "deviceName", "challengeId", "clientNonce", "proof", "timestamp"],
    "auth.login": ["token", "deviceId", "challengeId", "clientNonce", "proof", "timestamp"],
    "system.ping": [],
    "device.status": [],
    "vehicle.unlock": [],
    "vehicle.lock": [],
    "vehicle.find": [],
    "proximity.config": [
        "proximityUnlockEnabled", "unlockPulseMs", "unlockRepeatIntervalMs", "unlockRepeatCount",
        "lockPulseMs", "lockRepeatIntervalMs", "lockRepeatCount", "lockActionDelayMs",
        "connectionDistance", "unlockDistance", "lockDistance",
    ],
    "ambient.mode": ["mode", "hex", "value"],
    "ambient.color": ["hex"],
    "ambient.brightness": ["value"],
    "ambient.switch": ["enabled"],
    "ambient.zone": ["zone"],
    "ambient.linkage": ["ambientLinkage"],
    "speaker.play": ["text", "preset", "source", "fileName", "playerName", "live"],
    "speaker.stop": [],
    "speaker.volume": ["volume"],
    "speaker.template": ["templateId", "templateName", "enabled"],
    "voice.module": ["enabled"],
    "voice.rule": ["templateId", "rule", "state"],
    "voice.content": ["templateId", "content", "templateName"],
    "speaker.sound": ["source", "soundId", "soundName", "fileName", "templateId"],
    "data.start": ["fileName", "size", "checksum", "chunkSize"],
    "data.chunk": ["sessionId", "offset", "data"],
    "data.finish": ["sessionId", "size", "checksum"],
}

RESPONSE_PAYLOAD_FIELD_MAP: Dict[str, List[str]] = {
    "auth.challenge": ["challengeId", "deviceNonce", "authMode", "pairingReady"],
    "system.ping": ["battery", "rssi", "lockState"],
    "device.status": ["battery", "rssi", "lockState"],
    "proximity.config": [
        "proximityUnlockEnabled", "unlockPulseMs", "unlockRepeatIntervalMs", "unlockRepeatCount",
        "lockPulseMs", "lockRepeatIntervalMs", "lockRepeatCount", "lockActionDelayMs",
        "connectionDistance", "unlockDistance", "lockDistance",
    ],
    "data.start": ["sessionId", "chunkSize"],
}

RESPONSE_DELTA_FIELD_MAP: Dict[str, List[str]] = {
    "auth.bind": ["authorization", "masterToken"],
    "auth.login": ["authorization"],
    "device.status": ["ambientOn", "ambientBrightness", "ambientMode", "ambientColor", "speakerStatus", "speakerVolume", "authorization"],
    "vehicle.unlock": ["lockState"],
    "vehicle.lock": ["lockState"],
    "vehicle.find": ["speakerStatus", "recentSpeakerPreset"],
    "ambient.mode": ["ambientOn", "ambientMode", "ambientColor", "ambientBrightness"],
    "ambient.color": ["ambientOn", "ambientColor"],
    "ambient.brightness": ["ambientOn", "ambientBrightness"],
    "ambient.switch": ["ambientOn"],
    "ambient.zone": ["ambientZone"],
    "ambient.linkage": ["ambientLinkage"],
    "speaker.play": ["speakerStatus", "recentSpeakerPreset"],
    "speaker.stop": ["speakerStatus"],
    "speaker.volume": ["speakerVolume"],
    "speaker.template": ["selectedVoiceTemplateId", "recentSpeakerPreset"],
    "voice.module": ["voiceModuleEnabled"],
    "voice.rule": ["voiceRules"],
    "voice.content": ["customVoiceContent", "recentSpeakerPreset"],
    "speaker.sound": ["speakerSound"],
}

STATUS_MESSAGES = {
    0: "成功",
    1: "设备忙碌",
    2: "命令不支持",
    3: "参数错误",
    4: "未鉴权/鉴权失败",
    5: "执行超时",
    6: "绑定窗口关闭/安全校验失败",
}

RESPONSE_PRESETS: Dict[str, Dict[str, Any]] = {
    "auto": {"label": "正常回包"},
    "busy": {"label": "设备忙碌", "code": 1},
    "unsupported": {"label": "命令不支持", "code": 2},
    "paramError": {"label": "参数错误", "code": 3},
    "unauthorized": {"label": "未授权", "code": 4, "vehicleDelta": {"authorization": "未授权"}},
    "timeout": {"label": "模拟超时", "dropResponse": True},
    "securityFailed": {"label": "安全校验失败", "code": 6, "vehicleDelta": {"authorization": "未授权"}},
}


def now_ms() -> int:
    return int(time.time() * 1000)


def ensure_json_object(value: Any) -> Dict[str, Any]:
    if value is None:
        return {}
    if isinstance(value, dict):
        return dict(value)
    if isinstance(value, str):
        value = value.strip()
        if not value:
            return {}
        parsed = json.loads(value)
        return dict(parsed) if isinstance(parsed, dict) else {}
    raise ValueError("JSON 对象格式错误")


def is_bool(value: Any) -> bool:
    return isinstance(value, bool)


def is_integer(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def is_hex_color(value: Any) -> bool:
    return bool(re.fullmatch(r"#[0-9A-Fa-f]{6}", str(value or "")))


def normalize_ambient_linkage_patch(value: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(value, dict):
        return None
    rule = value.get("rule")
    schemas = {
        "welcome": {"rule", "enabled", "color"},
        "turnSignal": {"rule", "enabled", "leftColor", "rightColor"},
        "brakeAlert": {"rule", "enabled", "color"},
        "speedAdaptive": {
            "rule", "enabled", "lowSpeed", "highSpeed", "lowColor", "highColor", "highBrightness",
        },
    }
    expected_fields = schemas.get(rule)
    if expected_fields is None or set(value) != expected_fields or not is_bool(value.get("enabled")):
        return None

    normalized = dict(value)
    color_fields = {
        "welcome": ["color"],
        "turnSignal": ["leftColor", "rightColor"],
        "brakeAlert": ["color"],
        "speedAdaptive": ["lowColor", "highColor"],
    }[rule]
    if any(not is_hex_color(value.get(field)) for field in color_fields):
        return None
    for field in color_fields:
        normalized[field] = str(value[field]).upper()

    if rule == "speedAdaptive":
        low_speed = value.get("lowSpeed")
        high_speed = value.get("highSpeed")
        high_brightness = value.get("highBrightness")
        if not all(is_integer(item) for item in [low_speed, high_speed, high_brightness]):
            return None
        if not (0 <= low_speed <= 170 and low_speed + 10 <= high_speed <= 180 and 40 <= high_brightness <= 100):
            return None
    return normalized

DEFAULT_STATE: Dict[str, Any] = {
    "lockState": "locked",
    "ambientOn": True,
    "ambientMode": "呼吸渐变",
    "ambientColor": "#74B8FF",
    "ambientBrightness": 80,
    "ambientZone": "全车同步",
    "ambientLinkage": {
        "welcome": {"enabled": True},
        "turnSignal": {"enabled": False},
        "brakeAlert": {"enabled": False},
        "speedAdaptive": {"enabled": False},
    },
    "speakerStatus": "空闲中",
    "recentSpeakerPreset": "上车欢迎",
    "voiceModuleEnabled": True,
    "speakerVolume": 70,
    "selectedVoiceTemplateId": "voice-welcome",
    "customVoiceContent": "欢迎上车，请系好安全带。",
    "speakerSound": {
        "source": "preset",
        "soundId": "welcome",
        "soundName": "迎宾外放",
        "fileName": "",
    },
    "voiceRules": {
        "doorOpen": True,
        "doorClose": True,
        "lock": True,
        "unlock": True,
        "welcome": True,
    },
    "latency": "62ms",
    "authorization": "待连接",
    "proximityConfig": {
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
    },
}
def int_to_bytes(value: int, length: int, signed: bool = False) -> bytes:
    if signed and value < 0:
        value = (1 << (length * 8)) + value
    return int(value).to_bytes(length, byteorder="big", signed=False)


def bytes_to_int(raw: bytes, signed: bool = False) -> int:
    value = int.from_bytes(raw, byteorder="big", signed=False)
    if signed and raw:
        total_bits = len(raw) * 8
        sign_bit = 1 << (total_bits - 1)
        if value & sign_bit:
            value -= 1 << total_bits
    return value


def bytes_to_uint32(raw: bytes, offset: int = 0) -> int:
    segment = bytes(raw[offset: offset + 4]).ljust(4, b"\x00")
    return int.from_bytes(segment, byteorder="big", signed=False)


def checksum16(data: bytes) -> int:
    return sum(data) & 0xFFFF


def normalize_key_hex(value: Any) -> str:
    return "".join(char for char in str(value or "") if char.lower() in "0123456789abcdef").upper()


def xtea_encrypt_block(v0: int, v1: int, key_words: List[int]) -> bytes:
    left = v0 & 0xFFFFFFFF
    right = v1 & 0xFFFFFFFF
    total = 0
    for _ in range(32):
        right_mix = (((((right << 4) & 0xFFFFFFFF) ^ (right >> 5)) + right) & 0xFFFFFFFF)
        key_mix = (total + key_words[total & 3]) & 0xFFFFFFFF
        left = (left + (right_mix ^ key_mix)) & 0xFFFFFFFF
        total = (total + XTEA_DELTA) & 0xFFFFFFFF
        left_mix = (((((left << 4) & 0xFFFFFFFF) ^ (left >> 5)) + left) & 0xFFFFFFFF)
        key_mix = (total + key_words[(total >> 11) & 3]) & 0xFFFFFFFF
        right = (right + (left_mix ^ key_mix)) & 0xFFFFFFFF
    return int_to_bytes(left, 4) + int_to_bytes(right, 4)


def xtea_ctr_transform(payload: bytes, message_type: int, seed: int, secret_hex: str) -> bytes:
    key_hex = normalize_key_hex(secret_hex)
    if len(key_hex) != 32:
        raise ValueError("Device secret hex must be 16 bytes")
    key_bytes = bytes.fromhex(key_hex)
    key_words = [bytes_to_uint32(key_bytes, offset) for offset in (0, 4, 8, 12)]
    output = bytearray(len(payload))
    for offset in range(0, len(payload), XTEA_BLOCK_BYTES):
        block_index = offset // XTEA_BLOCK_BYTES
        counter = bytes([DEVICE_TYPE, VENDOR_CODE, message_type & 0xFF, 0, seed & 0xFF])
        counter += (block_index & 0xFFFFFF).to_bytes(3, "big")
        keystream = xtea_encrypt_block(
            bytes_to_uint32(counter, 0), bytes_to_uint32(counter, 4), key_words
        )
        for index in range(min(XTEA_BLOCK_BYTES, len(payload) - offset)):
            output[offset + index] = payload[offset + index] ^ keystream[index]
    return bytes(output)


def utf8_bytes(text: str) -> bytes:
    return (text or "").encode("utf-8")


def uint32_to_hex(value: int) -> str:
    return f"{value & 0xFFFFFFFF:08X}"


def build_proof_source(meta: Dict[str, Any]) -> bytes:
    return utf8_bytes("|".join([
        str(meta.get("purpose", "") or ""),
        str(meta.get("deviceId", "") or ""),
        str(meta.get("challengeId", "") or ""),
        str(meta.get("deviceNonce", "") or ""),
        str(meta.get("clientNonce", "") or ""),
        str(meta.get("timestamp", 0) or 0),
    ]))


def compute_auth_proof(secret_hex: str, meta: Dict[str, Any]) -> str:
    key_hex = normalize_key_hex(secret_hex)
    if len(key_hex) != 32:
        raise ValueError("Device secret hex must be 16 bytes")
    key_bytes = bytes.fromhex(key_hex)
    key_words = [
        bytes_to_uint32(key_bytes, 0),
        bytes_to_uint32(key_bytes, 4),
        bytes_to_uint32(key_bytes, 8),
        bytes_to_uint32(key_bytes, 12),
    ]
    source = build_proof_source(meta)
    padded_size = max(XTEA_BLOCK_BYTES, ((len(source) + XTEA_BLOCK_BYTES - 1) // XTEA_BLOCK_BYTES) * XTEA_BLOCK_BYTES)
    padded = source.ljust(padded_size, b"\x00")
    state_left = key_words[2]
    state_right = key_words[3]
    for offset in range(0, len(padded), XTEA_BLOCK_BYTES):
        mixed_left = bytes_to_uint32(padded, offset) ^ state_left
        mixed_right = bytes_to_uint32(padded, offset + 4) ^ state_right
        encrypted = xtea_encrypt_block(mixed_left, mixed_right, key_words)
        state_left = bytes_to_uint32(encrypted, 0)
        state_right = bytes_to_uint32(encrypted, 4)
    return f"{uint32_to_hex(state_left)}{uint32_to_hex(state_right)}"


def encode_field_value(name: str, value: Any) -> bytes:
    if value is None:
        return b""
    kind = FIELD_DEFS[name]["kind"]
    integer_ranges = {
        "uint8": (0, 0xFF),
        "uint16": (0, 0xFFFF),
        "uint32": (0, 0xFFFFFFFF),
        "uint64": (0, (1 << 53) - 1),
        "int16": (-0x8000, 0x7FFF),
    }
    if kind in integer_ranges:
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError(f"invalid integer field: {name}")
        minimum, maximum = integer_ranges[kind]
        if value < minimum or value > maximum:
            raise ValueError(f"integer field out of range: {name}")
    if kind == "uint8":
        return int_to_bytes(int(value), 1)
    if kind == "uint16":
        return int_to_bytes(int(value), 2)
    if kind == "uint32":
        return int_to_bytes(int(value), 4)
    if kind == "uint64":
        return int_to_bytes(int(value), 8)
    if kind == "int16":
        return int_to_bytes(int(value), 2, signed=True)
    if kind == "bool":
        if not isinstance(value, bool):
            raise ValueError(f"invalid bool field: {name}")
        return b"\x01" if value else b"\x00"
    if kind == "json":
        return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return str(value).encode("utf-8")


def decode_field_value(name: str, raw: bytes) -> Any:
    kind = FIELD_DEFS[name]["kind"]
    fixed_lengths = {
        "uint8": 1,
        "bool": 1,
        "uint16": 2,
        "int16": 2,
        "uint32": 4,
        "uint64": 8,
    }
    expected_length = fixed_lengths.get(kind)
    if expected_length is not None and len(raw) != expected_length:
        raise ValueError(f"invalid field width: {name}")
    if kind == "uint8":
        return bytes_to_int(raw)
    if kind == "uint16":
        return bytes_to_int(raw)
    if kind == "uint32":
        return bytes_to_int(raw)
    if kind == "uint64":
        return bytes_to_int(raw)
    if kind == "int16":
        return bytes_to_int(raw, signed=True)
    if kind == "bool":
        if raw[0] not in {0, 1}:
            raise ValueError(f"invalid bool value: {name}")
        return raw[0] == 1
    if kind == "json":
        try:
            return json.loads(raw.decode("utf-8") or "{}")
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError(f"invalid json field: {name}") from exc
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError(f"invalid utf-8 field: {name}") from exc


def encode_tlv_field(name: str, value: Any) -> bytes:
    if name not in FIELD_DEFS or value is None:
        return b""
    encoded = encode_field_value(name, value)
    if len(encoded) > 0xFF:
        raise ValueError(f"field too long: {name}")
    return bytes([FIELD_DEFS[name]["tag"], len(encoded)]) + encoded


def decode_tlv(raw: bytes, strict: bool = False) -> Dict[str, Any]:
    values: Dict[str, Any] = {}
    offset = 0
    length = len(raw)
    while offset + 2 <= length:
        tag = raw[offset]
        field_length = raw[offset + 1]
        value_start = offset + 2
        value_end = value_start + field_length
        if value_end > length:
            if strict:
                raise ValueError(f"invalid tlv length: 0x{tag:02X}")
            break
        field_name = TAG_TO_FIELD.get(tag)
        if field_name:
            values[field_name] = decode_field_value(field_name, raw[value_start:value_end])
        offset = value_end
    if strict and offset != length:
        raise ValueError("trailing bytes after tlv payload")
    return values


def encode_ordered_fields(field_names: List[str], values: Dict[str, Any]) -> bytes:
    output = bytearray()
    for name in field_names:
        value = values.get(name)
        if value is None:
            output.append(0)
            continue
        encoded = encode_field_value(name, value)
        if len(encoded) > 0xFF:
            raise ValueError(f"field too long: {name}")
        output.append(len(encoded))
        output.extend(encoded)
    return bytes(output)


def decode_ordered_fields(raw: bytes, field_names: List[str], start_offset: int) -> Dict[str, Any]:
    values: Dict[str, Any] = {}
    offset = start_offset
    for name in field_names:
        if offset >= len(raw):
            raise ValueError(f"missing field: {name}")
        field_length = raw[offset]
        offset += 1
        value_end = offset + field_length
        if value_end > len(raw):
            raise ValueError(f"invalid field length: {name}")
        if field_length:
            values[name] = decode_field_value(name, raw[offset:value_end])
        offset = value_end
    if offset != len(raw):
        raise ValueError("trailing bytes after simple payload")
    return values


def assert_known_wire_command(message_type: Any, sub_command: Any) -> str:
    command = WIRE_COMMANDS.get((int(message_type) & 0xFF, int(sub_command) & 0xFF), "")
    if not command:
        raise ValueError(f"unknown message/sub command: 0x{int(message_type):02X}/0x{int(sub_command):02X}")
    return command


def build_payload_bytes(packet: Dict[str, Any]) -> bytes:
    command = packet.get("command", "")
    command_meta = COMMANDS.get(command, {})
    sub_command = int(packet.get("subCommand", command_meta.get("subCommand", 0))) & 0xFF
    payload = packet.get("payload") or {}
    vehicle_delta = packet.get("vehicleDelta") or {}
    if packet.get("type") == "command":
        return bytes([sub_command]) + encode_ordered_fields(REQUEST_FIELD_MAP.get(command, []), payload)

    status_code = int(packet.get("code", 0)) & 0xFF
    if status_code != 0:
        return bytes([sub_command, status_code])
    payload_fields = RESPONSE_PAYLOAD_FIELD_MAP.get(command, [])
    delta_fields = RESPONSE_DELTA_FIELD_MAP.get(command, [])
    values = dict(payload)
    values.update(vehicle_delta)
    return bytes([sub_command, status_code]) + encode_ordered_fields(
        payload_fields + delta_fields,
        values,
    )


def build_frame(packet: Dict[str, Any]) -> bytes:
    command_name = packet.get("command", "")
    command_meta = COMMANDS.get(command_name, {})
    message_type = int(packet.get("messageType", packet.get("commandCode", command_meta.get("messageType", 0)))) & 0xFF
    response = packet.get("type") != "command"
    device_identifier_hex = normalize_key_hex(packet.get("deviceIdentifierHex", "000000"))
    if len(device_identifier_hex) != 6:
        raise ValueError("device identifier must be 3 bytes")
    encryption_type = int(packet.get("encryptionType", 0)) & 0xFF
    encryption_seed = int(packet.get("encryptionSeed", 1 if encryption_type == 1 else 0)) & 0xFF
    if encryption_type not in {0, 1}:
        raise ValueError("unsupported encryption type")
    if encryption_type == 0 and encryption_seed != 0:
        raise ValueError("plain frame seed must be zero")
    if encryption_type == 1 and encryption_seed == 0:
        raise ValueError("encrypted frame seed must be non-zero")

    plain_payload = build_payload_bytes(packet)
    packet["plainPayloadHex"] = plain_payload.hex().upper()
    payload_bytes = plain_payload
    if encryption_type == 1:
        payload_bytes = xtea_ctr_transform(
            plain_payload, message_type, encryption_seed,
            str(packet.get("encryptionKeyHex") or DEFAULT_ENCRYPTION_KEY_HEX),
        )
    if len(payload_bytes) > MAX_FRAME_PAYLOAD_SIZE:
        raise ValueError("payload too large")
    sof = RESPONSE_SOF if response else REQUEST_SOF
    frame_without_checksum = (
        bytes([sof]) + bytes.fromhex(device_identifier_hex) +
        bytes([DEVICE_TYPE, VENDOR_CODE, message_type, encryption_type, encryption_seed]) +
        len(payload_bytes).to_bytes(2, "big") + payload_bytes
    )
    return frame_without_checksum + checksum16(frame_without_checksum).to_bytes(2, "big")


def decode_frame(frame: bytes) -> Dict[str, Any]:
    if len(frame) < FRAME_OVERHEAD:
        raise ValueError("frame too short")
    if frame[0] not in {REQUEST_SOF, RESPONSE_SOF}:
        raise ValueError("invalid sof")
    if frame[4] != DEVICE_TYPE or frame[5] != VENDOR_CODE:
        raise ValueError("device type or vendor mismatch")

    payload_length = int.from_bytes(frame[9:11], "big")
    if payload_length > MAX_FRAME_PAYLOAD_SIZE:
        raise ValueError("payload too large")
    total_length = FRAME_OVERHEAD + payload_length
    if len(frame) < total_length:
        raise ValueError("incomplete frame")
    if len(frame) != total_length:
        raise ValueError("frame has trailing bytes")
    frame_without_checksum = frame[:total_length - 2]
    expected_checksum = int.from_bytes(frame[total_length - 2:total_length], "big")
    if expected_checksum != checksum16(frame_without_checksum):
        raise ValueError("SUM16 mismatch")

    response = frame[0] == RESPONSE_SOF
    message_type = frame[6]
    encryption_type = frame[7]
    encryption_seed = frame[8]
    if encryption_type not in {0, 1}:
        raise ValueError("unsupported encryption type")
    if encryption_type == 0 and encryption_seed != 0:
        raise ValueError("plain frame seed must be zero")
    if encryption_type == 1 and encryption_seed == 0:
        raise ValueError("encrypted frame seed must be non-zero")
    plain_payload = frame[FRAME_HEADER_SIZE:FRAME_HEADER_SIZE + payload_length]
    if encryption_type == 1:
        plain_payload = xtea_ctr_transform(
            plain_payload, message_type, encryption_seed, DEFAULT_ENCRYPTION_KEY_HEX
        )
    plain_payload_hex = plain_payload.hex().upper()
    if len(plain_payload) < (2 if response else 1):
        raise ValueError("payload too short")
    sub_command = plain_payload[0]
    command = assert_known_wire_command(message_type, sub_command)
    request_fields = REQUEST_FIELD_MAP.get(command, [])
    response_fields = RESPONSE_PAYLOAD_FIELD_MAP.get(command, [])
    delta_fields = RESPONSE_DELTA_FIELD_MAP.get(command, [])
    status_code = 0
    if response:
        status_code = plain_payload[1]
        if status_code != 0 and len(plain_payload) != 2:
            raise ValueError("failed response has trailing bytes")
        payload_fields = decode_ordered_fields(plain_payload, response_fields + delta_fields, 2) if status_code == 0 else {}
    else:
        payload_fields = decode_ordered_fields(plain_payload, request_fields, 1)

    packet = {
        "version": "v1.2",
        "seq": 0,
        "code": status_code,
        "type": "command" if not response else ("notify" if command == "device.status" else "response"),
        "event": "",
        "message": STATUS_MESSAGES.get(status_code, ""),
        "command": command,
        "commandCode": f"0x{message_type:02X}",
        "messageType": message_type,
        "subCommand": sub_command,
        "deviceIdentifierHex": frame[1:4].hex().upper(),
        "encryptionType": encryption_type,
        "encryptionSeed": encryption_seed,
        "payload": {},
        "vehicleDelta": {},
        "plainPayloadHex": plain_payload_hex,
    }

    if packet["type"] == "command":
        for field_name in request_fields:
            if field_name in payload_fields:
                packet["payload"][field_name] = payload_fields[field_name]
        return packet

    packet["event"] = "device.status" if packet["type"] == "notify" else "command.response"

    for field_name in response_fields:
        if field_name in payload_fields:
            packet["payload"][field_name] = payload_fields[field_name]
    for field_name in delta_fields:
        if field_name in payload_fields:
            packet["vehicleDelta"][field_name] = payload_fields[field_name]
    return packet


def normalize_request_payload(command: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    next_payload = dict(payload or {})
    if command == "ambient.mode":
        if "hex" not in next_payload and next_payload.get("color"):
            next_payload["hex"] = next_payload["color"]
        if "value" not in next_payload and next_payload.get("brightness") is not None:
            next_payload["value"] = next_payload["brightness"]
    elif command == "ambient.color":
        if "hex" not in next_payload and next_payload.get("color"):
            next_payload["hex"] = next_payload["color"]
    elif command == "ambient.brightness":
        if "value" not in next_payload and next_payload.get("brightness") is not None:
            next_payload["value"] = next_payload["brightness"]
    elif command == "ambient.linkage":
        if "ambientLinkage" not in next_payload and next_payload.get("smartLinkage"):
            next_payload["ambientLinkage"] = next_payload["smartLinkage"]
    elif command == "voice.rule":
        if "rule" not in next_payload and next_payload.get("ruleKey"):
            next_payload["rule"] = next_payload["ruleKey"]
        if "state" not in next_payload and isinstance(next_payload.get("enabled"), bool):
            next_payload["state"] = next_payload["enabled"]
    return next_payload


class SimulatorConsoleState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.activity_logs: List[Dict[str, Any]] = []
        self.global_response_mode = "auto"
        self.next_override: Optional[Dict[str, Any]] = None
        self.last_request_at = 0
        self.last_response_at = 0
        self.invalid_frame_count = 0
        self.rx_count = 0
        self.tx_count = 0

    def _push_log(self, entry: Dict[str, Any]) -> None:
        self.activity_logs.insert(0, entry)
        if len(self.activity_logs) > MAX_ACTIVITY_LOGS:
            del self.activity_logs[MAX_ACTIVITY_LOGS:]

    def log_rx(self, request: Dict[str, Any], frame_hex: str) -> None:
        with self.lock:
            self.rx_count += 1
            self.last_request_at = now_ms()
            self._push_log({
                "id": f"rx-{self.rx_count}-{self.last_request_at}",
                "time": self.last_request_at,
                "direction": "rx",
                "command": request.get("command", ""),
                "seq": request.get("seq", 0),
                "commandCode": request.get("commandCode", "0x00"),
                "code": request.get("code", 0),
                "payload": deepcopy(request.get("payload") or {}),
                "vehicleDelta": deepcopy(request.get("vehicleDelta") or {}),
                "frameHex": frame_hex,
                "plainPayloadHex": request.get("plainPayloadHex", ""),
                "note": "收到小程序指令",
            })

    def log_tx(self, response: Dict[str, Any], frame_hex: str, note: str = "") -> None:
        with self.lock:
            self.tx_count += 1
            self.last_response_at = now_ms()
            self._push_log({
                "id": f"tx-{self.tx_count}-{self.last_response_at}",
                "time": self.last_response_at,
                "direction": "tx",
                "command": response.get("command", ""),
                "seq": response.get("seq", 0),
                "commandCode": response.get("commandCode", "0x00"),
                "code": response.get("code", 0),
                "payload": deepcopy(response.get("payload") or {}),
                "vehicleDelta": deepcopy(response.get("vehicleDelta") or {}),
                "frameHex": frame_hex,
                "plainPayloadHex": response.get("plainPayloadHex", ""),
                "note": note or "已发送设备回包",
            })

    def log_drop(self, request: Dict[str, Any], note: str) -> None:
        with self.lock:
            timestamp = now_ms()
            self._push_log({
                "id": f"drop-{timestamp}",
                "time": timestamp,
                "direction": "drop",
                "command": request.get("command", ""),
                "seq": request.get("seq", 0),
                "commandCode": request.get("commandCode", "0x00"),
                "code": None,
                "payload": deepcopy(request.get("payload") or {}),
                "vehicleDelta": {},
                "frameHex": "",
                "note": note,
            })

    def log_invalid_frame(self, frame_hex: str, error_message: str) -> None:
        with self.lock:
            self.invalid_frame_count += 1
            timestamp = now_ms()
            self._push_log({
                "id": f"error-{self.invalid_frame_count}-{timestamp}",
                "time": timestamp,
                "direction": "error",
                "command": "",
                "seq": 0,
                "commandCode": "",
                "code": None,
                "payload": {},
                "vehicleDelta": {},
                "frameHex": frame_hex,
                "note": error_message,
            })

    def clear_logs(self) -> None:
        with self.lock:
            self.activity_logs = []
            self.invalid_frame_count = 0
            self.rx_count = 0
            self.tx_count = 0
            self.last_request_at = 0
            self.last_response_at = 0

    def set_global_mode(self, mode: str) -> str:
        if mode not in RESPONSE_PRESETS:
            raise ValueError("未知回包模式")
        with self.lock:
            self.global_response_mode = mode
        return mode

    def queue_override(self, override: Optional[Dict[str, Any]]) -> None:
        with self.lock:
            self.next_override = deepcopy(override) if override else None

    def consume_override_for(self, command: str) -> Optional[Dict[str, Any]]:
        with self.lock:
            if not self.next_override:
                return None
            target_command = self.next_override.get("command") or ""
            if target_command and target_command != command:
                return None
            override = deepcopy(self.next_override)
            self.next_override = None
            return override

    def get_global_preset(self) -> Dict[str, Any]:
        with self.lock:
            mode = self.global_response_mode
        preset = deepcopy(RESPONSE_PRESETS.get(mode, RESPONSE_PRESETS["auto"]))
        preset["mode"] = mode
        return preset

    def snapshot(self, simulator: "ProtocolSimulator") -> Dict[str, Any]:
        with self.lock:
            logs = deepcopy(self.activity_logs)
            mode = self.global_response_mode
            override = deepcopy(self.next_override)
            last_request_at = self.last_request_at
            last_response_at = self.last_response_at
            invalid_frame_count = self.invalid_frame_count
            rx_count = self.rx_count
            tx_count = self.tx_count

        recent_active = central_connected or bool(last_request_at and (now_ms() - last_request_at) < 15000)
        return {
            "service": {
                "deviceName": DEVICE_NAME,
                "serviceUuid": SERVICE_UUID,
                "writeUuid": WRITE_UUID,
                "notifyUuid": NOTIFY_UUID,
                "webUrl": f"http://{WEB_HOST}:{ACTIVE_WEB_PORT}/",
                "logFile": str(LOG_FILE),
                "bleActiveHint": recent_active,
                "rxCount": rx_count,
                "txCount": tx_count,
                "invalidFrameCount": invalid_frame_count,
                "lastRequestAt": last_request_at,
                "lastResponseAt": last_response_at,
            },
            "responseMode": {
                "current": mode,
                "presets": deepcopy(RESPONSE_PRESETS),
                "nextOverride": override,
            },
            "simulator": simulator.snapshot(),
            "activityLogs": logs,
            "commands": [
                {
                    "name": name,
                    "commandCode": f"0x{meta['messageType']:02X}/0x{meta['subCommand']:02X}",
                }
                for name, meta in COMMANDS.items()
            ],
        }


class ProtocolSimulator:
    def __init__(self) -> None:
        self.master_token = MASTER_TOKEN
        self.device_secret_hex = DEFAULT_ENCRYPTION_KEY_HEX
        self.reset()

    def reset(self) -> None:
        self.state = deepcopy(DEFAULT_STATE)
        self.bound = False
        self.authorized = False
        self.pairing_ready = True
        self.pairing_window_expires_at = time.monotonic() + PAIRING_WINDOW_SECONDS
        self.challenge_counter = 0
        self.challenge_sessions = {}
        self.upload_counter = 0
        self.upload_sessions = {}
        self.uploaded_sound_files = {}

    def open_pairing_window(self, reset_binding: bool = False) -> None:
        if reset_binding:
            self.bound = False
            self.authorized = False
            self.apply_vehicle_delta({"authorization": "待绑定"})
        self.pairing_ready = True
        self.pairing_window_expires_at = time.monotonic() + PAIRING_WINDOW_SECONDS
        self.challenge_sessions = {}

    def snapshot(self) -> Dict[str, Any]:
        self.refresh_pairing_window()
        return {
            "bound": self.bound,
            "authorized": self.authorized,
            "pairingReady": self.pairing_ready,
            "pairingWindowRemainingSeconds": max(0, round(self.pairing_window_expires_at - time.monotonic())) if self.pairing_ready else 0,
            "masterToken": self.master_token,
            "deviceSecretHex": self.device_secret_hex,
            "uploadedSoundFiles": deepcopy(self.uploaded_sound_files),
            "state": deepcopy(self.state),
        }

    def update_runtime(self, patch: Dict[str, Any]) -> Dict[str, Any]:
        state_patch = ensure_json_object(patch.get("statePatch"))
        if "bound" in patch:
            self.bound = bool(patch.get("bound"))
        if "authorized" in patch:
            self.authorized = bool(patch.get("authorized"))
        if "pairingReady" in patch:
            if patch.get("pairingReady"):
                self.open_pairing_window()
            else:
                self.pairing_ready = False
                self.challenge_sessions = {}
        if state_patch:
            self.apply_vehicle_delta(state_patch)
        if patch.get("clearChallenges"):
            self.challenge_sessions = {}
        return self.snapshot()

    def refresh_pairing_window(self) -> None:
        if self.pairing_ready and time.monotonic() > self.pairing_window_expires_at:
            self.pairing_ready = False
            self.challenge_sessions = {
                key: value
                for key, value in self.challenge_sessions.items()
                if value.get("purpose") != "bind"
            }

    def allocate_upload_session_id(self) -> int:
        for _ in range(0xFFFF):
            self.upload_counter = (self.upload_counter % 0xFFFF) + 1
            if self.upload_counter not in self.upload_sessions:
                return self.upload_counter
        raise RuntimeError("no upload session available")

    def build_response(self, request: Dict[str, Any], code: int, message: str, vehicle_delta: Optional[Dict[str, Any]] = None,
                       payload: Optional[Dict[str, Any]] = None, event: str = "command.response", response_type: str = "response") -> Dict[str, Any]:
        response = {
            "seq": 0,
            "code": code,
            "message": message,
            "type": response_type,
            "event": event,
            "command": request.get("command", ""),
            "payload": payload or {},
            "vehicleDelta": vehicle_delta or {},
            "deviceIdentifierHex": request.get("deviceIdentifierHex", "000000"),
            "encryptionType": request.get("encryptionType", 0),
            "encryptionSeed": 1 if request.get("encryptionType", 0) == 1 else 0,
        }
        meta = COMMANDS.get(response["command"], {})
        response["commandCode"] = meta.get("messageType", 0)
        response["messageType"] = meta.get("messageType", 0)
        response["subCommand"] = meta.get("subCommand", 0)
        return response

    def build_override_response(self, request: Dict[str, Any], override: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if override.get("dropResponse"):
            return None

        code = int(override.get("code", 0) or 0)
        message = override.get("message") or STATUS_MESSAGES.get(code, "自定义回包")
        response_type = "response"
        event = override.get("event") or "command.response"
        payload = ensure_json_object(override.get("payload"))
        vehicle_delta = ensure_json_object(override.get("vehicleDelta"))
        apply_delta = bool(override.get("applyVehicleDelta"))

        if code in {4, 6} and "authorization" not in vehicle_delta:
            vehicle_delta["authorization"] = "未授权"

        if apply_delta and vehicle_delta:
            self.apply_vehicle_delta(vehicle_delta)

        return self.build_response(
            request,
            code,
            message,
            vehicle_delta=vehicle_delta,
            payload=payload,
            event=event,
            response_type=response_type,
        )

    def apply_vehicle_delta(self, delta: Dict[str, Any]) -> None:
        for key, value in delta.items():
            if key == "ambientLinkage" and isinstance(value, dict):
                current = deepcopy(self.state.get(key) or {})
                for rule, rule_patch in value.items():
                    if isinstance(rule_patch, dict):
                        current[rule] = {**(current.get(rule) or {}), **rule_patch}
                    else:
                        current[rule] = rule_patch
                self.state[key] = current
            else:
                self.state[key] = value

    def require_authorized(self, request: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if not self.authorized:
            return self.build_response(request, 4, STATUS_MESSAGES[4], {"authorization": "未授权"})
        return None

    def issue_challenge(self, purpose: str) -> Dict[str, Any]:
        self.refresh_pairing_window()
        self.challenge_counter += 1
        challenge_id = f"{purpose}-challenge-{self.challenge_counter:03d}"
        device_nonce = f"{purpose}-nonce-{self.challenge_counter:03d}"
        if purpose != "bind" or self.pairing_ready:
            self.challenge_sessions[challenge_id] = {
                "purpose": purpose,
                "deviceNonce": device_nonce,
                "issuedAt": time.monotonic(),
            }
        return {
            "challengeId": challenge_id,
            "deviceNonce": device_nonce,
            "authMode": "device-secret-proof",
            "pairingReady": self.pairing_ready if purpose == "bind" else True,
        }

    def verify_proof(self, purpose: str, payload: Dict[str, Any], require_pairing_ready: bool = False) -> bool:
        challenge_id = payload.get("challengeId")
        client_nonce = payload.get("clientNonce")
        proof = payload.get("proof")
        timestamp = payload.get("timestamp")
        if not challenge_id or not client_nonce or not proof or not timestamp:
            logger.warning("Proof verification failed: missing required fields")
            return False
        session = self.challenge_sessions.get(challenge_id)
        if not session or session.get("purpose") != purpose:
            logger.warning("Proof verification failed: challenge is invalid")
            return False
        if time.monotonic() - float(session.get("issuedAt", 0)) > CHALLENGE_TTL_SECONDS:
            self.challenge_sessions.pop(challenge_id, None)
            logger.warning("Proof verification failed: challenge expired")
            return False
        self.refresh_pairing_window()
        if require_pairing_ready and not self.pairing_ready:
            logger.warning("Proof verification failed: pairing window is closed")
            return False
        kwargs = {
            "purpose": purpose,
            "deviceId": payload.get("deviceId") or "",
            "challengeId": challenge_id,
            "deviceNonce": session.get("deviceNonce") or "",
            "clientNonce": client_nonce,
            "timestamp": timestamp,
        }
        expected = compute_auth_proof(self.device_secret_hex, kwargs)
        proof_matches = hmac.compare_digest(str(proof).upper(), expected)
        if not proof_matches:
            logger.warning("Proof verification failed: proof mismatch for %s", purpose)
        self.challenge_sessions.pop(challenge_id, None)
        return proof_matches

    def handle(self, request: Dict[str, Any]) -> Dict[str, Any]:
        command = request.get("command", "")
        payload = normalize_request_payload(command, request.get("payload") or {})

        if command not in COMMANDS:
            return self.build_response(request, 2, STATUS_MESSAGES[2])

        if command == "auth.challenge":
            purpose = payload.get("purpose")
            timestamp = payload.get("timestamp")
            if purpose not in {"bind", "login"} or not is_integer(timestamp) or timestamp <= 0:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            return self.build_response(request, 0, STATUS_MESSAGES[0], {}, payload=self.issue_challenge(purpose))

        if command == "auth.bind":
            timestamp = payload.get("timestamp")
            if not payload.get("deviceId") or not payload.get("deviceName") or not timestamp:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            if not self.verify_proof("bind", payload, require_pairing_ready=True):
                return self.build_response(request, 6, STATUS_MESSAGES[6], {"authorization": "未授权"})
            self.bound = True
            self.authorized = False
            self.pairing_ready = False
            delta = {
                "authorization": "已绑定待鉴权",
                "masterToken": self.master_token,
            }
            self.apply_vehicle_delta({"authorization": delta["authorization"]})
            return self.build_response(request, 0, STATUS_MESSAGES[0], delta)

        if command == "auth.login":
            token = payload.get("token")
            if not self.bound or token != self.master_token or not self.verify_proof("login", payload):
                self.authorized = False
                self.apply_vehicle_delta({"authorization": "未授权"})
                return self.build_response(request, 4, STATUS_MESSAGES[4], {"authorization": "未授权"})
            self.authorized = True
            delta = {"authorization": "已授权"}
            self.apply_vehicle_delta(delta)
            return self.build_response(request, 0, STATUS_MESSAGES[0], delta)

        if command == "system.ping":
            extra = {
                "battery": 87,
                "rssi": -52,
                "lockState": self.state["lockState"],
            }
            return self.build_response(request, 0, STATUS_MESSAGES[0], {}, payload=extra)

        if command == "device.status":
            extra = {"battery": 87, "rssi": -52, "lockState": self.state["lockState"]}
            delta = {
                key: self.state.get(key)
                for key in ["ambientOn", "ambientBrightness", "ambientMode", "ambientColor", "speakerStatus", "speakerVolume", "authorization"]
            }
            return self.build_response(request, 0, STATUS_MESSAGES[0], delta, payload=extra)

        unauthorized = self.require_authorized(request)
        if unauthorized:
            return unauthorized

        if command == "vehicle.unlock":
            delta = {"lockState": "unlocked"}
        elif command == "vehicle.lock":
            delta = {"lockState": "locked"}
        elif command == "vehicle.find":
            delta = {"speakerStatus": "执行寻车中", "recentSpeakerPreset": "寻车提醒"}
        elif command == "proximity.config":
            required = [
                "proximityUnlockEnabled", "unlockPulseMs", "unlockRepeatIntervalMs", "unlockRepeatCount",
                "lockPulseMs", "lockRepeatIntervalMs", "lockRepeatCount", "lockActionDelayMs",
                "connectionDistance", "unlockDistance", "lockDistance",
            ]
            if any(field not in payload for field in required):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            config = {field: payload[field] for field in required}
            valid = (
                100 <= int(config["unlockPulseMs"]) <= 3000
                and 0 <= int(config["unlockRepeatIntervalMs"]) <= 10000
                and 0 <= int(config["unlockRepeatCount"]) <= 10
                and 100 <= int(config["lockPulseMs"]) <= 3000
                and 0 <= int(config["lockRepeatIntervalMs"]) <= 10000
                and 0 <= int(config["lockRepeatCount"]) <= 10
                and 0 <= int(config["lockActionDelayMs"]) <= 10000
                and 1 <= int(config["connectionDistance"]) <= 10
                and 1 <= int(config["unlockDistance"]) <= 95
                and 6 <= int(config["lockDistance"]) <= 100
                and int(config["lockDistance"]) >= int(config["unlockDistance"]) + 5
                and (int(config["unlockRepeatCount"]) == 0 or int(config["unlockRepeatIntervalMs"]) >= 100)
                and (int(config["lockRepeatCount"]) == 0 or int(config["lockRepeatIntervalMs"]) >= 100)
            )
            if not valid:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            self.state["proximityConfig"] = deepcopy(config)
            return self.build_response(request, 0, STATUS_MESSAGES[0], {}, payload=deepcopy(config))
        elif command == "ambient.mode":
            mode = payload.get("mode")
            color = payload.get("hex")
            brightness = payload.get("value")
            if mode not in AMBIENT_MODES:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            if color and not re.fullmatch(r"#[0-9A-Fa-f]{6}", str(color)):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            if brightness is not None and not 0 <= int(brightness) <= 100:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            delta = {
                "ambientOn": True,
                "ambientMode": mode,
            }
            if color:
                delta["ambientColor"] = str(color).upper()
            if payload.get("value") is not None:
                delta["ambientBrightness"] = payload["value"]
        elif command == "ambient.color":
            color = payload.get("hex")
            if not re.fullmatch(r"#[0-9A-Fa-f]{6}", str(color or "")):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            delta = {
                "ambientOn": True,
                "ambientColor": str(color).upper(),
            }
        elif command == "ambient.brightness":
            value = payload.get("value")
            if value is None or not 0 <= int(value) <= 100:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            delta = {"ambientOn": True, "ambientBrightness": value}
        elif command == "ambient.switch":
            if not is_bool(payload.get("enabled")):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            delta = {"ambientOn": bool(payload.get("enabled"))}
        elif command == "ambient.zone":
            zone = payload.get("zone")
            if zone not in AMBIENT_ZONES:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            delta = {"ambientZone": zone}
        elif command == "ambient.linkage":
            linkage_payload = normalize_ambient_linkage_patch(payload.get("ambientLinkage"))
            if not linkage_payload:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            rule = linkage_payload["rule"]
            delta = {
                "ambientLinkage": {
                    rule: {key: value for key, value in linkage_payload.items() if key != "rule"}
                }
            }
        elif command == "speaker.play":
            source = payload.get("source")
            if source and source not in SPEAKER_SOURCES:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            if not payload.get("preset") and not payload.get("text"):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            if source == "karaoke-no-mic" and not payload.get("playerName"):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            if source == "custom" and payload.get("fileName") not in self.uploaded_sound_files:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            delta = {
                "speakerStatus": "播放中",
                "recentSpeakerPreset": payload.get("preset") or payload.get("text") or self.state["recentSpeakerPreset"],
            }
        elif command == "speaker.stop":
            delta = {"speakerStatus": "空闲中"}
        elif command == "speaker.volume":
            volume = payload.get("volume")
            if volume is None or not 10 <= int(volume) <= 100:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            delta = {"speakerVolume": volume}
        elif command == "speaker.template":
            if not payload.get("templateId") or not payload.get("templateName"):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            if "enabled" in payload and not is_bool(payload.get("enabled")):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            delta = {
                "selectedVoiceTemplateId": payload.get("templateId", self.state["selectedVoiceTemplateId"]),
                "recentSpeakerPreset": payload.get("templateName", self.state["recentSpeakerPreset"]),
            }
        elif command == "voice.module":
            if not is_bool(payload.get("enabled")):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            delta = {"voiceModuleEnabled": bool(payload.get("enabled"))}
        elif command == "voice.rule":
            rules = deepcopy(self.state["voiceRules"])
            rule_key = payload.get("rule")
            if not payload.get("templateId") or rule_key not in VOICE_RULE_KEYS or not is_bool(payload.get("state")):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            rules[rule_key] = payload["state"]
            delta = {"voiceRules": rules}
        elif command == "voice.content":
            content = str(payload.get("content", "") or "").strip()
            if not payload.get("templateId") or not content or len(content) > 48:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            delta = {"customVoiceContent": payload.get("content", self.state["customVoiceContent"])}
        elif command == "speaker.sound":
            source = payload.get("source")
            if source not in {"preset", "custom"} or not payload.get("soundId") or not payload.get("soundName") or not payload.get("templateId"):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            if source == "custom" and payload.get("fileName") not in self.uploaded_sound_files:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            delta = {
                "speakerSound": {
                    "source": payload.get("source", "preset"),
                    "soundId": payload.get("soundId", ""),
                    "soundName": payload.get("soundName", ""),
                    "fileName": payload.get("fileName", ""),
                    "templateId": payload.get("templateId", ""),
                }
            }
        elif command == "data.start":
            file_name = str(payload.get("fileName", "") or "").strip()
            file_size = int(payload.get("size", 0) or 0)
            checksum = str(payload.get("checksum", "") or "").lower()
            requested_chunk_size = int(payload.get("chunkSize", 0) or 0)
            if (
                not file_name
                or len(file_name.encode("utf-8")) > 0xFF
                or not 1 <= file_size <= MAX_SOUND_FILE_SIZE
                or not re.fullmatch(r"[0-9a-f]{32}", checksum)
                or not 32 <= requested_chunk_size <= 120
            ):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            try:
                session_id = self.allocate_upload_session_id()
            except RuntimeError:
                return self.build_response(request, 1, STATUS_MESSAGES[1])
            chunk_size = requested_chunk_size
            self.upload_sessions[session_id] = {
                "fileName": file_name,
                "size": file_size,
                "checksum": checksum,
                "chunkSize": chunk_size,
                "data": bytearray(),
            }
            return self.build_response(
                request,
                0,
                STATUS_MESSAGES[0],
                {},
                payload={"sessionId": session_id, "chunkSize": chunk_size},
            )
        elif command == "data.chunk":
            session_id = int(payload.get("sessionId", 0) or 0)
            session = self.upload_sessions.get(session_id)
            if not session:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            offset = int(payload.get("offset", 0) or 0)
            if offset != len(session["data"]):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            try:
                chunk = base64.b64decode(payload.get("data", ""), validate=True)
            except (binascii.Error, ValueError):
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            if not chunk or len(chunk) > session["chunkSize"] or len(session["data"]) + len(chunk) > session["size"]:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            session["data"].extend(chunk)
            return self.build_response(request, 0, STATUS_MESSAGES[0])
        elif command == "data.finish":
            session_id = int(payload.get("sessionId", 0) or 0)
            session = self.upload_sessions.get(session_id)
            if not session:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            expected_size = int(payload.get("size", session["size"]) or 0)
            expected_checksum = str(payload.get("checksum", session["checksum"]) or "").lower()
            actual_checksum = hashlib.md5(bytes(session["data"])).hexdigest()
            if len(session["data"]) != session["size"] or expected_size != session["size"]:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            if expected_checksum != session["checksum"] or actual_checksum != session["checksum"]:
                return self.build_response(request, 3, STATUS_MESSAGES[3])
            self.uploaded_sound_files[session["fileName"]] = {
                "size": session["size"],
                "checksum": session["checksum"],
            }
            self.upload_sessions.pop(session_id, None)
            return self.build_response(request, 0, STATUS_MESSAGES[0])
        else:
            return self.build_response(request, 2, STATUS_MESSAGES[2])

        self.apply_vehicle_delta(delta)
        return self.build_response(request, 0, STATUS_MESSAGES[0], delta)


simulator = ProtocolSimulator()
console_state = SimulatorConsoleState()
simulator_lock = threading.Lock()
server: Optional[BlessServer] = None
http_server: Optional[ThreadingHTTPServer] = None
stop_event = threading.Event()
rx_buffer = bytearray()
rx_buffer_updated_at = 0.0
runtime_loop: Optional[asyncio.AbstractEventLoop] = None
notify_lock: Optional[asyncio.Lock] = None
central_connected = False


def build_response_from_override(request: Dict[str, Any]) -> tuple[Optional[Dict[str, Any]], Dict[str, Any]]:
    override = console_state.consume_override_for(request.get("command", ""))
    if override:
        return simulator.build_override_response(request, override), override

    preset = console_state.get_global_preset()
    if preset.get("mode") == "auto":
        return simulator.handle(request), preset

    return simulator.build_override_response(request, preset), preset


def control_payload(payload: Dict[str, Any]) -> Dict[str, Any]:
    action = payload.get("action")
    if action == "openPairingWindow":
        with simulator_lock:
            simulator.open_pairing_window(reset_binding=bool(payload.get("resetBinding", True)))
            snapshot = simulator.snapshot()
        logger.info("Pairing window reopened for %ss", PAIRING_WINDOW_SECONDS)
        return {"ok": True, "simulator": snapshot}
    if action == "authorizeSimulator":
        with simulator_lock:
            simulator.bound = True
            simulator.authorized = True
            simulator.pairing_ready = False
            simulator.challenge_sessions = {}
            simulator.apply_vehicle_delta({"authorization": "已授权"})
            snapshot = simulator.snapshot()
        notified = push_device_status_notify()
        return {"ok": True, "simulator": snapshot, "notified": notified}
    if action == "setResponseMode":
        mode = console_state.set_global_mode(str(payload.get("mode") or "auto"))
        return {"ok": True, "mode": mode}
    if action == "queueOverride":
        override = {
            "command": str(payload.get("command") or ""),
            "code": int(payload.get("code", 0) or 0),
            "message": str(payload.get("message") or ""),
            "responseType": str(payload.get("responseType") or "response"),
            "event": str(payload.get("event") or ""),
            "delayMs": int(payload.get("delayMs", 0) or 0),
            "dropResponse": bool(payload.get("dropResponse")),
            "applyVehicleDelta": bool(payload.get("applyVehicleDelta")),
            "payload": ensure_json_object(payload.get("payload")),
            "vehicleDelta": ensure_json_object(payload.get("vehicleDelta")),
        }
        console_state.queue_override(override)
        return {"ok": True, "nextOverride": override}
    if action == "clearOverride":
        console_state.queue_override(None)
        return {"ok": True}
    if action == "updateSimulator":
        with simulator_lock:
            snapshot = simulator.update_runtime(payload)
        return {"ok": True, "simulator": snapshot}
    if action == "resetSimulator":
        with simulator_lock:
            simulator.reset()
            snapshot = simulator.snapshot()
        return {"ok": True, "simulator": snapshot}
    if action == "clearLogs":
        console_state.clear_logs()
        return {"ok": True}
    raise ValueError("未知控制动作")


class SimulatorHttpHandler(BaseHTTPRequestHandler):
    server_version = "BluetoothMiniSim/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        if args and str(args[0]).startswith("GET /api/dashboard"):
            return
        logger.info("WEB " + format, *args)

    def _send_json(self, body: Dict[str, Any], status: int = 200) -> None:
        encoded = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(encoded)

    def _send_file(self, file_path: Path, content_type: str) -> None:
        if not file_path.exists():
            self.send_error(404)
            return
        content = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/health":
            self._send_json({"ok": True, "service": "ble-sim"})
            return
        if parsed.path == "/api/dashboard":
            with simulator_lock:
                body = console_state.snapshot(simulator)
            self._send_json(body)
            return
        if parsed.path in {"/", "/index.html"}:
            self._send_file(CONSOLE_INDEX_FILE, "text/html; charset=utf-8")
            return
        self.send_error(404)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/api/control":
            self.send_error(404)
            return

        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8") or "{}")
            response = control_payload(payload)
            self._send_json(response)
        except Exception as exc:
            self._send_json({"ok": False, "message": str(exc)}, status=400)


def start_http_server() -> ThreadingHTTPServer:
    global ACTIVE_WEB_PORT
    if not CONSOLE_INDEX_FILE.exists():
        raise FileNotFoundError(f"未找到控制台页面: {CONSOLE_INDEX_FILE}")
    last_error: Optional[Exception] = None
    for port in range(WEB_PORT, WEB_PORT + max(WEB_PORT_RANGE, 1)):
        try:
            service = ThreadingHTTPServer((WEB_HOST, port), SimulatorHttpHandler)
            ACTIVE_WEB_PORT = port
            thread = threading.Thread(target=service.serve_forever, daemon=True)
            thread.start()
            logger.info("Web console: http://%s:%s/", WEB_HOST, port)
            return service
        except OSError as exc:
            last_error = exc
            logger.warning("Web console port %s occupied, trying next port", port)
    raise RuntimeError(f"未找到可用 Web 端口，起始端口 {WEB_PORT}: {last_error}")


def resolve_characteristic(characteristic: Any, fallback_uuid: str) -> Optional[BlessGATTCharacteristic]:
    if hasattr(characteristic, "value"):
        return characteristic
    if server is None:
        return None
    characteristic_uuid = str(characteristic or fallback_uuid)
    return server.get_characteristic(characteristic_uuid)


def read_request(characteristic: Any, **_kwargs) -> bytearray:
    resolved = resolve_characteristic(characteristic, NOTIFY_UUID)
    if resolved is None:
        return bytearray()
    value = resolved.value
    if value is None:
        return bytearray()
    return value


def notify_payload(response: Dict[str, Any]) -> bytearray:
    return bytearray(build_frame(response))


async def send_notification_frame(frame: bytes, label: str, delay_ms: int = 0) -> bool:
    if delay_ms > 0:
        await asyncio.sleep(delay_ms / 1000)
    if server is None:
        return False

    if notify_lock is None:
        return False

    async with notify_lock:
        notify_char = server.get_characteristic(NOTIFY_UUID)
        for offset in range(0, len(frame), NOTIFY_CHUNK_SIZE):
            chunk = frame[offset:offset + NOTIFY_CHUNK_SIZE]
            accepted = False
            for _ in range(NOTIFY_RETRY_LIMIT):
                notify_char.value = bytearray(chunk)
                if server.update_value(SERVICE_UUID, NOTIFY_UUID):
                    accepted = True
                    break
                await asyncio.sleep(NOTIFY_RETRY_INTERVAL_SECONDS)
            if not accepted:
                logger.error("TX notify queue timeout label=%s offset=%s", label, offset)
                return False
            if NOTIFY_CHUNK_INTERVAL_SECONDS > 0 and offset + len(chunk) < len(frame):
                await asyncio.sleep(NOTIFY_CHUNK_INTERVAL_SECONDS)

    logger.info("TX notify complete label=%s bytes=%s chunks=%s", label, len(frame), (len(frame) + NOTIFY_CHUNK_SIZE - 1) // NOTIFY_CHUNK_SIZE)
    return True


def schedule_notification(frame: bytes, label: str, delay_ms: int = 0) -> bool:
    if runtime_loop is None or server is None or runtime_loop.is_closed():
        return False

    def enqueue() -> None:
        async def send_safely() -> None:
            try:
                await send_notification_frame(frame, label, delay_ms)
            except Exception:
                logger.exception("TX notify failed label=%s", label)

        asyncio.create_task(send_safely())

    runtime_loop.call_soon_threadsafe(enqueue)
    return True


def push_device_status_notify() -> bool:
    if server is None or not central_connected:
        return False
    packet = {
        "type": "notify",
        "command": "device.status",
        "commandCode": COMMANDS["device.status"]["messageType"],
        "subCommand": COMMANDS["device.status"]["subCommand"],
        "code": 0,
        "seq": 0,
        "payload": {"battery": 87, "rssi": -52, "lockState": simulator.state["lockState"]},
        "vehicleDelta": {
            key: simulator.state.get(key)
            for key in ["ambientOn", "ambientBrightness", "ambientMode", "ambientColor", "speakerStatus", "speakerVolume", "authorization"]
        },
        "event": "device.status",
        "message": "状态主动上报",
    }
    frame = build_frame(packet)
    queued = schedule_notification(frame, "device.status")
    if not queued:
        return False
    console_state.log_tx(packet, frame.hex().upper())
    logger.info("TX notify device.status authorization=%s", simulator.state.get("authorization"))
    return True


def iter_frames(chunk: bytes) -> List[bytes]:
    global rx_buffer, rx_buffer_updated_at
    frames: List[bytes] = []
    current_time = time.monotonic()
    if rx_buffer and current_time - rx_buffer_updated_at > RX_FRAGMENT_TTL_SECONDS:
        logger.warning("RX stale fragment buffer reset bytes=%s", len(rx_buffer))
        rx_buffer.clear()
    rx_buffer.extend(chunk)
    rx_buffer_updated_at = current_time

    while True:
        request_index = rx_buffer.find(bytes([REQUEST_SOF]))
        response_index = rx_buffer.find(bytes([RESPONSE_SOF]))
        candidates = [index for index in (request_index, response_index) if index >= 0]
        sof_index = min(candidates) if candidates else -1
        if sof_index < 0:
            rx_buffer.clear()
            break
        if sof_index > 0:
            del rx_buffer[:sof_index]
        if len(rx_buffer) < FRAME_OVERHEAD:
            break

        if len(rx_buffer) < FRAME_HEADER_SIZE:
            break
        payload_length = int.from_bytes(bytes(rx_buffer[9:11]), "big")
        if payload_length > MAX_FRAME_PAYLOAD_SIZE:
            del rx_buffer[0]
            continue
        total_length = FRAME_OVERHEAD + payload_length
        if len(rx_buffer) < total_length:
            break

        frame = bytes(rx_buffer[:total_length])
        del rx_buffer[:total_length]
        frames.append(frame)

    if not rx_buffer:
        rx_buffer_updated_at = 0.0
    return frames


def write_request(characteristic: Any, value: Any, **_kwargs) -> None:
    global server
    resolved = resolve_characteristic(characteristic, WRITE_UUID)
    if resolved is not None:
        resolved.value = value
    if isinstance(value, bytearray):
        raw = bytes(value)
    elif isinstance(value, bytes):
        raw = value
    else:
        raw = bytes(value)

    logger.info("BLE write chunk bytes=%s hex=%s", len(raw), raw.hex().upper())
    frames = iter_frames(raw)
    if not frames:
        return

    for frame in frames:
        frame_hex = frame.hex().upper()
        try:
            request = decode_frame(frame)
        except Exception as exc:
            logger.error("RX invalid frame: %s", exc)
            console_state.log_invalid_frame(frame_hex, str(exc))
            continue

        console_state.log_rx(request, frame_hex)
        logger.info("RX command=%s seq=%s payload=%s", request.get("command"), request.get("seq"), request.get("payload"))
        with simulator_lock:
            response, response_rule = build_response_from_override(request)
        if response is None:
            logger.info("TX dropped command=%s seq=%s", request.get("command"), request.get("seq"))
            console_state.log_drop(request, "已按当前策略丢弃回包")
            continue

        delay_ms = int(response_rule.get("delayMs", 0) or 0)
        response_frame = build_frame(response)
        response_hex = response_frame.hex().upper()
        logger.info("TX code=%s vehicleDelta=%s", response.get("code"), response.get("vehicleDelta"))
        console_state.log_tx(response, response_hex)

        if not schedule_notification(response_frame, response.get("command", "response"), delay_ms):
            logger.error("TX response could not be queued command=%s", response.get("command"))


def terminate_other_simulator_instances() -> List[int]:
    current_pid = os.getpid()
    script_name = "tools/ble_hardware_simulator.py"
    terminated: List[int] = []
    try:
        result = subprocess.run(
            ["ps", "-ax", "-o", "pid=", "-o", "command="],
            capture_output=True,
            text=True,
            check=True,
        )
    except Exception as exc:
        logger.warning("Failed to inspect existing simulator processes: %s", exc)
        return terminated

    for raw_line in result.stdout.splitlines():
        line = raw_line.strip()
        if not line or script_name not in line:
            continue
        parts = line.split(None, 1)
        if len(parts) < 2:
            continue
        command_parts = parts[1].split()
        executable = Path(command_parts[0]).name.lower() if command_parts else ""
        is_python_process = executable.startswith("python")
        is_simulator_process = any(token.endswith(script_name) for token in command_parts[1:])
        if not is_python_process or not is_simulator_process:
            continue
        try:
            pid = int(parts[0])
        except ValueError:
            continue
        if pid == current_pid:
            continue
        try:
            os.kill(pid, signal.SIGTERM)
            terminated.append(pid)
        except ProcessLookupError:
            continue
        except Exception as exc:
            logger.warning("Failed to terminate simulator pid=%s: %s", pid, exc)
    return terminated


async def run() -> None:
    global server, http_server, runtime_loop, notify_lock, central_connected, rx_buffer, rx_buffer_updated_at
    terminated_pids = terminate_other_simulator_instances()
    if terminated_pids:
        time.sleep(0.3)
    loop = asyncio.get_running_loop()
    runtime_loop = loop
    notify_lock = asyncio.Lock()
    central_connected = False
    stop_event.clear()
    server = BlessServer(name=DEVICE_NAME, loop=loop)
    server.read_request_func = read_request
    server.write_request_func = write_request

    await server.add_new_service(SERVICE_UUID)

    await server.add_new_characteristic(
        SERVICE_UUID,
        WRITE_UUID,
        GATTCharacteristicProperties.write,
        None,
        GATTAttributePermissions.writeable,
    )

    await server.add_new_characteristic(
        SERVICE_UUID,
        NOTIFY_UUID,
        GATTCharacteristicProperties.notify,
        None,
        GATTAttributePermissions.readable,
    )

    await server.start()
    http_server = start_http_server()
    if terminated_pids:
        logger.info("Terminated stale simulator instances: %s", terminated_pids)
    logger.info("BLE simulator started")
    logger.info("Log file: %s", LOG_FILE)
    logger.info("Device name: %s", DEVICE_NAME)
    logger.info("Service UUID: %s", SERVICE_UUID)
    logger.info("Write UUID: %s", WRITE_UUID)
    logger.info("Notify UUID: %s", NOTIFY_UUID)
    logger.info("Bind authentication: challenge proof with local device secret")
    logger.info("Login token: %s", MASTER_TOKEN)
    logger.info("Protocol: v1.2 cloud-style frame with big-endian LEN and SUM16")
    logger.info("Notify chunk size: %s bytes", NOTIFY_CHUNK_SIZE)
    logger.info("Waiting for mobile app to connect...")

    while not stop_event.is_set():
        connected_now = bool(await server.is_connected())
        if connected_now != central_connected:
            central_connected = connected_now
            rx_buffer.clear()
            rx_buffer_updated_at = 0.0
            if connected_now:
                with simulator_lock:
                    if not simulator.bound:
                        simulator.open_pairing_window()
                logger.info("Mobile subscribed; pairing window is open for %ss", PAIRING_WINDOW_SECONDS)
            else:
                logger.info("Mobile disconnected")
        await asyncio.sleep(0.2)

    if http_server is not None:
        http_server.shutdown()
        http_server.server_close()

    await server.stop()
    runtime_loop = None
    notify_lock = None
    central_connected = False


def main() -> None:
    def handle_stop(*_args: Any) -> None:
        stop_event.set()

    signal.signal(signal.SIGINT, handle_stop)
    signal.signal(signal.SIGTERM, handle_stop)
    asyncio.run(run())


if __name__ == "__main__":
    main()
