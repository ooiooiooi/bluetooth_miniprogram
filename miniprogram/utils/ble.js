const protocol = require('./protocol')
const {
  encodeCommand,
  decodeResponse,
  mergeVehicleState,
  getDefaultVehicleState,
  setProtocolConfig,
  getProtocolConfig,
  ENCRYPTION_TYPES
} = protocol
const { getCommandMeta } = require('./commands')
const { computeAuthProof, createClientNonce } = require('./auth')

const DEFAULT_SERVICE = '0000FFE0-0000-1000-8000-00805F9B34FB'
const DEFAULT_WRITE_CHARACTERISTIC = '0000FFE1-0000-1000-8000-00805F9B34FB'
const DEFAULT_NOTIFY_CHARACTERISTIC = '0000FFE2-0000-1000-8000-00805F9B34FB'
const LAST_DEVICE_STORAGE_KEY = 'bluetoothMini.lastDevice'
const BLE_CONFIG_STORAGE_KEY = 'bluetoothMini.bleConfig'
const DEVICE_SECRET_STORAGE_KEY = 'bluetoothMini.deviceSecretHex'
const MASTER_TOKEN_STORAGE_KEY = 'bluetoothMini.masterToken'
const BOUND_DEVICE_STORAGE_KEY = 'bluetoothMini.boundDeviceId'
const LEGACY_PLACEHOLDER_SECRET = '00112233445566778899AABBCCDDEEFF'
const DEFAULT_MTU = 23
const DEFAULT_WRITE_CHUNK_SIZE = 20
const PREFERRED_MTU = 247
const FRAME_HEADER_SIZE = protocol.FRAME_HEADER_SIZE
const FRAME_OVERHEAD = protocol.FRAME_OVERHEAD
const MAX_FRAME_PAYLOAD_SIZE = protocol.MAX_FRAME_PAYLOAD_SIZE
const MAX_INCOMING_BUFFER_SIZE = 8192
const RETRYABLE_CONNECTION_ERROR_CODES = new Set([10003, 10012])
const CONNECTION_RETRY_DELAYS = [450, 900]
const FLOOD_CONTROL_COMMANDS = new Set([
  'ambient.color',
  'ambient.brightness'
])

const state = {
    adapterReady: false,
    scanning: false,
    connected: false,
    deviceId: '',
    deviceName: '',
    services: [],
    characteristics: [],
    serviceId: DEFAULT_SERVICE,
    writeCharacteristicId: DEFAULT_WRITE_CHARACTERISTIC,
    notifyCharacteristicId: DEFAULT_NOTIFY_CHARACTERISTIC,
    autoReconnect: true,
  protocolVersion: 'v1.2',
  frameMode: 'simple',
  encryptionType: ENCRYPTION_TYPES.none,
  encryptionKeyHex: '',
  notifyEnabled: false,
  mtu: DEFAULT_MTU,
  writeChunkSize: DEFAULT_WRITE_CHUNK_SIZE,
  lastSync: '--:--',
  discoveredDevices: [],
  lastError: '',
  lastDevice: null,
  logs: [],
  recentEvents: [],
  discoveryWatcherBound: false,
  lastTxPacket: null,
  lastRxPacket: null,
  vehicleState: getDefaultVehicleState(),
  listeners: [],
  pendingCommands: {}
}

function supportsWxBle() {
  return typeof wx !== 'undefined' && typeof wx.openBluetoothAdapter === 'function'
}

function updateState(patch) {
  Object.assign(state, patch)
}

function isAuthorized() {
  return state.vehicleState && state.vehicleState.authorization === '已授权'
}

function appendLog(level, title, detail) {
  state.logs = [
    {
      id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      time: nowTime(),
      level,
      title,
      detail: detail ? String(detail) : ''
    },
    ...state.logs
  ].slice(0, 100)
  console.log(`[BLE][${level}] ${title}`, detail || '')
}

const txQueue = []
let txBusy = false
let activeWriteAbort = null
const commandResponseQueue = []
let commandResponseBusy = false
let characteristicValueWatcherBound = false
let connectionStateWatcherBound = false
let connectionTask = null
let connectingDeviceId = ''
let incomingBuffer = new Uint8Array(0)

function processCommandResponseQueue() {
  if (commandResponseBusy || commandResponseQueue.length === 0) return
  commandResponseBusy = true
  const item = commandResponseQueue.shift()
  let commandTask
  try {
    commandTask = sendCommandNow(item.commandKeyOrName, item.payload, item.options)
  } catch (error) {
    commandResponseBusy = false
    item.reject(error)
    processCommandResponseQueue()
    return
  }
  commandTask
    .then((result) => {
      commandResponseBusy = false
      processCommandResponseQueue()
      item.resolve(result)
    }, (error) => {
      commandResponseBusy = false
      processCommandResponseQueue()
      item.reject(error)
    })
}

function processTxQueue() {
  if (txBusy || txQueue.length === 0) {
    return
  }

  txBusy = true
  const task = txQueue.shift()
  const { deviceId, serviceId, characteristicId, buffer, resolve, reject, commandId, timestamp } = task

  if (!state.connected) {
    txBusy = false
    reject(new Error('蓝牙未连接'))
    processTxQueue()
    return
  }

  if (Date.now() - timestamp > 5000) {
    txBusy = false
    reject(new Error('指令在队列中超时'))
    processTxQueue()
    return
  }

  let settled = false
  const writeTimeout = setTimeout(() => {
    if (settled) return
    settled = true
    activeWriteAbort = null
    txBusy = false
    reject(new Error('蓝牙写入超时，请断开设备后重新连接'))
    processTxQueue()
  }, 5000)
  activeWriteAbort = (error) => {
    if (settled) return
    settled = true
    clearTimeout(writeTimeout)
    activeWriteAbort = null
    txBusy = false
    reject(error)
  }

  wx.writeBLECharacteristicValue({
    deviceId,
    serviceId,
    characteristicId,
    value: buffer,
    success: () => {
      if (settled) return
      settled = true
      clearTimeout(writeTimeout)
      activeWriteAbort = null
      resolve()
    },
    fail: (error) => {
      if (settled) return
      settled = true
      clearTimeout(writeTimeout)
      activeWriteAbort = null
      reject(error)
    },
    complete: () => {
      if (!settled || txBusy === false) return
      txBusy = false
      setTimeout(processTxQueue, 20) // 延迟下一条，防止单片机拥堵
    }
  })
}

function enqueueTxTask(task) {
  txQueue.push(task)
  processTxQueue()
}

function removeQueuedTxGroup(groupId) {
  if (!groupId) return 0
  let removed = 0
  for (let index = txQueue.length - 1; index >= 0; index -= 1) {
    if (txQueue[index].groupId === groupId) {
      txQueue.splice(index, 1)
      removed += 1
    }
  }
  return removed
}

function appendVehicleEvent(tone, title, detail) {
  state.recentEvents = [
    {
      id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      time: nowTime(),
      tone,
      title,
      detail: detail || ''
    },
    ...state.recentEvents
  ].slice(0, 6)
}

function clonePacket(packet) {
  return packet ? JSON.parse(JSON.stringify(packet)) : null
}

function sortDevicesBySignal(devices) {
  return devices.slice().sort((left, right) => {
    const candidateDelta = Number(!!right.isVehicleCandidate) - Number(!!left.isVehicleCandidate)
    if (candidateDelta !== 0) return candidateDelta
    const leftRssi = typeof left.RSSI === 'number' ? left.RSSI : -999
    const rightRssi = typeof right.RSSI === 'number' ? right.RSSI : -999
    return rightRssi - leftRssi
  })
}

function getStorage() {
  if (typeof wx === 'undefined') {
    return null
  }

  if (typeof wx.getStorageSync === 'function' && typeof wx.setStorageSync === 'function') {
    return wx
  }

  return null
}

