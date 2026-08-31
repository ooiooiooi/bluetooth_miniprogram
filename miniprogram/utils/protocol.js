const { COMMANDS, getCommandMeta, getCommandByWire, STATUS_CODES } = require('./commands')
const { encodeFieldValue, decodeFieldValue } = require('./tlv')
const { xteaCtrTransform } = require('./auth')

const REQUEST_SOF = 0xEF
const RESPONSE_SOF = 0xFE
const DEVICE_IDENTIFIER = [0x00, 0x00, 0x00]
const DEVICE_TYPE = 0x01
const VENDOR_CODE = 0x01
const FRAME_HEADER_SIZE = 11
const FRAME_OVERHEAD = 13
const MAX_FRAME_PAYLOAD_SIZE = 4096

let sequence = 1
let encryptionSeedCursor = ((Date.now() ^ Math.floor(Math.random() * 0x100000000)) >>> 0) & 0xFF

function nextSequence() {
  const current = sequence
  sequence = sequence >= 0xFFFF ? 1 : sequence + 1
  return current
}

function nextEncryptionSeed() {
  let entropy = Math.floor(Math.random() * 128)
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    const randomBytes = new Uint8Array(1)
    globalThis.crypto.getRandomValues(randomBytes)
    entropy = randomBytes[0] & 0x7F
  }
  encryptionSeedCursor = (encryptionSeedCursor + entropy + 1) & 0xFF
  if (encryptionSeedCursor === 0) encryptionSeedCursor = 1
  return encryptionSeedCursor
}

function validateEncryptionMeta(encryptionType, encryptionSeed = 0) {
  if (encryptionType !== 0 && encryptionType !== 1) {
    throw new Error(`不支持的加密类型: ${encryptionType}`)
  }
  if (encryptionType === 0 && encryptionSeed !== 0) {
    throw new Error('明文帧的EncSeed必须为0')
  }
  if (encryptionType === 1 && (!Number.isInteger(encryptionSeed) || encryptionSeed < 1 || encryptionSeed > 0xFF)) {
    throw new Error('加密帧必须使用1到255的EncSeed')
  }
}

function getDefaultVehicleState() {
  return {
    lockState: 'unknown',
    ambientOn: null,
    ambientMode: '',
    ambientColor: '',
    ambientBrightness: null,
    ambientZone: '',
    ambientLinkage: {},
    speakerStatus: '未知',
    recentSpeakerPreset: '',
    voiceModuleEnabled: null,
    speakerVolume: null,
    selectedVoiceTemplateId: '',
    customVoiceContent: '',
    speakerSound: {},
    voiceRules: {},
    latency: '',
    authorization: '待连接'
  }
}

function mergeVehicleState(baseState = {}, vehicleDelta = {}) {
  const merged = Object.assign({}, getDefaultVehicleState(), baseState, vehicleDelta)
  if (vehicleDelta.ambientLinkage && typeof vehicleDelta.ambientLinkage === 'object') {
    const previousLinkage = baseState.ambientLinkage && typeof baseState.ambientLinkage === 'object'
      ? baseState.ambientLinkage
      : {}
    merged.ambientLinkage = Object.assign({}, previousLinkage)
    Object.keys(vehicleDelta.ambientLinkage).forEach((rule) => {
      merged.ambientLinkage[rule] = Object.assign(
        {}, previousLinkage[rule] || {}, vehicleDelta.ambientLinkage[rule] || {}
      )
    })
  }
  return merged
}

const RESPONSE_PAYLOAD_FIELDS = {
  'auth.challenge': ['challengeId', 'deviceNonce', 'authMode', 'pairingReady'],
  'system.ping': ['battery', 'rssi', 'lockState'],
  'device.status': ['battery', 'rssi', 'lockState'],
  'proximity.config': [
    'proximityUnlockEnabled', 'unlockPulseMs', 'unlockRepeatIntervalMs', 'unlockRepeatCount',
    'lockPulseMs', 'lockRepeatIntervalMs', 'lockRepeatCount', 'lockActionDelayMs',
    'connectionDistance', 'unlockDistance', 'lockDistance'
  ],
  'data.start': ['sessionId', 'chunkSize']
}

