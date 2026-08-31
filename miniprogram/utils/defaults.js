const homeQuickActions = [
  { key: 'unlock', label: '开锁', hint: '二次确认', accent: 'cyan', iconPath: '/assets/icons/unlock.svg' },
  { key: 'lock', label: '闭锁', hint: '安全优先', accent: 'blue', iconPath: '/assets/icons/lock.svg' },
  { key: 'find', label: '寻车', hint: '声光提醒', accent: 'teal', iconPath: '/assets/icons/find.svg' }
]

const defaultProfile = {
  nickname: '车主',
  signature: '蓝牙连接后即可控制模块',
  vehicleName: '',
  vehicleAlias: '',
  vehicleImage: '',
  avatarText: '车',
  avatarUrl: '',
  wechatAuthStatus: 'unknown',
  wechatAuthPrompted: false
}

const defaultKeyList = []

const defaultShareRecords = []

const defaultBleKeyConfig = {
  proximityUnlockEnabled: true,
  unlockPulseMs: 350,
  unlockRepeatIntervalMs: 0,
  unlockRepeatCount: 0,
  lockPulseMs: 350,
  lockRepeatIntervalMs: 0,
  lockRepeatCount: 0,
  lockActionDelayMs: 2000,
  connectionDistance: 6,
  unlockDistance: 80,
  lockDistance: 90,
  advancedEnabled: false,
  syncStatus: 'pending',
  updatedAt: 0,
  syncedAt: 0
}

function clampInteger(value, fallback, min, max) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

function normalizeBleKeyConfig(config = {}) {
  const source = config && typeof config === 'object' ? config : {}
  const normalized = Object.assign({}, defaultBleKeyConfig, source, {
    proximityUnlockEnabled: typeof source.proximityUnlockEnabled === 'boolean'
      ? source.proximityUnlockEnabled
      : defaultBleKeyConfig.proximityUnlockEnabled,
    unlockPulseMs: clampInteger(source.unlockPulseMs, defaultBleKeyConfig.unlockPulseMs, 100, 3000),
    unlockRepeatIntervalMs: clampInteger(source.unlockRepeatIntervalMs, defaultBleKeyConfig.unlockRepeatIntervalMs, 0, 10000),
    unlockRepeatCount: clampInteger(source.unlockRepeatCount, defaultBleKeyConfig.unlockRepeatCount, 0, 10),
    lockPulseMs: clampInteger(source.lockPulseMs, defaultBleKeyConfig.lockPulseMs, 100, 3000),
    lockRepeatIntervalMs: clampInteger(source.lockRepeatIntervalMs, defaultBleKeyConfig.lockRepeatIntervalMs, 0, 10000),
    lockRepeatCount: clampInteger(source.lockRepeatCount, defaultBleKeyConfig.lockRepeatCount, 0, 10),
    lockActionDelayMs: clampInteger(source.lockActionDelayMs, defaultBleKeyConfig.lockActionDelayMs, 0, 10000),
    connectionDistance: clampInteger(source.connectionDistance, defaultBleKeyConfig.connectionDistance, 1, 10),
    unlockDistance: clampInteger(source.unlockDistance, defaultBleKeyConfig.unlockDistance, 1, 95),
    lockDistance: clampInteger(source.lockDistance, defaultBleKeyConfig.lockDistance, 6, 100),
    advancedEnabled: typeof source.advancedEnabled === 'boolean'
      ? source.advancedEnabled
      : defaultBleKeyConfig.advancedEnabled,
    syncStatus: ['pending', 'syncing', 'synced', 'unsupported'].includes(source.syncStatus)
      ? source.syncStatus
      : defaultBleKeyConfig.syncStatus,
    updatedAt: clampInteger(source.updatedAt, 0, 0, Number.MAX_SAFE_INTEGER),
    syncedAt: clampInteger(source.syncedAt, 0, 0, Number.MAX_SAFE_INTEGER)
  })

  if (normalized.lockDistance < normalized.unlockDistance + 5) {
    normalized.lockDistance = Math.min(100, normalized.unlockDistance + 5)
  }
  if (normalized.unlockRepeatCount > 0 && normalized.unlockRepeatIntervalMs < 100) {
    normalized.unlockRepeatIntervalMs = 100
  }
  if (normalized.lockRepeatCount > 0 && normalized.lockRepeatIntervalMs < 100) {
    normalized.lockRepeatIntervalMs = 100
  }
  return normalized
}