function getDeviceSecretHex(deviceId = state.deviceId) {
  const requestedDeviceId = String(deviceId || '')
  const storage = getStorage()
  const boundDeviceId = storage ? String(storage.getStorageSync(BOUND_DEVICE_STORAGE_KEY) || '') : ''
  if (boundDeviceId && requestedDeviceId && boundDeviceId !== requestedDeviceId) {
    throw new Error('当前车盒没有可用的本机配对密钥')
  }
  let saved = storage ? storage.getStorageSync(DEVICE_SECRET_STORAGE_KEY) : ''
  const savedNormalized = String(saved || '').replace(/[^0-9a-f]/gi, '').toUpperCase()
  if (savedNormalized === LEGACY_PLACEHOLDER_SECRET) {
    if (storage && typeof storage.removeStorageSync === 'function') {
      storage.removeStorageSync(DEVICE_SECRET_STORAGE_KEY)
      storage.removeStorageSync(MASTER_TOKEN_STORAGE_KEY)
      storage.removeStorageSync(BOUND_DEVICE_STORAGE_KEY)
    }
    saved = ''
  }
  const candidate = String(saved ? savedNormalized : state.encryptionKeyHex || '')
    .replace(/[^0-9a-f]/gi, '')
    .toUpperCase()
  if (candidate.length !== 32) throw new Error('未配置有效的32位设备配对密钥')
  return candidate
}

function setDeviceSecretHex(secretHex) {
  const normalized = String(secretHex || '').replace(/[^0-9a-f]/gi, '').toUpperCase()
  if (normalized.length !== 32) throw new Error('设备配对密钥必须是32位十六进制字符')
  if (normalized === LEGACY_PLACEHOLDER_SECRET) throw new Error('请输入车盒实际的32位配对密钥')
  const storage = getStorage()
  const deviceId = String(state.deviceId || '')
  if (storage) {
    const previousDeviceId = String(storage.getStorageSync(BOUND_DEVICE_STORAGE_KEY) || '')
    if (previousDeviceId && deviceId && previousDeviceId !== deviceId) {
      storage.removeStorageSync(MASTER_TOKEN_STORAGE_KEY)
    }
    storage.setStorageSync(DEVICE_SECRET_STORAGE_KEY, normalized)
    if (deviceId) storage.setStorageSync(BOUND_DEVICE_STORAGE_KEY, deviceId)
  }
  updateState({ encryptionKeyHex: normalized })
  setProtocolConfig({ encryptionKeyHex: normalized })
  return normalized
}

function setMasterToken(token) {
  const normalized = String(token || '').trim()
  if (!normalized) throw new Error('设备未返回有效的绑定凭证')
  const storage = getStorage()
  if (!storage) throw new Error('当前环境无法保存绑定凭证')
  storage.setStorageSync(MASTER_TOKEN_STORAGE_KEY, normalized)
  if (state.deviceId) storage.setStorageSync(BOUND_DEVICE_STORAGE_KEY, state.deviceId)
  return normalized
}

function clearMasterToken() {
  const storage = getStorage()
  if (storage && typeof storage.removeStorageSync === 'function') {
    storage.removeStorageSync(MASTER_TOKEN_STORAGE_KEY)
  }
}

function clearBindingCredentials() {
  const storage = getStorage()
  if (storage && typeof storage.removeStorageSync === 'function') {
    storage.removeStorageSync(DEVICE_SECRET_STORAGE_KEY)
    storage.removeStorageSync(MASTER_TOKEN_STORAGE_KEY)
    storage.removeStorageSync(BOUND_DEVICE_STORAGE_KEY)
  }
  updateState({ encryptionKeyHex: '' })
  setProtocolConfig({ encryptionKeyHex: '' })
  updateVehicleState({ authorization: state.connected ? '未授权' : '待连接' }, {
    type: 'credential',
    event: 'authorization.cleared',
    message: '本机绑定凭证已清除'
  })
  appendLog('info', '本机绑定凭证已清除', state.deviceName || state.deviceId || '当前设备')
}

function hasBindingCredentials() {
  const storage = getStorage()
  if (!storage) return false
  const boundDeviceId = String(storage.getStorageSync(BOUND_DEVICE_STORAGE_KEY) || '')
  if (boundDeviceId && state.deviceId && boundDeviceId !== state.deviceId) return false
  const token = String(storage.getStorageSync(MASTER_TOKEN_STORAGE_KEY) || '').trim()
  try {
    return !!token && getDeviceSecretHex(state.deviceId).length === 32
  } catch (error) {
    return false
  }
}

function requestAuthChallenge(purpose = 'login', options = {}) {
  return sendCommand('authChallenge', {
    purpose,
    timestamp: Date.now()
  }, options).then((result) => {
    const payload = (result && result.payload) || {}
    if (!payload.challengeId || !payload.deviceNonce) {
      throw new Error('设备未返回有效鉴权挑战')
    }
    return payload
  })
}

function buildChallengeProofPayload(purpose, challengePayload = {}, extraPayload = {}) {
  const timestamp = Date.now()
  const clientNonce = createClientNonce()
  const deviceId = extraPayload.deviceId || state.deviceId || ''
  const proofMeta = {
    purpose,
    deviceId,
    challengeId: challengePayload.challengeId || '',
    deviceNonce: challengePayload.deviceNonce || '',
    clientNonce,
    timestamp
  }
  return Object.assign({}, extraPayload, proofMeta, {
    proof: computeAuthProof(getDeviceSecretHex(deviceId), proofMeta)
  })
}

function loadLastDevice() {
  const storage = getStorage()

  if (!storage) {
    return state.lastDevice
  }

  try {
    const saved = storage.getStorageSync(LAST_DEVICE_STORAGE_KEY)
    if (saved && saved.deviceId) {
      state.lastDevice = saved
      appendLog('info', '载入最近设备', saved.name || saved.deviceId)
    }
  } catch (error) {
    console.warn('loadLastDevice failed', error)
  }

  return state.lastDevice
}

function scopeLegacyCredentialsToLastDevice() {
  const storage = getStorage()
  if (!storage || !state.lastDevice || !state.lastDevice.deviceId) return
  const boundDeviceId = String(storage.getStorageSync(BOUND_DEVICE_STORAGE_KEY) || '')
  const secret = String(storage.getStorageSync(DEVICE_SECRET_STORAGE_KEY) || '')
  const token = String(storage.getStorageSync(MASTER_TOKEN_STORAGE_KEY) || '')
  if (!boundDeviceId && secret && token) {
    storage.setStorageSync(BOUND_DEVICE_STORAGE_KEY, state.lastDevice.deviceId)
  }
}

function loadBleConfig() {
  const storage = getStorage()
  if (!storage) {
    setProtocolConfig({
      version: state.protocolVersion || 'v1.2',
      frameMode: state.frameMode || 'simple',
      encryptionType: state.encryptionType,
      encryptionKeyHex: state.encryptionKeyHex
    })
    return getBleStatus()
  }

  try {
    const saved = storage.getStorageSync(BLE_CONFIG_STORAGE_KEY) || {}
    applyBleConfig(saved)
  } catch (error) {
    console.warn('loadBleConfig failed', error)
  }

  setProtocolConfig({
    version: state.protocolVersion || 'v1.2',
    frameMode: state.frameMode || 'simple',
    encryptionType: state.encryptionType,
    encryptionKeyHex: state.encryptionKeyHex
  })
  return getBleStatus()
}

function saveBleConfig() {
  const storage = getStorage()
  if (!storage) {
    return
  }

  try {
    storage.setStorageSync(BLE_CONFIG_STORAGE_KEY, {
      protocolVersion: state.protocolVersion,
      frameMode: state.frameMode,
      encryptionType: state.encryptionType,
      autoReconnect: state.autoReconnect,
      serviceId: state.serviceId,
      writeCharacteristicId: state.writeCharacteristicId,
      notifyCharacteristicId: state.notifyCharacteristicId
    })
  } catch (error) {
    console.warn('saveBleConfig failed', error)
  }
}

function applyBleConfig(config = {}) {
  const encryptionType = Number(config.encryptionType)
  updateState({
    protocolVersion: 'v1.2',
    frameMode: 'simple',
    encryptionType: encryptionType === ENCRYPTION_TYPES.xteaCtr128
      ? ENCRYPTION_TYPES.xteaCtr128
      : ENCRYPTION_TYPES.none,
    autoReconnect: typeof config.autoReconnect === 'boolean' ? config.autoReconnect : state.autoReconnect,
    serviceId: config.serviceId || state.serviceId,
    writeCharacteristicId: config.writeCharacteristicId || state.writeCharacteristicId,
    notifyCharacteristicId: config.notifyCharacteristicId || state.notifyCharacteristicId
  })
}

