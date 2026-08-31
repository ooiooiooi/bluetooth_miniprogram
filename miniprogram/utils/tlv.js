const FIELD_DEFS = {
  timestamp: { tag: 0x01, kind: "uint64" },
  token: { tag: 0x02, kind: "string" },
  key: { tag: 0x03, kind: "string" },
  deviceId: { tag: 0x04, kind: "string" },
  deviceName: { tag: 0x05, kind: "string" },
  authorization: { tag: 0x06, kind: "string" },
  masterToken: { tag: 0x07, kind: "string" },
  battery: { tag: 0x08, kind: "uint8" },
  rssi: { tag: 0x09, kind: "int16" },
  lockState: { tag: 0x0A, kind: "string" },
  mode: { tag: 0x10, kind: "string" },
  hex: { tag: 0x11, kind: "string" },
  value: { tag: 0x12, kind: "uint8" },
  enabled: { tag: 0x13, kind: "bool" },
  zone: { tag: 0x14, kind: "string" },
  rule: { tag: 0x15, kind: "string" },
  state: { tag: 0x16, kind: "bool" },
  text: { tag: 0x20, kind: "string" },
  preset: { tag: 0x21, kind: "string" },
  volume: { tag: 0x22, kind: "uint8" },
  templateId: { tag: 0x23, kind: "string" },
  templateName: { tag: 0x24, kind: "string" },
  content: { tag: 0x25, kind: "string" },
  soundId: { tag: 0x26, kind: "string" },
  soundName: { tag: 0x27, kind: "string" },
  fileName: { tag: 0x28, kind: "string" },
  source: { tag: 0x29, kind: "string" },
  live: { tag: 0x2A, kind: "bool" },
  playerName: { tag: 0x2B, kind: "string" },
  speakerStatus: { tag: 0x2D, kind: "string" },
  ambientOn: { tag: 0x2E, kind: "bool" },
  ambientBrightness: { tag: 0x2F, kind: "uint8" },
  ambientMode: { tag: 0x30, kind: "string" },
  ambientColor: { tag: 0x31, kind: "string" },
  ambientZone: { tag: 0x32, kind: "string" },
  speakerVolume: { tag: 0x33, kind: "uint8" },
  selectedVoiceTemplateId: { tag: 0x34, kind: "string" },
  customVoiceContent: { tag: 0x35, kind: "string" },
  recentSpeakerPreset: { tag: 0x36, kind: "string" },
  voiceModuleEnabled: { tag: 0x37, kind: "bool" },
  ambientLinkage: { tag: 0x38, kind: "json" },
  voiceRules: { tag: 0x39, kind: "json" },
  speakerSound: { tag: 0x3A, kind: "json" },
  purpose: { tag: 0x3B, kind: "string" },
  challengeId: { tag: 0x3C, kind: "string" },
  deviceNonce: { tag: 0x3D, kind: "string" },
  clientNonce: { tag: 0x3E, kind: "string" },
  proof: { tag: 0x3F, kind: "string" },
  authMode: { tag: 0x40, kind: "string" },
  pairingReady: { tag: 0x41, kind: "bool" },
  size: { tag: 0x42, kind: "uint32" },
  checksum: { tag: 0x43, kind: "string" },
  chunkSize: { tag: 0x44, kind: "uint16" },
  sessionId: { tag: 0x45, kind: "uint16" },
  offset: { tag: 0x46, kind: "uint32" },
  data: { tag: 0x47, kind: "string" },
  proximityUnlockEnabled: { tag: 0x48, kind: "bool" },
  unlockPulseMs: { tag: 0x49, kind: "uint16" },
  unlockRepeatIntervalMs: { tag: 0x4A, kind: "uint16" },
  unlockRepeatCount: { tag: 0x4B, kind: "uint8" },
  lockPulseMs: { tag: 0x4C, kind: "uint16" },
  lockRepeatIntervalMs: { tag: 0x4D, kind: "uint16" },
  lockRepeatCount: { tag: 0x4E, kind: "uint8" },
  lockActionDelayMs: { tag: 0x4F, kind: "uint16" },
  connectionDistance: { tag: 0x50, kind: "uint8" },
  unlockDistance: { tag: 0x51, kind: "uint8" },
  lockDistance: { tag: 0x52, kind: "uint8" },
}

