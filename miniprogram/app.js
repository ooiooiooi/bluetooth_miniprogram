const {
  defaultProfile,
  defaultKeyList,
  defaultShareRecords,
  defaultPresets,
  defaultVoiceTemplates,
  defaultVoiceRules,
  defaultCustomSoundSlots,
  defaultSmartLinkage,
  defaultKeyActivityFeed,
  defaultSafetyState,
  clone
} = require('./utils/mock')
const ble = require('./utils/ble')

const APP_STATE_STORAGE_KEY = 'bluetoothMini.appState'

function normalizeUserProfile(profile = {}) {
  const nextProfile = Object.assign({}, profile)
  if (nextProfile.vehicleName === '问界 M5') {
    nextProfile.vehicleName = ''
  }
  if (nextProfile.vehicleAlias === '猫哥车盒专属座驾') {
    nextProfile.vehicleAlias = ''
  }
  if (nextProfile.nickname === '猫哥车主') {
    nextProfile.nickname = '车主'
  }
  if (nextProfile.signature === 'BLE 优先，稳稳控车') {
    nextProfile.signature = '蓝牙连接后即可控制模块'
  }
  if (nextProfile.vehicleImage === '车型图片待上传' || nextProfile.vehicleImage === '默认封面') {
    nextProfile.vehicleImage = ''
  }
  if (nextProfile.avatarText === '猫' || nextProfile.avatarText === '用') {
    nextProfile.avatarText = '车'
  }
  if (!nextProfile.nickname || nextProfile.nickname === '用户') {
    nextProfile.nickname = '车主'
  }
  nextProfile.avatarUrl = nextProfile.avatarUrl || ''
  nextProfile.avatarText = `${nextProfile.nickname}`.trim().slice(0, 1) || nextProfile.avatarText || '车'
  nextProfile.wechatAuthStatus = ['unknown', 'granted', 'denied'].includes(nextProfile.wechatAuthStatus)
    ? nextProfile.wechatAuthStatus
    : 'unknown'
  nextProfile.wechatAuthPrompted = typeof nextProfile.wechatAuthPrompted === 'boolean'
    ? nextProfile.wechatAuthPrompted
    : false
  return nextProfile
}

function normalizeThemeMode(mode) {
  return mode === 'dark' ? 'dark' : 'light'
}

function normalizeThemePreference(mode) {
  if (mode === 'dark' || mode === 'light' || mode === 'auto') {
    return mode
  }
  return 'auto'
}

function getSystemThemeMode() {
  try {
    const systemInfo = typeof wx.getSystemInfoSync === 'function' ? wx.getSystemInfoSync() : {}
    return normalizeThemeMode(systemInfo && systemInfo.theme)
  } catch (error) {
    console.warn('getSystemThemeMode failed', error)
    return 'light'
  }
}

function resolveThemeMode(themePreference) {
  const normalizedPreference = normalizeThemePreference(themePreference)
  return normalizedPreference === 'auto'
    ? getSystemThemeMode()
    : normalizeThemeMode(normalizedPreference)
}

function normalizeVoiceRules(rules = {}) {
  return Object.assign({}, defaultVoiceRules, rules || {})
}

function normalizeVoiceTemplate(template = {}, index = 0) {
  return Object.assign({
    id: `voice-${Date.now()}-${index}`,
    name: `自定义播报 ${index + 1}`,
    content: '新的播报内容',
    category: '自定义',
    rules: normalizeVoiceRules(),
    soundBinding: {
      source: 'preset',
      soundId: 'welcome',
      soundName: '迎宾外放'
    }
  }, template, {
    rules: normalizeVoiceRules(template.rules),
    soundBinding: Object.assign({
      source: 'preset',
      soundId: 'welcome',
      soundName: '迎宾外放'
    }, template.soundBinding || {})
  })
}

function normalizeVoiceTemplates(templates = [], legacyRules = null) {
  const baseTemplates = Array.isArray(templates) && templates.length ? templates : defaultVoiceTemplates
  return baseTemplates.map((item, index) => {
    const nextTemplate = normalizeVoiceTemplate(item, index)
    if (legacyRules && (!item || !item.rules)) {
      nextTemplate.rules = normalizeVoiceRules(legacyRules)
    }
    return nextTemplate
  })
}

function normalizeCustomSoundSlots(slots = []) {
  const source = Array.isArray(slots) && slots.length ? slots : defaultCustomSoundSlots
  return defaultCustomSoundSlots.map((defaultSlot) => {
    const savedSlot = source.find((item) => item && item.id === defaultSlot.id)
    return Object.assign({}, defaultSlot, savedSlot || {})
  })
}