function saveLastDevice(device) {
  if (!device || !device.deviceId) {
    return
  }

  state.lastDevice = {
    deviceId: device.deviceId,
    name: device.localName || device.name || state.deviceName || '未命名设备'
  }
  appendLog('info', '记住设备', state.lastDevice.name)

  const storage = getStorage()
  if (!storage) {
    return
  }

  try {
    storage.setStorageSync(LAST_DEVICE_STORAGE_KEY, state.lastDevice)
  } catch (error) {
    console.warn('saveLastDevice failed', error)
  }
}

function nowTime() {
  const now = new Date()
  const hour = `${now.getHours()}`.padStart(2, '0')
  const minute = `${now.getMinutes()}`.padStart(2, '0')
  return `${hour}:${minute}`
}

function stringToBuffer(text) {
  const buffer = new ArrayBuffer(text.length)
  const view = new Uint8Array(buffer)
  Array.from(text).forEach((char, index) => {
    view[index] = char.charCodeAt(0)
  })
  return buffer
}

function notifyListeners(packet) {
  state.listeners.forEach((listener) => {
    try {
      listener(packet)
    } catch (error) {
      console.warn('vehicle state listener failed', error)
    }
  })
}

function updateVehicleState(vehicleDelta = {}, meta = {}) {
  state.vehicleState = mergeVehicleState(state.vehicleState, vehicleDelta)
  updateState({
    lastSync: nowTime()
  })
  appendVehicleEvent(
    meta.type === 'disconnect' ? 'warn' : 'info',
    meta.message || '车辆状态已更新',
    meta.command || meta.event || 'vehicle.state'
  )

  notifyListeners({
    type: meta.type || 'notify',
    event: meta.event || 'vehicle.state',
    command: meta.command || '',
    vehicleState: getVehicleState(),
    vehicleDelta,
    message: meta.message || ''
  })

  return getVehicleState()
}

function subscribeVehicleState(listener) {
  if (typeof listener !== 'function') {
    return () => {}
  }

  state.listeners.push(listener)
  return () => {
    state.listeners = state.listeners.filter((item) => item !== listener)
  }
}

function emitCurrentVehicleState() {
  notifyListeners({
    type: 'snapshot',
    event: 'vehicle.state',
    command: '',
    vehicleState: getVehicleState(),
    vehicleDelta: {},
    message: '当前车辆状态'
  })
}

let pingTimer = null
function startPingTimer() {
  stopPingTimer()
  pingTimer = setInterval(() => {
    if (state.connected && isAuthorized()) {
      sendCommand('system.ping').catch(() => {
        // ping 失败可能是正在发别的指令，也可能是断线
      })
    }
  }, 5000)
}

function stopPingTimer() {
  if (pingTimer) {
    clearInterval(pingTimer)
    pingTimer = null
  }
}
function getVehicleState() {
  return mergeVehicleState(state.vehicleState, {})
}

function resetIncomingBuffer() {
  incomingBuffer = new Uint8Array(0)
}

function resetProtocolConnection(message) {
  stopPingTimer()
  resetIncomingBuffer()
  updateState({
    connected: false,
    notifyEnabled: false,
    lastError: message
  })
  updateVehicleState({ authorization: '待连接' }, {
    type: 'disconnect',
    event: 'vehicle.state',
    message
  })
  rejectPendingCommands(message)
  closeDeviceConnectionSilently(state.deviceId).finally(handleAutoReconnect)
}

function findFrameStart(bytes) {
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] === protocol.RESPONSE_SOF || bytes[index] === protocol.REQUEST_SOF) return index
  }
  return -1
}

function inferConfirmedState(command, requestPayload = {}) {
  const payload = protocol.normalizeRequestPayload(command, requestPayload)
  const result = { payload: {}, vehicleDelta: {} }
  if (command === 'vehicle.unlock') result.vehicleDelta.lockState = 'unlocked'
  else if (command === 'vehicle.lock') result.vehicleDelta.lockState = 'locked'
  else if (command === 'vehicle.find') {
    result.vehicleDelta.speakerStatus = '执行寻车中'
    result.vehicleDelta.recentSpeakerPreset = '寻车提醒'
  } else if (command === 'proximity.config') {
    result.payload = Object.assign({}, payload)
  } else if (command === 'ambient.mode') {
    result.vehicleDelta = {
      ambientOn: true,
      ambientMode: payload.mode,
      ambientColor: payload.hex,
      ambientBrightness: payload.value
    }
  } else if (command === 'ambient.color') {
    result.vehicleDelta = { ambientOn: true, ambientColor: payload.hex }
  } else if (command === 'ambient.brightness') {
    result.vehicleDelta = { ambientOn: true, ambientBrightness: payload.value }
  } else if (command === 'ambient.switch') {
    result.vehicleDelta = { ambientOn: payload.enabled }
  } else if (command === 'ambient.zone') {
    result.vehicleDelta = { ambientZone: payload.zone }
  } else if (command === 'ambient.linkage' && payload.ambientLinkage) {
    const patch = Object.assign({}, payload.ambientLinkage)
    const rule = patch.rule
    delete patch.rule
    if (rule) result.vehicleDelta = { ambientLinkage: { [rule]: patch } }
  } else if (command === 'speaker.play') {
    result.vehicleDelta = {
      speakerStatus: '播放中',
      recentSpeakerPreset: payload.preset || payload.text || ''
    }
  } else if (command === 'speaker.stop') {
    result.vehicleDelta = { speakerStatus: '空闲中' }
  } else if (command === 'speaker.volume') {
    result.vehicleDelta = { speakerVolume: payload.volume }
  } else if (command === 'speaker.template') {
    result.vehicleDelta = {
      selectedVoiceTemplateId: payload.templateId,
      recentSpeakerPreset: payload.templateName
    }
  } else if (command === 'voice.module') {
    result.vehicleDelta = { voiceModuleEnabled: payload.enabled }
  } else if (command === 'voice.rule' && payload.rule) {
    result.vehicleDelta = { voiceRules: { [payload.rule]: payload.state } }
  } else if (command === 'voice.content') {
    result.vehicleDelta = {
      customVoiceContent: payload.content,
      recentSpeakerPreset: payload.templateName
    }
  } else if (command === 'speaker.sound') {
    result.vehicleDelta = {
      speakerSound: {
        source: payload.source || '',
        soundId: payload.soundId || '',
        soundName: payload.soundName || '',
        fileName: payload.fileName || '',
        templateId: payload.templateId || ''
      }
    }
  }
  return result
}

function processDecodedResponse(decoded, source) {
  updateState({
    lastRxPacket: clonePacket(decoded.raw)
  })

  const pendingKey = `${decoded.commandCode}:${decoded.subCommand}`
  const pending = state.pendingCommands[pendingKey]
  if (decoded.type === 'response' && !pending) {
    const activePendingKey = Object.keys(state.pendingCommands)[0]
    const activePending = activePendingKey ? state.pendingCommands[activePendingKey] : null
    if (activePending) {
      delete state.pendingCommands[activePendingKey]
      clearTimeout(activePending.timer)
      const mismatchError = new Error('设备回复与当前请求不一致')
      mismatchError.code = 'COMMAND_MISMATCH'
      activePending.reject(mismatchError)
      appendLog('error', 'RX 命令不匹配', `${decoded.command}，等待 ${activePending.command}`)
      resetProtocolConnection('设备回包与当前命令不一致，蓝牙通道已重置')
    } else {
      appendLog('warn', '忽略迟到回包', decoded.command)
    }
    return decoded
  }

  if (pending) {
    if (
      pending.commandCode !== decoded.commandCode ||
      pending.subCommand !== decoded.subCommand ||
      (pending.deviceIdentifierHex && pending.deviceIdentifierHex !== decoded.deviceIdentifierHex)
    ) {
      delete state.pendingCommands[pendingKey]
      clearTimeout(pending.timer)
      const mismatchError = new Error('设备回复的命令或设备标识与请求不一致')
      mismatchError.code = 'COMMAND_MISMATCH'
      pending.reject(mismatchError)
      appendLog('error', 'RX 回包不匹配', decoded.command)
      resetProtocolConnection('设备回包标识不一致，蓝牙通道已重置')
      return decoded
    }
    if (decoded.ok) {
      const inferred = inferConfirmedState(pending.command, pending.payload)
      decoded.payload = Object.assign({}, inferred.payload, decoded.payload || {})
      decoded.vehicleDelta = Object.assign({}, inferred.vehicleDelta, decoded.vehicleDelta || {})
    }
    delete state.pendingCommands[pendingKey]
    clearTimeout(pending.timer)
    if (decoded.ok) {
      pending.resolve(decoded)
    } else {
      const commandError = new Error(decoded.message || '设备返回失败')
      commandError.code = decoded.code
      commandError.command = decoded.command
      pending.reject(commandError)
    }
  }

  if (!decoded.ok) {
    updateState({
      lastError: decoded.message
    })
    if (decoded.code === 4 || decoded.code === 6) {
      updateVehicleState({ authorization: '未授权' }, {
        type: source,
        event: 'authorization.invalid',
        command: decoded.command,
        message: decoded.message || '设备鉴权已失效'
      })
    }
    return decoded
  }

  updateVehicleState(decoded.vehicleDelta, {
    type: source,
    event: decoded.event,
    command: decoded.command,
    message: decoded.message
  })

  return decoded
}

