const { getCommandMeta, STATUS_CODES } = require('./commands')
const { clone, defaultSmartLinkage } = require('./mock')

let sequence = 1
const protocolConfig = {
  version: 'v1',
  frameMode: 'json'
}

function nextSequence() {
  const current = sequence
  sequence += 1
  return current
}

function getDefaultVehicleState() {
  return {
    lockState: 'locked',
    ambientOn: true,
    ambientMode: '呼吸渐变',
    ambientColor: '冰蓝',
    ambientBrightness: 80,
    ambientZone: '全车同步',
    ambientLinkage: clone(defaultSmartLinkage),
    speakerStatus: '空闲中',
    recentSpeakerPreset: '上车欢迎',
    voiceModuleEnabled: true,
    speakerVolume: 70,
    selectedVoiceTemplateId: 'voice-welcome',
    customVoiceContent: '欢迎上车，请系好安全带。',
    speakerSound: {
      source: 'preset',
      soundId: 'welcome',
      soundName: '迎宾外放',
      fileName: ''
    },
    voiceRules: {
      doorOpen: true,
      doorClose: true,
      lock: true,
      unlock: true,
      welcome: true
    },
    latency: '62ms',
    authorization: '待连接'
  }
}

function setProtocolConfig(patch = {}) {
  Object.assign(protocolConfig, patch)
  return getProtocolConfig()
}

function getProtocolConfig() {
  return Object.assign({}, protocolConfig)
}

function normalizePayloadForCommand(commandName, payload = {}) {
  const nextPayload = Object.assign({}, payload)

  if (commandName === 'ambient.color') {
    if (!nextPayload.hex && nextPayload.color) {
      nextPayload.hex = nextPayload.color
    }
    return nextPayload
  }

  if (commandName === 'ambient.brightness') {
    if (nextPayload.value === undefined && nextPayload.brightness !== undefined) {
      nextPayload.value = nextPayload.brightness
    }
    return nextPayload
  }

  if (commandName === 'voice.rule') {
    if (!nextPayload.rule && nextPayload.ruleKey) {
      nextPayload.rule = nextPayload.ruleKey
    }
    if (nextPayload.state === undefined && typeof nextPayload.enabled === 'boolean') {
      nextPayload.state = nextPayload.enabled
    }
    return nextPayload
  }

  return nextPayload
}

function encodeCommand(commandKeyOrName, payload = {}) {
  const command = getCommandMeta(commandKeyOrName)
  const commandName = command ? command.name : commandKeyOrName
  const normalizedPayload = normalizePayloadForCommand(commandName, payload)
  const seq = nextSequence()
  const frameObject = {
    version: protocolConfig.version,
    seq,
    type: 'command',
    command: commandName,
    commandCode: command ? command.code : '0x00',
    payload: normalizedPayload,
    timestamp: Date.now()
  }

  return {
    seq,
    command: frameObject.command,
    commandCode: frameObject.commandCode,
    frameObject,
    frame: protocolConfig.frameMode === 'compact'
      ? JSON.stringify({
        v: frameObject.version,
        s: frameObject.seq,
        c: frameObject.commandCode,
        p: frameObject.payload,
        t: frameObject.timestamp
      })
      : JSON.stringify(frameObject)
  }
}

function parseInput(response) {
  if (response == null) {
    return null
  }

  if (typeof response === 'string') {
    return JSON.parse(response)
  }

  if (response instanceof ArrayBuffer) {
    const text = String.fromCharCode.apply(null, Array.from(new Uint8Array(response)))
    return JSON.parse(text)
  }

  if (typeof response === 'object' && response.frameObject) {
    return response.frameObject
  }

  if (typeof response === 'object') {
    return response
  }

  return null
}

function decodeResponse(response) {
  try {
    const packet = parseInput(response) || {}
    const code = Number(packet.code || 0)
    return {
      ok: code === 0,
      code,
      message: packet.message || STATUS_CODES[code] || '未知状态',
      type: packet.type || 'notify',
      event: packet.event || '',
      command: packet.command || '',
      seq: packet.seq || 0,
      payload: packet.payload || {},
      vehicleDelta: packet.vehicleDelta || {},
      raw: packet
    }
  } catch (error) {
    return {
      ok: false,
      code: -1,
      message: '回包解析失败',
      type: 'invalid',
      event: '',
      command: '',
      seq: 0,
      payload: {},
      vehicleDelta: {},
      raw: response
    }
  }
}

function mergeVehicleState(baseState = {}, vehicleDelta = {}) {
  return Object.assign({}, getDefaultVehicleState(), baseState, vehicleDelta)
}

module.exports = {
  encodeCommand,
  decodeResponse,
  mergeVehicleState,
  getDefaultVehicleState,
  setProtocolConfig,
  getProtocolConfig
}
