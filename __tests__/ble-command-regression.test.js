const SERVICE_UUID = '0000FFE0-0000-1000-8000-00805F9B34FB'
const WRITE_UUID = '0000FFE1-0000-1000-8000-00805F9B34FB'
const NOTIFY_UUID = '0000FFE2-0000-1000-8000-00805F9B34FB'
const REQUEST_SOF = Buffer.from([0xef])
const RESPONSE_SOF = Buffer.from([0xfe])
const TEST_DEVICE_SECRET = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'
const TAG_TO_PAYLOAD_KEY = {
  0x05: 'deviceName',
  0x11: 'hex',
  0x23: 'templateId',
  0x15: 'rule',
  0x16: 'state'
}

function checksum16(buffer = Buffer.alloc(0)) {
  return Array.from(buffer).reduce((sum, byte) => (sum + byte) & 0xffff, 0)
}

function decodeFrame(buffer = Buffer.alloc(0)) {
  const {
    decodeBinaryPacket,
    setProtocolConfig,
  } = require('../miniprogram/utils/protocol')
  if (buffer.length < 13) {
    throw new Error('frame too short')
  }
  expect(buffer.subarray(0, 1).equals(REQUEST_SOF)).toBe(true)
  const payloadLength = buffer.readUInt16BE(9)
  const totalLength = 13 + payloadLength
  const frame = buffer.subarray(0, totalLength)
  const body = frame.subarray(0, totalLength - 2)
  expect(frame.readUInt16BE(totalLength - 2)).toBe(checksum16(body))

  setProtocolConfig({
    version: 'v1.2',
    frameMode: 'simple',
    encryptionType: 0,
    encryptionKeyHex: ''
  })
  const decoded = decodeBinaryPacket(frame)

  return {
    sof: frame.subarray(0, 1).toString('hex').toUpperCase(),
    seq: decoded.seq,
    command: decoded.command,
    commandCode: decoded.commandCode,
    subCommand: decoded.subCommand,
    deviceIdentifierHex: decoded.deviceIdentifierHex,
    code: decoded.code,
    payloadLength,
    payload: decoded.payload || {}
  }
}

function fieldText(frame, tag) {
  const value = frame.payload[TAG_TO_PAYLOAD_KEY[tag]]
  return typeof value === 'string' ? value : ''
}

function fieldBool(frame, tag) {
  return !!frame.payload[TAG_TO_PAYLOAD_KEY[tag]]
}

function findPacketByCommand(packets = [], command) {
  return packets.find((item) => item.command === command)
}

function rewriteChecksum(frame = Buffer.alloc(0)) {
  const next = Buffer.from(frame)
  const body = next.subarray(0, next.length - 2)
  next.writeUInt16BE(checksum16(body), next.length - 2)
  return next
}

function buildResponse(packet = {}) {
  const protocol = require('../miniprogram/utils/protocol')
  const options = {
    seq: packet.seq,
    code: packet.code || 0,
    type: packet.type || 'response',
    message: packet.message || '成功',
    event: packet.event || 'command.response',
    vehicleDelta: packet.vehicleDelta || {}
  }
  return protocol.encodeResponse(packet.command || 'auth.login', packet.payload || {}, Object.assign(options, {
    deviceIdentifierHex: packet.deviceIdentifierHex || Buffer.from(
      protocol.resolveDeviceIdentifier({ deviceId: 'device-1' })
    ).toString('hex').toUpperCase()
  })).frame
}