function handleIncomingValue(rawValue, source = 'notify') {
  const nextBytes = rawValue instanceof Uint8Array
    ? rawValue
    : new Uint8Array(rawValue || new ArrayBuffer(0))

  if (nextBytes.length === 0) return null

  const combined = new Uint8Array(incomingBuffer.length + nextBytes.length)
  combined.set(incomingBuffer, 0)
  combined.set(nextBytes, incomingBuffer.length)
  incomingBuffer = combined

  if (incomingBuffer.length > MAX_INCOMING_BUFFER_SIZE) {
    resetIncomingBuffer()
    updateState({ lastError: '蓝牙通知数据超出接收上限' })
    appendLog('error', 'RX 缓冲区已重置', '通知数据超过协议上限')
    return null
  }

  let latestDecoded = null
  while (incomingBuffer.length > 0) {
    const frameStart = findFrameStart(incomingBuffer)
    if (frameStart < 0) {
      incomingBuffer = new Uint8Array(0)
      break
    }
    if (frameStart > 0) incomingBuffer = incomingBuffer.slice(frameStart)
    if (incomingBuffer.length < FRAME_HEADER_SIZE) break

    const payloadLength = (incomingBuffer[9] << 8) | incomingBuffer[10]
    if (payloadLength > MAX_FRAME_PAYLOAD_SIZE) {
      appendLog('error', 'RX 帧长度非法', `${payloadLength} bytes`)
      incomingBuffer = incomingBuffer.slice(1)
      continue
    }

    const frameLength = FRAME_OVERHEAD + payloadLength
    if (incomingBuffer.length < frameLength) break

    const frame = incomingBuffer.slice(0, frameLength)
    incomingBuffer = incomingBuffer.slice(frameLength)
    try {
      const decoded = decodeResponse(frame.buffer, { notify: source === 'notify' })
      latestDecoded = processDecodedResponse(decoded, source)
    } catch (error) {
      const message = error.message || '蓝牙回复解析失败'
      updateState({ lastError: message })
      appendLog('error', 'RX 解析失败', message)
    }
  }

  return latestDecoded
}

function rejectPendingCommands(message) {
  const error = new Error(message)
  if (activeWriteAbort) activeWriteAbort(error)
  Object.keys(state.pendingCommands).forEach((pendingKey) => {
    const pending = state.pendingCommands[pendingKey]
    delete state.pendingCommands[pendingKey]
    clearTimeout(pending.timer)
    pending.reject(error)
  })
  while (txQueue.length > 0) {
    txQueue.shift().reject(error)
  }
  while (commandResponseQueue.length > 0) {
    commandResponseQueue.shift().reject(error)
  }
  txBusy = false
}

function bindCharacteristicValueWatcher() {
  if (characteristicValueWatcherBound || typeof wx.onBLECharacteristicValueChange !== 'function') return
  wx.onBLECharacteristicValueChange((result) => {
    if (
      result.deviceId === state.deviceId &&
      normalizeBleUuid(result.serviceId) === normalizeBleUuid(state.serviceId) &&
      normalizeBleUuid(result.characteristicId) === normalizeBleUuid(state.notifyCharacteristicId)
    ) {
      handleIncomingValue(result.value, 'notify')
    }
  })
  characteristicValueWatcherBound = true
}

function handleUnexpectedDisconnect(result = {}) {
  if (result.connected !== false || !state.connected || result.deviceId !== state.deviceId) return

  stopPingTimer()
  resetIncomingBuffer()
  rejectPendingCommands('蓝牙连接已断开')
  updateState({
    connected: false,
    notifyEnabled: false,
    lastError: '蓝牙连接已断开'
  })
  appendLog('warn', '设备异常断开', state.deviceName || result.deviceId)
  updateVehicleState({
    speakerStatus: '未知',
    authorization: '待连接'
  }, {
    type: 'disconnect',
    event: 'vehicle.state',
    message: '设备连接已断开'
  })
  handleAutoReconnect()
}

function bindConnectionStateWatcher() {
  if (connectionStateWatcherBound || typeof wx.onBLEConnectionStateChange !== 'function') return
  wx.onBLEConnectionStateChange(handleUnexpectedDisconnect)
  connectionStateWatcherBound = true
}

function normalizeBleUuid(uuid) {
  const normalized = String(uuid || '').replace(/-/g, '').toUpperCase()
  if (/^[0-9A-F]{4}$/.test(normalized)) {
    return `0000${normalized}00001000800000805F9B34FB`
  }
  if (/^[0-9A-F]{8}$/.test(normalized)) {
    return `${normalized}00001000800000805F9B34FB`
  }
  return normalized
}

function isWritableCharacteristic(item) {
  const properties = item && item.properties
  return !!(properties && (properties.write || properties.writeNoResponse))
}

function isNotifiableCharacteristic(item) {
  const properties = item && item.properties
  return !!(properties && (properties.notify || properties.indicate))
}

function selectCommunicationCharacteristics(characteristics = []) {
  const combined = characteristics.find((item) => (
    isWritableCharacteristic(item) && isNotifiableCharacteristic(item)
  ))
  return {
    writable: combined || characteristics.find(isWritableCharacteristic),
    notifiable: combined || characteristics.find(isNotifiableCharacteristic)
  }
}

function isVehicleServiceUuid(uuid) {
  if (!uuid) {
    return false
  }
  const normalized = String(uuid).replace(/-/g, '').toUpperCase()
  const configured = String(state.serviceId || DEFAULT_SERVICE).replace(/-/g, '').toUpperCase()
  return normalized === 'FFE0' || normalized === configured
}

function normalizeDiscoveredDevice(item = {}) {
  const advertisedServices = Array.isArray(item.advertisServiceUUIDs)
    ? item.advertisServiceUUIDs.slice()
    : []
  return {
    deviceId: item.deviceId,
    localName: item.localName || '',
    name: item.localName || item.name || '未命名设备',
    RSSI: item.RSSI,
    advertisServiceUUIDs: advertisedServices,
    isVehicleCandidate: !!item.isVehicleCandidate || advertisedServices.some(isVehicleServiceUuid)
  }
}

function dedupeDevices(devices) {
  const map = new Map()
  devices.forEach((item) => {
    if (!item.deviceId) {
      return
    }
    const previous = map.get(item.deviceId) || {}
    const normalized = normalizeDiscoveredDevice(Object.assign({}, previous, item, {
      localName: item.localName || previous.localName,
      advertisServiceUUIDs: item.advertisServiceUUIDs || previous.advertisServiceUUIDs,
      isVehicleCandidate: !!item.isVehicleCandidate || !!previous.isVehicleCandidate
    }))
    map.set(item.deviceId, normalized)
  })
  return sortDevicesBySignal(Array.from(map.values()))
}

function getActiveSignalRssi() {
  const active = state.discoveredDevices.find((item) => item.deviceId === state.deviceId)
  return active && typeof active.RSSI === 'number' ? active.RSSI : null
}

function getHealthTone(rssi) {
  if (!state.connected) {
    return 'warn'
  }

  if (state.lastError) {
    return 'warn'
  }

  if (!state.notifyEnabled) {
    return 'info'
  }

  if (typeof rssi === 'number' && rssi <= -78) {
    return 'info'
  }

  return 'success'
}

