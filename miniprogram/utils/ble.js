const {
  encodeCommand,
  decodeResponse,
  mergeVehicleState,
  getDefaultVehicleState,
  setProtocolConfig,
  getProtocolConfig
} = require('./protocol')
const { getCommandMeta } = require('./commands')
const { clone, defaultSmartLinkage } = require('./mock')

const DEFAULT_SERVICE = '0000FFE0-0000-1000-8000-00805F9B34FB'
const DEFAULT_WRITE_CHARACTERISTIC = '0000FFE1-0000-1000-8000-00805F9B34FB'
const DEFAULT_NOTIFY_CHARACTERISTIC = '0000FFE2-0000-1000-8000-00805F9B34FB'
const LAST_DEVICE_STORAGE_KEY = 'bluetoothMini.lastDevice'
const BLE_CONFIG_STORAGE_KEY = 'bluetoothMini.bleConfig'

const state = {
    adapterReady: false,
    scanning: false,
    connected: false,
    mockMode: false,
    deviceId: '',
    deviceName: '',
    services: [],
    characteristics: [],
    serviceId: DEFAULT_SERVICE,
    writeCharacteristicId: DEFAULT_WRITE_CHARACTERISTIC,
    notifyCharacteristicId: DEFAULT_NOTIFY_CHARACTERISTIC,
    mockEnabled: false,
    autoReconnect: true,
  notifyEnabled: false,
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
    return
  }

  if (Date.now() - timestamp > 5000) {
    txBusy = false
    reject(new Error('指令在队列中超时'))
    processTxQueue()
    return
  }

  wx.writeBLECharacteristicValue({
    deviceId,
    serviceId,
    characteristicId,
    value: buffer,
    success: () => {
      resolve()
    },
    fail: (error) => {
      reject(error)
    },
    complete: () => {
      txBusy = false
      setTimeout(processTxQueue, 20) // 延迟下一条，防止单片机拥堵
    }
  })
}