const REQUEST_PAYLOAD_FIELDS = {
  'auth.challenge': ['purpose', 'timestamp'],
  'auth.bind': ['deviceId', 'deviceName', 'challengeId', 'clientNonce', 'proof', 'timestamp'],
  'auth.login': ['token', 'deviceId', 'challengeId', 'clientNonce', 'proof', 'timestamp'],
  'system.ping': [],
  'device.status': [],
  'vehicle.unlock': [],
  'vehicle.lock': [],
  'vehicle.find': [],
  'proximity.config': [
    'proximityUnlockEnabled', 'unlockPulseMs', 'unlockRepeatIntervalMs', 'unlockRepeatCount',
    'lockPulseMs', 'lockRepeatIntervalMs', 'lockRepeatCount', 'lockActionDelayMs',
    'connectionDistance', 'unlockDistance', 'lockDistance'
  ],
  'ambient.mode': ['mode', 'hex', 'value'],
  'ambient.color': ['hex'],
  'ambient.brightness': ['value'],
  'ambient.switch': ['enabled'],
  'ambient.zone': ['zone'],
  'ambient.linkage': ['ambientLinkage'],
  'speaker.play': ['text', 'preset', 'source', 'fileName', 'playerName', 'live'],
  'speaker.stop': [],
  'speaker.volume': ['volume'],
  'speaker.template': ['templateId', 'templateName', 'enabled'],
  'voice.module': ['enabled'],
  'voice.rule': ['templateId', 'rule', 'state'],
  'voice.content': ['templateId', 'content', 'templateName'],
  'speaker.sound': ['source', 'soundId', 'soundName', 'fileName', 'templateId'],
  'data.start': ['fileName', 'size', 'checksum', 'chunkSize'],
  'data.chunk': ['sessionId', 'offset', 'data'],
  'data.finish': ['sessionId', 'size', 'checksum']
}

const RESPONSE_DELTA_FIELDS = {
  'auth.bind': ['authorization', 'masterToken'],
  'auth.login': ['authorization'],
  'device.status': ['ambientOn', 'ambientBrightness', 'ambientMode', 'ambientColor', 'speakerStatus', 'speakerVolume', 'authorization'],
  'vehicle.unlock': ['lockState'],
  'vehicle.lock': ['lockState'],
  'vehicle.find': ['speakerStatus', 'recentSpeakerPreset'],
  'ambient.mode': ['ambientOn', 'ambientMode', 'ambientColor', 'ambientBrightness'],
  'ambient.color': ['ambientOn', 'ambientColor'],
  'ambient.brightness': ['ambientOn', 'ambientBrightness'],
  'ambient.switch': ['ambientOn'],
  'ambient.zone': ['ambientZone'],
  'ambient.linkage': ['ambientLinkage'],
  'speaker.play': ['speakerStatus', 'recentSpeakerPreset'],
  'speaker.stop': ['speakerStatus'],
  'speaker.volume': ['speakerVolume'],
  'speaker.template': ['selectedVoiceTemplateId', 'recentSpeakerPreset'],
  'voice.module': ['voiceModuleEnabled'],
  'voice.rule': ['voiceRules'],
  'voice.content': ['customVoiceContent', 'recentSpeakerPreset'],
  'speaker.sound': ['speakerSound']
}

function normalizeRequestPayload(commandName, payload = {}) {
  const nextPayload = Object.assign({}, payload || {})
  if (commandName === 'ambient.mode') {
    if (nextPayload.hex === undefined && nextPayload.color !== undefined) nextPayload.hex = nextPayload.color
    if (nextPayload.value === undefined && nextPayload.brightness !== undefined) nextPayload.value = nextPayload.brightness
  } else if (commandName === 'ambient.color') {
    if (nextPayload.hex === undefined && nextPayload.color !== undefined) nextPayload.hex = nextPayload.color
  } else if (commandName === 'ambient.brightness') {
    if (nextPayload.value === undefined && nextPayload.brightness !== undefined) nextPayload.value = nextPayload.brightness
  } else if (commandName === 'ambient.linkage') {
    if (nextPayload.ambientLinkage === undefined && nextPayload.smartLinkage !== undefined) {
      nextPayload.ambientLinkage = nextPayload.smartLinkage
    }
  } else if (commandName === 'voice.rule') {
    if (nextPayload.rule === undefined && nextPayload.ruleKey !== undefined) nextPayload.rule = nextPayload.ruleKey
    if (nextPayload.state === undefined && typeof nextPayload.enabled === 'boolean') nextPayload.state = nextPayload.enabled
  }
  return nextPayload
}

function hashDeviceIdentifier(value = '') {
  const input = String(value || '')
  let hash = 0x811C9D
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) & 0xFFFFFF
  }
  return [(hash >> 16) & 0xFF, (hash >> 8) & 0xFF, hash & 0xFF]
}