function getHealthLabel(rssi) {
  if (!state.connected) {
    return '待连接'
  }

  if (state.lastError) {
    return '链路异常'
  }

  if (!state.notifyEnabled) {
    return '待订阅'
  }

  if (typeof rssi === 'number') {
    if (rssi >= -64) {
      return '连接优秀'
    }
    if (rssi >= -75) {
      return '连接稳定'
    }
    return '信号偏弱'
  }

  return '状态正常'
}

function resolveDeviceLabel(deviceId, fallbackName) {
  const found = state.discoveredDevices.find((item) => item.deviceId === deviceId)
  return fallbackName || (found && found.name) || state.deviceName || '未知设备'
}

function wrapWxApi(executor, fallback) {
  if (!supportsWxBle()) {
    return Promise.resolve().then(fallback)
  }

  return new Promise((resolve, reject) => {
    executor(resolve, reject)
  })
}

function formatBleError(error, fallback = '蓝牙操作失败') {
  const errCode = Number(error && error.errCode)
  const messages = {
    10000: '蓝牙适配器未初始化',
    10001: '系统蓝牙未开启或暂不可用',
    10002: '没有找到该蓝牙设备',
    10003: '设备连接失败，请靠近车盒后重试',
    10004: '设备未提供车盒蓝牙服务',
    10005: '设备缺少可写入或通知特征',
    10006: '当前蓝牙连接已断开',
    10007: '设备特征不支持该操作',
    10008: '系统蓝牙异常，请重启蓝牙后重试',
    10009: '当前系统版本不支持 BLE',
    10012: '连接车盒超时，请靠近设备后重试',
    10013: '蓝牙数据格式无效'
  }
  const message = messages[errCode]
    || (error && (error.message || error.errMsg))
    || fallback
  return errCode && !String(message).includes(`${errCode}`)
    ? `${message}（${errCode}）`
    : String(message)
}

function waitForBle(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function ensureBluetoothPermission() {
  if (typeof wx === 'undefined' || typeof wx.getSetting !== 'function') {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    wx.getSetting({
      success: (res) => {
        const auth = res.authSetting['scope.bluetooth']
        if (auth === true || auth === undefined) {
          resolve()
        } else {
          wx.showModal({
            title: '需要蓝牙权限',
            content: '连接车盒需要使用蓝牙，请在设置中允许小程序使用蓝牙。',
            confirmText: '去设置',
            success: (modalRes) => {
              if (modalRes.confirm) {
                wx.openSetting({
                  success: (settingRes) => {
                    if (settingRes.authSetting['scope.bluetooth']) {
                      resolve()
                    } else {
                      reject(new Error('用户未开启蓝牙权限'))
                    }
                  },
                  fail: reject
                })
              } else {
                reject(new Error('用户取消了授权引导'))
              }
            }
          })
        }
      },
      fail: reject
    })
  })
}

function initBle() {
  loadBleConfig()
  loadLastDevice()
  scopeLegacyCredentialsToLastDevice()
  try {
    const secret = getDeviceSecretHex()
    updateState({ encryptionKeyHex: secret })
    setProtocolConfig({ encryptionKeyHex: secret })
  } catch (error) {
    updateState({ encryptionType: ENCRYPTION_TYPES.none, encryptionKeyHex: '' })
    setProtocolConfig({ encryptionType: ENCRYPTION_TYPES.none, encryptionKeyHex: '' })
  }
  appendLog('info', '初始化蓝牙', '检查权限并准备打开适配器')

  return ensureBluetoothPermission()
    .then(() => openAdapter())
    .then(() => getBleStatus())
    .catch((error) => {
      updateState({
        adapterReady: false,
        lastError: error.message || '蓝牙权限受限'
      })
      appendLog('error', '蓝牙初始化拦截', error.message || '权限不足')
      return Promise.reject(error)
    })
}

function openAdapter() {
  return wrapWxApi(
    (resolve, reject) => {
      wx.openBluetoothAdapter({
        success: () => {
          bindConnectionStateWatcher()
          updateState({
            adapterReady: true,
            lastError: ''
          })
          appendLog('success', '蓝牙适配器就绪', '微信 BLE API 可用')
          resolve(getBleStatus())
        },
        fail: (error) => {
          const message = formatBleError(error, '蓝牙适配器不可用')
          updateState({
            adapterReady: false,
            connected: false,
            lastError: message
          })
          appendLog('error', '蓝牙适配器失败', message)
          reject(error)
        }
      })
    },
    () => {
      updateState({
        adapterReady: false,
        connected: false,
        lastError: '当前环境不支持微信 BLE API'
      })
      return Promise.reject(new Error('当前环境不支持微信 BLE API'))
    }
  )
}

function closeAdapter() {
  clearReconnectSchedule(true)
  resetIncomingBuffer()
  rejectPendingCommands('蓝牙适配器已关闭')
  return wrapWxApi(
    (resolve) => {
      wx.closeBluetoothAdapter({
        complete: () => {
          updateState({
            adapterReady: false,
            scanning: false,
            connected: false
          })
          resolve(getBleStatus())
        }
      })
    },
    () => {
      updateState({
        adapterReady: false,
        scanning: false,
        connected: false
      })
      return getBleStatus()
    }
  )
}

function startDiscovery() {
  return wrapWxApi(
    (resolve, reject) => {
      wx.startBluetoothDevicesDiscovery({
        allowDuplicatesKey: false,
        success: () => {
          updateState({
            scanning: true,
            lastError: ''
          })
          if (!state.discoveryWatcherBound && typeof wx.onBluetoothDeviceFound === 'function') {
            wx.onBluetoothDeviceFound((result) => {
              const newDevices = (result.devices || []).map((item) => {
                // 如果没有名字，尝试通过其他信息或者提供一个更友好的默认值
                let deviceName = item.localName || item.name
                if (!deviceName) {
                  // 如果存在制造商数据，很多时候里面包含了设备特定标识
                  deviceName = '未知设备 ' + item.deviceId.slice(-4)
                }

                const deviceRecord = {
                  deviceId: item.deviceId,
                  localName: item.localName || '',
                  name: deviceName,
                  RSSI: item.RSSI,
                  advertisServiceUUIDs: item.advertisServiceUUIDs || [],
                  isVehicleCandidate: (item.advertisServiceUUIDs || []).some(isVehicleServiceUuid)
                }
                return deviceRecord
              })

              const devices = dedupeDevices([
                ...state.discoveredDevices,
                ...newDevices
              ])

              updateState({
                discoveredDevices: devices
              })
            })
            updateState({
              discoveryWatcherBound: true
            })
          }
          wx.getBluetoothDevices({
            success: (result) => {
              updateState({
                discoveredDevices: dedupeDevices(result.devices || [])
              })
              resolve(getDiscoveredDevices())
            },
            fail: () => {
              resolve(getDiscoveredDevices())
            }
          })
        },
        fail: (error) => {
          const message = formatBleError(error, '搜索蓝牙设备失败')
          updateState({
            scanning: false,
            lastError: message
          })
          reject(error)
        }
      })
    },
    () => {
      return Promise.reject(new Error('当前环境不支持微信 BLE API'))
    }
  )
}

function stopDiscovery() {
  return wrapWxApi(
    (resolve) => {
      wx.stopBluetoothDevicesDiscovery({
        complete: () => {
          updateState({ scanning: false })
          appendLog('info', '停止搜索', '蓝牙搜索已结束')
          resolve(getDiscoveredDevices())
        }
      })
    },
    () => {
      updateState({ scanning: false })
      return getDiscoveredDevices()
    }
  )
}

function getDiscoveredDevices() {
  return state.discoveredDevices.slice()
}

function getLastDevice() {
  return state.lastDevice
}

function closeDeviceConnectionSilently(deviceId) {
  if (!supportsWxBle() || !deviceId || typeof wx.closeBLEConnection !== 'function') {
    return Promise.resolve()
  }

  return new Promise((resolve) => {
    wx.closeBLEConnection({
      deviceId,
      complete: () => resolve()
    })
  })
}

