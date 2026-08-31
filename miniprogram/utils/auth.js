const XTEA_DELTA = 0x9e3779b9
const BLOCK_BYTES = 8
let nonceCounter = 0

function normalizeHex(value = '') {
  return String(value || '').replace(/[^0-9a-f]/gi, '').toUpperCase()
}

function textToUtf8Bytes(text = '') {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(String(text))
  }

  const bytes = []
  const input = String(text)
  for (let index = 0; index < input.length; index += 1) {
    let codePoint = input.codePointAt(index)
    if (codePoint > 0xffff) {
      index += 1
    }

    if (codePoint <= 0x7f) {
      bytes.push(codePoint)
    } else if (codePoint <= 0x7ff) {
      bytes.push(
        0xc0 | (codePoint >> 6),
        0x80 | (codePoint & 0x3f)
      )
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      )
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      )
    }
  }

  return new Uint8Array(bytes)
}

function bytesToUint32(bytes, offset = 0) {
  return (
    ((bytes[offset] || 0) << 24) |
    ((bytes[offset + 1] || 0) << 16) |
    ((bytes[offset + 2] || 0) << 8) |
    (bytes[offset + 3] || 0)
  ) >>> 0
}

function uint32ToBytes(value) {
  return new Uint8Array([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff
  ])
}

function uint32ToHex(value) {
  return value.toString(16).toUpperCase().padStart(8, '0')
}

function hexToBytes(secretHex) {
  const normalized = normalizeHex(secretHex)
  if (normalized.length !== 32) {
    throw new Error('鉴权密钥必须为 16 字节 HEX')
  }
  return new Uint8Array(normalized.match(/.{2}/g).map((item) => Number.parseInt(item, 16)))
}

function xteaEncryptBlock(v0, v1, keyWords) {
  let left = v0 >>> 0
  let right = v1 >>> 0
  let sum = 0

  for (let round = 0; round < 32; round += 1) {
    left = (left + ((((right << 4) >>> 0) ^ (right >>> 5)) + right ^ (sum + keyWords[sum & 3]))) >>> 0
    sum = (sum + XTEA_DELTA) >>> 0
    right = (right + ((((left << 4) >>> 0) ^ (left >>> 5)) + left ^ (sum + keyWords[(sum >>> 11) & 3]))) >>> 0
  }

  return new Uint8Array([
    ...Array.from(uint32ToBytes(left)),
    ...Array.from(uint32ToBytes(right))
  ])
}

function buildCtrBlock(meta, blockIndex, seed) {
  const deviceType = (meta.deviceType || 0) & 0xff
  const vendorCode = (meta.vendorCode || 0) & 0xff
  const commandCode = (meta.commandCode || 0) & 0xff
  const word0 = ((deviceType << 24) | (vendorCode << 16) | (commandCode << 8)) >>> 0
  const word1 = (((seed & 0xff) << 24) | (blockIndex & 0x00ffffff)) >>> 0
  return new Uint8Array([
    ...Array.from(uint32ToBytes(word0)),
    ...Array.from(uint32ToBytes(word1))
  ])
}

function xteaCtrTransform(payloadBytes, meta, seed, secretHex) {
  const keyBytes = hexToBytes(secretHex)
  const keyWords = [
    bytesToUint32(keyBytes, 0),
    bytesToUint32(keyBytes, 4),
    bytesToUint32(keyBytes, 8),
    bytesToUint32(keyBytes, 12)
  ]
  const output = new Uint8Array(payloadBytes.length)

  for (let offset = 0; offset < payloadBytes.length; offset += BLOCK_BYTES) {
    const blockIndex = Math.floor(offset / BLOCK_BYTES)
    const counter = buildCtrBlock(meta, blockIndex, seed)
    const keystream = xteaEncryptBlock(
      bytesToUint32(counter, 0),
      bytesToUint32(counter, 4),
      keyWords
    )
    const blockSize = Math.min(BLOCK_BYTES, payloadBytes.length - offset)
    for (let index = 0; index < blockSize; index += 1) {
      output[offset + index] = payloadBytes[offset + index] ^ keystream[index]
    }
  }
  return output
}

function buildProofSource({
  purpose = '',
  deviceId = '',
  challengeId = '',
  deviceNonce = '',
  clientNonce = '',
  timestamp = 0
} = {}) {
  return [
    String(purpose || ''),
    String(deviceId || ''),
    String(challengeId || ''),
    String(deviceNonce || ''),
    String(clientNonce || ''),
    String(timestamp || 0)
  ].join('|')
}

function computeAuthProof(secretHex, meta = {}) {
  const keyBytes = hexToBytes(secretHex)
  const keyWords = [
    bytesToUint32(keyBytes, 0),
    bytesToUint32(keyBytes, 4),
    bytesToUint32(keyBytes, 8),
    bytesToUint32(keyBytes, 12)
  ]
  const source = textToUtf8Bytes(buildProofSource(meta))
  const paddedSize = Math.max(BLOCK_BYTES, Math.ceil(source.length / BLOCK_BYTES) * BLOCK_BYTES)
  const padded = new Uint8Array(paddedSize)
  padded.set(source)

  let stateLeft = keyWords[2] >>> 0
  let stateRight = keyWords[3] >>> 0

  for (let offset = 0; offset < padded.length; offset += BLOCK_BYTES) {
    const mixedLeft = (bytesToUint32(padded, offset) ^ stateLeft) >>> 0
    const mixedRight = (bytesToUint32(padded, offset + 4) ^ stateRight) >>> 0
    const encrypted = xteaEncryptBlock(mixedLeft, mixedRight, keyWords)
    stateLeft = bytesToUint32(encrypted, 0)
    stateRight = bytesToUint32(encrypted, 4)
  }

  return `${uint32ToHex(stateLeft)}${uint32ToHex(stateRight)}`
}

function createClientNonce() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    const randomBytes = new Uint8Array(8)
    globalThis.crypto.getRandomValues(randomBytes)
    return Array.from(randomBytes).map((value) => value.toString(16).padStart(2, '0')).join('').toUpperCase()
  }

  nonceCounter = (nonceCounter + 1) & 0xFFFF
  const timeHex = Date.now().toString(16).toUpperCase().padStart(12, '0')
  const entropy = (Math.floor(Math.random() * 0x100000000) ^ nonceCounter) >>> 0
  return `${timeHex}${entropy.toString(16).toUpperCase().padStart(8, '0')}`.slice(-16)
}

module.exports = {
  computeAuthProof,
  createClientNonce,
  xteaCtrTransform
}