function resolveDeviceIdentifier(options = {}, config = {}) {
  const configured = options.deviceIdentifierHex || config.deviceIdentifierHex || ''
  const normalized = String(configured).replace(/[^0-9a-f]/gi, '')
  if (normalized.length === 6) {
    return normalized.match(/.{2}/g).map((part) => Number.parseInt(part, 16))
  }
  if (options.deviceId) return hashDeviceIdentifier(options.deviceId)
  return DEVICE_IDENTIFIER.slice()
}

function checksum16(data) {
  let sum = 0
  for (let index = 0; index < data.length; index += 1) sum += data[index]
  return sum & 0xFFFF
}

function bytesToHex(bytes) {
  return Array.from(bytes || []).map((value) => value.toString(16).padStart(2, '0')).join('').toUpperCase()
}

function encodeOrderedFields(fieldNames, values = {}) {
  const output = []
  fieldNames.forEach((name) => {
    if (values[name] === undefined || values[name] === null) {
      output.push(0)
      return
    }
    const encoded = encodeFieldValue(name, values[name]) || []
    if (encoded.length > 0xFF) throw new Error(`字段过长: ${name}`)
    output.push(encoded.length, ...encoded)
  })
  return output
}

function decodeOrderedFields(rawBytes, fieldNames, startOffset = 0) {
  const values = {}
  let offset = startOffset
  fieldNames.forEach((name) => {
    if (offset >= rawBytes.length) throw new Error(`载荷缺少字段: ${name}`)
    const length = rawBytes[offset]
    offset += 1
    if (offset + length > rawBytes.length) throw new Error(`字段长度非法: ${name}`)
    if (length > 0) values[name] = decodeFieldValue(name, rawBytes.slice(offset, offset + length))
    offset += length
  })
  if (offset !== rawBytes.length) throw new Error('载荷存在多余字节')
  return values
}

function transformPayload(payload, commandCode, encryptionType, encryptionSeed, encryptionKeyHex) {
  validateEncryptionMeta(encryptionType, encryptionSeed)
  if (encryptionType === ENCRYPTION_TYPES.none) return new Uint8Array(payload)
  if (String(encryptionKeyHex || '').replace(/[^0-9a-f]/gi, '').length !== 32) {
    throw new Error('加密模式缺少16字节设备密钥')
  }
  return xteaCtrTransform(
    new Uint8Array(payload),
    { deviceType: DEVICE_TYPE, vendorCode: VENDOR_CODE, commandCode },
    encryptionSeed,
    encryptionKeyHex
  )
}

function buildFrame(sof, deviceIdentifier, messageType, plainPayload, options = {}) {
  const encryptionType = options.encryptionType || 0
  const encryptionSeed = encryptionType === ENCRYPTION_TYPES.xteaCtr128
    ? (options.encryptionSeed === undefined ? nextEncryptionSeed() : options.encryptionSeed)
    : 0
  const cipherPayload = transformPayload(
    plainPayload, messageType, encryptionType, encryptionSeed, options.encryptionKeyHex || ''
  )
  if (cipherPayload.length > MAX_FRAME_PAYLOAD_SIZE) throw new Error('协议载荷超过4096字节')
  const withoutChecksum = [
    sof,
    ...deviceIdentifier,
    DEVICE_TYPE,
    VENDOR_CODE,
    messageType,
    encryptionType,
    encryptionSeed,
    (cipherPayload.length >> 8) & 0xFF,
    cipherPayload.length & 0xFF,
    ...Array.from(cipherPayload)
  ]
  const checksum = checksum16(withoutChecksum)
  return {
    frame: new Uint8Array([...withoutChecksum, (checksum >> 8) & 0xFF, checksum & 0xFF]),
    encryptionType,
    encryptionSeed
  }
}

function encodeCommand(commandKeyOrName, payload = {}, options = {}) {
  const command = getCommandMeta(commandKeyOrName)
  if (!command) throw new Error(`未知命令: ${String(commandKeyOrName || '')}`)
  if (command.name === 'device.status') throw new Error('设备状态上报不能由小程序主动请求')
  const config = getProtocolConfig()
  const normalizedPayload = normalizeRequestPayload(command.name, payload)
  const plainPayload = [command.subCommand, ...encodeOrderedFields(REQUEST_PAYLOAD_FIELDS[command.name] || [], normalizedPayload)]
  const deviceIdentifier = resolveDeviceIdentifier(options, config)
  const seq = options.seq === undefined ? nextSequence() : options.seq
  const built = buildFrame(REQUEST_SOF, deviceIdentifier, command.messageType, plainPayload, {
    encryptionType: options.encryptionType === undefined ? config.encryptionType : options.encryptionType,
    encryptionSeed: options.encryptionSeed,
    encryptionKeyHex: options.encryptionKeyHex === undefined ? config.encryptionKeyHex : options.encryptionKeyHex
  })
  const deviceIdentifierHex = bytesToHex(deviceIdentifier)
  return {
    seq,
    command: command.name,
    commandCode: command.messageType,
    frame: built.frame.buffer,
    frameObject: {
      version: 'v1.2',
      seq,
      type: 'command',
      command: command.name,
      commandCode: command.messageType,
      subCommand: command.subCommand,
      payload: normalizedPayload,
      timestamp: Date.now(),
      encryptionType: built.encryptionType,
      encryptionSeed: built.encryptionSeed,
      deviceIdentifierHex,
      plainPayloadHex: bytesToHex(plainPayload)
    }
  }
}

