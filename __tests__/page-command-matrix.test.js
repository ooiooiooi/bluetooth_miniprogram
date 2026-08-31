const fs = require('fs')
const path = require('path')
const vm = require('vm')
const {
  homeQuickActions,
  defaultBleKeyConfig,
  normalizeBleKeyConfig,
  normalizeAmbientColorHex,
  normalizeAmbientMode,
  normalizeSmartLinkage
} = require('../miniprogram/utils/defaults')

const TEST_DEVICE_SECRET = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function setByPath(target, keyPath, value) {
  const keys = String(keyPath).split('.')
  let cursor = target
  for (let index = 0; index < keys.length - 1; index += 1) {
    const key = keys[index]
    if (!cursor[key] || typeof cursor[key] !== 'object') {
      cursor[key] = {}
    }
    cursor = cursor[key]
  }
  cursor[keys[keys.length - 1]] = value
}

function applyDataPatch(target, patch = {}) {
  Object.keys(patch || {}).forEach((key) => {
    if (key.indexOf('.') !== -1) {
      setByPath(target, key, patch[key])
      return
    }
    target[key] = patch[key]
  })
}

function createAppMock(initial = {}) {
  const state = {
    sceneCenter: clone(initial.sceneCenter || {}),
    uiState: Object.assign({ themeMode: 'light' }, initial.uiState || {}),
    feedback: initial.feedback || null,
    keyList: clone(initial.keyList || []),
    shareRecords: clone(initial.shareRecords || []),
    activityFeed: clone(initial.activityFeed || [{ id: 'feed-init', title: '钥匙中心已准备就绪', time: '刚刚' }]),
    safety: Object.assign({
      safeCode: '已设置',
      emergencyMode: false,
      shareProtection: '已开启'
    }, initial.safety || {})
  }

  return {
    state,
    getUiState: jest.fn(() => state.uiState),
    getSceneCenterState: jest.fn(() => state.sceneCenter),
    updateSceneCenter: jest.fn((patch = {}) => {
      state.sceneCenter = Object.assign({}, state.sceneCenter, clone(patch))
      return state.sceneCenter
    }),
    showFeedback: jest.fn((feedback = {}) => {
      state.feedback = Object.assign({}, feedback, { visible: true })
    }),
    consumeFeedback: jest.fn(() => {
      const next = state.feedback
      state.feedback = null
      return next
    }),
    clearFeedback: jest.fn(() => {
      state.feedback = null
    }),
    addKey: jest.fn((item) => {
      const created = clone(item)
      state.keyList = state.keyList.concat([created])
      return created
    }),
    updateKeyStatus: jest.fn((id, status) => {
      state.keyList = state.keyList.map((item) => `${item.id}` === `${id}` ? Object.assign({}, item, { status }) : item)
      return {
        keyList: clone(state.keyList),
        shareRecords: clone(state.shareRecords),
        activityFeed: clone(state.activityFeed),
        safety: clone(state.safety)
      }
    }),
    updateKeyConfig: jest.fn((id, patch = {}) => {
      let updated = null
      state.keyList = state.keyList.map((item) => {
        if (`${item.id}` !== `${id}`) return item
        updated = Object.assign({}, item, {
          name: patch.name || item.name,
          config: normalizeBleKeyConfig(Object.assign({}, item.config || {}, patch.config || patch))
        })
        if (Object.prototype.hasOwnProperty.call(patch, 'deviceId')) {
          updated.deviceId = patch.deviceId
        }
        if (Object.prototype.hasOwnProperty.call(patch, 'deviceName')) {
          updated.deviceName = patch.deviceName
        }
        return updated
      })
      return clone(updated)
    }),
    getKeyCenterState: jest.fn(() => ({
      keyList: clone(state.keyList),
      shareRecords: clone(state.shareRecords),
      activityFeed: clone(state.activityFeed),
      safety: clone(state.safety)
    })),
    pushKeyActivity: jest.fn((title) => {
      state.activityFeed = [{ id: `feed-${state.activityFeed.length + 1}`, title, time: '刚刚' }].concat(state.activityFeed)
      return clone(state.activityFeed)
    }),
    createShareRecord: jest.fn((record = {}) => {
      const created = Object.assign({ id: `share-${state.shareRecords.length + 1}` }, clone(record))
      state.shareRecords = [created].concat(state.shareRecords)
      return created
    }),
    updateShareRecord: jest.fn((id, patch = {}) => {
      state.shareRecords = state.shareRecords.map((item) => `${item.id}` === `${id}` ? Object.assign({}, item, clone(patch)) : item)
      return {
        keyList: clone(state.keyList),
        shareRecords: clone(state.shareRecords),
        activityFeed: clone(state.activityFeed),
        safety: clone(state.safety)
      }
    }),
    updateSafetyState: jest.fn((patch = {}) => {
      state.safety = Object.assign({}, state.safety, clone(patch))
      return clone(state.safety)
    }),
    addVoiceTemplate: jest.fn((template = {}) => {
      const created = Object.assign({ id: `voice-${Date.now()}` }, clone(template))
      const currentTemplates = Array.isArray(state.sceneCenter.voiceTemplates) ? state.sceneCenter.voiceTemplates : []
      state.sceneCenter = Object.assign({}, state.sceneCenter, {
        voiceTemplates: currentTemplates.concat([created])
      })
      return created
    }),
    removeVoiceTemplate: jest.fn((id) => {
      const currentTemplates = Array.isArray(state.sceneCenter.voiceTemplates) ? state.sceneCenter.voiceTemplates : []
      const nextTemplates = currentTemplates.filter((item) => item.id !== id)
      const selectedVoiceTemplateId = nextTemplates[0] ? nextTemplates[0].id : ''
      const customVoiceContent = nextTemplates[0] ? nextTemplates[0].content : ''
      state.sceneCenter = Object.assign({}, state.sceneCenter, {
        voiceTemplates: nextTemplates,
        selectedVoiceTemplateId,
        customVoiceContent
      })
      return {
        selectedVoiceTemplateId,
        customVoiceContent
      }
    }),
    getUserProfile: jest.fn(() => initial.userProfile || {}),
    updateUserProfile: jest.fn()
  }
}

function createBleMock(initial = {}) {
  const state = {
    bleStatus: Object.assign({
      connected: false,
      deviceId: 'dev-1',
      deviceName: 'CBSim',
      notifyEnabled: true,
      adapterReady: true
    }, initial.bleStatus || {}),
    vehicleState: Object.assign({
      authorization: '未授权',
      lockState: 'locked',
      ambientOn: true,
      ambientMode: '呼吸渐变',
      ambientColor: '冰蓝',
      ambientBrightness: 80,
      speakerStatus: '空闲中',
      voiceRules: {
        doorOpen: true,
        doorClose: true,
        lock: true,
        unlock: true,
        welcome: true
      }
    }, initial.vehicleState || {}),
    discoveredDevices: clone(initial.discoveredDevices || []),
    lastDevice: initial.lastDevice || null,
    connectionHealth: Object.assign({
      label: '连接稳定',
      detail: '信号正常'
    }, initial.connectionHealth || {})
  }

  return {
    __state: state,
    getBleStatus: jest.fn(() => state.bleStatus),
    getVehicleState: jest.fn(() => state.vehicleState),
    getDiscoveredDevices: jest.fn(() => state.discoveredDevices),
    getLastDevice: jest.fn(() => state.lastDevice),
    getConnectionHealth: jest.fn(() => state.connectionHealth),
    isAuthorized: jest.fn(() => state.vehicleState.authorization === '已授权'),
    setDeviceSecretHex: jest.fn((value) => value),
    setMasterToken: jest.fn((value) => value),
    clearBindingCredentials: jest.fn(),
    hasBindingCredentials: jest.fn(() => !!initial.hasBindingCredentials),
    sendCommand: jest.fn(() => Promise.resolve({ ok: true, vehicleDelta: {} })),
    subscribeVehicleState: jest.fn(() => jest.fn()),
    emitCurrentVehicleState: jest.fn(),
    initBle: jest.fn(() => Promise.resolve()),
    startDiscovery: jest.fn(() => Promise.resolve()),
    stopDiscovery: jest.fn(() => Promise.resolve()),
    connectDevice: jest.fn(() => Promise.resolve()),
    disconnectDevice: jest.fn(() => Promise.resolve()),
    requestAuthChallenge: jest.fn((purpose) => Promise.resolve({
      challengeId: `${purpose || 'login'}-challenge`,
      deviceNonce: `${purpose || 'login'}-nonce`,
      pairingReady: true
    })),
    buildChallengeProofPayload: jest.fn((purpose, challengePayload, extraPayload = {}) => Object.assign({}, extraPayload, {
      challengeId: challengePayload.challengeId,
      clientNonce: `${purpose}-client`,
      proof: `${purpose}-proof`,
      timestamp: 1710000000000
    }))
  }
}