const TAG_TO_FIELD = {}
Object.keys(FIELD_DEFS).forEach(name => {
  TAG_TO_FIELD[FIELD_DEFS[name].tag] = name
})

function encodeUtf8Strict(name, text) {
  const bytes = []
  for (let i = 0; i < text.length; i++) {
    const codePoint = text.codePointAt(i)
    if (codePoint >= 0xD800 && codePoint <= 0xDFFF) {
      throw new Error(`UTF-8 字段编码非法: ${name}`)
    }
    if (codePoint > 0xFFFF) i++
    if (codePoint <= 0x7F) bytes.push(codePoint)
    else if (codePoint <= 0x7FF) bytes.push(0xC0 | (codePoint >> 6), 0x80 | (codePoint & 0x3F))
    else if (codePoint <= 0xFFFF) bytes.push(0xE0 | (codePoint >> 12), 0x80 | ((codePoint >> 6) & 0x3F), 0x80 | (codePoint & 0x3F))
    else bytes.push(0xF0 | (codePoint >> 18), 0x80 | ((codePoint >> 12) & 0x3F), 0x80 | ((codePoint >> 6) & 0x3F), 0x80 | (codePoint & 0x3F))
  }
  return bytes
}

function encodeFieldValue(name, value) {
  const def = FIELD_DEFS[name]
  if (!def) return null

  if (def.kind === 'string') {
    if (typeof value !== 'string') throw new Error(`字符串字段类型错误: ${name}`)
    return encodeUtf8Strict(name, value)
  }

  const integerRanges = {
    uint8: [0, 0xFF],
    int8: [-0x80, 0x7F],
    uint16: [0, 0xFFFF],
    int16: [-0x8000, 0x7FFF],
    uint32: [0, 0xFFFFFFFF],
    int32: [-0x80000000, 0x7FFFFFFF],
    uint64: [0, Number.MAX_SAFE_INTEGER]
  }
  if (integerRanges[def.kind]) {
    const num = Number(value)
    const [min, max] = integerRanges[def.kind]
    if (!Number.isSafeInteger(num) || num < min || num > max) {
      throw new Error(`字段数值越界: ${name}`)
    }
  }

  if (def.kind === 'uint8' || def.kind === 'int8') {
    return [Number(value) & 0xff]
  }

  if (def.kind === 'uint16' || def.kind === 'int16') {
    const num = Number(value)
    return [(num >> 8) & 0xff, num & 0xff]
  }

  if (def.kind === 'uint32' || def.kind === 'int32') {
    const num = Number(value)
    return [(num >> 24) & 0xff, (num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff]
  }

  if (def.kind === 'uint64') {
    let big = BigInt(value)
    const bytes = []
    for (let i = 7; i >= 0; i--) {
      bytes[i] = Number(big & 0xffn)
      big = big >> 8n
    }
    return bytes
  }

  if (def.kind === 'bool') {
    if (typeof value !== 'boolean') throw new Error(`布尔字段类型错误: ${name}`)
    return [value ? 1 : 0]
  }

  if (def.kind === 'json') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`JSON 字段类型错误: ${name}`)
    }
    let text = ''
    try {
      text = JSON.stringify(value)
    } catch (error) {
      throw new Error(`JSON 字段编码非法: ${name}`)
    }
    return encodeUtf8Strict(name, text)
  }

  return []
}