function encodeResponse(commandKeyOrName, payload = {}, options = {}) {
  const command = getCommandMeta(commandKeyOrName)
  if (!command) throw new Error('未知回复命令')
  const config = getProtocolConfig()
  const statusCode = options.code === undefined ? 0 : Number(options.code)
  if (!Number.isInteger(statusCode) || statusCode < 0 || statusCode > 0xFF) {
    throw new Error('回复状态码必须是0到255的整数')
  }
  const fields = [
    ...(RESPONSE_PAYLOAD_FIELDS[command.name] || []),
    ...(RESPONSE_DELTA_FIELDS[command.name] || [])
  ]
  const values = Object.assign({}, payload || {}, options.vehicleDelta || {})
  const plainPayload = statusCode === 0
    ? [command.subCommand, statusCode, ...encodeOrderedFields(fields, values)]
    : [command.subCommand, statusCode]
  const deviceIdentifier = resolveDeviceIdentifier(options, config)
  const built = buildFrame(RESPONSE_SOF, deviceIdentifier, command.messageType, plainPayload, {
    encryptionType: options.encryptionType === undefined ? config.encryptionType : options.encryptionType,
    encryptionSeed: options.encryptionSeed,
    encryptionKeyHex: options.encryptionKeyHex === undefined ? config.encryptionKeyHex : options.encryptionKeyHex
  })
  const seq = options.seq === undefined ? nextSequence() : options.seq
  return {
    seq,
    command: command.name,
    commandCode: command.messageType,
    frame: built.frame.buffer,
    frameObject: {
      version: 'v1.2',
      seq,
      type: options.type === 'notify' || command.name === 'device.status' ? 'notify' : 'response',
      command: command.name,
      commandCode: command.messageType,
      subCommand: command.subCommand,
      code: statusCode,
      payload,
      vehicleDelta: options.vehicleDelta || {},
      encryptionType: built.encryptionType,
      encryptionSeed: built.encryptionSeed,
      deviceIdentifierHex: bytesToHex(deviceIdentifier),
      plainPayloadHex: bytesToHex(plainPayload)
    }
  }
}