function loadPageModule(relativePath, { bleMock, appMock, wxMock = {}, extraMocks = {} } = {}) {
  const absolutePath = path.join(__dirname, '..', relativePath)
  const code = fs.readFileSync(absolutePath, 'utf8')
  let pageDefinition = null
  const mockMap = Object.assign({
    '../../utils/ble': bleMock,
    '../../utils/defaults': {
      clone: (value) => clone(value),
      lightModes: [{ name: '呼吸渐变' }],
      defaultSmartLinkage: {
        welcome: { enabled: false, color: '#74B8FF' },
        turnSignal: { enabled: false, leftColor: '#FFB800', rightColor: '#FFB800' },
        brakeAlert: { enabled: false, color: '#FF5B5B' },
        speedAdaptive: { enabled: false, lowColor: '#74B8FF', highColor: '#FF5B5B', highBrightness: 80 }
      },
      homeQuickActions: [
        { key: 'vehicle.unlock', label: '开锁' },
        { key: 'vehicle.lock', label: '闭锁' }
      ],
      defaultBleKeyConfig,
      normalizeBleKeyConfig,
      normalizeAmbientColorHex,
      normalizeAmbientMode,
      normalizeSmartLinkage
    }
  }, extraMocks)

  const context = vm.createContext({
    console,
    Buffer,
    Date,
    Math,
    JSON,
    Promise,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Page(config) {
      pageDefinition = config
    },
    getApp() {
      return appMock
    },
    wx: Object.assign({
      showToast: jest.fn(),
      showLoading: jest.fn(),
      hideLoading: jest.fn(),
      switchTab: jest.fn(),
      reLaunch: jest.fn(),
      setStorageSync: jest.fn(),
      getStorageSync: jest.fn(() => ''),
      showModal: jest.fn(({ success }) => success && success({
        confirm: true,
        content: 'A1B2C3D4E5F60718293A4B5C6D7E8F90'
      })),
      nextTick: (callback) => callback && callback()
    }, wxMock),
    require(requestPath) {
      if (!Object.prototype.hasOwnProperty.call(mockMap, requestPath)) {
        throw new Error(`Unexpected require: ${requestPath}`)
      }
      return mockMap[requestPath]
    }
  })

  vm.runInContext(code, context, { filename: absolutePath })
  if (!pageDefinition) {
    throw new Error(`Page() was not captured for ${relativePath}`)
  }

  const instance = {
    data: clone(pageDefinition.data || {}),
    setData(patch = {}, callback) {
      applyDataPatch(this.data, patch)
      if (typeof callback === 'function') {
        callback()
      }
    },
    getTabBar() {
      return null
    }
  }

  Object.keys(pageDefinition).forEach((key) => {
    if (key === 'data') {
      return
    }
    if (typeof pageDefinition[key] === 'function') {
      instance[key] = pageDefinition[key].bind(instance)
    } else {
      instance[key] = clone(pageDefinition[key])
    }
  })

  return {
    page: instance,
    wx: context.wx
  }
}