const lightModes = [
  '固定颜色',
  '呼吸渐变',
  '流水跑马',
  '音乐律动',
  '迎宾模式'
]

const ambientColorHexMap = {
  '冰蓝': '#74B8FF',
  '流光紫': '#9C7CFF',
  '极昼白': '#F4F7FF',
  '霓虹粉': '#FF84B7',
  '星云青': '#5FD6C5'
}

const defaultAmbientColors = Object.keys(ambientColorHexMap)
const defaultAmbientZones = ['全车同步', '主驾', '副驾', '后排']

function normalizeAmbientColorHex(value, fallback = ambientColorHexMap['冰蓝']) {
  const text = `${value || ''}`.trim()
  if (/^#[0-9A-Fa-f]{6}$/.test(text)) return text.toUpperCase()
  if (ambientColorHexMap[text]) return ambientColorHexMap[text]
  const fallbackText = `${fallback || ''}`.trim()
  return /^#[0-9A-Fa-f]{6}$/.test(fallbackText)
    ? fallbackText.toUpperCase()
    : ambientColorHexMap['冰蓝']
}

function normalizeAmbientMode(value) {
  return lightModes.includes(value) ? value : '呼吸渐变'
}

const defaultPresets = [
  { id: 1, name: '上车欢迎', tag: '预置', volume: '80%' },
  { id: 2, name: '夜归提醒', tag: '自定义', volume: '65%' },
  { id: 3, name: 'K 歌外放', tag: '实时', volume: '90%' }
]

const defaultVoiceTemplates = [
  {
    id: 'voice-welcome',
    name: '上车欢迎',
    content: '欢迎上车，请系好安全带。',
    category: '车内播报',
    rules: {
      doorOpen: false,
      doorClose: false,
      lock: false,
      unlock: false,
      welcome: true
    },
    soundBinding: {
      source: 'preset',
      soundId: 'welcome',
      soundName: '迎宾外放'
    }
  },
  {
    id: 'voice-door-open',
    name: '开门提醒',
    content: '车门已打开，请注意周边环境。',
    category: '开门播报',
    rules: {
      doorOpen: true,
      doorClose: false,
      lock: false,
      unlock: false,
      welcome: false
    },
    soundBinding: {
      source: 'preset',
      soundId: 'horn-soft',
      soundName: '礼貌提醒'
    }
  },
  {
    id: 'voice-door-close',
    name: '关门提醒',
    content: '车门已关闭，可以准备出发。',
    category: '关门播报',
    rules: {
      doorOpen: false,
      doorClose: true,
      lock: false,
      unlock: false,
      welcome: false
    },
    soundBinding: {
      source: 'preset',
      soundId: 'find-car',
      soundName: '寻车提示'
    }
  },
  {
    id: 'voice-lock',
    name: '闭锁提醒',
    content: '车辆已闭锁，请确认钥匙随身携带。',
    category: '闭锁播报',
    rules: {
      doorOpen: false,
      doorClose: false,
      lock: true,
      unlock: true,
      welcome: false
    },
    soundBinding: {
      source: 'preset',
      soundId: 'warning',
      soundName: '安全警示'
    }
  }
]

const defaultVoiceRules = {
  doorOpen: true,
  doorClose: true,
  lock: true,
  unlock: true,
  welcome: true,
  turnLeft: false,
  turnRight: false,
  reverse: false
}

const defaultSmartLinkage = {
  welcome: {
    enabled: true,
    color: '#74B8FF',
    label: '冰蓝',
    openEffect: '开门爆闪',
    closeEffect: '关门渐灭渐亮',
    priority: 40
  },
  turnSignal: {
    enabled: true,
    leftColor: '#FFB800',
    leftLabel: '琥珀黄',
    rightColor: '#5FD6C5',
    rightLabel: '星云青',
    pattern: '随转向同步闪烁',
    priority: 70
  },
  brakeAlert: {
    enabled: true,
    color: '#FF5B5B',
    label: '警示红',
    response: '刹车高亮警示',
    priority: 100
  },
  speedAdaptive: {
    enabled: false,
    lowSpeed: 20,
    highSpeed: 80,
    lowColor: '#74B8FF',
    lowLabel: '低速柔和蓝',
    highColor: '#FF5B5B',
    highLabel: '高速警示红',
    highBrightness: 100,
    priority: 60
  }
}

function normalizeSmartLinkage(config = {}) {
  const source = config && typeof config === 'object' ? config : {}
  const welcomeSource = source.welcome && typeof source.welcome === 'object' ? source.welcome : {}
  const turnSource = source.turnSignal && typeof source.turnSignal === 'object' ? source.turnSignal : {}
  const brakeSource = source.brakeAlert && typeof source.brakeAlert === 'object' ? source.brakeAlert : {}
  const speedSource = source.speedAdaptive && typeof source.speedAdaptive === 'object' ? source.speedAdaptive : {}
  const lowSpeed = clampInteger(speedSource.lowSpeed, defaultSmartLinkage.speedAdaptive.lowSpeed, 0, 170)
  const highSpeed = clampInteger(
    speedSource.highSpeed,
    defaultSmartLinkage.speedAdaptive.highSpeed,
    lowSpeed + 10,
    180
  )

  return {
    welcome: Object.assign({}, defaultSmartLinkage.welcome, welcomeSource, {
      enabled: typeof welcomeSource.enabled === 'boolean' ? welcomeSource.enabled : defaultSmartLinkage.welcome.enabled,
      color: normalizeAmbientColorHex(welcomeSource.color, defaultSmartLinkage.welcome.color)
    }),
    turnSignal: Object.assign({}, defaultSmartLinkage.turnSignal, turnSource, {
      enabled: typeof turnSource.enabled === 'boolean' ? turnSource.enabled : defaultSmartLinkage.turnSignal.enabled,
      leftColor: normalizeAmbientColorHex(turnSource.leftColor, defaultSmartLinkage.turnSignal.leftColor),
      rightColor: normalizeAmbientColorHex(turnSource.rightColor, defaultSmartLinkage.turnSignal.rightColor)
    }),
    brakeAlert: Object.assign({}, defaultSmartLinkage.brakeAlert, brakeSource, {
      enabled: typeof brakeSource.enabled === 'boolean' ? brakeSource.enabled : defaultSmartLinkage.brakeAlert.enabled,
      color: normalizeAmbientColorHex(brakeSource.color, defaultSmartLinkage.brakeAlert.color)
    }),
    speedAdaptive: Object.assign({}, defaultSmartLinkage.speedAdaptive, speedSource, {
      enabled: typeof speedSource.enabled === 'boolean' ? speedSource.enabled : defaultSmartLinkage.speedAdaptive.enabled,
      lowSpeed,
      highSpeed,
      lowColor: normalizeAmbientColorHex(speedSource.lowColor, defaultSmartLinkage.speedAdaptive.lowColor),
      highColor: normalizeAmbientColorHex(speedSource.highColor, defaultSmartLinkage.speedAdaptive.highColor),
      highBrightness: clampInteger(
        speedSource.highBrightness,
        defaultSmartLinkage.speedAdaptive.highBrightness,
        40,
        100
      )
    })
  }
}

const defaultCustomSoundSlots = [
  { id: 'custom-1', name: '自定义音效 1', status: '待选择', fileName: '未选择文件', tempFilePath: '', transferred: false, transferProgress: 0 },
  { id: 'custom-2', name: '自定义音效 2', status: '待选择', fileName: '未选择文件', tempFilePath: '', transferred: false, transferProgress: 0 }
]

const defaultKeyActivityFeed = []

const defaultSafetyState = {
  safeCode: '协议待接入',
  emergencyMode: false,
  shareProtection: '协议待接入'
}

function clone(data) {
  return JSON.parse(JSON.stringify(data))
}

module.exports = {
  homeQuickActions,
  defaultProfile,
  defaultKeyList,
  defaultShareRecords,
  defaultBleKeyConfig,
  normalizeBleKeyConfig,
  lightModes,
  ambientColorHexMap,
  defaultAmbientColors,
  defaultAmbientZones,
  normalizeAmbientColorHex,
  normalizeAmbientMode,
  defaultPresets,
  defaultVoiceTemplates,
  defaultVoiceRules,
  defaultCustomSoundSlots,
  defaultSmartLinkage,
  normalizeSmartLinkage,
  defaultKeyActivityFeed,
  defaultSafetyState,
  clone
}