function decodeResponse(responseBuffer, options = {}) {
  const frame = new Uint8Array(responseBuffer)
  if (frame.length < FRAME_OVERHEAD) throw new Error('frame too short')
  if (frame[0] !== REQUEST_SOF && frame[0] !== RESPONSE_SOF) throw new Error('invalid SOF')
  const payloadLength = (frame[9] << 8) | frame[10]
  if (payloadLength > MAX_FRAME_PAYLOAD_SIZE) throw new Error('payload too large')
  const totalLength = FRAME_OVERHEAD + payloadLength
  if (frame.length < totalLength) throw new Error('incomplete frame')
  if (frame.length !== totalLength) throw new Error('frame has trailing bytes')
  if (frame[4] !== DEVICE_TYPE || frame[5] !== VENDOR_CODE) throw new Error('设备类型或厂商号不匹配')

  const expectedChecksum = (frame[11 + payloadLength] << 8) | frame[12 + payloadLength]
  const actualChecksum = checksum16(frame.slice(0, 11 + payloadLength))
  if (expectedChecksum !== actualChecksum) throw new Error('SUM16 mismatch')

  const messageType = frame[6]
  const encryptionType = frame[7]
  const encryptionSeed = frame[8]
  validateEncryptionMeta(encryptionType, encryptionSeed)
  let plainPayload = frame.slice(11, 11 + payloadLength)
  if (encryptionType === ENCRYPTION_TYPES.xteaCtr128) {
    const config = getProtocolConfig()
    plainPayload = xteaCtrTransform(
      plainPayload,
      { deviceType: frame[4], vendorCode: frame[5], commandCode: messageType },
      encryptionSeed,
      options.encryptionKeyHex || config.encryptionKeyHex || ''
    )
  }
  if (plainPayload.length < (frame[0] === REQUEST_SOF ? 1 : 2)) {
    throw new Error(frame[0] === REQUEST_SOF ? '请求载荷长度不足' : '回复载荷长度不足')
  }

  const subCommand = plainPayload[0]
  const command = getCommandByWire(messageType, subCommand)
  if (!command) throw new Error('未知消息类型/子命令')
  const common = {
    command: command.name,
    commandCode: messageType,
    subCommand,
    seq: 0,
    deviceIdentifierHex: bytesToHex(frame.slice(1, 4)),
    encryptionType,
    encryptionSeed,
    raw: {
      deviceIdentifierHex: bytesToHex(frame.slice(1, 4)),
      plainPayloadHex: bytesToHex(plainPayload)
    }
  }

  if (frame[0] === REQUEST_SOF) {
    return Object.assign(common, {
      ok: true,
      code: 0,
      message: '请求',
      type: 'command',
      event: '',
      payload: decodeOrderedFields(plainPayload, REQUEST_PAYLOAD_FIELDS[command.name] || [], 1),
      vehicleDelta: {}
    })
  }

  const code = plainPayload[1]
  const payloadFields = RESPONSE_PAYLOAD_FIELDS[command.name] || []
  const deltaFields = RESPONSE_DELTA_FIELDS[command.name] || []
  if (code !== 0 && plainPayload.length !== 2) throw new Error('失败回复包含多余数据')
  const values = code === 0
    ? decodeOrderedFields(plainPayload, [...payloadFields, ...deltaFields], 2)
    : {}
  const payload = {}
  const vehicleDelta = {}
  payloadFields.forEach((name) => {
    if (values[name] !== undefined) payload[name] = values[name]
  })
  deltaFields.forEach((name) => {
    if (values[name] !== undefined) vehicleDelta[name] = values[name]
  })
  const notify = command.name === 'device.status'
  return Object.assign(common, {
    ok: code === 0,
    code,
    message: STATUS_CODES[code] || '未知状态',
    type: notify ? 'notify' : 'response',
    event: notify ? 'device.status' : 'command.response',
    payload,
    vehicleDelta
  })
}

const ENCRYPTION_TYPES = {
  none: 0,
  xteaCtr128: 1
}
const DEFAULT_TRANSPORT_KEY_HEX = ''
const protocolConfig = {
  version: 'v1.2',
  frameMode: 'simple',
  encryptionType: ENCRYPTION_TYPES.none,
  encryptionKeyHex: '',
  deviceIdentifierHex: ''
}

function getProtocolConfig() {
  return Object.assign({}, protocolConfig)
}

function setProtocolConfig(patch = {}) {
  const next = Object.assign({}, protocolConfig, patch)
  if (next.version !== 'v1.2') throw new Error('当前仅支持协议v1.2')
  if (next.frameMode !== 'simple') throw new Error('当前仅支持simple帧模式')
  if (next.encryptionType !== ENCRYPTION_TYPES.none && next.encryptionType !== ENCRYPTION_TYPES.xteaCtr128) {
    throw new Error('协议加密类型无效')
  }
  const keyHex = String(next.encryptionKeyHex || '').replace(/[^0-9a-f]/gi, '').toUpperCase()
  if (keyHex && keyHex.length !== 32) throw new Error('协议密钥必须是32位十六进制字符')
  const deviceIdentifierHex = String(next.deviceIdentifierHex || '').replace(/[^0-9a-f]/gi, '').toUpperCase()
  if (deviceIdentifierHex && deviceIdentifierHex.length !== 6) throw new Error('设备标识必须是3字节十六进制')
  Object.assign(protocolConfig, next, { encryptionKeyHex: keyHex, deviceIdentifierHex })
  return getProtocolConfig()
}

module.exports = {
  encodeCommand,
  encodeResponse,
  decodeResponse,
  decodeBinaryPacket: decodeResponse,
  getDefaultVehicleState,
  mergeVehicleState,
  ENCRYPTION_TYPES,
  DEFAULT_TRANSPORT_KEY_HEX,
  getProtocolConfig,
  setProtocolConfig,
  normalizeRequestPayload,
  resolveDeviceIdentifier,
  checksum16,
  REQUEST_SOF,
  RESPONSE_SOF,
  DEVICE_TYPE,
  VENDOR_CODE,
  FRAME_HEADER_SIZE,
  FRAME_OVERHEAD,
  MAX_FRAME_PAYLOAD_SIZE,
  REQUEST_PAYLOAD_FIELDS,
  RESPONSE_PAYLOAD_FIELDS,
  RESPONSE_DELTA_FIELDS
}