function flushPromises() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('page command matrix', () => {
  beforeEach(() => {
    jest.useRealTimers()
  })

  test('home 页面快捷操作只保留协议已定义的控车命令', () => {
    expect(homeQuickActions.map((item) => item.key)).toEqual(['unlock', 'lock', 'find'])
  })

  test('scene 页面在未鉴权时保存颜色并延后同步', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '未授权', ambientColor: '冰蓝' }
    })
    const appMock = createAppMock({
      sceneCenter: { selectedColor: '冰蓝', ambientMode: '呼吸渐变', ambientBrightness: 80 }
    })
    const { page } = loadPageModule('miniprogram/pages/scene/index.js', { bleMock, appMock })

    await page.selectColor({
      currentTarget: {
        dataset: { color: '星云青' }
      }
    })

    expect(bleMock.sendCommand).not.toHaveBeenCalled()
    expect(page.data.selectedColor).toBe('星云青')
    expect(page.data.pendingSync).toBe(true)
    expect(page.data.feedback.visible).toBe(false)
    expect(appMock.updateSceneCenter).toHaveBeenCalledWith(expect.objectContaining({ selectedColor: '星云青' }))
  })

  test('scene 页面同步到设备时按顺序下发氛围灯指令', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/scene/index.js', { bleMock, appMock })

    page.setData({
      'ambient.enabled': true,
      'ambient.mode': '音乐律动',
      'ambient.color': '#12ABEF',
      brightnessPreview: 66
    })
    await page.syncToDevice()

    expect(bleMock.sendCommand.mock.calls.map((item) => item[0])).toEqual([
      'ambientSwitch',
      'ambientColor',
      'ambientMode',
      'ambientBrightness',
      'ambientLinkage',
      'ambientLinkage',
      'ambientLinkage',
      'ambientLinkage'
    ])
    expect(bleMock.sendCommand).toHaveBeenCalledWith('ambientMode', {
      mode: '音乐律动',
      color: '#12ABEF',
      brightness: 66
    })
    expect(page.data.pendingSync).toBe(false)
    expect(page.data.feedback.title).toBe('配置已同步')
  })

  test('scene 页面颜色发送失败时会回滚到之前的展示状态', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权', ambientColor: '冰蓝' }
    })
    bleMock.sendCommand.mockRejectedValueOnce(new Error('写入失败'))
    const appMock = createAppMock({
      sceneCenter: { selectedColor: '冰蓝', ambientMode: '呼吸渐变', ambientBrightness: 80 }
    })
    const { page } = loadPageModule('miniprogram/pages/scene/index.js', { bleMock, appMock })

    await page.selectColor({
      currentTarget: {
        dataset: { color: '星云青' }
      }
    })

    expect(page.data.selectedColor).toBe('冰蓝')
    expect(page.data.ambient.color).toBe('#74B8FF')
    expect(appMock.updateSceneCenter).toHaveBeenLastCalledWith({ selectedColor: '冰蓝' })
  })

  test('scene 页面模式发送失败时会回滚', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true },
      vehicleState: { authorization: '已授权', ambientMode: '呼吸渐变' }
    })
    bleMock.sendCommand.mockRejectedValueOnce(new Error('模式写入失败'))
    const appMock = createAppMock({ sceneCenter: { ambientMode: '呼吸渐变' } })
    const { page } = loadPageModule('miniprogram/pages/scene/index.js', { bleMock, appMock })
    page.setData({ selectedMode: '呼吸渐变', 'ambient.mode': '呼吸渐变' })

    await page.selectMode({ currentTarget: { dataset: { mode: '音乐律动' } } })

    expect(page.data.ambient.mode).toBe('呼吸渐变')
    expect(page.data.feedback.title).toBe('灯效模式切换失败')
  })

  test('scene 页面亮度发送失败时会回滚', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true },
      vehicleState: { authorization: '已授权', ambientBrightness: 60 }
    })
    bleMock.sendCommand.mockRejectedValueOnce(new Error('亮度写入失败'))
    const appMock = createAppMock({ sceneCenter: { ambientBrightness: 60 } })
    const { page } = loadPageModule('miniprogram/pages/scene/index.js', { bleMock, appMock })
    page.setData({ brightnessPreview: 60, 'ambient.brightness': 60 })

    await page.setBrightness(80)

    expect(page.data.brightnessPreview).toBe(60)
    expect(page.data.feedback.title).toBe('亮度更新失败')
  })

  test('scene 页面电源发送失败时会回滚', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true },
      vehicleState: { authorization: '已授权', ambientOn: true }
    })
    bleMock.sendCommand.mockRejectedValueOnce(new Error('电源写入失败'))
    const appMock = createAppMock({ sceneCenter: { ambientEnabled: true } })
    const { page } = loadPageModule('miniprogram/pages/scene/index.js', { bleMock, appMock })
    page.setData({ 'ambient.enabled': true })

    await page.toggleAmbient()

    expect(page.data.ambient.enabled).toBe(true)
    expect(page.data.feedback.title).toBe('氛围灯开关失败')
  })

  test('scene 页面联动发送失败时会回滚', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true },
      vehicleState: { authorization: '已授权' }
    })
    bleMock.sendCommand.mockRejectedValueOnce(new Error('联动写入失败'))
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/scene/index.js', { bleMock, appMock })
    const previousEnabled = page.data.smartLinkage.welcome.enabled

    await page.toggleLinkageRule({ currentTarget: { dataset: { rule: 'welcome' } } })

    expect(page.data.smartLinkage.welcome.enabled).toBe(previousEnabled)
    expect(page.data.feedback.title).toBe('智能联动同步失败')
  })

  test('scene 页面 pendingSync 在连接后会自动触发 silent sync', async () => {
    jest.useFakeTimers()
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/scene/index.js', { bleMock, appMock })
    page.syncToDevice = jest.fn()
    page.setData({ pendingSync: true, autoSyncTriggered: false })

    page.refreshPageState()
    jest.advanceTimersByTime(70)

    expect(page.data.autoSyncTriggered).toBe(true)
    expect(page.syncToDevice).toHaveBeenCalledWith({ silent: true })
    jest.useRealTimers()
  })

  test('scene 页面刷新时会回写展示字段', () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: '硬件车盒', notifyEnabled: true },
      vehicleState: {
        authorization: '已授权',
        ambientColor: '#5FD6C5',
        ambientMode: '音乐律动',
        ambientBrightness: 88,
        ambientOn: false
      }
    })
    const appMock = createAppMock({
      sceneCenter: { selectedColor: '冰蓝', ambientMode: '呼吸渐变', ambientBrightness: 60 }
    })
    const { page } = loadPageModule('miniprogram/pages/scene/index.js', { bleMock, appMock })

    page.refreshPageState()

    expect(page.data.connection.stage).toBe('蓝牙已连接')
    expect(page.data.connection.device).toBe('硬件车盒')
    expect(page.data.selectedMode).toBe('音乐律动')
    expect(page.data.selectedColor).toBe('#5FD6C5')
    expect(page.data.ambient.enabled).toBe(false)
    expect(page.data.brightnessPreview).toBe(88)
  })

  test('mine 页面未鉴权时会缓存语音模块开关并延后同步', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '未授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [{ id: 'voice-welcome', name: '欢迎', content: '欢迎上车' }],
        selectedVoiceTemplateId: 'voice-welcome',
        voiceModuleEnabled: true
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()
    await page.toggleVoiceModule()

    expect(bleMock.sendCommand).not.toHaveBeenCalled()
    expect(page.data.speaker.moduleEnabled).toBe(false)
    expect(page.data.pendingSync).toBe(true)
    expect(page.data.feedback.title).toBe('语音模块配置已保存')
  })

  test('mine 页面音乐外放会同时触发音频与氛围灯指令', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [{ id: 'voice-welcome', name: '欢迎', content: '欢迎上车' }],
        selectedVoiceTemplateId: 'voice-welcome'
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()
    await page.toggleMusicOut()

    expect(bleMock.sendCommand.mock.calls.map((item) => item[0])).toEqual(['speakerPlay', 'ambientMode'])
    expect(page.data.broadcast.musicOutOn).toBe(true)
    expect(page.data.broadcast.activeMode).toBe('外放音乐')
    expect(page.data.feedback.title).toBe('音乐外放已开启')
    expect(appMock.updateSceneCenter).toHaveBeenCalledWith({
      ambientMode: '音乐律动',
      selectedColor: '星云青',
      ambientBrightness: 80
    })
  })

  test('mine 页面 speakerPlay 业务参数应完整传入协议层', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [{ id: 'voice-welcome', name: '欢迎', content: '欢迎上车' }],
        selectedVoiceTemplateId: 'voice-welcome'
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()
    page.setData({ 'broadcast.playerName': '车载蓝牙播放器' })
    await page.startCabinBroadcast()
    await page.toggleNoMicKaraoke()
    await page.playPresetSound({
      currentTarget: {
        dataset: { id: 'horn-soft' }
      }
    })

    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(1, 'speakerPlay', {
      preset: '车内喊话',
      source: 'cabin-mic',
      live: true
    })
    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(2, 'speakerPlay', {
      preset: '无麦K歌',
      source: 'karaoke-no-mic',
      playerName: '车载蓝牙播放器'
    })
    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(3, 'speakerPlay', {
      preset: '礼貌提醒',
      source: 'preset'
    })
  })

  test('mine 页面预置音效会明确应用到当前播报场景', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [{ id: 'voice-welcome', name: '上车欢迎', content: '欢迎上车', enabled: true }],
        selectedVoiceTemplateId: 'voice-welcome'
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })
    page.refreshPageState()

    await page.applySoundToCurrentScene({ currentTarget: { dataset: { source: 'preset', id: 'horn-soft' } } })

    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(1, 'speakerTemplate', {
      templateId: 'voice-welcome',
      templateName: '上车欢迎',
      enabled: true
    })
    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(2, 'speakerSound', {
      source: 'preset',
      soundId: 'horn-soft',
      soundName: '礼貌提醒',
      fileName: '',
      templateId: 'voice-welcome'
    })
    expect(appMock.state.sceneCenter.voiceTemplates[0].soundBinding.soundId).toBe('horn-soft')
    expect(page.data.feedback.title).toBe('已用于上车欢迎')
  })

  test('mine 页面车盒就绪的自定义音效可应用到当前场景', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceId: 'dev-1' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [{ id: 'voice-welcome', name: '上车欢迎', content: '欢迎上车', enabled: true }],
        selectedVoiceTemplateId: 'voice-welcome'
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })
    page.refreshPageState()
    page.setData({
      customSoundSlots: [
        {
          id: 'custom-1',
          name: '自定义音效 1',
          status: '车盒就绪',
          fileName: 'hello.mp3',
          tempFilePath: '/tmp/hello.mp3',
          transferred: true,
          transferredDeviceId: 'dev-1',
          readyOnCurrentDevice: true
        },
        page.data.customSoundSlots[1]
      ]
    })

    await page.applySoundToCurrentScene({ currentTarget: { dataset: { source: 'custom', id: 'custom-1' } } })

    expect(bleMock.sendCommand).toHaveBeenLastCalledWith('speakerSound', {
      source: 'custom',
      soundId: 'custom-1',
      soundName: '自定义音效 1',
      fileName: 'hello.mp3',
      templateId: 'voice-welcome'
    })
    expect(appMock.state.sceneCenter.voiceTemplates[0].soundBinding.soundId).toBe('custom-1')
  })

  test('mine 页面音量调节会下发 speakerVolume 并更新展示', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [{ id: 'voice-welcome', name: '欢迎', content: '欢迎上车' }],
        selectedVoiceTemplateId: 'voice-welcome',
        speakerVolume: 70
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()
    await page.adjustSpeakerVolume({
      currentTarget: {
        dataset: { step: 10 }
      }
    })

    expect(bleMock.sendCommand).toHaveBeenCalledWith('speakerVolume', { volume: 80 })
    expect(page.data.speaker.volume).toBe(80)
    expect(page.data.feedback.title).toBe('播报音量已更新')
  })

  test('mine 页面语音模块发送失败时会回滚本地开关', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    bleMock.sendCommand.mockRejectedValueOnce(new Error('写入失败'))
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [{ id: 'voice-welcome', name: '欢迎', content: '欢迎上车' }],
        selectedVoiceTemplateId: 'voice-welcome',
        voiceModuleEnabled: true
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()
    await page.toggleVoiceModule()

    expect(page.data.speaker.moduleEnabled).toBe(true)
    expect(appMock.updateSceneCenter).toHaveBeenLastCalledWith({
      voiceModuleEnabled: true
    })
    expect(page.data.feedback.title).toBe('语音模块更新失败')
  })

  test('mine 页面模板开关会下发 speakerTemplate', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [
          {
            id: 'voice-welcome',
            name: '欢迎模板',
            content: '欢迎上车',
            enabled: true,
            rules: { doorOpen: true },
            soundBinding: { source: 'preset', soundId: 'welcome', soundName: '迎宾外放' }
          }
        ],
        selectedVoiceTemplateId: 'voice-welcome'
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()
    await page.toggleTemplateSwitch({
      currentTarget: {
        dataset: { id: 'voice-welcome' }
      }
    })

    expect(bleMock.sendCommand).toHaveBeenCalledWith('speakerTemplate', {
      templateId: 'voice-welcome',
      templateName: '欢迎模板',
      enabled: false
    })
    expect(page.data.voiceTemplates[0].enabled).toBe(false)
    expect(page.data.feedback.title).toBe('模板状态已下发')
  })

  test('mine 页面选择播报场景只切换编辑目标，不误下发设备配置', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [
          {
            id: 'voice-a',
            name: '欢迎模板',
            content: '欢迎上车',
            enabled: true,
            rules: { doorOpen: true },
            soundBinding: { source: 'preset', soundId: 'welcome', soundName: '迎宾外放' }
          },
          {
            id: 'voice-b',
            name: '停车提醒',
            content: '请注意停车',
            enabled: true,
            rules: { doorClose: true },
            soundBinding: { source: 'custom', soundId: 'custom-1', soundName: '停车提示' }
          }
        ],
        selectedVoiceTemplateId: 'voice-a',
        customSoundSlots: [
          {
            id: 'custom-1',
            name: '自定义音效 1',
            status: '车盒就绪',
            fileName: 'parking.mp3',
            tempFilePath: '/tmp/parking.mp3',
            transferred: true,
            transferredDeviceId: 'dev-1'
          }
        ]
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()
    await page.selectVoiceTemplate({
      currentTarget: {
        dataset: { id: 'voice-b' }
      }
    })

    expect(bleMock.sendCommand).not.toHaveBeenCalled()
    expect(page.data.selectedVoiceTemplateId).toBe('voice-b')
    expect(page.data.customVoiceContent).toBe('请注意停车')
    expect(page.data.speaker.recent).toBe('停车提醒')
  })

  test('mine 页面选择播报场景不受蓝牙写入错误影响', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    bleMock.sendCommand.mockRejectedValueOnce(new Error('模板切换失败'))
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [
          {
            id: 'voice-a',
            name: '欢迎模板',
            content: '欢迎上车',
            enabled: true,
            rules: { doorOpen: true },
            soundBinding: { source: 'preset', soundId: 'welcome', soundName: '迎宾外放' }
          },
          {
            id: 'voice-b',
            name: '停车提醒',
            content: '请注意停车',
            enabled: true,
            rules: { doorClose: true },
            soundBinding: { source: 'custom', soundId: 'custom-1', soundName: '停车提示' }
          }
        ],
        selectedVoiceTemplateId: 'voice-a',
        customVoiceContent: '欢迎上车',
        customSoundSlots: [
          {
            id: 'custom-1',
            name: '自定义音效 1',
            status: '车盒就绪',
            fileName: 'parking.mp3',
            tempFilePath: '/tmp/parking.mp3',
            transferred: true,
            transferredDeviceId: 'dev-1'
          }
        ]
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()
    await page.selectVoiceTemplate({
      currentTarget: {
        dataset: { id: 'voice-b' }
      }
    })

    expect(page.data.selectedVoiceTemplateId).toBe('voice-b')
    expect(page.data.customVoiceContent).toBe('请注意停车')
    expect(page.data.speaker.recent).toBe('停车提醒')
    expect(bleMock.sendCommand).not.toHaveBeenCalled()
    expect(appMock.updateSceneCenter).toHaveBeenLastCalledWith({
      selectedVoiceTemplateId: 'voice-b',
      customVoiceContent: '请注意停车'
    })
    expect(page.data.feedback.title).toBe('')
  })

  test('mine 页面快捷短句会正确衔接标点并阻止相邻重复', () => {
    const bleMock = createBleMock()
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })
    page.updateSelectedTemplateConfig = jest.fn()
    page.setData({ customVoiceContent: '车门已打开，请注意周边环境。' })

    const event = {
      currentTarget: {
        dataset: { text: '欢迎上车' }
      }
    }
    page.insertQuickVoiceSnippet(event)
    page.insertQuickVoiceSnippet(event)

    expect(page.data.customVoiceContent).toBe('车门已打开，请注意周边环境。欢迎上车')
    expect(page.updateSelectedTemplateConfig).toHaveBeenCalledTimes(1)
    expect(page.updateSelectedTemplateConfig).toHaveBeenCalledWith({
      content: '车门已打开，请注意周边环境。欢迎上车'
    })
  })

  test('mine 页面写入播报内容会下发 voiceContent 与 speakerSound', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [
          {
            id: 'voice-welcome',
            name: '欢迎模板',
            content: '欢迎上车',
            enabled: true,
            rules: { doorOpen: true },
            soundBinding: { source: 'preset', soundId: 'warning', soundName: '安全警示' }
          }
        ],
        selectedVoiceTemplateId: 'voice-welcome'
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()
    page.setData({
      customVoiceContent: '车辆已闭锁',
      selectedTemplateSound: {
        source: 'preset',
        id: 'warning',
        name: '安全警示',
        fileName: '',
        status: '预置'
      }
    })
    await page.pushVoiceContent()

    expect(bleMock.sendCommand.mock.calls.map((item) => item[0])).toEqual([
      'voiceModule',
      'speakerVolume',
      'speakerTemplate',
      'voiceRule',
      'voiceRule',
      'voiceRule',
      'voiceRule',
      'voiceRule',
      'voiceRule',
      'voiceRule',
      'voiceRule',
      'voiceContent',
      'speakerSound'
    ])
    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(12, 'voiceContent', {
      templateId: 'voice-welcome',
      content: '车辆已闭锁',
      templateName: '欢迎模板'
    })
    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(13, 'speakerSound', {
      source: 'preset',
      soundId: 'warning',
      soundName: '安全警示',
      fileName: '',
      templateId: 'voice-welcome'
    })
    expect(page.data.feedback.title).toBe('配置已同步')
  })

  test('mine 页面同文案但触发条件不同可以另存为新模板', () => {
    const bleMock = createBleMock()
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [
          {
            id: 'voice-welcome',
            name: '欢迎模板',
            content: '欢迎上车',
            rules: { doorOpen: true },
            soundBinding: { source: 'preset', soundId: 'welcome', soundName: '迎宾外放' }
          }
        ],
        selectedVoiceTemplateId: 'voice-welcome'
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()
    page.setData({
      customVoiceContent: '欢迎上车',
      voiceRules: Object.assign({}, page.data.voiceRules, { doorOpen: false })
    })
    page.addVoiceTemplate()

    expect(appMock.addVoiceTemplate).toHaveBeenCalledWith(expect.objectContaining({
      content: '欢迎上车',
      category: '自定义',
      rules: expect.objectContaining({ doorOpen: false }),
      soundBinding: {
        source: 'preset',
        soundId: 'welcome',
        soundName: '迎宾外放'
      }
    }))
    expect(page.data.feedback.title).toBe('模板已保存')
  })

  test('mine 页面下发自定义音效时会先分片传输再发送 speakerSound', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [{ id: 'voice-welcome', name: '欢迎', content: '欢迎上车' }],
        selectedVoiceTemplateId: 'voice-welcome'
      }
    })
    bleMock.sendCommand.mockImplementation((command) => Promise.resolve({
      ok: true,
      payload: command === 'dataStart' ? { sessionId: 7, chunkSize: 32 } : {},
      vehicleDelta: {}
    }))
    const soundBytes = Uint8Array.from([1, 2, 3, 4, 5])
    const wxMock = {
      getFileSystemManager: jest.fn(() => ({
        readFile: jest.fn(({ success }) => success({ data: soundBytes.buffer })),
        getFileInfo: jest.fn(({ success }) => success({ digest: 'd05374dc381d9b52806446a71c8e79b1' }))
      })),
      arrayBufferToBase64: jest.fn((buffer) => Buffer.from(buffer).toString('base64'))
    }
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock, wxMock })

    page.refreshPageState()
    page.setData({
      customSoundSlots: [
        { id: 'custom-1', name: '自定义音效 1', status: '本地就绪', fileName: 'door.mp3', tempFilePath: '/tmp/door.mp3' },
        { id: 'custom-2', name: '自定义音效 2', status: '待选择', fileName: '未选择文件', tempFilePath: '' }
      ]
    })
    await page.sendSoundToDevice({
      currentTarget: {
        dataset: {
          id: 'custom-1',
          source: 'custom'
        }
      }
    })

    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(1, 'dataStart', {
      fileName: 'door.mp3',
      size: 5,
      checksum: 'd05374dc381d9b52806446a71c8e79b1',
      chunkSize: 120
    })
    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(2, 'dataChunk', {
      sessionId: 7,
      offset: 0,
      data: 'AQIDBAU='
    })
    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(3, 'dataFinish', {
      sessionId: 7,
      size: 5,
      checksum: 'd05374dc381d9b52806446a71c8e79b1'
    })
    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(4, 'speakerTemplate', {
      templateId: 'voice-welcome',
      templateName: '欢迎',
      enabled: true
    })
    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(5, 'speakerSound', {
      source: 'custom',
      soundId: 'custom-1',
      soundName: '自定义音效 1',
      fileName: 'door.mp3',
      templateId: 'voice-welcome'
    })
    expect(page.data.customSoundSlots[0].status).toBe('车盒就绪')
    expect(page.data.feedback.title).toBe('已用于欢迎')
  })

  test('mine 页面切换车盒后会重新下发已传输的自定义音效', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceId: 'dev-2', deviceName: 'CBSim-2' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock()
    bleMock.sendCommand.mockImplementation((command) => Promise.resolve({
      ok: true,
      payload: command === 'dataStart' ? { sessionId: 8, chunkSize: 32 } : {},
      vehicleDelta: {}
    }))
    const soundBytes = Uint8Array.from([7, 8, 9])
    const wxMock = {
      getFileSystemManager: jest.fn(() => ({
        readFile: jest.fn(({ success }) => success({ data: soundBytes.buffer })),
        getFileInfo: jest.fn(({ success }) => success({ digest: 'b83ae5c202a260b88e236ef1d4d3a2c9' }))
      })),
      arrayBufferToBase64: jest.fn((buffer) => Buffer.from(buffer).toString('base64'))
    }
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock, wxMock })

    page.refreshPageState()
    page.setData({
      customSoundSlots: [{
        id: 'custom-1',
        name: '自定义音效 1',
        status: '车盒就绪',
        fileName: 'door.mp3',
        tempFilePath: '/saved/door.mp3',
        transferred: true,
        transferredDeviceId: 'dev-1'
      }]
    })

    const transferredSlot = await page.transferCustomSoundToDevice(page.data.customSoundSlots[0])

    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(1, 'dataStart', {
      fileName: 'door.mp3',
      size: 3,
      checksum: 'b83ae5c202a260b88e236ef1d4d3a2c9',
      chunkSize: 120
    })
    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(2, 'dataChunk', {
      sessionId: 8,
      offset: 0,
      data: 'BwgJ'
    })
    expect(transferredSlot.transferredDeviceId).toBe('dev-2')
  })

  test('mine 页面关闭无麦 K 歌时会发送 speakerStop', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [{ id: 'voice-welcome', name: '欢迎', content: '欢迎上车' }],
        selectedVoiceTemplateId: 'voice-welcome'
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()
    page.setData({
      'broadcast.karaokeOn': true,
      'broadcast.activeMode': '无麦K歌',
      'broadcast.currentSound': '播放器伴奏'
    })
    await page.toggleNoMicKaraoke()

    expect(bleMock.sendCommand).toHaveBeenCalledWith('speakerStop')
    expect(page.data.broadcast.karaokeOn).toBe(false)
    expect(page.data.feedback.title).toBe('无麦K歌已关闭')
  })

  test('mine 页面未绑定播放器时禁止开启无麦 K 歌', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [{ id: 'voice-welcome', name: '欢迎', content: '欢迎上车' }],
        selectedVoiceTemplateId: 'voice-welcome'
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()
    await page.toggleNoMicKaraoke()

    expect(bleMock.sendCommand).not.toHaveBeenCalled()
    expect(page.data.broadcast.karaokeOn).toBe(false)
    expect(page.data.feedback.title).toBe('请先绑定播放器')
  })

  test('mine 页面切换到车内喊话时会清理其他外放模式状态', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [{ id: 'voice-welcome', name: '欢迎', content: '欢迎上车' }],
        selectedVoiceTemplateId: 'voice-welcome'
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })
    page.refreshPageState()
    page.setData({
      'broadcast.musicOutOn': true,
      'broadcast.karaokeOn': true
    })

    await page.startCabinBroadcast()

    expect(page.data.broadcast.activeMode).toBe('车内喊话')
    expect(page.data.broadcast.musicOutOn).toBe(false)
    expect(page.data.broadcast.karaokeOn).toBe(false)
  })

  test('mine 页面关闭音乐外放时会恢复之前的氛围灯设置', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [{ id: 'voice-welcome', name: '欢迎', content: '欢迎上车' }],
        selectedVoiceTemplateId: 'voice-welcome',
        ambientEnabled: true,
        ambientMode: '呼吸渐变',
        selectedColor: '冰蓝',
        ambientBrightness: 65
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })
    page.refreshPageState()

    await page.toggleMusicOut()
    await page.toggleMusicOut()

    expect(bleMock.sendCommand.mock.calls.map((item) => item[0])).toEqual([
      'speakerPlay',
      'ambientMode',
      'speakerStop',
      'ambientMode'
    ])
    expect(bleMock.sendCommand).toHaveBeenLastCalledWith('ambientMode', {
      mode: '呼吸渐变',
      color: '#74B8FF',
      brightness: 65
    })
    expect(page.data.broadcast.activeMode).toBe('待机')
    expect(page.data.broadcast.currentSound).toBe('无外放')
  })

  test('mine 页面音效传输失败后会恢复为可重试状态', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true },
      vehicleState: { authorization: '已授权' }
    })
    bleMock.sendCommand.mockRejectedValueOnce(new Error('设备拒绝分片'))
    const appMock = createAppMock()
    const soundBytes = Uint8Array.from([1, 2, 3])
    const wxMock = {
      getFileSystemManager: jest.fn(() => ({
        readFile: jest.fn(({ success }) => success({ data: soundBytes.buffer })),
        getFileInfo: jest.fn(({ success }) => success({ digest: '5289df737df57326fcdd22597afb1fac' }))
      })),
      arrayBufferToBase64: jest.fn((buffer) => Buffer.from(buffer).toString('base64'))
    }
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock, wxMock })
    page.setData({
      customSoundSlots: [
        { id: 'custom-1', name: '自定义音效 1', status: '本地就绪', fileName: 'test.mp3', tempFilePath: '/tmp/test.mp3' },
        { id: 'custom-2', name: '自定义音效 2', status: '待选择', fileName: '未选择文件', tempFilePath: '' }
      ]
    })

    await expect(page.transferCustomSoundToDevice(page.data.customSoundSlots[0])).rejects.toThrow('设备拒绝分片')
    expect(page.data.customSoundSlots[0].status).toBe('本地就绪')
    expect(page.data.customSoundSlots[0].transferred).toBe(false)
  })

  test('mine 页面应拒绝车盒返回的无效音效传输会话', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true },
      vehicleState: { authorization: '已授权' }
    })
    bleMock.sendCommand.mockResolvedValue({ ok: true, payload: { chunkSize: 32 } })
    const appMock = createAppMock()
    const bytes = Uint8Array.from([1, 2, 3])
    const wxMock = {
      getFileSystemManager: jest.fn(() => ({
        readFile: jest.fn(({ success }) => success({ data: bytes.buffer })),
        getFileInfo: jest.fn(({ success }) => success({ digest: '5289df737df57326fcdd22597afb1fac' }))
      }))
    }
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock, wxMock })
    const slot = { id: 'custom-1', name: '自定义音效 1', status: '本地就绪', fileName: 'test.mp3', tempFilePath: '/tmp/test.mp3' }
    page.setData({ customSoundSlots: [slot, page.data.customSoundSlots[1]] })

    await expect(page.transferCustomSoundToDevice(slot)).rejects.toThrow('无效的传输会话号')
    expect(bleMock.sendCommand).toHaveBeenCalledTimes(1)
    expect(page.data.customSoundSlots[0].status).toBe('本地就绪')
  })

  test('mine 页面选择音效时应拦截超过 512 KB 的文件', () => {
    const bleMock = createBleMock()
    const appMock = createAppMock()
    const wxMock = {
      chooseMessageFile: jest.fn(({ success }) => success({
        tempFiles: [{ name: 'large.mp3', path: '/tmp/large.mp3', size: 512 * 1024 + 1 }]
      }))
    }
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock, wxMock })

    page.uploadCustomSound({ currentTarget: { dataset: { id: 'custom-1' } } })

    expect(page.data.feedback.title).toBe('音效文件过大')
    expect(appMock.updateSceneCenter).not.toHaveBeenCalled()
  })

  test('mine 页面选择自定义音效后会保存持久文件路径', async () => {
    const bleMock = createBleMock()
    const appMock = createAppMock()
    const wxMock = {
      chooseMessageFile: jest.fn(({ success }) => success({
        tempFiles: [{ name: 'hello.mp3', path: 'wxfile://tmp/hello.mp3', size: 1024 }]
      })),
      saveFile: jest.fn(({ success }) => success({ savedFilePath: 'wxfile://usr/hello.mp3' }))
    }
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock, wxMock })

    page.uploadCustomSound({ currentTarget: { dataset: { id: 'custom-1' } } })
    await flushPromises()

    expect(page.data.customSoundSlots[0]).toEqual(expect.objectContaining({
      status: '本地就绪',
      fileName: 'hello.mp3',
      tempFilePath: 'wxfile://usr/hello.mp3',
      transferred: false
    }))
    expect(appMock.state.sceneCenter.customSoundSlots[0].tempFilePath).toBe('wxfile://usr/hello.mp3')
  })

  test('mine 页面刷新时会回写连接与播报展示字段', () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: '声控车盒', adapterReady: true, notifyEnabled: true },
      vehicleState: { authorization: '已授权', speakerStatus: '播放中' },
      discoveredDevices: [{ deviceId: '1' }, { deviceId: '2' }]
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [{ id: 'voice-welcome', name: '迎宾模板', content: '欢迎上车' }],
        selectedVoiceTemplateId: 'voice-welcome',
        speakerVolume: 64,
        voiceModuleEnabled: false
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()

    expect(page.data.connection.stage).toBe('蓝牙已连接 · 声控车盒')
    expect(page.data.connection.notify).toBe('通知已订阅')
    expect(page.data.speaker.status).toBe('播放中')
    expect(page.data.speaker.volume).toBe(64)
    expect(page.data.speaker.moduleEnabled).toBe(false)
    expect(page.data.nearbyDeviceCount).toBe(2)
  })

  test('mine 页面未鉴权时 pushVoiceContent 会直接提示且不下发', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '未授权' }
    })
    const appMock = createAppMock({
      sceneCenter: {
        voiceTemplates: [
          {
            id: 'voice-welcome',
            name: '欢迎模板',
            content: '欢迎上车',
            enabled: true,
            rules: { doorOpen: true },
            soundBinding: { source: 'preset', soundId: 'welcome', soundName: '迎宾外放' }
          }
        ],
        selectedVoiceTemplateId: 'voice-welcome'
      }
    })
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })

    page.refreshPageState()
    page.setData({ customVoiceContent: '测试播报' })
    await page.pushVoiceContent()

    expect(bleMock.sendCommand).not.toHaveBeenCalled()
    expect(page.data.feedback.title).toBe('设备未鉴权')
  })

  test('mine 页面 pendingSync 在连接后会自动触发 silent sync', () => {
    jest.useFakeTimers()
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock })
    page.syncToDevice = jest.fn()
    page.setData({ pendingSync: true, autoSyncTriggered: false })

    page.refreshPageState()
    jest.advanceTimersByTime(70)

    expect(page.data.autoSyncTriggered).toBe(true)
    expect(page.syncToDevice).toHaveBeenCalledWith({ silent: true })
    jest.useRealTimers()
  })

  test('key 页面点击绑定会打开已填入测试密钥的输入弹窗', () => {
    const bleMock = createBleMock({
      bleStatus: {
        connected: true,
        deviceId: 'box-001',
        deviceName: 'CBSim',
        notifyEnabled: true,
        writeCharacteristicId: '0000FFE1-0000-1000-8000-00805F9B34FB'
      }
    })
    const appMock = createAppMock({ keyList: [] })
    const { page } = loadPageModule('miniprogram/pages/key/index.js', { bleMock, appMock })

    page.bindConnectedDevice()

    expect(page.data.dialogVisible).toBe(true)
    expect(page.data.dialogMode).toBe('bind')
    expect(page.data.bindForm.secret).toBe(TEST_DEVICE_SECRET)
  })

  test('key 页面确认绑定后会先走 challenge 再串起 auth.bind 与 auth.login', async () => {
    const bleMock = createBleMock({
      bleStatus: {
        connected: true,
        deviceId: 'box-001',
        deviceName: 'CBSim',
        notifyEnabled: true,
        writeCharacteristicId: '0000FFE1-0000-1000-8000-00805F9B34FB'
      },
      vehicleState: { authorization: '未授权' }
    })
    bleMock.sendCommand
      .mockResolvedValueOnce({
        ok: true,
        vehicleDelta: {
          masterToken: 'sim-master-token'
        }
      })
      .mockResolvedValueOnce({
        ok: true,
        vehicleDelta: {
          authorization: '已授权'
        }
      })
    const appMock = createAppMock({ keyList: [] })
    const wxMock = {
      showLoading: jest.fn(),
      hideLoading: jest.fn(),
      setStorageSync: jest.fn()
    }
    const { page, wx } = loadPageModule('miniprogram/pages/key/index.js', { bleMock, appMock, wxMock })

    page.refreshPageState = jest.fn()
    page.bindConnectedDevice()
    page.setData({ 'bindForm.secret': 'A1B2C3D4E5F60718293A4B5C6D7E8F90' })
    page.confirmBindDialog()
    await flushPromises()

    expect(bleMock.requestAuthChallenge).toHaveBeenNthCalledWith(1, 'bind')
    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(1, 'auth.bind', expect.objectContaining({
      deviceId: 'box-001',
      deviceName: 'CBSim',
      challengeId: 'bind-challenge',
      clientNonce: 'bind-client',
      proof: 'bind-proof'
    }))
    expect(bleMock.sendCommand.mock.calls[0][1]).not.toHaveProperty('key')
    expect(bleMock.requestAuthChallenge).toHaveBeenNthCalledWith(2, 'login')
    expect(bleMock.sendCommand).toHaveBeenNthCalledWith(2, 'auth.login', expect.objectContaining({
      token: 'sim-master-token',
      challengeId: 'login-challenge',
      clientNonce: 'login-client',
      proof: 'login-proof'
    }))
    expect(bleMock.setMasterToken).toHaveBeenCalledWith('sim-master-token')
    expect(appMock.addKey).toHaveBeenCalledWith(expect.objectContaining({
      type: 'BLE',
      status: '待鉴权',
      deviceId: 'box-001'
    }))
    expect(appMock.updateKeyStatus).toHaveBeenCalledWith(undefined, '已激活')
    expect(page.data.dialogMode).toBe('config')
  })

  test('key 页面绑定已写入车盒但首次登录失败时应保留凭证和待鉴权钥匙', async () => {
    const bleMock = createBleMock({
      bleStatus: {
        connected: true,
        deviceId: 'box-001',
        deviceName: 'CBSim',
        notifyEnabled: true,
        writeCharacteristicId: '0000FFE1-0000-1000-8000-00805F9B34FB'
      }
    })
    bleMock.sendCommand
      .mockResolvedValueOnce({ ok: true, vehicleDelta: { masterToken: 'sim-master-token' } })
      .mockRejectedValueOnce(new Error('首次登录超时'))
    const appMock = createAppMock({ keyList: [] })
    const wxMock = { showLoading: jest.fn(), hideLoading: jest.fn() }
    const { page } = loadPageModule('miniprogram/pages/key/index.js', { bleMock, appMock, wxMock })
    page.refreshPageState = jest.fn()
    page.setData({ 'bindForm.secret': TEST_DEVICE_SECRET })

    page.confirmBindDialog()
    await flushPromises()

    expect(bleMock.setMasterToken).toHaveBeenCalledWith('sim-master-token')
    expect(bleMock.clearBindingCredentials).not.toHaveBeenCalled()
    expect(appMock.addKey).toHaveBeenCalledWith(expect.objectContaining({ status: '待鉴权' }))
    expect(appMock.updateKeyStatus).not.toHaveBeenCalledWith(undefined, '已激活')
    expect(page.data.feedback.title).toBe('绑定已保存，鉴权未完成')
  })

  test('key 页面保存配置时应同步真实参数并记录车盒回执', async () => {
    const keyConfig = normalizeBleKeyConfig(defaultBleKeyConfig)
    const bleMock = createBleMock({
      bleStatus: {
        connected: true,
        deviceId: 'box-001',
        deviceName: 'CBSim',
        notifyEnabled: true
      },
      vehicleState: { authorization: '已授权' }
    })
    bleMock.sendCommand.mockResolvedValue({ ok: true, payload: Object.assign({}, keyConfig, { unlockPulseMs: 420 }) })
    const appMock = createAppMock({
      keyList: [{ id: 'ble-1', name: '我的主钥匙', type: 'BLE', owner: '主车主', status: '已激活', config: keyConfig }]
    })
    const { page } = loadPageModule('miniprogram/pages/key/index.js', { bleMock, appMock })

    page.refreshPageState()
    page.openKeyConfigForKey(appMock.state.keyList[0])
    page.setData({ 'configForm.unlockPulseMs': '420' })
    page.saveKeyConfig()
    await flushPromises()

    expect(bleMock.sendCommand).toHaveBeenCalledWith('proximity.config', expect.objectContaining({
      proximityUnlockEnabled: true,
      unlockPulseMs: 420,
      connectionDistance: 6,
      unlockDistance: 80,
      lockDistance: 90
    }))
    expect(appMock.state.keyList[0].config.syncStatus).toBe('synced')
    expect(appMock.state.keyList[0].config.syncedAt).toBeGreaterThan(0)
    expect(page.data.configSyncLabel).toBe('已同步到车盒')
  })

  test('key 页面遇到旧固件时应保留本机配置并提示车盒升级', async () => {
    const keyConfig = normalizeBleKeyConfig(defaultBleKeyConfig)
    const bleMock = createBleMock({
      bleStatus: {
        connected: true,
        deviceId: 'box-001',
        deviceName: 'CBSim',
        notifyEnabled: true
      },
      vehicleState: { authorization: '已授权' }
    })
    bleMock.sendCommand.mockRejectedValue(new Error('当前设备不支持此指令'))
    const appMock = createAppMock({
      keyList: [{ id: 'ble-1', name: '我的主钥匙', type: 'BLE', owner: '主车主', status: '已激活', config: keyConfig }]
    })
    const { page } = loadPageModule('miniprogram/pages/key/index.js', { bleMock, appMock })

    page.refreshPageState()
    page.openKeyConfigForKey(appMock.state.keyList[0])
    page.setData({ 'configForm.unlockPulseMs': '420' })
    page.saveKeyConfig()
    await flushPromises()

    expect(appMock.state.keyList[0].config.unlockPulseMs).toBe(420)
    expect(appMock.state.keyList[0].config.syncStatus).toBe('unsupported')
    expect(page.data.feedback.title).toBe('本机已保存，车盒待升级')
  })

  test('key 页面遇到无文本同步错误时仍应保留待同步状态', async () => {
    const keyConfig = normalizeBleKeyConfig(defaultBleKeyConfig)
    const bleMock = createBleMock({
      bleStatus: { connected: true, notifyEnabled: true },
      vehicleState: { authorization: '已授权' }
    })
    bleMock.sendCommand.mockRejectedValue()
    const appMock = createAppMock({
      keyList: [{ id: 'ble-1', name: '我的主钥匙', type: 'BLE', owner: '主车主', status: '已激活', config: keyConfig }]
    })
    const { page } = loadPageModule('miniprogram/pages/key/index.js', { bleMock, appMock })

    page.refreshPageState()
    page.openKeyConfigForKey(appMock.state.keyList[0])
    page.saveKeyConfig()
    await flushPromises()

    expect(appMock.state.keyList[0].config.syncStatus).toBe('pending')
    expect(page.data.feedback.title).toBe('本机已保存，同步失败')
  })

  test('key 页面应拒绝没有距离回差的靠近开锁配置', () => {
    const keyConfig = normalizeBleKeyConfig(defaultBleKeyConfig)
    const bleMock = createBleMock({
      bleStatus: { connected: true, notifyEnabled: true },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock({
      keyList: [{ id: 'ble-1', name: '我的主钥匙', type: 'BLE', owner: '主车主', status: '已激活', config: keyConfig }]
    })
    const { page } = loadPageModule('miniprogram/pages/key/index.js', { bleMock, appMock })

    page.refreshPageState()
    page.openKeyConfigForKey(appMock.state.keyList[0])
    page.setData({
      'configForm.unlockDistance': 88,
      'configForm.lockDistance': 90
    })
    page.saveKeyConfig()

    expect(bleMock.sendCommand).not.toHaveBeenCalled()
    expect(page.data.feedback.title).toBe('配置参数有误')
  })

  test('key 页面不能在未连接时本地伪造 BLE 钥匙', () => {
    const bleMock = createBleMock()
    const appMock = createAppMock({ keyList: [] })
    const { page } = loadPageModule('miniprogram/pages/key/index.js', { bleMock, appMock })

    page.addKey('BLE')

    expect(appMock.addKey).not.toHaveBeenCalled()
    expect(page.data.feedback.title).toBe('请先连接设备')
  })

  test('key 页面不会允许 BLE 钥匙绕过绑定流程手动改激活状态', () => {
    const bleMock = createBleMock()
    const appMock = createAppMock({
      keyList: [{ id: 'ble-1', name: '我的主钥匙', type: 'BLE', owner: '主车主', status: '已激活' }]
    })
    const { page } = loadPageModule('miniprogram/pages/key/index.js', { bleMock, appMock })

    page.setData({
      selectedKey: { id: 'ble-1', name: '我的主钥匙', type: 'BLE', owner: '主车主', status: '已激活' }
    })
    page.toggleSelectedKeyStatus()

    expect(appMock.updateKeyStatus).not.toHaveBeenCalled()
    expect(page.data.feedback.title).toBe('BLE 钥匙状态不可手动切换')
  })

  test('key 页面在协议不支持时不能伪造访客授权', () => {
    const bleMock = createBleMock()
    const appMock = createAppMock({
      keyList: [{ id: 'key-1', name: '我的主钥匙 (手机)', type: 'BLE', owner: '主车主', status: '已激活' }]
    })
    const wxMock = {
      showModal: jest.fn()
    }
    const { page, wx } = loadPageModule('miniprogram/pages/key/index.js', { bleMock, appMock, wxMock })

    page.refreshPageState()
    page.setData({
      selectedKey: { id: 'key-1', name: '我的主钥匙 (手机)', type: 'BLE', owner: '主车主', status: '已激活' },
      shareForm: { target: '家人', period: '今日有效' }
    })

    page.createShareRecord()

    expect(appMock.createShareRecord).not.toHaveBeenCalled()
    expect(page.data.feedback.title).toBe('访客钥匙待协议接入')
  })

  test('key 页面不会转发不可用的访客控车入口', () => {
    const bleMock = createBleMock()
    const appMock = createAppMock({
      shareRecords: [{ id: 'share-001', target: '家人', period: '今日有效', name: '我的主钥匙 (手机) 共享授权' }],
      userProfile: { nickname: '主车主', vehicleName: '测试车辆' }
    })
    const { page } = loadPageModule('miniprogram/pages/key/index.js', { bleMock, appMock })

    page.refreshPageState()
    const result = page.onShareAppMessage()

    expect(result).toEqual({
      title: '我的智能车盒',
      path: '/pages/home/index'
    })
  })

  test('key 页面撤销分享后会立即停止授权并清理当前分享', () => {
    const shareRecord = {
      id: 'share-001',
      name: '我的主钥匙共享授权',
      target: '家人',
      period: '今日有效',
      status: '有效'
    }
    const bleMock = createBleMock()
    const appMock = createAppMock({ shareRecords: [shareRecord] })
    const { page } = loadPageModule('miniprogram/pages/key/index.js', { bleMock, appMock })

    page.setData({
      editingShareRecord: shareRecord,
      activeShareRecord: shareRecord,
      dialogVisible: true
    })
    page.revokeShareRecord()

    expect(appMock.updateShareRecord).toHaveBeenCalledWith('share-001', expect.objectContaining({
      status: '已撤销',
      revokedAt: expect.any(Number)
    }))
    expect(page.data.activeShareRecord).toBeNull()
    expect(page.data.dialogVisible).toBe(false)
    expect(page.data.feedback.title).toBe('本地分享记录已撤销')
  })

  test('home 页面初始化时会调用 ble.initBle 并刷新状态', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: false, adapterReady: false, deviceName: '' }
    })
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock })

    page.refreshBleStatus = jest.fn()
    await page.initializeBle()

    expect(bleMock.initBle).toHaveBeenCalled()
    expect(page.refreshBleStatus).toHaveBeenCalled()
  })

  test('home 页面按微信胶囊位置预留顶部右侧空间', () => {
    const bleMock = createBleMock()
    const appMock = createAppMock()
    const wxMock = {
      getWindowInfo: jest.fn(() => ({ windowWidth: 390 })),
      getMenuButtonBoundingClientRect: jest.fn(() => ({ left: 286, right: 376 }))
    }
    const { page } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock, wxMock })

    page.onLoad({})

    expect(page.data.menuRightReserve).toBe(116)
  })

  test('home 页面刷新成功时静默更新，仅失败时显示提示', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true },
      discoveredDevices: [{ deviceId: 'box-001', name: 'CBSim' }]
    })
    const appMock = createAppMock()
    const wxMock = { stopPullDownRefresh: jest.fn() }
    const { page } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock, wxMock })
    page.initializeBle = jest.fn(() => Promise.resolve())
    page.refreshBleStatus = jest.fn()
    page.showPageFeedback = jest.fn()

    await page.runRefreshFlow({ source: 'pull' })

    expect(page.showPageFeedback).not.toHaveBeenCalled()
    expect(wxMock.stopPullDownRefresh).toHaveBeenCalledTimes(1)
  })

  test('home 页面选择车辆图片后保存持久路径并静默更新', async () => {
    const bleMock = createBleMock()
    const appMock = createAppMock()
    const wxMock = {
      chooseMedia: jest.fn(({ success }) => success({
        tempFiles: [{ tempFilePath: 'wxfile://tmp/car.png' }]
      })),
      saveFile: jest.fn(({ success }) => success({ savedFilePath: 'wxfile://usr/car.png' }))
    }
    const { page } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock, wxMock })
    page.refreshBleStatus = jest.fn()
    page.showPageFeedback = jest.fn()

    page.uploadVehicleImage()
    await flushPromises()

    expect(wxMock.saveFile).toHaveBeenCalledWith(expect.objectContaining({
      tempFilePath: 'wxfile://tmp/car.png'
    }))
    expect(appMock.updateUserProfile).toHaveBeenCalledWith({ vehicleImage: 'wxfile://usr/car.png' })
    expect(page.showPageFeedback).not.toHaveBeenCalled()
  })

  test('home 页面扫描前会等待蓝牙适配器初始化完成', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: false, adapterReady: false, deviceName: '' }
    })
    let finishInitialization
    bleMock.initBle.mockReturnValue(new Promise((resolve) => {
      finishInitialization = resolve
    }))
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock })
    page.refreshBleStatus = jest.fn()

    const discoveryTask = page.startDiscoverySession({ duration: 0 })
    await flushPromises()
    expect(bleMock.startDiscovery).not.toHaveBeenCalled()

    finishInitialization()
    await discoveryTask
    expect(bleMock.startDiscovery).toHaveBeenCalledTimes(1)
  })

  test('home 页面中途关闭扫描时会立即结束等待并回收定时器', async () => {
    const bleMock = createBleMock()
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock })
    page.refreshBleStatus = jest.fn()

    const refreshTask = page.refreshDiscovery({ silent: true, duration: 5000 })
    await flushPromises()

    expect(page.data.actionBusy).toBe(true)
    expect(page.discoveryWaitResolve).toEqual(expect.any(Function))

    await page.stopDiscoverySession({ silent: true })
    await refreshTask

    expect(page.data.actionBusy).toBe(false)
    expect(page.discoveryPollingTimer).toBeNull()
    expect(page.discoveryAutoStopTimer).toBeNull()
    expect(page.discoveryWaitResolve).toBeNull()
  })

  test('home 页面关闭设备弹层后不会被未结束的扫描任务再次打开', async () => {
    const bleMock = createBleMock()
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock })
    page.refreshBleStatus = jest.fn()
    page.setData({ deviceDialogVisible: true })

    const refreshTask = page.refreshDiscovery({
      silent: true,
      keepDialogVisible: true,
      duration: 5000
    })
    await flushPromises()

    page.closeDeviceDialog()
    await refreshTask

    expect(page.data.deviceDialogVisible).toBe(false)
    expect(page.discoveryPollingTimer).toBeNull()
    expect(page.discoveryAutoStopTimer).toBeNull()
  })

  test('home 页面确认设备后会连接车盒并关闭选择弹层', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: false, adapterReady: true, deviceName: '' },
      discoveredDevices: [{ deviceId: 'box-001', name: 'CBSim', RSSI: -55 }]
    })
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock })

    page.refreshBleStatus = jest.fn()
    page.stopDiscoverySession = jest.fn(() => Promise.resolve())
    page.setData({
      selectedDeviceId: 'box-001',
      deviceDialogVisible: true
    })

    await page.confirmSelectedDevice()

    expect(bleMock.connectDevice).toHaveBeenCalledWith({
      deviceId: 'box-001',
      name: 'CBSim'
    })
    expect(page.stopDiscoverySession.mock.invocationCallOrder[0])
      .toBeLessThan(bleMock.connectDevice.mock.invocationCallOrder[0])
    expect(page.data.deviceDialogVisible).toBe(false)
    expect(page.data.feedback).toMatchObject({
      tone: 'info',
      title: '蓝牙通道已连接'
    })
    expect(page.data.feedback.detail).toContain('请先完成车盒绑定和鉴权')
  })

  test('home 页面只有鉴权通过后才提示可以控车', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: false, adapterReady: true, deviceName: '' },
      vehicleState: { authorization: '已授权' },
      discoveredDevices: [{ deviceId: 'box-001', name: 'CBSim', RSSI: -55 }]
    })
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock })
    page.refreshBleStatus = jest.fn()
    page.stopDiscoverySession = jest.fn(() => Promise.resolve())
    page.setData({ selectedDeviceId: 'box-001', deviceDialogVisible: true })

    await page.confirmSelectedDevice()

    expect(page.data.feedback).toMatchObject({
      tone: 'success',
      title: '蓝牙已连接'
    })
    expect(page.data.feedback.detail).toContain('已连接并通过鉴权')
  })

  test('home 页面氛围灯开关会下发指令并保持页面状态', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock })

    page.setData({ 'ambient.enabled': true })
    page.toggleAmbientLight()
    await flushPromises()

    expect(bleMock.sendCommand).toHaveBeenCalledWith('ambient.switch', { enabled: false })
    expect(page.data.ambient.enabled).toBe(false)
    expect(page.data.feedback.title).toBe('氛围灯已关闭')
  })

  test('home 页面氛围灯发送失败时会回滚开关状态', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    bleMock.sendCommand.mockRejectedValueOnce(new Error('链路中断'))
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock })

    page.setData({ 'ambient.enabled': true })
    page.toggleAmbientLight()
    await flushPromises()

    expect(page.data.ambient.enabled).toBe(true)
    expect(page.data.feedback.title).toBe('发送失败')
  })

  test('home 页面未鉴权时快捷控车只提示不发送', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '未授权' }
    })
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock })

    await page.handleQuickAction({
      currentTarget: {
        dataset: {
          key: 'vehicle.unlock',
          label: '开锁'
        }
      }
    })

    expect(bleMock.sendCommand).not.toHaveBeenCalled()
    expect(page.data.feedback.title).toBe('设备未鉴权')
  })

  test('home 页面快捷控车会在确认后发送车辆指令', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock })

    page.confirmSensitiveAction = jest.fn(() => Promise.resolve(true))
    page.updateQuickActions = jest.fn()
    page.markActionComplete = jest.fn()
    await page.handleQuickAction({
      currentTarget: {
        dataset: {
          key: 'vehicle.unlock',
          label: '开锁'
        }
      }
    })

    expect(page.confirmSensitiveAction).toHaveBeenCalledWith('vehicle.unlock', '开锁')
    expect(bleMock.sendCommand).toHaveBeenCalledWith('vehicle.unlock')
    expect(page.markActionComplete).toHaveBeenCalledWith('vehicle.unlock')
  })

  test('home 页面分享入口在缺省有效期时会跳转为今日有效', () => {
    const bleMock = createBleMock()
    const appMock = createAppMock()
    const { page, wx } = loadPageModule('miniprogram/pages/home/index.js', { bleMock, appMock })

    page.onLoad({
      shareId: 'share-001',
      target: '家人',
      vehicle: '测试车辆'
    })

    expect(wx.reLaunch).toHaveBeenCalledWith({
      url: '/pages/guest/index?shareId=share-001&target=%E5%AE%B6%E4%BA%BA&period=%E4%BB%8A%E6%97%A5%E6%9C%89%E6%95%88&vehicle=%E6%B5%8B%E8%AF%95%E8%BD%A6%E8%BE%86&token=&expiresAt=0'
    })
  })

  test('guest 页面默认有效期使用今日有效', () => {
    const bleMock = createBleMock()
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/guest/index.js', { bleMock, appMock })

    page.onLoad({})

    expect(page.data.guestInfo.period).toBe('今日有效')
  })

  test('guest 页面扫描前会初始化适配器且可在中途完整取消', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: false, adapterReady: false, deviceName: '' }
    })
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/guest/index.js', { bleMock, appMock })

    const refreshTask = page.refreshDiscovery({ silent: true, duration: 5000 })
    await flushPromises()

    expect(bleMock.initBle).toHaveBeenCalledTimes(1)
    expect(bleMock.startDiscovery).toHaveBeenCalledTimes(1)
    expect(page.discoveryWaitResolve).toEqual(expect.any(Function))

    await page.stopDiscoverySession({ silent: true })
    await refreshTask

    expect(page.data.actionBusy).toBe(false)
    expect(page.discoveryPollingTimer).toBeNull()
    expect(page.discoveryAutoStopTimer).toBeNull()
    expect(page.discoveryWaitResolve).toBeNull()
  })

  test('guest 页面未接入访客鉴权时只提示蓝牙通道已连接', async () => {
    const bleMock = createBleMock({
      vehicleState: { authorization: '未授权' },
      discoveredDevices: [{ deviceId: 'box-guest', name: 'CBSim', RSSI: -50, isVehicleCandidate: true }]
    })
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/guest/index.js', { bleMock, appMock })
    page.stopDiscoverySession = jest.fn(() => Promise.resolve())
    page.setData({ selectedDeviceId: 'box-guest', deviceDialogVisible: true })

    await page.confirmSelectedDevice()

    expect(page.data.feedback).toMatchObject({
      tone: 'info',
      title: '蓝牙通道已连接'
    })
    expect(page.data.feedback.detail).toContain('暂不能控车')
  })

  test('guest 页面只自动选择车盒候选或最近连接设备', () => {
    const bleMock = createBleMock({
      discoveredDevices: [
        { deviceId: 'nearby-watch', name: '附近手表', RSSI: -35, isVehicleCandidate: false },
        { deviceId: 'vehicle-box', name: 'WHEELTEC-IOS', RSSI: -52, isVehicleCandidate: true }
      ]
    })
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/guest/index.js', { bleMock, appMock })

    page.refreshBleStatus()

    expect(page.data.selectedDeviceId).toBe('vehicle-box')
    expect(page.data.discoveredDevices).toEqual(expect.arrayContaining([
      expect.objectContaining({ deviceId: 'nearby-watch', selectable: false }),
      expect.objectContaining({ deviceId: 'vehicle-box', selectable: true })
    ]))
  })

  test('guest 页面不会选择或连接普通附近蓝牙设备', async () => {
    const bleMock = createBleMock({
      discoveredDevices: [
        { deviceId: 'vehicle-box', name: 'WHEELTEC-IOS', RSSI: -52, isVehicleCandidate: true },
        { deviceId: 'nearby-watch', name: '附近手表', RSSI: -35, isVehicleCandidate: false }
      ]
    })
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/guest/index.js', { bleMock, appMock })
    page.refreshBleStatus()

    page.selectDevice({ currentTarget: { dataset: { deviceId: 'nearby-watch' } } })
    expect(page.data.selectedDeviceId).toBe('vehicle-box')

    page.setData({ selectedDeviceId: 'nearby-watch' })
    await page.confirmSelectedDevice()
    expect(bleMock.connectDevice).not.toHaveBeenCalled()
    expect(page.data.feedback.title).toBe('请选择车盒设备')
  })

  test('guest 页面会拦截已经过期的分享入口', () => {
    const bleMock = createBleMock()
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/guest/index.js', { bleMock, appMock })

    page.onLoad({
      shareId: 'share-expired',
      expiresAt: `${Date.now() - 1000}`
    })

    expect(page.data.grantValid).toBe(false)
    expect(page.data.guestInfo.shareId).toBe('share-expired')
  })

  test('guest 页面在协议缺少访客凭证时禁止下发控车指令', async () => {
    const bleMock = createBleMock({
      bleStatus: { connected: true, deviceName: 'CBSim' },
      vehicleState: { authorization: '已授权' }
    })
    bleMock.isAuthorized.mockReturnValue(true)
    const appMock = createAppMock()
    const { page } = loadPageModule('miniprogram/pages/guest/index.js', { bleMock, appMock })

    page.confirmSensitiveAction = jest.fn(() => Promise.resolve(true))
    await page.handleQuickAction({
      currentTarget: {
        dataset: {
          key: 'vehicle.unlock',
          label: '开锁'
        }
      }
    })

    expect(page.confirmSensitiveAction).not.toHaveBeenCalled()
    expect(bleMock.sendCommand).not.toHaveBeenCalled()
    expect(page.data.feedback.title).toBe('访客控车待协议接入')
  })

  test('mine 页面取消选择自定义音效时不写入文件也不弹错误', () => {
    const bleMock = createBleMock()
    const appMock = createAppMock({
      sceneCenter: {
        customSoundSlots: [
          { id: 'custom-1', name: '自定义音效 1', status: '待选择', fileName: '未选择文件', tempFilePath: '' },
          { id: 'custom-2', name: '自定义音效 2', status: '待选择', fileName: '未选择文件', tempFilePath: '' }
        ]
      }
    })
    const wxMock = {
      chooseMessageFile: jest.fn(({ fail }) => fail && fail({ errMsg: 'chooseMessageFile:fail cancel' }))
    }
    const { page } = loadPageModule('miniprogram/pages/mine/index.js', { bleMock, appMock, wxMock })

    page.uploadCustomSound({
      currentTarget: {
        dataset: { id: 'custom-1' }
      }
    })

    expect(appMock.updateSceneCenter).not.toHaveBeenCalled()
    expect(page.data.customSoundSlots[0].status).toBe('待选择')
    expect(page.data.customSoundSlots[0].fileName).toBe('未选择文件')
    expect(page.data.feedback.title).toBe('')
  })
})