function createWxBleMock(options = {}) {
  const {
    mtu = 23,
    setMtuSucceeds = true,
    writeDelayMs = 0,
    failWriteAt = 0,
    connectionFailures = 0,
    connectionFailureCode = 10003,
    serviceDiscoveryFailures = 0,
    serviceUuid = SERVICE_UUID,
    writeUuid = WRITE_UUID,
    notifyUuid = NOTIFY_UUID,
    characteristics = null,
    autoRespondToPing = true,
    initialStorage = {}
  } = options

  const storage = Object.assign({}, initialStorage)
  const writes = []
  const packets = []
  const characteristicValueHandlers = []
  const connectionStateHandlers = []
  let assembledBuffer = Buffer.alloc(0)
  let connectionAttempts = 0
  let writeAttempts = 0
  let serviceDiscoveryAttempts = 0
  let activeDeviceId = ''
  const bleEvents = []
  const discoveredCharacteristics = characteristics || [
    { uuid: writeUuid, properties: { write: true } },
    { uuid: notifyUuid, properties: { notify: true } }
  ]
  const activeNotifyUuid = (
    discoveredCharacteristics.find((item) => item.properties
      && (item.properties.notify || item.properties.indicate)) || {}
  ).uuid || notifyUuid

  const flushFrames = () => {
    while (assembledBuffer.length >= 13) {
      const sofIndex = assembledBuffer.indexOf(REQUEST_SOF)
      if (sofIndex === -1) {
        assembledBuffer = Buffer.alloc(0)
        return
      }
      if (sofIndex > 0) {
        assembledBuffer = assembledBuffer.subarray(sofIndex)
      }
      if (assembledBuffer.length < 13) {
        return
      }
      const payloadLength = assembledBuffer.readUInt16BE(9)
      const totalLength = 13 + payloadLength
      if (assembledBuffer.length < totalLength) {
        return
      }
      const frameBuffer = assembledBuffer.subarray(0, totalLength)
      assembledBuffer = assembledBuffer.subarray(totalLength)
      const packet = decodeFrame(frameBuffer)
      packets.push(packet)
      if (autoRespondToPing && packet.command === 'system.ping') {
        const response = buildResponse({
          command: 'system.ping',
          seq: packet.seq,
          deviceIdentifierHex: packet.deviceIdentifierHex,
          payload: { battery: 87, rssi: -52, lockState: 'locked' }
        })
        const value = new Uint8Array(response).slice().buffer
        characteristicValueHandlers.forEach((handler) => handler({
          deviceId: activeDeviceId,
          serviceId: serviceUuid,
          characteristicId: activeNotifyUuid,
          value
        }))
      }
    }
  }

  return {
    __writes: writes,
    __packets: packets,
    __storage: storage,
    __characteristicValueHandlers: characteristicValueHandlers,
    __connectionStateHandlers: connectionStateHandlers,
    __bleEvents: bleEvents,
    get __connectionAttempts() {
      return connectionAttempts
    },
    get __writeAttempts() {
      return writeAttempts
    },
    get __serviceDiscoveryAttempts() {
      return serviceDiscoveryAttempts
    },
    __emitConnectionState(result) {
      connectionStateHandlers.forEach((handler) => handler(result))
    },
    getSetting({ success }) {
      success({ authSetting: {} })
    },
    openBluetoothAdapter({ success }) {
      success({})
    },
    closeBluetoothAdapter({ complete }) {
      if (complete) {
        complete({})
      }
    },
    startBluetoothDevicesDiscovery({ success }) {
      bleEvents.push('start-discovery')
      success({})
    },
    stopBluetoothDevicesDiscovery({ success, complete }) {
      bleEvents.push('stop-discovery')
      if (success) success({})
      if (complete) complete({})
    },
    getBluetoothDevices({ success }) {
      success({ devices: [] })
    },
    onBluetoothDeviceFound() {},
    createBLEConnection({ deviceId, success, fail }) {
      connectionAttempts += 1
      bleEvents.push('create-connection')
      if (connectionAttempts <= connectionFailures) {
        fail({ errCode: connectionFailureCode, errMsg: 'mock connection failed' })
        return
      }
      activeDeviceId = deviceId
      success({})
    },
    closeBLEConnection({ complete }) {
      if (complete) {
        complete({})
      }
    },
    getBLEDeviceServices({ success, fail }) {
      serviceDiscoveryAttempts += 1
      if (serviceDiscoveryAttempts <= serviceDiscoveryFailures) {
        fail({ errCode: 10004, errMsg: 'mock services not ready' })
        return
      }
      success({
        services: [{ uuid: serviceUuid, isPrimary: true }]
      })
    },
    getBLEDeviceCharacteristics({ success }) {
      success({
        characteristics: discoveredCharacteristics
      })
    },
    notifyBLECharacteristicValueChange({ success, complete }) {
      if (success) {
        success({})
      }
      if (complete) {
        complete({})
      }
    },
    onBLECharacteristicValueChange(handler) {
      characteristicValueHandlers.push(handler)
    },
    onBLEConnectionStateChange(handler) {
      connectionStateHandlers.push(handler)
    },
    setBLEMTU({ success, fail }) {
      if (setMtuSucceeds) {
        success({ mtu })
      } else if (fail) {
        fail({ errMsg: 'set mtu not supported' })
      }
    },
    writeBLECharacteristicValue({ value, success, fail, complete }) {
      try {
        const chunkBuffer = Buffer.from(new Uint8Array(value))
        writeAttempts += 1
        const writeAttempt = writeAttempts
        writes.push(chunkBuffer)
        const finishWrite = () => {
          if (failWriteAt && writeAttempt === failWriteAt) {
            if (fail) fail(new Error('mock write failed'))
            if (complete) complete({})
            return
          }
          assembledBuffer = Buffer.concat([assembledBuffer, chunkBuffer])
          if (success) success({})
          if (complete) complete({})
          flushFrames()
        }
        if (writeDelayMs > 0) {
          setTimeout(finishWrite, writeDelayMs)
        } else {
          finishWrite()
        }
      } catch (error) {
        if (fail) fail(error)
        if (complete) complete({})
      }
    },
    getStorageSync(key) {
      return storage[key] || ''
    },
    setStorageSync(key, value) {
      storage[key] = value
    },
    removeStorageSync(key) {
      delete storage[key]
    }
  }
}

function waitForTurn(ms = 30) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

async function loadBleWithConnection(options = {}) {
  jest.resetModules()
  global.wx = createWxBleMock(Object.assign({}, options, {
    initialStorage: Object.assign({
      'bluetoothMini.deviceSecretHex': TEST_DEVICE_SECRET
    }, options.initialStorage || {})
  }))
  const ble = require('../miniprogram/utils/ble')
  await ble.initBle()
  await ble.connectDevice({
    deviceId: 'device-1',
    name: 'CBSim'
  })
  return {
    ble,
    wx: global.wx
  }
}

function mockDecodeResponse(packet) {
  const protocol = require('../miniprogram/utils/protocol')
  jest.spyOn(protocol, 'decodeResponse').mockImplementation(() => {
    const command = packet.command || ''
    const base = {
      ok: true,
      seq: packet.seq || 0,
      code: 0,
      message: '成功',
      type: 'response',
      event: 'command.response',
      command,
      payload: {},
      vehicleDelta: {}
    }

    if (command === 'auth.bind') {
      base.vehicleDelta = { authorization: '已绑定待鉴权', masterToken: 'sim-master-token' }
    } else if (command === 'auth.login') {
      base.vehicleDelta = { authorization: '已授权' }
    } else if (command === 'voice.rule') {
      base.vehicleDelta = { voiceRules: { [packet.payload.ruleKey || packet.payload.rule]: packet.payload.enabled || packet.payload.state } }
    }

    return Object.assign({}, base, packet)
  })
}