async function resolveCommunicationChannel(deviceId, services = []) {
  const candidates = services.filter((service) => {
    return service && isVehicleServiceUuid(service.uuid)
  })

  if (candidates.length === 0) {
    throw new Error('当前设备不是车盒协议设备，请选择带 FFE0 服务的设备')
  }

  let lastChannelError = null

  for (const service of candidates) {
    try {
      let characteristics = []
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        characteristics = await getDeviceCharacteristics(deviceId, service.uuid)
        const hasWritable = characteristics.some(isWritableCharacteristic)
        const hasNotifiable = characteristics.some(isNotifiableCharacteristic)
        if (hasWritable && hasNotifiable) break
        if (attempt < 3) await waitForBle(attempt * 180)
      }
      const { writable, notifiable } = selectCommunicationCharacteristics(characteristics)

      if (!writable || !notifiable) {
        lastChannelError = new Error('当前设备不是车盒协议设备，请选择带 FFE0 服务的设备')
        continue
      }

      if (writable && notifiable) {
        const discoveredDevices = state.discoveredDevices.map((item) => {
          if (item.deviceId !== deviceId) {
            return item
          }
          return Object.assign({}, item, { isVehicleCandidate: true })
        })
        updateState({
          serviceId: service.uuid,
          writeCharacteristicId: writable.uuid,
          notifyCharacteristicId: notifiable.uuid,
          characteristics,
          discoveredDevices
        })
        return {
          serviceId: service.uuid,
          writeCharacteristicId: writable.uuid,
          notifyCharacteristicId: notifiable.uuid
        }
      }
    } catch (error) {
      lastChannelError = error
    }
  }

  if (lastChannelError) {
    throw lastChannelError
  }

  throw new Error('未找到可写入且支持通知的蓝牙通道')
}

async function discoverVehicleServices(deviceId) {
  let services = []
  let lastError = null
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      services = await getDeviceServices(deviceId)
      if (services.some((service) => service && isVehicleServiceUuid(service.uuid))) {
        return services
      }
    } catch (error) {
      lastError = error
    }
    if (attempt < 3) await waitForBle(attempt * 220)
  }
  if (!services.length && lastError) throw lastError
  return services
}

function connectDeviceNow(options = {}) {
  const { deviceId = state.deviceId, name } = options

  return wrapWxApi(
    (resolve, reject) => {
      let connectionAttempt = 0
      const createConnection = () => wx.createBLEConnection({
        deviceId,
        timeout: 10000,
        success: () => {
          resetIncomingBuffer()
          appendLog('info', '开始连接设备', resolveDeviceLabel(deviceId, name))
          updateState({
            connected: true,
            deviceId,
            deviceName: resolveDeviceLabel(deviceId, name),
            mtu: DEFAULT_MTU,
            writeChunkSize: DEFAULT_WRITE_CHUNK_SIZE,
            lastSync: nowTime(),
            lastError: ''
          })
          discoverVehicleServices(deviceId)
            .then((services) => {
              if (!services.length) {
                throw new Error('未发现蓝牙服务')
              }

              return resolveCommunicationChannel(deviceId, services)
            })
            .then((channel) => enableNotify(deviceId, channel.serviceId, channel.notifyCharacteristicId))
            .then(() => {
              return new Promise((resolve) => {
                if (typeof wx.setBLEMTU === 'function') {
                  wx.setBLEMTU({
                    deviceId,
                    mtu: PREFERRED_MTU,
                    success: (res) => {
                      appendLog('info', 'MTU 协商成功', `${res.mtu || PREFERRED_MTU} bytes`)
                      updateState({
                        mtu: res.mtu || PREFERRED_MTU,
                        writeChunkSize: Math.max(DEFAULT_WRITE_CHUNK_SIZE, (res.mtu || PREFERRED_MTU) - 3)
                      })
                      resolve()
                    },
                    fail: (err) => {
                      appendLog('info', 'MTU 使用默认值', err.errMsg || 'set mtu failed')
                      resolve()
                    }
                  })
                } else {
                  appendLog('info', 'MTU 使用默认值', 'set mtu not supported')
                  resolve()
                }
              })
            })
            .then(() => {
              clearReconnectSchedule(true)
              appendLog('success', '设备通道建立成功', resolveDeviceLabel(deviceId, name))
              saveLastDevice({
                deviceId,
                name: resolveDeviceLabel(deviceId, name)
              })
              updateVehicleState({ authorization: '未授权' }, {
                type: 'connect',
                event: 'vehicle.state',
                message: '蓝牙通道已连接'
              })
              resolve(getBleStatus())

              Promise.resolve()
                .then(() => triggerAuthLogin(deviceId))
                .then((authResult) => {
                  const authorized = !!(authResult && authResult.authorized)
                  appendLog(
                    authorized ? 'success' : 'info',
                    authorized ? '鉴权通过' : '设备待绑定',
                    authorized ? '已取得设备控制权' : '蓝牙已连接，可继续完成车盒绑定'
                  )
                  if (authorized) startPingTimer()
                  updateVehicleState({}, {
                    type: 'authorization',
                    event: 'vehicle.state',
                    message: authorized ? '设备已连接并鉴权' : '蓝牙已连接，等待绑定'
                  })
                })
                .catch((error) => {
                  appendLog('warn', '设备协议暂未响应', error && error.message ? error.message : '自动鉴权未完成')
                })
            })
            .catch((error) => {
              const message = formatBleError(error, '设备连接后初始化失败')
              stopPingTimer()
              updateState({
                connected: false,
                notifyEnabled: false,
                lastError: message
              })
              appendLog('error', '连接后初始化失败', state.lastError)
              closeDeviceConnectionSilently(deviceId).finally(() => reject(error))
            })
        },
        fail: (error) => {
          const errCode = Number(error && error.errCode)
          const retryDelay = CONNECTION_RETRY_DELAYS[connectionAttempt]
          if (RETRYABLE_CONNECTION_ERROR_CODES.has(errCode) && retryDelay !== undefined) {
            connectionAttempt += 1
            const retryMessage = `系统建链失败，${retryDelay}ms 后进行第 ${connectionAttempt + 1} 次尝试`
            updateState({
              connected: false,
              notifyEnabled: false,
              lastError: retryMessage
            })
            appendLog('warn', '蓝牙连接自动重试', `${retryMessage}（${errCode}）`)
            closeDeviceConnectionSilently(deviceId).finally(() => {
              setTimeout(createConnection, retryDelay)
            })
            return
          }
          const message = formatBleError(error, '连接蓝牙设备失败')
          updateState({
            connected: false,
            lastError: message
          })
          appendLog('error', '设备连接失败', message)
          reject(error)
        }
      })
      createConnection()
    },
    () => {
      return Promise.reject(new Error('当前环境不支持微信 BLE API'))
    }
  )
}

function connectDevice(options = {}) {
  const deviceId = options.deviceId || state.deviceId
  if (!deviceId) {
    return Promise.reject(new Error('未选择要连接的蓝牙设备'))
  }

  if (connectionTask) {
    if (deviceId === connectingDeviceId) return connectionTask
    return Promise.reject(new Error('正在连接其他蓝牙设备，请稍候'))
  }

  if (state.connected) {
    if (deviceId !== state.deviceId) return Promise.reject(new Error('请先断开当前蓝牙设备'))
    if (!isAuthorized() && hasBindingCredentials()) {
      Promise.resolve()
        .then(() => triggerAuthLogin(deviceId))
        .then((authResult) => {
          if (authResult && authResult.authorized) startPingTimer()
        })
        .catch((error) => {
          appendLog('warn', '重新鉴权未完成', error && error.message ? error.message : '设备协议暂未响应')
        })
    }
    return Promise.resolve(getBleStatus())
  } else {
    clearReconnectSchedule(false)
    connectingDeviceId = deviceId
    if (!state.adapterReady || state.scanning) {
      connectionTask = Promise.resolve().then(async () => {
        if (!state.adapterReady) await initBle()
        if (state.scanning) {
          await stopDiscovery()
          await waitForBle(120)
        }
      }).then(() => connectDeviceNow(Object.assign({}, options, { deviceId })))
    } else {
      connectionTask = connectDeviceNow(Object.assign({}, options, { deviceId }))
    }
  }
  connectionTask.then(
    () => {
      connectionTask = null
      connectingDeviceId = ''
    },
    () => {
      connectionTask = null
      connectingDeviceId = ''
    }
  )
  return connectionTask
}