function enqueueTxTask(task) {
  // 指令洪泛拦截：如果是同类型的指令，覆盖之前的
  if (task.commandId) {
    const existingIdx = txQueue.findIndex((t) => t.commandId === task.commandId)
    if (existingIdx !== -1) {
      txQueue[existingIdx].reject(new Error('指令被新指令覆盖'))
      txQueue.splice(existingIdx, 1)
    }
  }
  txQueue.push(task)
  processTxQueue()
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

function mergeSmartLinkageConfig(base = {}, patch = {}) {
  const defaults = clone(defaultSmartLinkage)
  return {
    welcome: Object.assign({}, defaults.welcome, base.welcome || {}, patch.welcome || {}),
    turnSignal: Object.assign({}, defaults.turnSignal, base.turnSignal || {}, patch.turnSignal || {}),
    brakeAlert: Object.assign({}, defaults.brakeAlert, base.brakeAlert || {}, patch.brakeAlert || {}),
    speedAdaptive: Object.assign({}, defaults.speedAdaptive, base.speedAdaptive || {}, patch.speedAdaptive || {})
  }
}

function sortDevicesBySignal(devices) {
  return devices.slice().sort((left, right) => {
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

function loadBleConfig() {
  const storage = getStorage()
  if (!storage) {
    setProtocolConfig({
      version: state.protocolVersion || 'v1',
      frameMode: state.frameMode || 'json'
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
    version: state.protocolVersion || 'v1',
    frameMode: state.frameMode || 'json'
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
      mockEnabled: state.mockEnabled,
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
  updateState({
    protocolVersion: config.protocolVersion || state.protocolVersion || 'v1',
    frameMode: config.frameMode || state.frameMode || 'json',
    mockEnabled: typeof config.mockEnabled === 'boolean' ? config.mockEnabled : state.mockEnabled,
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
    name: device.name || device.localName || state.deviceName || '未命名设备'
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
    if (state.connected) {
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

function createMockVehicleDelta(commandName, payload = {}) {
  const meta = getCommandMeta(commandName)
  const current = getVehicleState()

  if (!meta) {
    return {}
  }

  if (meta.name === 'auth.bind') {
    return {
      authorization: '已绑定待鉴权'
    }
  }

  if (meta.name === 'auth.login') {
    return {
      authorization: '已授权'
    }
  }

  if (meta.name === 'system.ping') {
    return {}
  }

  if (meta.name === 'vehicle.unlock') {
    return {
      lockState: 'unlocked',
      authorization: '已授权'
    }
  }

  if (meta.name === 'vehicle.lock') {
    return {
      lockState: 'locked',
      authorization: '已授权'
    }
  }

  if (meta.name === 'vehicle.trunk') {
    return {
      trunkOpen: !current.trunkOpen
    }
  }

  if (meta.name === 'vehicle.find') {
    return {
      recentSpeakerPreset: '寻车提醒',
      speakerStatus: '执行寻车中'
    }
  }

  if (meta.name === 'climate.switch') {
    return {
      climateOn: typeof payload.enabled === 'boolean' ? payload.enabled : !current.climateOn
    }
  }

  if (meta.name === 'climate.temperature') {
    return {
      climateOn: true,
      targetTemp: payload.targetTemp || current.targetTemp
    }
  }

  if (meta.name === 'ambient.mode') {
    return {
      ambientOn: true,
      ambientMode: payload.mode || current.ambientMode,
      ambientColor: payload.color || current.ambientColor,
      ambientBrightness: payload.brightness || current.ambientBrightness
    }
  }

  if (meta.name === 'ambient.color') {
    return {
      ambientOn: true,
      ambientColor: payload.color || current.ambientColor
    }
  }

  if (meta.name === 'ambient.brightness') {
    return {
      ambientOn: true,
      ambientBrightness: typeof payload.brightness === 'number'
        ? payload.brightness
        : current.ambientBrightness
    }
  }

  if (meta.name === 'ambient.switch') {
    return {
      ambientOn: typeof payload.enabled === 'boolean' ? payload.enabled : !current.ambientOn
    }
  }

  if (meta.name === 'ambient.zone') {
    return {
      ambientZone: payload.zone || current.ambientZone
    }
  }

  if (meta.name === 'ambient.linkage') {
    return {
      ambientLinkage: mergeSmartLinkageConfig(current.ambientLinkage, payload.smartLinkage || {})
    }
  }

  if (meta.name === 'speaker.play') {
    return {
      speakerStatus: '播放中',
      recentSpeakerPreset: payload.preset || current.recentSpeakerPreset,
      latency: payload.live ? '84ms' : '62ms'
    }
  }

  if (meta.name === 'speaker.stop') {
    return {
      speakerStatus: '空闲中'
    }
  }

  if (meta.name === 'speaker.volume') {
    return {
      speakerVolume: typeof payload.volume === 'number' ? payload.volume : current.speakerVolume
    }
  }

  if (meta.name === 'speaker.template') {
    return {
      selectedVoiceTemplateId: payload.templateId || current.selectedVoiceTemplateId,
      recentSpeakerPreset: payload.templateName || current.recentSpeakerPreset
    }
  }

  if (meta.name === 'voice.module') {
    return {
      voiceModuleEnabled: typeof payload.enabled === 'boolean'
        ? payload.enabled
        : current.voiceModuleEnabled
    }
  }

  if (meta.name === 'voice.rule') {
    return {
      voiceRules: Object.assign({}, current.voiceRules || {}, {
        [payload.ruleKey]: typeof payload.enabled === 'boolean' ? payload.enabled : true
      })
    }
  }

  if (meta.name === 'voice.content') {
    return {
      customVoiceContent: payload.content || current.customVoiceContent,
      recentSpeakerPreset: payload.templateName || current.recentSpeakerPreset
    }
  }

  if (meta.name === 'speaker.sound') {
    return {
      speakerSound: {
        source: payload.source || 'preset',
        soundId: payload.soundId || '',
        soundName: payload.soundName || current.recentSpeakerPreset,
        fileName: payload.fileName || ''
      },
      recentSpeakerPreset: payload.soundName || current.recentSpeakerPreset
    }
  }

  return {}
}

function handleIncomingValue(rawValue, source = 'notify') {
  const decoded = decodeResponse(rawValue)
  updateState({
    lastRxPacket: clonePacket(decoded.raw)
  })

  if (decoded.seq && state.pendingCommands[decoded.seq]) {
    const pending = state.pendingCommands[decoded.seq]
    delete state.pendingCommands[decoded.seq]
    clearTimeout(pending.timer)
    if (decoded.ok) {
      pending.resolve(decoded)
    } else {
      pending.reject(new Error(decoded.message || '设备返回失败'))
    }
  }

  if (!decoded.ok) {
    updateState({
      lastError: decoded.message
    })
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

function dedupeDevices(devices) {
  const map = new Map()
  devices.forEach((item) => {
    if (!item.deviceId) {
      return
    }
    map.set(item.deviceId, {
      deviceId: item.deviceId,
      name: item.name || item.localName || '未命名设备',
      RSSI: item.RSSI
    })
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

function getMockDevices() {
  return [
    { deviceId: 'mock-catbox-pro', name: '猫哥车盒 Pro', RSSI: -58 },
    { deviceId: 'mock-catbox-lite', name: '猫哥车盒 Lite', RSSI: -66 }
  ]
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
  appendLog('info', '初始化蓝牙', '检查权限并准备打开适配器')
  
  if (state.mockEnabled && !supportsWxBle()) {
    return openAdapter().then(() => getBleStatus())
  }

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
          updateState({
            adapterReady: true,
            mockMode: false,
            lastError: ''
          })
          appendLog('success', '蓝牙适配器就绪', '微信 BLE API 可用')
          resolve(getBleStatus())
        },
        fail: (error) => {
          updateState({
            adapterReady: false,
            connected: false,
            lastError: error.errMsg || '蓝牙适配器不可用'
          })
          appendLog('error', '蓝牙适配器失败', error.errMsg || '蓝牙适配器不可用')
          reject(error)
        }
      })
    },
    () => {
      if (!state.mockEnabled) {
        updateState({
          adapterReady: false,
          connected: false,
          lastError: '当前环境不支持 BLE，且已关闭 Mock 模式'
        })
        appendLog('warn', 'Mock 模式已关闭', '请在支持微信 BLE 的环境中调试')
        return Promise.reject(new Error('当前环境不支持 BLE，且已关闭 Mock 模式'))
      }
      updateState({
        adapterReady: true,
        mockMode: true,
        lastError: '',
        discoveredDevices: getMockDevices()
      })
      appendLog('info', '进入 Mock 模式', '当前环境不支持微信 BLE API')
      return getBleStatus()
    }
  )
}

function closeAdapter() {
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
              let shouldAutoConnect = false
              let targetDevice = null

              const newDevices = (result.devices || []).map((item) => {
                // 如果没有名字，尝试通过其他信息或者提供一个更友好的默认值
                let deviceName = item.name || item.localName
                if (!deviceName) {
                  // 如果存在制造商数据，很多时候里面包含了设备特定标识
                  deviceName = '未知设备 ' + item.deviceId.slice(-4)
                }

                const deviceRecord = {
                  deviceId: item.deviceId,
                  name: deviceName,
                  RSSI: item.RSSI
                }

                // 检查是否是上次连接过的设备，如果是，并且开启了自动重连，则标记
                if (state.autoReconnect && state.lastDevice && state.lastDevice.deviceId === item.deviceId && !state.connected) {
                  shouldAutoConnect = true
                  targetDevice = deviceRecord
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

              // 如果发现了上次的设备，主动去连
              if (shouldAutoConnect && targetDevice) {
                appendLog('info', '发现历史设备', '触发自动重连: ' + targetDevice.name)
                stopDiscovery() // 找到就停扫，省电防干扰
                connectDevice({
                  deviceId: targetDevice.deviceId,
                  name: targetDevice.name
                }).catch(() => {
                  appendLog('warn', '自动重连失败', targetDevice.name)
                })
              }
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
          updateState({
            scanning: false,
            lastError: error.errMsg || '搜索蓝牙设备失败'
          })
          reject(error)
        }
      })
    },
    () => {
      updateState({
        adapterReady: true,
        scanning: true,
        mockMode: true,
        discoveredDevices: getMockDevices(),
        lastError: ''
      })
      return getDiscoveredDevices()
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
      appendLog('info', '停止搜索', 'Mock 搜索已结束')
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
  const configuredServiceId = (state.serviceId || '').toLowerCase()
  const prioritized = []
  const fallback = []

  services.forEach((service) => {
    if (!service || !service.uuid) {
      return
    }

    if (service.uuid.toLowerCase() === configuredServiceId) {
      prioritized.push(service)
      return
    }

    fallback.push(service)
  })

  const candidates = [...prioritized, ...fallback]
  let lastChannelError = null

  for (const service of candidates) {
    try {
      const characteristics = await getDeviceCharacteristics(deviceId, service.uuid)
      const writable = characteristics.find((item) => item.properties && item.properties.write)
      const notifiable = characteristics.find((item) => item.properties && (item.properties.notify || item.properties.indicate))

      if (writable && notifiable) {
        updateState({
          serviceId: service.uuid,
          writeCharacteristicId: writable.uuid,
          notifyCharacteristicId: notifiable.uuid,
          characteristics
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

function connectDevice(options = {}) {
  const { deviceId = state.deviceId, name } = options

  return wrapWxApi(
    (resolve, reject) => {
      wx.createBLEConnection({
        deviceId,
        timeout: 10000,
        success: () => {
          appendLog('info', '开始连接设备', resolveDeviceLabel(deviceId, name))
          updateState({
            connected: true,
            deviceId,
            deviceName: resolveDeviceLabel(deviceId, name),
            lastSync: nowTime(),
            lastError: ''
          })
          saveLastDevice({
            deviceId,
            name: resolveDeviceLabel(deviceId, name)
          })
          getDeviceServices(deviceId)
            .then((services) => {
              if (!services.length) {
                throw new Error('未发现蓝牙服务')
              }

              return resolveCommunicationChannel(deviceId, services)
            })
            .then((channel) => enableNotify(deviceId, channel.serviceId, channel.notifyCharacteristicId))
            .then(() => {
              // 连接建立并监听特征值后，主动触发握手逻辑 (如果需要验证安全，此处可以改为先下发 auth.login，等待回执后再视为真正可用)
              appendLog('success', '设备通道建立成功', resolveDeviceLabel(deviceId, name))
              // [Auth] 触发鉴权流程
              return triggerAuthLogin(deviceId)
            })
            .then(() => {
                appendLog('success', '鉴权通过', '已取得设备控制权')
                startPingTimer()
                updateVehicleState({}, {
                  type: 'connect',
                  event: 'vehicle.state',
                  message: '设备已连接并鉴权'
                })
                resolve(getBleStatus())
              })
              .catch((error) => {
                stopPingTimer()
                updateState({
                  connected: false,
                  notifyEnabled: false,
                  lastError: (error && error.errMsg) || error.message || '设备连接后初始化失败'
                })
              appendLog('error', '连接后初始化失败', state.lastError)
              closeDeviceConnectionSilently(deviceId).finally(() => reject(error))
            })
        },
        fail: (error) => {
          updateState({
            connected: false,
            lastError: error.errMsg || '连接蓝牙设备失败'
          })
          appendLog('error', '设备连接失败', error.errMsg || resolveDeviceLabel(deviceId, name))
          handleAutoReconnect()
          reject(error)
        }
      })
    },
    () => {
      updateState({
        adapterReady: true,
        connected: true,
        mockMode: true,
        deviceId: deviceId || 'mock-catbox-pro',
        deviceName: resolveDeviceLabel(deviceId, name) || '猫哥车盒 Mock',
        serviceId: DEFAULT_SERVICE,
        writeCharacteristicId: DEFAULT_WRITE_CHARACTERISTIC,
        notifyCharacteristicId: DEFAULT_NOTIFY_CHARACTERISTIC,
        services: [{ uuid: DEFAULT_SERVICE, isPrimary: true }],
        characteristics: [
          { uuid: DEFAULT_WRITE_CHARACTERISTIC, properties: { write: true } },
          { uuid: DEFAULT_NOTIFY_CHARACTERISTIC, properties: { notify: true } }
        ],
        notifyEnabled: true,
        lastSync: nowTime(),
        lastError: ''
      })
      appendLog('success', 'Mock 设备已连接', state.deviceName)
      saveLastDevice({
        deviceId: state.deviceId,
        name: state.deviceName
      })
      // 模拟握手
      return triggerAuthLogin(state.deviceId).then(() => {
        startPingTimer()
        updateVehicleState({}, {
          type: 'connect',
          event: 'vehicle.state',
          message: 'Mock 设备已连接'
        })
        return getBleStatus()
      })
    }
  )
}

function triggerAuthLogin(deviceId) {
  return new Promise((resolve, reject) => {
    const storage = getStorage()
    const token = storage ? storage.getStorageSync('bluetoothMini.masterToken') : ''

    if (!token) {
      updateVehicleState({ authorization: '未授权' })
      reject(new Error('未找到绑定凭证，请先完成设备绑定'))
      return
    }

    sendCommand('auth.login', { token, timestamp: Date.now() })
      .then((result) => {
        if (result && result.vehicleDelta && result.vehicleDelta.authorization) {
          updateVehicleState({ authorization: result.vehicleDelta.authorization })
        } else {
          updateVehicleState({ authorization: '已授权' })
        }
        resolve()
      })
      .catch((err) => {
        updateVehicleState({ authorization: '未授权' })
        closeDeviceConnectionSilently(deviceId).finally(() => reject(err))
      })
  })
}

let reconnectTimer = null
let reconnectCount = 0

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
    connectDevice({
      deviceId: state.lastDevice.deviceId,
      name: state.lastDevice.name
    }).then(() => {
      reconnectCount = 0
    }).catch(() => {
      // failed again, handled inside connectDevice
    })
  }, backoff)
}

function disconnectDevice() {
  return wrapWxApi(
    (resolve) => {
      stopPingTimer()
      wx.closeBLEConnection({
        deviceId: state.deviceId,
        complete: () => {
          updateState({
            connected: false,
            notifyEnabled: false
          })
          appendLog('info', '设备已断开', state.deviceName)
          updateVehicleState({
            speakerStatus: '空闲中'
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
      appendLog('info', 'Mock 设备已断开', state.deviceName)
      updateVehicleState({
        speakerStatus: '空闲中'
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
          const primary = services.find((item) => item.isPrimary) || services[0]
          updateState({
            services,
            serviceId: (primary && primary.uuid) || state.serviceId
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
      const services = [{ uuid: DEFAULT_SERVICE, isPrimary: true }]
      updateState({
        services,
        serviceId: DEFAULT_SERVICE
      })
      return services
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
          const writable = characteristics.find((item) => item.properties && item.properties.write)
          const notifiable = characteristics.find((item) => item.properties && (item.properties.notify || item.properties.indicate))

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
      const characteristics = [
        { uuid: DEFAULT_WRITE_CHARACTERISTIC, properties: { write: true } },
        { uuid: DEFAULT_NOTIFY_CHARACTERISTIC, properties: { notify: true } }
      ]
      updateState({
        characteristics,
        serviceId,
        writeCharacteristicId: DEFAULT_WRITE_CHARACTERISTIC,
        notifyCharacteristicId: DEFAULT_NOTIFY_CHARACTERISTIC
      })
      return characteristics
    }
  )
}

function setActiveChannel(config = {}) {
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
    frameMode: state.frameMode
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
          wx.onBLECharacteristicValueChange((result) => {
            if (
              result.deviceId === state.deviceId &&
              result.serviceId === state.serviceId &&
              result.characteristicId === state.notifyCharacteristicId
            ) {
              handleIncomingValue(result.value, 'notify')
            }
          })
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
      updateState({
        notifyEnabled: true,
        lastError: ''
      })
      appendLog('success', 'Mock 通知订阅成功', characteristicId)
      return getBleStatus()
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
      appendLog('info', 'Mock 通知已关闭', characteristicId)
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
    modeText: state.mockMode ? 'Mock 模式' : '真实蓝牙',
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
    mockMode: state.mockMode,
    deviceId: state.deviceId,
    deviceName: state.deviceName,
    serviceId: state.serviceId,
    writeCharacteristicId: state.writeCharacteristicId,
    notifyCharacteristicId: state.notifyCharacteristicId,
    protocolVersion: state.protocolVersion || getProtocolConfig().version,
    frameMode: state.frameMode || getProtocolConfig().frameMode,
    mockEnabled: state.mockEnabled,
    autoReconnect: state.autoReconnect,
    notifyEnabled: state.notifyEnabled,
    lastSync: state.lastSync,
    lastError: state.lastError,
    discoveredCount: state.discoveredDevices.length,
    lastDevice: state.lastDevice
  }
}

function createMockResponse(commandName, payload, packet) {
  return {
    version: 'v1',
    seq: packet.seq,
    type: 'notify',
    event: 'vehicle.state',
    code: 0,
    message: '执行成功',
    command: packet.command,
    payload,
    vehicleDelta: createMockVehicleDelta(commandName, payload)
  }
}

function sendCommand(commandKeyOrName, payload = {}) {
  const { command, commandCode, frame, seq } = encodeCommand(commandKeyOrName, payload)
  const meta = getCommandMeta(commandKeyOrName)

  if (!state.connected && !state.mockMode) {
    appendLog('warn', '发送失败', '蓝牙未连接')
    return Promise.reject(new Error('蓝牙未连接'))
  }

  if (
    meta &&
    !state.mockMode &&
    meta.name !== 'auth.bind' &&
    meta.name !== 'auth.login' &&
    meta.name !== 'system.ping' &&
    !isAuthorized()
  ) {
    appendLog('warn', '发送失败', `${command} 未鉴权`)
    return Promise.reject(new Error('设备未鉴权'))
  }

  const task = new Promise((resolve, reject) => {
    if (state.mockMode) {
      appendLog('info', 'TX (Mock)', `${command} ${JSON.stringify(payload)}`)
      const delta = createMockVehicleDelta(command, payload)
      updateState({ lastTxPacket: JSON.parse(frame) })
      
      setTimeout(() => {
        updateVehicleState(delta, {
          type: 'response',
          event: 'command.success',
          command,
          message: '指令执行成功'
        })
        appendLog('success', 'RX (Mock)', '执行成功')
        resolve({ ok: true, vehicleDelta: delta })
      }, 300)
      return
    }

    let buffer
    try {
      buffer = typeof wx.base64ToArrayBuffer === 'function' && !frame.includes('{')
        ? wx.base64ToArrayBuffer(frame)
        : stringToBuffer(frame)
    } catch (e) {
      buffer = stringToBuffer(frame)
    }

    appendLog('info', 'TX', `${command} (Seq: ${seq})`)
    updateState({ lastTxPacket: JSON.parse(frame) })

    enqueueTxTask({
      deviceId: state.deviceId,
      serviceId: state.serviceId,
      characteristicId: state.writeCharacteristicId,
      buffer,
      commandId: command,
      timestamp: Date.now(),
      resolve: () => {
        const timer = setTimeout(() => {
          if (state.pendingCommands[seq]) {
            delete state.pendingCommands[seq]
            reject(new Error('等待设备回执超时'))
          }
        }, 3000)

        state.pendingCommands[seq] = {
          resolve,
          reject,
          timer,
          command
        }
      },
      reject: (err) => {
        appendLog('error', 'TX 失败', err.message || command)
        reject(err)
      }
    })
  })

  return task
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
  sendCommand
}