function emitNotifyPacket(ble, packet) {
  const protocol = require('../miniprogram/utils/protocol')
  const encoded = protocol.encodeResponse(packet.command || 'auth.login', packet.payload || {}, {
    seq: packet.seq,
    code: packet.code || 0,
    type: packet.type || 'response',
    message: packet.message || '成功',
    event: packet.event || 'command.response',
    vehicleDelta: packet.vehicleDelta || {},
    deviceIdentifierHex: packet.deviceIdentifierHex || Buffer.from(
      protocol.resolveDeviceIdentifier({ deviceId: 'device-1' })
    ).toString('hex').toUpperCase()
  })
  ble.handleIncomingValue(encoded.frame)
}

describe('ble command regression', () => {
  beforeEach(() => {
    jest.useRealTimers()
  })

  afterEach(() => {
    delete global.wx
    jest.resetModules()
    jest.restoreAllMocks()
  })

  test('连接时应完成 MTU 协商并扩大写入块大小', async () => {
    const { ble } = await loadBleWithConnection({
      mtu: 247,
      setMtuSucceeds: true
    })

    const status = ble.getBleStatus()
    expect(status.mtu).toBe(247)
    expect(status.writeChunkSize).toBe(244)
  })

  test('未绑定设备建立 GATT 与通知通道后立即算蓝牙连接成功', async () => {
    jest.resetModules()
    jest.useFakeTimers()
    global.wx = createWxBleMock({ autoRespondToPing: false })
    const ble = require('../miniprogram/utils/ble')
    await ble.initBle()

    const connection = ble.connectDevice({ deviceId: 'device-1', name: 'CBSim' })
    await expect(connection).resolves.toMatchObject({ connected: true, notifyEnabled: true })
    expect(global.wx.__packets.some((item) => item.command === 'system.ping')).toBe(false)
    expect(ble.getBleStatus()).toMatchObject({
      connected: true,
      notifyEnabled: true,
      lastError: ''
    })
    jest.useRealTimers()
  })

  test('后台登录超时不应断开已经建立的蓝牙连接', async () => {
    jest.resetModules()
    jest.useFakeTimers()
    global.wx = createWxBleMock({
      initialStorage: {
        'bluetoothMini.deviceSecretHex': 'A1B2C3D4E5F60718293A4B5C6D7E8F90',
        'bluetoothMini.masterToken': 'sim-master-token',
        'bluetoothMini.boundDeviceId': 'device-1'
      }
    })
    const ble = require('../miniprogram/utils/ble')
    await ble.initBle()

    await expect(ble.connectDevice({ deviceId: 'device-1', name: 'CBSim' }))
      .resolves.toMatchObject({ connected: true, notifyEnabled: true })
    await jest.advanceTimersByTimeAsync(20)
    expect(global.wx.__packets.some((item) => item.command === 'auth.challenge')).toBe(true)

    await jest.advanceTimersByTimeAsync(3100)
    expect(ble.getBleStatus()).toMatchObject({
      connected: true,
      notifyEnabled: true,
      lastError: '设备协议暂未响应'
    })
    jest.useRealTimers()
  })

  test('重复开启通知时只注册一次特征值监听器', async () => {
    const { ble, wx } = await loadBleWithConnection()

    await ble.enableNotify()

    expect(wx.__characteristicValueHandlers).toHaveLength(1)
  })

  test('设备异常断开时应立即更新状态并结束等待中的指令', async () => {
    const { ble, wx } = await loadBleWithConnection()
    ble.setBleConfig({ autoReconnect: false })
    const commandPromise = ble.sendCommand('auth.challenge', { purpose: 'bind' })
    await waitForTurn(30)

    wx.__emitConnectionState({ deviceId: 'device-1', connected: false })

    await expect(commandPromise).rejects.toThrow('蓝牙连接已断开')
    expect(ble.getBleStatus()).toMatchObject({
      connected: false,
      notifyEnabled: false,
      lastError: '蓝牙连接已断开'
    })
    expect(ble.getVehicleState()).toMatchObject({
      authorization: '待连接',
      speakerStatus: '未知'
    })
  })

  test('设备异常断开后应按配置自动发起重连', async () => {
    const { wx } = await loadBleWithConnection()
    jest.useFakeTimers()

    wx.__emitConnectionState({ deviceId: 'device-1', connected: false })
    jest.advanceTimersByTime(1000)

    expect(wx.__connectionAttempts).toBe(2)
    jest.useRealTimers()
  })

  test('不允许把历史占位值保存为设备配对密钥', () => {
    jest.resetModules()
    global.wx = createWxBleMock()
    const ble = require('../miniprogram/utils/ble')

    expect(() => ble.setDeviceSecretHex('00112233445566778899AABBCCDDEEFF'))
      .toThrow('请输入车盒实际的32位配对密钥')
    expect(global.wx.__storage['bluetoothMini.deviceSecretHex']).toBeUndefined()
  })

  test('初始化时应清理历史占位密钥及其失效绑定令牌', async () => {
    jest.resetModules()
    global.wx = createWxBleMock({
      initialStorage: {
        'bluetoothMini.deviceSecretHex': '00112233445566778899AABBCCDDEEFF',
        'bluetoothMini.masterToken': 'stale-token'
      }
    })
    const ble = require('../miniprogram/utils/ble')

    await ble.initBle()
    await expect(ble.connectDevice({ deviceId: 'device-1', name: 'CBSim' }))
      .resolves.toMatchObject({ connected: true })
    expect(global.wx.__storage['bluetoothMini.deviceSecretHex']).toBeUndefined()
    expect(global.wx.__storage['bluetoothMini.masterToken']).toBeUndefined()
    expect(ble.getVehicleState().authorization).toBe('未授权')
  })

  test('连接非 FFE0 设备时应直接拒绝建立业务通道', async () => {
    jest.resetModules()
    global.wx = createWxBleMock({
      serviceUuid: 'D0611E78-BBB4-4591-A5F8-487910AE4366',
      writeUuid: '8667556C-9A37-4C91-84ED-54EE27D90049',
      notifyUuid: '8667556C-9A37-4C91-84ED-54EE27D90049'
    })
    const ble = require('../miniprogram/utils/ble')

    await ble.initBle()
    await expect(ble.connectDevice({
      deviceId: 'device-random',
      name: 'MacBook Pro'
    })).rejects.toThrow('当前设备不是车盒协议设备，请选择带 FFE0 服务的设备')
    expect(ble.getLastDevice()).toBeNull()
  })

  test('连接时应兼容设备返回短格式 FFE0 服务 UUID', async () => {
    const { ble } = await loadBleWithConnection({ serviceUuid: 'FFE0' })

    expect(ble.getBleStatus()).toMatchObject({
      connected: true,
      serviceId: 'FFE0',
      notifyEnabled: true
    })
  })

  test('连接时应优先使用实体模块的 FFE1 合并 Write 与 Notify 特征', async () => {
    const { ble } = await loadBleWithConnection({
      characteristics: [
        { uuid: NOTIFY_UUID, properties: { write: true, writeNoResponse: true } },
        { uuid: WRITE_UUID, properties: { write: true, writeNoResponse: true, notify: true } }
      ]
    })

    expect(ble.getBleStatus()).toMatchObject({
      connected: true,
      writeCharacteristicId: WRITE_UUID,
      notifyCharacteristicId: WRITE_UUID,
      notifyEnabled: true
    })
  })

  test('连接时应接受仅声明 writeNoResponse 的写特征', async () => {
    const { ble } = await loadBleWithConnection({
      characteristics: [
        { uuid: WRITE_UUID, properties: { writeNoResponse: true } },
        { uuid: NOTIFY_UUID, properties: { notify: true } }
      ]
    })

    expect(ble.getBleStatus()).toMatchObject({
      connected: true,
      writeCharacteristicId: WRITE_UUID,
      notifyCharacteristicId: NOTIFY_UUID,
      notifyEnabled: true
    })
  })

  test('扫描中发起连接时应先停止扫描再建立 GATT', async () => {
    jest.resetModules()
    global.wx = createWxBleMock()
    const ble = require('../miniprogram/utils/ble')
    await ble.initBle()
    await ble.startDiscovery()

    await ble.connectDevice({ deviceId: 'device-1', name: 'CBSim' })

    expect(global.wx.__bleEvents).toEqual([
      'start-discovery',
      'stop-discovery',
      'create-connection'
    ])
    expect(ble.getBleStatus()).toMatchObject({ connected: true, scanning: false })
  })

  test('iOS 系统建链返回 10003 时应清理残留连接并自动重试', async () => {
    jest.resetModules()
    jest.useFakeTimers()
    global.wx = createWxBleMock({ connectionFailures: 1 })
    const ble = require('../miniprogram/utils/ble')
    await ble.initBle()

    const connection = ble.connectDevice({ deviceId: 'device-1', name: 'CBSim' })
    expect(global.wx.__connectionAttempts).toBe(1)
    await jest.advanceTimersByTimeAsync(450)

    await expect(connection).resolves.toMatchObject({ connected: true, notifyEnabled: true })
    expect(global.wx.__connectionAttempts).toBe(2)
    jest.useRealTimers()
  })

  test('GATT 服务列表短暂未就绪时应自动重试', async () => {
    jest.resetModules()
    global.wx = createWxBleMock({ serviceDiscoveryFailures: 1 })
    const ble = require('../miniprogram/utils/ble')
    await ble.initBle()

    await expect(ble.connectDevice({ deviceId: 'device-1', name: 'CBSim' }))
      .resolves.toMatchObject({ connected: true, notifyEnabled: true })
    expect(global.wx.__serviceDiscoveryAttempts).toBe(2)
  })

  test('同一设备的并发连接请求应复用同一个连接任务', async () => {
    jest.resetModules()
    global.wx = createWxBleMock({
      initialStorage: {
        'bluetoothMini.deviceSecretHex': TEST_DEVICE_SECRET
      }
    })
    const ble = require('../miniprogram/utils/ble')
    await ble.initBle()

    const first = ble.connectDevice({ deviceId: 'device-1', name: 'CBSim' })
    const second = ble.connectDevice({ deviceId: 'device-1', name: 'CBSim' })

    expect(second).toBe(first)
    await Promise.all([first, second])
    expect(global.wx.__connectionAttempts).toBe(1)
  })

  test('未鉴权时应拒绝发送业务指令', async () => {
    const { ble } = await loadBleWithConnection({
      setMtuSucceeds: false
    })

    await expect(ble.sendCommand('voiceModule', { enabled: true })).rejects.toThrow('设备未鉴权')
  })

  test('未鉴权时应允许发送 auth.challenge', async () => {
    const { ble, wx } = await loadBleWithConnection({
      setMtuSucceeds: false
    })

    const commandPromise = ble.sendCommand('auth.challenge', { purpose: 'bind' })
    await waitForTurn(80)

    expect(wx.__writes.length).toBeGreaterThan(0)

    const snapshot = ble.getProtocolDebugSnapshot()
    const seq = snapshot.lastTxPacket && snapshot.lastTxPacket.seq
    ble.handleIncomingValue(buildResponse({
      seq,
      command: 'auth.challenge',
      payload: {
        challengeId: 'bind-1',
        purpose: 'bind',
        pairingReady: true,
        deviceNonce: 'nonce-1'
      }
    }))

    await expect(commandPromise).resolves.toMatchObject({
      ok: true,
      command: 'auth.challenge'
    })
  })

  test('设备在写入成功回调前回复时也应匹配当前命令', async () => {
    const { ble } = await loadBleWithConnection({
      writeDelayMs: 80,
      setMtuSucceeds: false
    })

    const commandPromise = ble.sendCommand('auth.challenge', { purpose: 'bind' })
    const snapshot = ble.getProtocolDebugSnapshot()
    const seq = snapshot.lastTxPacket && snapshot.lastTxPacket.seq

    ble.handleIncomingValue(buildResponse({
      seq,
      command: 'auth.challenge',
      payload: {
        challengeId: 'bind-fast',
        purpose: 'bind',
        pairingReady: true,
        deviceNonce: 'nonce-fast'
      }
    }))

    await expect(commandPromise).resolves.toMatchObject({
      ok: true,
      command: 'auth.challenge'
    })
  })

  test('默认 MTU 下应重组多段通知后再解析回执', async () => {
    const { ble } = await loadBleWithConnection({ setMtuSucceeds: false })
    const commandPromise = ble.sendCommand('auth.challenge', { purpose: 'bind' })
    await waitForTurn(30)

    const response = new Uint8Array(buildResponse({
      seq: ble.getProtocolDebugSnapshot().lastTxPacket.seq,
      command: 'auth.challenge',
      payload: {
        challengeId: 'fragmented-challenge',
        deviceNonce: 'fragmented-device-nonce',
        authMode: 'bind',
        pairingReady: true
      }
    }))

    expect(ble.handleIncomingValue(response.slice(0, 7).buffer)).toBeNull()
    expect(ble.handleIncomingValue(response.slice(7, 20).buffer)).toBeNull()
    expect(ble.handleIncomingValue(response.slice(20).buffer)).toMatchObject({
      ok: true,
      command: 'auth.challenge'
    })
    await expect(commandPromise).resolves.toMatchObject({ command: 'auth.challenge' })
  })

  test('未知命令应立即失败且不能阻塞后续命令队列', async () => {
    const { ble } = await loadBleWithConnection({ setMtuSucceeds: false })

    await expect(ble.sendCommand('missing.command')).rejects.toThrow('未知命令')

    const commandPromise = ble.sendCommand('auth.challenge', { purpose: 'bind' })
    await waitForTurn(30)
    ble.handleIncomingValue(buildResponse({
      seq: ble.getProtocolDebugSnapshot().lastTxPacket.seq,
      command: 'auth.challenge',
      payload: {
        challengeId: 'queue-recovered',
        deviceNonce: 'device-nonce',
        authMode: 'bind',
        pairingReady: true
      }
    }))
    await expect(commandPromise).resolves.toMatchObject({ command: 'auth.challenge' })
  })

  test('已有模拟绑定凭证时连接应先 challenge 再携带 proof 自动登录', async () => {
    jest.resetModules()
    global.wx = createWxBleMock({
      mtu: 247,
      initialStorage: {
        'bluetoothMini.masterToken': 'sim-master-token',
        'bluetoothMini.deviceSecretHex': TEST_DEVICE_SECRET
      }
    })
    const ble = require('../miniprogram/utils/ble')
    await ble.initBle()
    const connectPromise = ble.connectDevice({ deviceId: 'device-1', name: 'CBSim' })

    await waitForTurn(40)
    const challengePacket = findPacketByCommand(global.wx.__packets, 'auth.challenge')
    expect(challengePacket).toBeTruthy()
    emitNotifyPacket(ble, {
      seq: challengePacket.seq,
      command: 'auth.challenge',
      payload: {
        challengeId: 'login-challenge-001',
        deviceNonce: 'login-nonce-001',
        authMode: 'device-secret-proof',
        pairingReady: true
      }
    })

    await waitForTurn(40)
    const loginPacket = findPacketByCommand(global.wx.__packets, 'auth.login')
    expect(loginPacket).toBeTruthy()
    expect(loginPacket.payload.token).toBe('sim-master-token')
    expect(loginPacket.payload.challengeId).toBe('login-challenge-001')
    expect(loginPacket.payload.clientNonce).toBeTruthy()
    expect(loginPacket.payload.proof).toMatch(/^[0-9A-F]{16}$/)
    emitNotifyPacket(ble, {
      seq: loginPacket.seq,
      command: 'auth.login',
      payload: { authorization: '已授权' }
    })

    await expect(connectPromise).resolves.toMatchObject({ connected: true })
    expect(ble.isAuthorized()).toBe(true)
  })

  test('已绑定设备的凭证不能用于另一台车盒', async () => {
    jest.resetModules()
    global.wx = createWxBleMock({
      initialStorage: {
        'bluetoothMini.masterToken': 'sim-master-token',
        'bluetoothMini.deviceSecretHex': TEST_DEVICE_SECRET,
        'bluetoothMini.boundDeviceId': 'device-1'
      }
    })
    const ble = require('../miniprogram/utils/ble')
    await ble.initBle()

    await expect(ble.connectDevice({ deviceId: 'device-2', name: '另一台车盒' })).resolves.toMatchObject({
      connected: true,
      deviceId: 'device-2'
    })
    expect(global.wx.__packets.find((item) => item.command === 'auth.challenge')).toBeUndefined()
    expect(ble.getVehicleState().authorization).toBe('未授权')
    expect(global.wx.__storage['bluetoothMini.masterToken']).toBe('sim-master-token')
  })

  test('设备返回鉴权错误时应附带错误码并立即撤销控制权', async () => {
    const { ble, wx } = await loadBleWithConnection({ mtu: 247 })
    const loginPromise = ble.sendCommand('auth.login', { token: 'sim-master-token', timestamp: Date.now() })
    await waitForTurn(30)
    emitNotifyPacket(ble, {
      seq: findPacketByCommand(wx.__packets, 'auth.login').seq,
      command: 'auth.login',
      payload: { authorization: '已授权' }
    })
    await loginPromise
    expect(ble.isAuthorized()).toBe(true)

    const unlockPromise = ble.sendCommand('unlock').catch((error) => error)
    await waitForTurn(30)
    expect(findPacketByCommand(wx.__packets, 'vehicle.unlock')).toBeTruthy()
    emitNotifyPacket(ble, {
      seq: findPacketByCommand(wx.__packets, 'vehicle.unlock').seq,
      command: 'vehicle.unlock',
      code: 4,
      message: '未鉴权'
    })

    const error = await unlockPromise
    expect(error).toBeInstanceOf(Error)
    expect(error.code).toBe(4)
    expect(error.command).toBe('vehicle.unlock')
    expect(ble.isAuthorized()).toBe(false)
    expect(ble.getVehicleState().authorization).toBe('未授权')
  })

  test('物理链路仍连接但会话失效时再次连接应重新鉴权', async () => {
    const { ble, wx } = await loadBleWithConnection({ mtu: 247 })
    wx.setStorageSync('bluetoothMini.masterToken', 'sim-master-token')
    wx.setStorageSync('bluetoothMini.boundDeviceId', 'device-1')

    const loginPromise = ble.sendCommand('auth.login', { token: 'sim-master-token', timestamp: Date.now() })
    await waitForTurn(30)
    emitNotifyPacket(ble, {
      seq: findPacketByCommand(wx.__packets, 'auth.login').seq,
      command: 'auth.login',
      payload: { authorization: '已授权' }
    })
    await loginPromise

    const unlockPromise = ble.sendCommand('unlock').catch((error) => error)
    await waitForTurn(30)
    emitNotifyPacket(ble, {
      seq: findPacketByCommand(wx.__packets, 'vehicle.unlock').seq,
      command: 'vehicle.unlock',
      code: 4,
      message: '会话已失效'
    })
    await unlockPromise

    const reconnectPromise = ble.connectDevice({ deviceId: 'device-1', name: 'CBSim' })
    await waitForTurn(30)
    const challengePacket = wx.__packets.filter((item) => item.command === 'auth.challenge').pop()
    expect(challengePacket).toBeTruthy()
    emitNotifyPacket(ble, {
      seq: challengePacket.seq,
      command: 'auth.challenge',
      payload: {
        challengeId: 'reauth-challenge-001',
        deviceNonce: 'reauth-nonce-001',
        authMode: 'device-secret-proof',
        pairingReady: true
      }
    })

    await waitForTurn(30)
    const reauthPacket = wx.__packets.filter((item) => item.command === 'auth.login').pop()
    expect(reauthPacket.payload.challengeId).toBe('reauth-challenge-001')
    emitNotifyPacket(ble, {
      seq: reauthPacket.seq,
      command: 'auth.login',
      payload: { authorization: '已授权' }
    })

    await expect(reconnectPromise).resolves.toMatchObject({ connected: true })
    expect(wx.__connectionAttempts).toBe(1)
    expect(ble.isAuthorized()).toBe(true)
  })

  test('回执超时后应断开连接并清空旧会话', async () => {
    const { ble } = await loadBleWithConnection({ mtu: 247 })
    ble.setBleConfig({ autoReconnect: false })
    jest.useFakeTimers()

    const commandPromise = ble.sendCommand('auth.challenge', { purpose: 'bind', timestamp: Date.now() })
    const rejection = expect(commandPromise).rejects.toThrow('等待设备回执超时')
    jest.advanceTimersByTime(3100)
    await rejection

    expect(ble.getBleStatus()).toMatchObject({
      connected: false,
      notifyEnabled: false,
      lastError: '等待设备回执超时'
    })
    jest.useRealTimers()
  })

  test('长报文应按块分包发送且保留 UTF-8 内容', async () => {
    const { ble, wx } = await loadBleWithConnection({
      setMtuSucceeds: false
    })

    const commandPromise = ble.sendCommand('auth.bind', {
      key: 'bind:device-1:1716912345678',
      deviceId: 'device-1',
      deviceName: '测试盒子',
      timestamp: 1716912345678
    })
    await waitForTurn(160)

    expect(wx.__writes.length).toBeGreaterThan(1)
    const packet = findPacketByCommand(wx.__packets, 'auth.bind')
    expect(packet).toBeTruthy()
    expect(packet.sof).toBe('EF')
    expect(packet.commandCode).toBe(0x01)
    expect(packet.subCommand).toBe(0x03)
    expect(fieldText(packet, 0x05)).toBe('测试盒子')
    emitNotifyPacket(ble, {
      seq: packet.seq,
      command: 'auth.bind',
      payload: {
        key: 'bind:device-1:1716912345678',
        deviceId: 'device-1',
        deviceName: '测试盒子',
        timestamp: 1716912345678
      }
    })
    await expect(commandPromise).resolves.toMatchObject({ ok: true })
  })

  test('分包写入失败后应取消剩余分片并重置蓝牙连接', async () => {
    const { ble, wx } = await loadBleWithConnection({
      setMtuSucceeds: false,
      failWriteAt: 2
    })
    ble.setBleConfig({ autoReconnect: false })

    const commandPromise = ble.sendCommand('auth.bind', {
      key: 'bind:device-1:1716912345678',
      deviceId: 'device-1',
      deviceName: '测试车盒长名称',
      timestamp: 1716912345678
    })

    await expect(commandPromise).rejects.toThrow('mock write failed')
    await waitForTurn(120)

    expect(wx.__writeAttempts).toBe(2)
    expect(ble.getBleStatus()).toMatchObject({
      connected: false,
      notifyEnabled: false,
      lastError: '分包写入中断，请重新连接设备'
    })
    expect(ble.getVehicleState().authorization).toBe('待连接')
  })

  test('批量 voice.rule 下发不应被同类命令覆盖', async () => {
    const { ble, wx } = await loadBleWithConnection({
      mtu: 247,
      setMtuSucceeds: true
    })
    const loginPromise = ble.sendCommand('auth.login', {
      token: 'sim-master-token',
      timestamp: Date.now()
    })
    await waitForTurn(30)
    emitNotifyPacket(ble, { seq: findPacketByCommand(wx.__packets, 'auth.login').seq, command: 'auth.login', payload: { authorization: '已授权' } })
    await loginPromise

    const first = ble.sendCommand('voiceRule', { templateId: 'voice-welcome', rule: 'doorOpen', state: true })
    const second = ble.sendCommand('voiceRule', { templateId: 'voice-welcome', rule: 'doorClose', state: false })
    await waitForTurn(40)

    let voiceRulePackets = wx.__packets.filter((item) => item.command === 'voice.rule')
    expect(voiceRulePackets).toHaveLength(1)
    emitNotifyPacket(ble, {
      seq: voiceRulePackets[0].seq,
      command: 'voice.rule',
      payload: {
        rule: fieldText(voiceRulePackets[0], 0x15),
        state: fieldBool(voiceRulePackets[0], 0x16)
      }
    })
    await waitForTurn(40)
    voiceRulePackets = wx.__packets.filter((item) => item.command === 'voice.rule')
    expect(voiceRulePackets).toHaveLength(2)
    expect(voiceRulePackets.every((item) => item.commandCode === 0x07 && item.subCommand === 0x45)).toBe(true)
    expect(voiceRulePackets.map((item) => fieldText(item, 0x23))).toEqual(['voice-welcome', 'voice-welcome'])
    expect(voiceRulePackets.map((item) => fieldText(item, 0x15))).toEqual(['doorOpen', 'doorClose'])
    emitNotifyPacket(ble, {
      seq: voiceRulePackets[1].seq,
      command: 'voice.rule',
      payload: {
        rule: fieldText(voiceRulePackets[1], 0x15),
        state: fieldBool(voiceRulePackets[1], 0x16)
      }
    })
    await Promise.all([first, second])
  })

  test('基础车控的简单回复应按命令完成等待并更新车辆状态', async () => {
    const { ble, wx } = await loadBleWithConnection({ mtu: 247 })
    const loginPromise = ble.sendCommand('auth.login', { token: 'sim-master-token', timestamp: Date.now() })
    await waitForTurn(30)
    emitNotifyPacket(ble, {
      seq: findPacketByCommand(wx.__packets, 'auth.login').seq,
      command: 'auth.login',
      payload: { authorization: '已授权' }
    })
    await loginPromise

    const unlockPromise = ble.sendCommand('unlock')
    await waitForTurn(30)
    const unlockPacket = findPacketByCommand(wx.__packets, 'vehicle.unlock')
    emitNotifyPacket(ble, {
      seq: unlockPacket.seq,
      command: 'vehicle.unlock',
      payload: { lockState: 'unlocked' }
    })

    await expect(unlockPromise).resolves.toMatchObject({
      ok: true,
      seq: unlockPacket.seq,
      command: 'vehicle.unlock'
    })
    expect(ble.getVehicleState().lockState).toBe('unlocked')
  })

  test('高频 ambient.color 队列只保留最新待发值', async () => {
    const { ble, wx } = await loadBleWithConnection({
      mtu: 247,
      setMtuSucceeds: true,
      writeDelayMs: 20
    })
    const loginPromise = ble.sendCommand('auth.login', {
      token: 'sim-master-token',
      timestamp: Date.now()
    })
    await waitForTurn(30)
    emitNotifyPacket(ble, { seq: findPacketByCommand(wx.__packets, 'auth.login').seq, command: 'auth.login', payload: { authorization: '已授权' } })
    await loginPromise

    const first = ble.sendCommand('ambientColor', { hex: '#111111' })
    const second = ble.sendCommand('ambientColor', { hex: '#222222' })
    const secondResult = second.catch((error) => error)
    const third = ble.sendCommand('ambientColor', { hex: '#333333' })
    await waitForTurn(200)

    let ambientPackets = wx.__packets.filter((item) => item.command === 'ambient.color')
    expect(ambientPackets).toHaveLength(1)
    emitNotifyPacket(ble, {
      seq: ambientPackets[0].seq,
      command: 'ambient.color',
      payload: {
        hex: fieldText(ambientPackets[0], 0x11)
      }
    })
    await waitForTurn(80)
    ambientPackets = wx.__packets.filter((item) => item.command === 'ambient.color')
    expect(ambientPackets).toHaveLength(2)
    expect(ambientPackets.every((item) => item.commandCode === 0x07 && item.subCommand === 0x31)).toBe(true)
    expect(ambientPackets.map((item) => fieldText(item, 0x11))).toEqual(['#111111', '#333333'])
    emitNotifyPacket(ble, {
      seq: ambientPackets[1].seq,
      command: 'ambient.color',
      payload: {
        hex: fieldText(ambientPackets[1], 0x11)
      }
    })

    await expect(secondResult).resolves.toBeInstanceOf(Error)
    await expect(secondResult).resolves.toMatchObject({ message: '指令被新指令覆盖' })
    await expect(first).resolves.toMatchObject({ ok: true })
    await expect(third).resolves.toMatchObject({ ok: true })
  })

  test('协议解析应拒绝未知命令和坏顺序载荷', () => {
    const {
      encodeCommand,
      decodeBinaryPacket,
      setProtocolConfig
    } = require('../miniprogram/utils/protocol')

    setProtocolConfig({
      version: 'v1.2',
      frameMode: 'simple',
      encryptionType: 0,
      encryptionKeyHex: ''
    })

    const encoded = encodeCommand('system.ping', {})

    const unknownWireFrame = Buffer.from(encoded.frame)
    unknownWireFrame[6] = 0x6f
    expect(() => decodeBinaryPacket(rewriteChecksum(unknownWireFrame))).toThrow(/未知消息类型/)

    const malformedSimpleFrame = Buffer.from(encodeCommand('auth.challenge', { purpose: 'bind', timestamp: 1 }).frame)
    malformedSimpleFrame[12] = 0xff
    expect(() => decodeBinaryPacket(rewriteChecksum(malformedSimpleFrame))).toThrow(/字段长度非法/)

    const trailingFrame = Buffer.concat([Buffer.from(encoded.frame), Buffer.from([0x00])])
    expect(() => decodeBinaryPacket(trailingFrame)).toThrow(/trailing bytes/)

    const pingResponse = Buffer.from(require('../miniprogram/utils/protocol').encodeResponse('system.ping', {
      battery: 80,
      rssi: -50,
      lockState: 'locked'
    }).frame)
    const missingBattery = Buffer.concat([
      pingResponse.subarray(0, 9),
      Buffer.from([0x00, 0x02]),
      pingResponse.subarray(11, 13),
      Buffer.alloc(2)
    ])
    expect(() => decodeBinaryPacket(rewriteChecksum(missingBattery))).toThrow(/载荷缺少字段: battery/)
  })

  test('字段编解码应拒绝非法布尔、坏 JSON、越界状态和非法加密元数据', () => {
    const { encodeFieldValue, decodeFieldValue } = require('../miniprogram/utils/tlv')
    const protocol = require('../miniprogram/utils/protocol')

    const emojiBytes = encodeFieldValue('content', '欢迎🚗')
    expect(decodeFieldValue('content', emojiBytes)).toBe('欢迎🚗')
    expect(() => decodeFieldValue('enabled', [2])).toThrow(/布尔字段编码非法/)
    expect(() => decodeFieldValue('enabled', [])).toThrow(/字段字节长度错误/)
    expect(() => encodeFieldValue('content', 123)).toThrow(/字符串字段类型错误/)
    expect(() => encodeFieldValue('content', '\uD800')).toThrow(/UTF-8 字段编码非法/)
    expect(() => encodeFieldValue('ambientLinkage', [])).toThrow(/JSON 字段类型错误/)
    expect(() => decodeFieldValue('ambientLinkage', Array.from(Buffer.from('{bad', 'utf8')))).toThrow(/JSON 字段编码非法/)
    expect(() => protocol.encodeResponse('system.ping', {}, { code: 256 })).toThrow(/状态码/)
    expect(() => protocol.encodeResponse('system.ping', {}, { code: Number.NaN })).toThrow(/状态码/)

    const invalidPlainSeed = Buffer.from(protocol.encodeCommand('system.ping', {}).frame)
    invalidPlainSeed[8] = 1
    expect(() => protocol.decodeBinaryPacket(rewriteChecksum(invalidPlainSeed))).toThrow(/明文帧的EncSeed必须为0/)

    const invalidDeviceType = Buffer.from(protocol.encodeResponse('system.ping', { battery: 80, rssi: -50, lockState: 'locked' }).frame)
    invalidDeviceType[4] = 2
    expect(() => protocol.decodeBinaryPacket(rewriteChecksum(invalidDeviceType))).toThrow(/设备类型或厂商号不匹配/)
  })

  test('device.status 应按主动通知语义解析', () => {
    const protocol = require('../miniprogram/utils/protocol')
    const encoded = protocol.encodeResponse('device.status', {
      battery: 80,
      rssi: -50,
      lockState: 'locked',
      authorization: '已授权'
    }, { type: 'notify' })
    expect(protocol.decodeResponse(encoded.frame)).toMatchObject({
      type: 'notify',
      event: 'device.status',
      command: 'device.status'
    })
  })

  test('页面兼容字段应写入顺序载荷且序号不进入空口帧', () => {
    const { encodeCommand, decodeBinaryPacket, setProtocolConfig } = require('../miniprogram/utils/protocol')
    setProtocolConfig({ version: 'v1.2', frameMode: 'simple', encryptionType: 0, encryptionKeyHex: '' })

    const encoded = encodeCommand('ambient.mode', {
      mode: '静态',
      color: '#74B8FF',
      brightness: 80
    }, { seq: 9 })
    const decoded = decodeBinaryPacket(encoded.frame)

    expect(encoded.seq).toBe(9)
    expect(decoded.seq).toBe(0)
    expect(decoded.payload.hex).toBe('#74B8FF')
    expect(decoded.payload.value).toBe(80)
  })
})