function buildDefaultProtocolCenter() {
  return {
    protocolVersion: 'v1',
    frameMode: 'json',
    mockEnabled: false,
    autoReconnect: true,
    serviceId: '0000FFE0-0000-1000-8000-00805F9B34FB',
    writeCharacteristicId: '0000FFE1-0000-1000-8000-00805F9B34FB',
    notifyCharacteristicId: '0000FFE2-0000-1000-8000-00805F9B34FB'
  }
}

function buildDefaultDrivingSoundItems() {
  return [
    { key: 'unlock', label: '开锁音效', trigger: '车身开锁信号', enabled: true },
    { key: 'lock', label: '闭锁音效', trigger: '车身闭锁信号', enabled: true },
    { key: 'leftTurn', label: '左转提示', trigger: '左转向灯信号', enabled: false },
    { key: 'rightTurn', label: '右转提示', trigger: '右转向灯信号', enabled: false },
    { key: 'reverse', label: '倒车提示', trigger: '倒车信号', enabled: true }
  ]
}

function mergeSmartLinkageConfig(savedLinkage = {}) {
  const defaults = clone(defaultSmartLinkage)
  return {
    welcome: Object.assign({}, defaults.welcome, savedLinkage.welcome || {}),
    turnSignal: Object.assign({}, defaults.turnSignal, savedLinkage.turnSignal || {}),
    brakeAlert: Object.assign({}, defaults.brakeAlert, savedLinkage.brakeAlert || {}),
    speedAdaptive: Object.assign({}, defaults.speedAdaptive, savedLinkage.speedAdaptive || {})
  }
}

function buildDefaultAppState() {
  return {
    userProfile: clone(defaultProfile),
    keyCenter: {
      keyList: clone(defaultKeyList),
      shareRecords: clone(defaultShareRecords),
      activityFeed: clone(defaultKeyActivityFeed),
      safety: clone(defaultSafetyState)
    },
    sceneCenter: {
      presets: clone(defaultPresets),
      voiceTemplates: normalizeVoiceTemplates(defaultVoiceTemplates),
      voiceModuleEnabled: true,
      speakerVolume: 70,
      selectedVoiceTemplateId: 'voice-welcome',
      customVoiceContent: '欢迎上车，请系好安全带。',
      customSoundSlots: normalizeCustomSoundSlots(defaultCustomSoundSlots),
      drivingSoundItems: buildDefaultDrivingSoundItems(),
      selectedColor: '冰蓝',
      customAmbientColor: {
        red: 116,
        green: 184,
        blue: 255,
        hex: '#74B8FF'
      },
      ambientEnabled: true,
      smartLinkage: mergeSmartLinkageConfig(),
      ambientMode: '呼吸渐变',
      ambientBrightness: 80,
      savedColors: []
    },
    uiCenter: {
      themePreference: 'auto',
      themeMode: resolveThemeMode('auto')
    },
    protocolCenter: buildDefaultProtocolCenter()
  }
}