function triggerAuthLogin(deviceId) {
  const storage = getStorage()
  const boundDeviceId = storage ? String(storage.getStorageSync(BOUND_DEVICE_STORAGE_KEY) || '') : ''
  if (boundDeviceId && boundDeviceId !== deviceId) {
    updateState({ encryptionKeyHex: '' })
    setProtocolConfig({ encryptionKeyHex: '' })
    updateVehicleState({ authorization: '未授权' })
    appendLog('info', '等待绑定', '当前车盒与已保存凭证不匹配')
    return Promise.resolve({ authorized: false, reason: 'different-device' })
  }
  const token = storage ? storage.getStorageSync(MASTER_TOKEN_STORAGE_KEY) : ''

  if (!token) {
    updateVehicleState({ authorization: '未授权' })
    appendLog('info', '等待绑定', '未找到绑定凭证，跳过自动鉴权')
    return Promise.resolve({ authorized: false, reason: 'unbound' })
  }

  try {
    const secret = getDeviceSecretHex(deviceId)
    updateState({ encryptionKeyHex: secret })
    setProtocolConfig({ encryptionKeyHex: secret })
  } catch (error) {
    if (storage && typeof storage.removeStorageSync === 'function') {
      storage.removeStorageSync(MASTER_TOKEN_STORAGE_KEY)
    }
    updateVehicleState({ authorization: '未授权' })
    appendLog('warn', '绑定凭证已失效', '设备配对密钥缺失，请重新绑定车盒')
    return Promise.resolve({ authorized: false, reason: 'missing-secret' })
  }

  const keepConnectionOptions = { keepConnectionOnTimeout: true }
  return requestAuthChallenge('login', keepConnectionOptions)
    .then((challengePayload) => {
      return sendCommand(
        'authLogin',
        buildChallengeProofPayload('login', challengePayload, { token, deviceId }),
        keepConnectionOptions
      )
    })
    .then((result) => {
      const authorization = result && result.vehicleDelta && result.vehicleDelta.authorization
      updateVehicleState({ authorization: authorization || '已授权' })
      return { authorized: true }
    })
    .catch((err) => {
      updateVehicleState({ authorization: '未授权' })
      if (!state.connected) return Promise.reject(err)
      if (err && (err.code === 4 || err.code === 6)) clearMasterToken()
      appendLog('warn', '自动鉴权未通过', err && err.message ? err.message : '请重新连接或重新绑定')
      return { authorized: false, reason: 'login-failed', error: err }
    })
}

let reconnectTimer = null
let reconnectCount = 0

function clearReconnectSchedule(resetCount = false) {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  if (resetCount) reconnectCount = 0
}

function handleAutoReconnect() {
  if (!state.autoReconnect || state.connected || !state.lastDevice) {
    return
  }

  if (reconnectCount >= 5) {
    appendLog('warn', '重连放弃', '已达到最大重试次数')
    return
  }

  const backoff = [1000, 2000, 4000, 8000, 15000][reconnectCount] || 15000
  reconnectCount += 1

  appendLog('info', '计划重连', `${backoff / 1000}秒后进行第${reconnectCount}次重连`)

  if (reconnectTimer) clearTimeout(reconnectTimer)
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connectDevice({
      deviceId: state.lastDevice.deviceId,
      name: state.lastDevice.name
    }).then(() => {
      reconnectCount = 0
    }).catch(() => {
      handleAutoReconnect()
    })
  }, backoff)
}

function disconnectDevice() {
  clearReconnectSchedule(true)
  resetIncomingBuffer()
  return wrapWxApi(
    (resolve) => {
      stopPingTimer()
      rejectPendingCommands('设备已主动断开')
      updateState({
        connected: false,
        notifyEnabled: false
      })
      wx.closeBLEConnection({
        deviceId: state.deviceId,
        complete: () => {
          updateState({
            connected: false,
            notifyEnabled: false
          })
          appendLog('info', '设备已断开', state.deviceName)
          updateVehicleState({
            speakerStatus: '未知',
            authorization: '待连接'
          }, {
            type: 'disconnect',
            event: 'vehicle.state',
            message: '设备已断开'
          })
          resolve(getBleStatus())
        }
      })
    },
    () => {
      stopPingTimer()
      updateState({
        connected: false,
        notifyEnabled: false
      })
      updateVehicleState({
        speakerStatus: '未知',
        authorization: '待连接'
      }, {
        type: 'disconnect',
        event: 'vehicle.state',
        message: '设备已断开'
      })
      return getBleStatus()
    }
  )
}

function getDeviceServices(deviceId = state.deviceId) {
  return wrapWxApi(
    (resolve, reject) => {
      wx.getBLEDeviceServices({
        deviceId,
        success: (result) => {
          const services = result.services || []
          updateState({
            services
          })
          resolve(services)
        },
        fail: (error) => {
          updateState({
            lastError: error.errMsg || '获取服务列表失败'
          })
          reject(error)
        }
      })
    },
    () => {
      return Promise.reject(new Error('当前环境不支持微信 BLE API'))
    }
  )
}

function getDeviceCharacteristics(deviceId = state.deviceId, serviceId = state.serviceId) {
  return wrapWxApi(
    (resolve, reject) => {
      wx.getBLEDeviceCharacteristics({
        deviceId,
        serviceId,
        success: (result) => {
          const characteristics = result.characteristics || []
          const { writable, notifiable } = selectCommunicationCharacteristics(characteristics)

          updateState({
            characteristics,
            writeCharacteristicId: (writable && writable.uuid) || state.writeCharacteristicId,
            notifyCharacteristicId: (notifiable && notifiable.uuid) || state.notifyCharacteristicId
          })
          resolve(characteristics)
        },
        fail: (error) => {
          updateState({
            lastError: error.errMsg || '获取特征列表失败'
          })
          reject(error)
        }
      })
    },
    () => {
      return Promise.reject(new Error('当前环境不支持微信 BLE API'))
    }
  )
}

function setActiveChannel(config = {}) {
  resetIncomingBuffer()
  updateState({
    serviceId: config.serviceId || state.serviceId,
    writeCharacteristicId: config.writeCharacteristicId || state.writeCharacteristicId,
    notifyCharacteristicId: config.notifyCharacteristicId || state.notifyCharacteristicId
  })
  saveBleConfig()
  return getBleStatus()
}

function setBleConfig(config = {}) {
  applyBleConfig(config)
  setProtocolConfig({
    version: state.protocolVersion,
    frameMode: state.frameMode,
    encryptionType: state.encryptionType,
    encryptionKeyHex: state.encryptionKeyHex
  })
  saveBleConfig()
  return getBleStatus()
}

function enableNotify(deviceId = state.deviceId, serviceId = state.serviceId, characteristicId = state.notifyCharacteristicId) {
  return wrapWxApi(
    (resolve, reject) => {
      wx.notifyBLECharacteristicValueChange({
        deviceId,
        serviceId,
        characteristicId,
        state: true,
        success: () => {
          updateState({
            notifyEnabled: true,
            lastError: ''
          })
          appendLog('success', '通知订阅成功', characteristicId)
          bindCharacteristicValueWatcher()
          resolve(getBleStatus())
        },
        fail: (error) => {
          updateState({
            notifyEnabled: false,
            lastError: error.errMsg || '开启通知失败'
          })
          appendLog('error', '通知订阅失败', error.errMsg || characteristicId)
          reject(error)
        }
      })
    },
    () => {
      return Promise.reject(new Error('当前环境不支持微信 BLE API'))
    }
  )
}

function disableNotify(deviceId = state.deviceId, serviceId = state.serviceId, characteristicId = state.notifyCharacteristicId) {
  return wrapWxApi(
    (resolve) => {
      wx.notifyBLECharacteristicValueChange({
        deviceId,
        serviceId,
        characteristicId,
        state: false,
        complete: () => {
          updateState({
            notifyEnabled: false
          })
          appendLog('info', '通知已关闭', characteristicId)
          resolve(getBleStatus())
        }
      })
    },
    () => {
      updateState({
        notifyEnabled: false
      })
      return getBleStatus()
    }
  )
}

function getConnectionLogs() {
  return state.logs.slice()
}

function clearConnectionLogs() {
  state.logs = []
}

function getRecentVehicleEvents() {
  return state.recentEvents.slice()
}