function decodeFieldValue(name, bytes) {
  const def = FIELD_DEFS[name]
  if (!def) return null

  const fixedLengths = {
    uint8: 1,
    int8: 1,
    bool: 1,
    uint16: 2,
    int16: 2,
    uint32: 4,
    int32: 4,
    uint64: 8
  }
  if (fixedLengths[def.kind] && bytes.length !== fixedLengths[def.kind]) {
    throw new Error(`字段字节长度错误: ${name}`)
  }

  if (def.kind === 'string' || def.kind === 'json') {
    let text = ''
    let i = 0
    while (i < bytes.length) {
      const c = bytes[i++]
      if (c < 0x80) {
        text += String.fromCharCode(c)
        continue
      }
      let continuationCount = 0
      let codePoint = 0
      let minimumCodePoint = 0
      if ((c & 0xE0) === 0xC0) {
        continuationCount = 1
        codePoint = c & 0x1F
        minimumCodePoint = 0x80
      } else if ((c & 0xF0) === 0xE0) {
        continuationCount = 2
        codePoint = c & 0x0F
        minimumCodePoint = 0x800
      } else if ((c & 0xF8) === 0xF0) {
        continuationCount = 3
        codePoint = c & 0x07
        minimumCodePoint = 0x10000
      } else {
        throw new Error(`UTF-8 字段编码非法: ${name}`)
      }
      if (i + continuationCount > bytes.length) throw new Error(`UTF-8 字段不完整: ${name}`)
      for (let index = 0; index < continuationCount; index += 1) {
        const next = bytes[i++]
        if ((next & 0xC0) !== 0x80) throw new Error(`UTF-8 字段编码非法: ${name}`)
        codePoint = (codePoint << 6) | (next & 0x3F)
      }
      if (codePoint < minimumCodePoint || (codePoint >= 0xD800 && codePoint <= 0xDFFF)) {
        throw new Error(`UTF-8 字段编码非法: ${name}`)
      }
      if (codePoint <= 0xFFFF) {
        text += String.fromCharCode(codePoint)
      } else if (codePoint <= 0x10FFFF) {
        const adjusted = codePoint - 0x10000
        text += String.fromCharCode(0xD800 + (adjusted >> 10), 0xDC00 + (adjusted & 0x3FF))
      } else {
        throw new Error(`UTF-8 字段编码非法: ${name}`)
      }
    }
    if (def.kind === 'json') {
      try {
        return JSON.parse(text)
      } catch (error) {
        throw new Error(`JSON 字段编码非法: ${name}`)
      }
    }
    return text
  }

  if (def.kind === 'uint8' || def.kind === 'int8') {
    const value = bytes[0] || 0
    return def.kind === 'int8' && value >= 0x80 ? value - 0x100 : value
  }

  if (def.kind === 'uint16' || def.kind === 'int16') {
    const value = ((bytes[0] || 0) << 8) | (bytes[1] || 0)
    return def.kind === 'int16' && value >= 0x8000 ? value - 0x10000 : value
  }

  if (def.kind === 'uint32' || def.kind === 'int32') {
    const value = ((bytes[0] || 0) << 24 | (bytes[1] || 0) << 16 | (bytes[2] || 0) << 8 | (bytes[3] || 0)) >>> 0
    return def.kind === 'int32' && value >= 0x80000000 ? value - 0x100000000 : value
  }

  if (def.kind === 'uint64') {
    let big = 0n
    for (let i = 0; i < 8; i++) {
      big = (big << 8n) | BigInt(bytes[i] || 0)
    }
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`字段数值越界: ${name}`)
    return Number(big)
  }

  if (def.kind === 'bool') {
    if (bytes[0] !== 0 && bytes[0] !== 1) throw new Error(`布尔字段编码非法: ${name}`)
    return bytes[0] !== 0
  }

  return null
}

function encodeTlvField(name, value) {
  if (value === undefined || value === null) return []
  const def = FIELD_DEFS[name]
  if (!def) return []
  const encoded = encodeFieldValue(name, value)
  if (!encoded || encoded.length > 255) return []
  return [def.tag, encoded.length, ...encoded]
}

function decodeTlv(rawBytes) {
  const result = {}
  let offset = 0
  while (offset + 2 <= rawBytes.length) {
    const tag = rawBytes[offset]
    const len = rawBytes[offset + 1]
    if (offset + 2 + len > rawBytes.length) {
      throw new Error('TLV 字段长度非法')
    }
    const valBytes = rawBytes.slice(offset + 2, offset + 2 + len)
    const name = TAG_TO_FIELD[tag]
    if (name) {
      result[name] = decodeFieldValue(name, valBytes)
    }
    offset += 2 + len
  }
  if (offset !== rawBytes.length) throw new Error('TLV 载荷存在尾随字节')
  return result
}

module.exports = {
  encodeTlvField,
  decodeTlv,
  encodeFieldValue,
  decodeFieldValue,
  FIELD_DEFS
}