function mergeAppState(savedState = {}) {
  const defaults = buildDefaultAppState()
  return {
    userProfile: normalizeUserProfile(Object.assign({}, defaults.userProfile, savedState.userProfile || {})),
    keyCenter: {
      keyList: Array.isArray(savedState.keyCenter && savedState.keyCenter.keyList)
        ? savedState.keyCenter.keyList
        : defaults.keyCenter.keyList,
      shareRecords: Array.isArray(savedState.keyCenter && savedState.keyCenter.shareRecords)
        ? savedState.keyCenter.shareRecords
        : defaults.keyCenter.shareRecords,
      activityFeed: Array.isArray(savedState.keyCenter && savedState.keyCenter.activityFeed)
        ? savedState.keyCenter.activityFeed
        : defaults.keyCenter.activityFeed,
      safety: Object.assign({}, defaults.keyCenter.safety, (savedState.keyCenter && savedState.keyCenter.safety) || {})
    },
    sceneCenter: {
      presets: Array.isArray(savedState.sceneCenter && savedState.sceneCenter.presets)
        ? savedState.sceneCenter.presets
        : defaults.sceneCenter.presets,
      voiceTemplates: Array.isArray(savedState.sceneCenter && savedState.sceneCenter.voiceTemplates)
        ? normalizeVoiceTemplates(
          savedState.sceneCenter.voiceTemplates,
          savedState.sceneCenter && savedState.sceneCenter.voiceRules
        )
        : defaults.sceneCenter.voiceTemplates,
      voiceModuleEnabled: typeof (savedState.sceneCenter && savedState.sceneCenter.voiceModuleEnabled) === 'boolean'
        ? savedState.sceneCenter.voiceModuleEnabled
        : defaults.sceneCenter.voiceModuleEnabled,
      speakerVolume: typeof (savedState.sceneCenter && savedState.sceneCenter.speakerVolume) === 'number'
        ? savedState.sceneCenter.speakerVolume
        : defaults.sceneCenter.speakerVolume,
      selectedVoiceTemplateId: (savedState.sceneCenter && savedState.sceneCenter.selectedVoiceTemplateId) || defaults.sceneCenter.selectedVoiceTemplateId,
      customVoiceContent: (savedState.sceneCenter && savedState.sceneCenter.customVoiceContent) || defaults.sceneCenter.customVoiceContent,
      customSoundSlots: normalizeCustomSoundSlots(savedState.sceneCenter && savedState.sceneCenter.customSoundSlots),
      drivingSoundItems: Array.isArray(savedState.sceneCenter && savedState.sceneCenter.drivingSoundItems)
        ? savedState.sceneCenter.drivingSoundItems
        : defaults.sceneCenter.drivingSoundItems,
      selectedColor: (savedState.sceneCenter && savedState.sceneCenter.selectedColor) || defaults.sceneCenter.selectedColor,
      customAmbientColor: Object.assign({}, defaults.sceneCenter.customAmbientColor, (savedState.sceneCenter && savedState.sceneCenter.customAmbientColor) || {}),
      ambientEnabled: typeof (savedState.sceneCenter && savedState.sceneCenter.ambientEnabled) === 'boolean'
        ? savedState.sceneCenter.ambientEnabled
        : defaults.sceneCenter.ambientEnabled,
      smartLinkage: mergeSmartLinkageConfig(savedState.sceneCenter && savedState.sceneCenter.smartLinkage),
      ambientMode: (savedState.sceneCenter && savedState.sceneCenter.ambientMode) || defaults.sceneCenter.ambientMode,
      ambientBrightness: typeof (savedState.sceneCenter && savedState.sceneCenter.ambientBrightness) === 'number'
        ? savedState.sceneCenter.ambientBrightness
        : defaults.sceneCenter.ambientBrightness,
      savedColors: Array.isArray(savedState.sceneCenter && savedState.sceneCenter.savedColors)
        ? savedState.sceneCenter.savedColors
        : defaults.sceneCenter.savedColors
    },
    uiCenter: {
      themePreference: normalizeThemePreference(
        savedState.uiCenter && (
          savedState.uiCenter.themePreference
          || savedState.uiCenter.themeMode
        )
      ),
      themeMode: resolveThemeMode(
        savedState.uiCenter && (
          savedState.uiCenter.themePreference
          || savedState.uiCenter.themeMode
        )
      )
    },
    protocolCenter: Object.assign({}, defaults.protocolCenter, savedState.protocolCenter || {})
  }
}