function getConnectionHealth() {
  const rssi = getActiveSignalRssi()
  return {
    tone: getHealthTone(rssi),
    label: getHealthLabel(rssi),
    rssiText: typeof rssi === 'number' ? `${rssi} dBm` : '-- dBm',
    modeText: '真实蓝牙',
    syncText: state.lastSync || '--:--',
    detail: state.lastError || (state.notifyEnabled ? '通知通道已工作' : '通知通道待开启')
  }
}

function getProtocolDebugSnapshot() {
  return {
    lastTxPacket: clonePacket(state.lastTxPacket),
    lastRxPacket: clonePacket(state.lastRxPacket)
  }
}

function getBleStatus() {
  return {
    adapterReady: state.adapterReady,
    scanning: state.scanning,
    connected: state.connected,
    deviceId: state.deviceId,
    deviceName: state.deviceName,
    serviceId: state.serviceId,
    writeCharacteristicId: state.writeCharacteristicId,
    notifyCharacteristicId: state.notifyCharacteristicId,
    protocolVersion: state.protocolVersion || getProtocolConfig().version,
    frameMode: state.frameMode || getProtocolConfig().frameMode,
    autoReconnect: state.autoReconnect,
    notifyEnabled: state.notifyEnabled,
    mtu: state.mtu,
    writeChunkSize: state.writeChunkSize,
    lastSync: state.lastSync,
    lastError: state.lastError,
    discoveredCount: state.discoveredDevices.length,
    lastDevice: state.lastDevice
  }
}

function sendCommandNow(commandKeyOrName, payload = {}, options = {}) {
  const meta = getCommandMeta(commandKeyOrName)
  if (!meta) {
    return Promise.reject(new Error(`未知命令: ${String(commandKeyOrName || '')}`))
  }

  if (!state.connected) {
    appendLog('warn', '发送失败', '蓝牙未连接')
    return Promise.reject(new Error('蓝牙未连接'))
  }

  if (
    meta.name !== 'auth.challenge' &&
    meta.name !== 'auth.bind' &&
    meta.name !== 'auth.login' &&
    meta.name !== 'system.ping' &&
    !isAuthorized()
  ) {
    appendLog('warn', '发送失败', `${meta.name} 未鉴权`)
    return Promise.reject(new Error('设备未鉴权'))
  }

  const { command, frame, seq, frameObject } = protocol.encodeCommand(commandKeyOrName, payload, {
    deviceId: state.deviceId
  })
  const pendingKey = `${meta.messageType}:${meta.subCommand}`
  const txGroupId = `${pendingKey}:${seq}`

  const task = new Promise((resolve, reject) => {
    const buffer = frame instanceof ArrayBuffer ? frame : (
      typeof frame === 'string'
        ? (typeof wx.base64ToArrayBuffer === 'function' && !frame.includes('{')
            ? wx.base64ToArrayBuffer(frame)
            : stringToBuffer(frame))
        : stringToBuffer(String(frame))
    )

    if (state.pendingCommands[pendingKey]) {
      reject(new Error('同一命令正在等待设备回执'))
      return
    }

    let pendingRequest = null
    let fragmentedWrite = false
    const rejectWrite = (error) => {
      if (state.pendingCommands[pendingKey] === pendingRequest) {
        delete state.pendingCommands[pendingKey]
        clearTimeout(pendingRequest.timer)
      }
      reject(error)
    }
    const rejectTxGroup = (error, title) => {
      const removedCount = removeQueuedTxGroup(txGroupId)
      const detail = (error && (error.message || error.errMsg)) || command
      appendLog('error', title, removedCount ? `${detail}，已取消剩余 ${removedCount} 个分片` : detail)
      if (fragmentedWrite && state.connected) {
        stopPingTimer()
        resetIncomingBuffer()
        updateState({
          connected: false,
          notifyEnabled: false,
          lastError: '分包写入中断，请重新连接设备'
        })
        updateVehicleState({ authorization: '待连接' }, {
          type: 'disconnect',
          event: 'vehicle.state',
          message: '分包写入中断，蓝牙通道已重置'
        })
        closeDeviceConnectionSilently(state.deviceId).finally(handleAutoReconnect)
      }
      rejectWrite(error)
    }

    const timer = setTimeout(() => {
      if (state.pendingCommands[pendingKey] !== pendingRequest) return
      delete state.pendingCommands[pendingKey]
      const timeoutError = new Error('等待设备回执超时')
      timeoutError.code = 'RESPONSE_TIMEOUT'
      const keepConnection = !!options.keepConnectionOnTimeout
      appendLog('warn', 'RX 超时', keepConnection ? `${command}，保持蓝牙连接` : `${command}，正在重新连接`)
      pendingRequest.reject(timeoutError)
      if (keepConnection) {
        updateState({ lastError: '设备协议暂未响应' })
      } else {
        resetProtocolConnection('等待设备回执超时')
      }
    }, 3000)
    pendingRequest = {
      resolve,
      reject,
      timer,
      command,
      commandCode: meta.messageType,
      subCommand: meta.subCommand,
      deviceIdentifierHex: frameObject.deviceIdentifierHex,
      payload
    }
    state.pendingCommands[pendingKey] = pendingRequest

    appendLog('info', 'TX', command)
    updateState({ lastTxPacket: clonePacket(frameObject) })

    const chunkSize = state.writeChunkSize || DEFAULT_WRITE_CHUNK_SIZE
    const bufView = new Uint8Array(buffer)
    const totalBytes = bufView.length
    fragmentedWrite = totalBytes > chunkSize

    if (totalBytes <= chunkSize) {
      enqueueTxTask({
        deviceId: state.deviceId,
        serviceId: state.serviceId,
        characteristicId: state.writeCharacteristicId,
        buffer,
        commandId: command,
        groupId: txGroupId,
        timestamp: Date.now(),
        resolve: () => {},
        reject: (err) => rejectTxGroup(err, 'TX 失败')
      })
    } else {
      let offset = 0
      const chunks = []
      while (offset < totalBytes) {
        chunks.push(bufView.slice(offset, offset + chunkSize).buffer)
        offset += chunkSize
      }

      chunks.forEach((chunkBuffer) => {
        enqueueTxTask({
          deviceId: state.deviceId,
          serviceId: state.serviceId,
          characteristicId: state.writeCharacteristicId,
          buffer: chunkBuffer,
          commandId: command,
          groupId: txGroupId,
          timestamp: Date.now(),
          resolve: () => {},
          reject: (err) => rejectTxGroup(err, 'TX 分包失败')
        })
      })
    }
  })

  return task
}

function sendCommand(commandKeyOrName, payload = {}, options = {}) {
  const meta = getCommandMeta(commandKeyOrName)
  if (!meta) return Promise.reject(new Error(`未知命令: ${String(commandKeyOrName || '')}`))
  const commandId = meta.name
  return new Promise((resolve, reject) => {
    if (FLOOD_CONTROL_COMMANDS.has(commandId)) {
      const existingIndex = commandResponseQueue.findIndex((item) => item.commandId === commandId)
      if (existingIndex !== -1) {
        commandResponseQueue[existingIndex].reject(new Error('指令被新指令覆盖'))
        commandResponseQueue.splice(existingIndex, 1)
      }
    }
    commandResponseQueue.push({ commandKeyOrName, payload, options, commandId, resolve, reject })
    processCommandResponseQueue()
  })
}

module.exports = {
  initBle,
  openAdapter,
  closeAdapter,
  startDiscovery,
  stopDiscovery,
  getDiscoveredDevices,
  connectDevice,
  disconnectDevice,
  getDeviceServices,
  getDeviceCharacteristics,
  setActiveChannel,
  enableNotify,
  disableNotify,
  subscribeVehicleState,
  emitCurrentVehicleState,
  getVehicleState,
  getLastDevice,
  getConnectionLogs,
  clearConnectionLogs,
  getRecentVehicleEvents,
  getConnectionHealth,
  getProtocolDebugSnapshot,
  handleIncomingValue,
  getBleStatus,
  setBleConfig,
  isAuthorized,
  requestAuthChallenge,
  buildChallengeProofPayload,
  setDeviceSecretHex,
  setMasterToken,
  clearBindingCredentials,
  hasBindingCredentials,
  sendCommand
}