App({
  globalData: {
    brandName: '猫哥车盒',
    theme: 'night-drive',
    feedback: {
      visible: false,
      tone: 'info',
      title: '',
      detail: '',
      timestamp: 0
    },
    userProfile: clone(defaultProfile),
    keyCenter: {
      keyList: clone(defaultKeyList),
      shareRecords: clone(defaultShareRecords),
      activityFeed: clone(defaultKeyActivityFeed),
      safety: clone(defaultSafetyState)
    },
    sceneCenter: {
      presets: clone(defaultPresets),
      voiceTemplates: normalizeVoiceTemplates(defaultVoiceTemplates),
      voiceModuleEnabled: true,
      speakerVolume: 70,
      selectedVoiceTemplateId: 'voice-welcome',
      customVoiceContent: '欢迎上车，请系好安全带。',
      customSoundSlots: normalizeCustomSoundSlots(defaultCustomSoundSlots),
      drivingSoundItems: buildDefaultDrivingSoundItems(),
      selectedColor: '冰蓝',
      customAmbientColor: {
        red: 116,
        green: 184,
        blue: 255,
        hex: '#74B8FF'
      },
      ambientEnabled: true,
      smartLinkage: mergeSmartLinkageConfig(),
      ambientMode: '呼吸渐变',
      ambientBrightness: 80,
      savedColors: []
    },
    uiCenter: {
      themePreference: 'auto',
      themeMode: resolveThemeMode('auto')
    },
    protocolCenter: buildDefaultProtocolCenter()
  },

  onLaunch() {
    this.loadAppState()
    this.bindSystemThemeChange()
    
    // 强制清理历史假数据，测试“首次绑定”流程
    this.globalData.keyCenter.keyList = []
    this.globalData.keyCenter.shareRecords = []
    this.persistAppState()
    
    ble.setBleConfig(this.globalData.protocolCenter)
    console.log('BluetoothMini miniapp launched')
  },

  onError(err) {
    console.error('【全局异常捕获】', err)
    wx.reportEvent && wx.reportEvent('app_error', {
      error_msg: String(err),
      time: Date.now()
    })
  },

  loadAppState() {
    try {
      const savedState = wx.getStorageSync(APP_STATE_STORAGE_KEY)
      const nextState = mergeAppState(savedState || {})
      this.globalData.userProfile = normalizeUserProfile(nextState.userProfile)
      this.globalData.keyCenter = nextState.keyCenter
      this.globalData.sceneCenter = nextState.sceneCenter
      this.globalData.uiCenter = nextState.uiCenter
      this.globalData.protocolCenter = nextState.protocolCenter
    } catch (error) {
      console.warn('loadAppState failed', error)
    }
  },

  bindSystemThemeChange() {
    if (typeof wx.onThemeChange !== 'function') {
      return
    }
    wx.onThemeChange((result = {}) => {
      if ((this.globalData.uiCenter && this.globalData.uiCenter.themePreference) !== 'auto') {
        return
      }
      this.globalData.uiCenter = Object.assign({}, this.globalData.uiCenter, {
        themeMode: normalizeThemeMode(result.theme)
      })
      this.persistAppState()
    })
  },

  persistAppState() {
    try {
      wx.setStorageSync(APP_STATE_STORAGE_KEY, {
        userProfile: this.globalData.userProfile,
        keyCenter: this.globalData.keyCenter,
        sceneCenter: this.globalData.sceneCenter,
        uiCenter: this.globalData.uiCenter,
        protocolCenter: this.globalData.protocolCenter
      })
    } catch (error) {
      console.warn('persistAppState failed', error)
    }
  },

  getUserProfile() {
    return clone(this.globalData.userProfile)
  },

  updateUserProfile(patch = {}) {
    this.globalData.userProfile = normalizeUserProfile(Object.assign({}, this.globalData.userProfile, patch))
    this.persistAppState()
    return this.getUserProfile()
  },

  getKeyCenterState() {
    return clone(this.globalData.keyCenter)
  },

  pushKeyActivity(title) {
    const now = new Date()
    const time = `${now.getHours()}`.padStart(2, '0') + ':' + `${now.getMinutes()}`.padStart(2, '0')
    const activityFeed = [
      { id: `${Date.now()}`, title, time },
      ...this.globalData.keyCenter.activityFeed
    ].slice(0, 6)
    this.globalData.keyCenter.activityFeed = activityFeed
    this.persistAppState()
    return clone(activityFeed)
  },

  addKey(key) {
    const createdKey = Object.assign({
      id: Date.now(),
      name: `临时 BLE 钥匙 ${this.globalData.keyCenter.keyList.length + 1}`,
      type: 'BLE',
      owner: '当前账号',
      status: '待激活'
    }, key)
    this.globalData.keyCenter.keyList = [createdKey, ...this.globalData.keyCenter.keyList]
    this.persistAppState()
    return clone(createdKey)
  },

  updateKeyStatus(id, status) {
    this.globalData.keyCenter.keyList = this.globalData.keyCenter.keyList.map((item) => (
      `${item.id}` === `${id}` ? Object.assign({}, item, { status }) : item
    ))
    this.persistAppState()
    return this.getKeyCenterState()
  },

  removeKey(id) {
    this.globalData.keyCenter.keyList = this.globalData.keyCenter.keyList.filter((item) => `${item.id}` !== `${id}`)
    this.persistAppState()
    return this.getKeyCenterState()
  },

  createShareRecord(record) {
    const shareItem = Object.assign({
      id: Date.now(),
      name: '临时钥匙分享',
      target: '新访客',
      period: '待生效'
    }, record)
    this.globalData.keyCenter.shareRecords = [shareItem, ...this.globalData.keyCenter.shareRecords]
    this.persistAppState()
    return clone(shareItem)
  },

  updateShareRecord(id, patch = {}) {
    this.globalData.keyCenter.shareRecords = this.globalData.keyCenter.shareRecords.map((item) => (
      `${item.id}` === `${id}` ? Object.assign({}, item, patch) : item
    ))
    this.persistAppState()
    return this.getKeyCenterState()
  },

  updateSafetyState(patch = {}) {
    this.globalData.keyCenter.safety = Object.assign({}, this.globalData.keyCenter.safety, patch)
    this.persistAppState()
    return clone(this.globalData.keyCenter.safety)
  },

  getProtocolCenterState() {
    return clone(this.globalData.protocolCenter)
  },

  updateProtocolCenter(patch = {}) {
    this.globalData.protocolCenter = Object.assign({}, this.globalData.protocolCenter, patch)
    this.persistAppState()
    return this.getProtocolCenterState()
  },

  getSceneCenterState() {
    return clone(this.globalData.sceneCenter)
  },

  addSpeakerPreset(preset) {
    const createdPreset = Object.assign({
      id: Date.now(),
      name: `自定义音效 ${this.globalData.sceneCenter.presets.length + 1}`,
      tag: '自定义',
      volume: '70%'
    }, preset)
    this.globalData.sceneCenter.presets = [createdPreset, ...this.globalData.sceneCenter.presets]
    this.persistAppState()
    return clone(createdPreset)
  },

  removeSpeakerPreset(id) {
    this.globalData.sceneCenter.presets = this.globalData.sceneCenter.presets.filter((item) => `${item.id}` !== `${id}`)
    this.persistAppState()
    return this.getSceneCenterState()
  },

  addVoiceTemplate(template) {
    const templates = Array.isArray(this.globalData.sceneCenter.voiceTemplates)
      ? this.globalData.sceneCenter.voiceTemplates
      : []
    const createdTemplate = normalizeVoiceTemplate(Object.assign({
      id: `voice-${Date.now()}`,
      name: `自定义播报 ${templates.length + 1}`,
      content: '新的播报内容',
      category: '自定义'
    }, template), templates.length)
    this.globalData.sceneCenter.voiceTemplates = [createdTemplate, ...templates]
    this.persistAppState()
    return clone(createdTemplate)
  },

  removeVoiceTemplate(id) {
    const templates = Array.isArray(this.globalData.sceneCenter.voiceTemplates)
      ? this.globalData.sceneCenter.voiceTemplates
      : []
    this.globalData.sceneCenter.voiceTemplates = templates.filter((item) => item.id !== id)
    if (this.globalData.sceneCenter.selectedVoiceTemplateId === id) {
      const fallback = this.globalData.sceneCenter.voiceTemplates[0]
      this.globalData.sceneCenter.selectedVoiceTemplateId = fallback ? fallback.id : ''
      this.globalData.sceneCenter.customVoiceContent = fallback ? fallback.content : ''
    }
    this.persistAppState()
    return this.getSceneCenterState()
  },

  updateSceneCenter(patch = {}) {
    const nextPatch = Object.assign({}, patch)
    if (nextPatch.voiceTemplates) {
      nextPatch.voiceTemplates = normalizeVoiceTemplates(nextPatch.voiceTemplates)
    }
    if (nextPatch.customSoundSlots) {
      nextPatch.customSoundSlots = normalizeCustomSoundSlots(nextPatch.customSoundSlots)
    }
    this.globalData.sceneCenter = Object.assign({}, this.globalData.sceneCenter, nextPatch)
    this.persistAppState()
    return this.getSceneCenterState()
  },

  getUiState() {
    const fallbackPreference = 'auto'
    return clone(this.globalData.uiCenter || {
      themePreference: fallbackPreference,
      themeMode: resolveThemeMode(fallbackPreference)
    })
  },

  setThemeMode(themeMode) {
    const themePreference = normalizeThemePreference(themeMode)
    this.globalData.uiCenter = Object.assign({}, this.globalData.uiCenter, {
      themePreference,
      themeMode: resolveThemeMode(themePreference)
    })
    this.persistAppState()
    return this.getUiState()
  },

  showFeedback(options = {}) {
    this.globalData.feedback = {
      visible: true,
      tone: options.tone || 'info',
      title: options.title || '操作已完成',
      detail: options.detail || '',
      timestamp: Date.now()
    }
    return this.globalData.feedback
  },

  consumeFeedback(maxAge = 3200) {
    const feedback = this.globalData.feedback
    if (!feedback || !feedback.visible) {
      return null
    }

    if (Date.now() - feedback.timestamp > maxAge) {
      this.clearFeedback()
      return null
    }

    return feedback
  },

  clearFeedback() {
    this.globalData.feedback = {
      visible: false,
      tone: 'info',
      title: '',
      detail: '',
      timestamp: 0
    }
  }
})
