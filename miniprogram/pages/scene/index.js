const { lightModes, defaultSmartLinkage, clone } = require('../../utils/mock')
const ble = require('../../utils/ble')

const AMBIENT_COLOR_OPTIONS = [
  { name: '冰蓝', hex: '#74B8FF', glow: 'rgba(116, 184, 255, 0.26)', desc: '冷静通透' },
  { name: '流光紫', hex: '#9C7CFF', glow: 'rgba(156, 124, 255, 0.26)', desc: '夜间氛围' },
  { name: '极昼白', hex: '#F4F7FF', glow: 'rgba(244, 247, 255, 0.42)', desc: '简洁明亮' },
  { name: '霓虹粉', hex: '#FF84B7', glow: 'rgba(255, 132, 183, 0.24)', desc: '活力偏潮' },
  { name: '星云青', hex: '#5FD6C5', glow: 'rgba(95, 214, 197, 0.24)', desc: '柔和清透' }
]

const LINKAGE_COLOR_OPTIONS = [
  { name: '冰蓝', hex: '#74B8FF', glow: 'rgba(116, 184, 255, 0.26)' },
  { name: '流光紫', hex: '#9C7CFF', glow: 'rgba(156, 124, 255, 0.26)' },
  { name: '星云青', hex: '#5FD6C5', glow: 'rgba(95, 214, 197, 0.24)' },
  { name: '琥珀黄', hex: '#FFB800', glow: 'rgba(255, 184, 0, 0.24)' },
  { name: '警示红', hex: '#FF5B5B', glow: 'rgba(255, 91, 91, 0.24)' },
  { name: '极昼白', hex: '#F4F7FF', glow: 'rgba(244, 247, 255, 0.42)' }
]

const BRIGHTNESS_MARKS = [
  { label: '微光', value: 20 },
  { label: '柔和', value: 40 },
  { label: '均衡', value: 60 },
  { label: '明亮', value: 80 },
  { label: '全亮', value: 100 }
]

const LINKAGE_META = {
  welcome: {
    title: '迎宾模式',
    description: '开门爆闪，关门渐灭渐亮',
    accent: '#74B8FF'
  },
  turnSignal: {
    title: '转向联动',
    description: '随左右转向同步闪烁',
    accent: '#FFB800'
  },
  brakeAlert: {
    title: '刹车警示',
    description: '刹车时高亮变红提升警示',
    accent: '#FF5B5B'
  },
  speedAdaptive: {
    title: '车速模式',
    description: '低速柔和，高速提亮变红',
    accent: '#9C7CFF'
  }
}

function clampColorValue(value) {
  return Math.min(255, Math.max(0, Number(value) || 0))
}

function toHexPart(value) {
  return clampColorValue(value).toString(16).padStart(2, '0').toUpperCase()
}

function rgbToHex(red, green, blue) {
  return `#${toHexPart(red)}${toHexPart(green)}${toHexPart(blue)}`
}

function hexToRgb(hex = '#74B8FF') {
  const normalized = `${hex}`.replace('#', '')
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    return { red: 116, green: 184, blue: 255 }
  }
  return {
    red: parseInt(normalized.slice(0, 2), 16),
    green: parseInt(normalized.slice(2, 4), 16),
    blue: parseInt(normalized.slice(4, 6), 16)
  }
}

function buildCustomColor(input = {}) {
  const base = input.hex ? hexToRgb(input.hex) : input
  const red = clampColorValue(base.red)
  const green = clampColorValue(base.green)
  const blue = clampColorValue(base.blue)
  const hex = rgbToHex(red, green, blue)
  return {
    red,
    green,
    blue,
    hex
  }
}

function getColorActionText(colorName, previousText = '当前颜色') {
  if (previousText && previousText !== '当前颜色') {
    return previousText
  }
  return `${colorName}`.indexOf('#') === 0 ? '已写入颜色' : '已选择颜色'
}

function normalizeFeedback(feedback = {}) {
  const tone = feedback.tone || 'info'
  return {
    visible: !!feedback.visible,
    tone,
    title: feedback.title || '',
    detail: feedback.detail || '',
    tag: tone === 'success' ? '回执' : (tone === 'warn' ? '提醒' : '信息')
  }
}

function normalizeSmartLinkage(input = {}) {
  const base = clone(defaultSmartLinkage)
  return {
    welcome: Object.assign({}, base.welcome, input.welcome || {}),
    turnSignal: Object.assign({}, base.turnSignal, input.turnSignal || {}),
    brakeAlert: Object.assign({}, base.brakeAlert, input.brakeAlert || {}),
    speedAdaptive: Object.assign({}, base.speedAdaptive, input.speedAdaptive || {})
  }
}

function getColorName(hex) {
  const normalized = `${hex || ''}`.toUpperCase()
  const found = LINKAGE_COLOR_OPTIONS.find((item) => item.hex.toUpperCase() === normalized)
  return found ? found.name : (normalized || '未设置')
}

function getPrimaryLinkageColor(ruleKey, smartLinkage = normalizeSmartLinkage()) {
  const linkage = normalizeSmartLinkage(smartLinkage)
  if (ruleKey === 'turnSignal') {
    return linkage.turnSignal.leftColor
  }
  if (ruleKey === 'speedAdaptive') {
    return linkage.speedAdaptive.highColor
  }
  return linkage[ruleKey] && linkage[ruleKey].color
    ? linkage[ruleKey].color
    : LINKAGE_META[ruleKey].accent
}

function buildLinkageOverview(smartLinkage = normalizeSmartLinkage()) {
  const linkage = normalizeSmartLinkage(smartLinkage)
  const enabledKeys = Object.keys(LINKAGE_META).filter((key) => linkage[key] && linkage[key].enabled)
  if (!enabledKeys.length) {
    return {
      label: '联动待配置',
      detail: '开启后将按真实设备事件触发，页面仅保留联动配置入口。',
      color: '#D3DEEE'
    }
  }
  return {
    label: `${enabledKeys.length} 项联动已启用`,
    detail: `${enabledKeys.map((key) => LINKAGE_META[key].title).join(' / ')} 已进入真实联动待命状态。`,
    color: getPrimaryLinkageColor(enabledKeys[0], linkage)
  }
}

function buildLinkageSummary(smartLinkage = normalizeSmartLinkage()) {
  const linkage = normalizeSmartLinkage(smartLinkage)
  const enabledKeys = Object.keys(LINKAGE_META).filter((key) => linkage[key] && linkage[key].enabled)
  if (!enabledKeys.length) {
    return {
      count: 0,
      title: '智能联动待配置',
      detail: '可独立开启迎宾、转向、刹车和车速模式，并与当前灯效并行工作。'
    }
  }
  return {
    count: enabledKeys.length,
    title: `已启用 ${enabledKeys.length} 项联动`,
    detail: `${enabledKeys.map((key) => LINKAGE_META[key].title).join(' / ')} 正处于独立并行待命状态。`
  }
}

function buildLinkageCards(smartLinkage = normalizeSmartLinkage()) {
  const linkage = normalizeSmartLinkage(smartLinkage)
  return [
    {
      key: 'welcome',
      title: LINKAGE_META.welcome.title,
      description: LINKAGE_META.welcome.description,
      enabled: linkage.welcome.enabled,
      accentColor: linkage.welcome.color,
      colorSlots: [
        {
          field: 'color',
          label: '迎宾颜色',
          color: linkage.welcome.color,
          colorLabel: linkage.welcome.label
        }
      ]
    },
    {
      key: 'turnSignal',
      title: LINKAGE_META.turnSignal.title,
      description: LINKAGE_META.turnSignal.description,
      enabled: linkage.turnSignal.enabled,
      accentColor: linkage.turnSignal.leftColor,
      colorSlots: [
        {
          field: 'leftColor',
          label: '左转颜色',
          color: linkage.turnSignal.leftColor,
          colorLabel: linkage.turnSignal.leftLabel
        },
        {
          field: 'rightColor',
          label: '右转颜色',
          color: linkage.turnSignal.rightColor,
          colorLabel: linkage.turnSignal.rightLabel
        }
      ]
    },
    {
      key: 'brakeAlert',
      title: LINKAGE_META.brakeAlert.title,
      description: LINKAGE_META.brakeAlert.description,
      enabled: linkage.brakeAlert.enabled,
      accentColor: linkage.brakeAlert.color,
      colorSlots: [
        {
          field: 'color',
          label: '警示颜色',
          color: linkage.brakeAlert.color,
          colorLabel: linkage.brakeAlert.label
        }
      ]
    },
    {
      key: 'speedAdaptive',
      title: LINKAGE_META.speedAdaptive.title,
      description: LINKAGE_META.speedAdaptive.description,
      enabled: linkage.speedAdaptive.enabled,
      accentColor: linkage.speedAdaptive.highColor,
      colorSlots: [
        {
          field: 'lowColor',
          label: '低速颜色',
          color: linkage.speedAdaptive.lowColor,
          colorLabel: linkage.speedAdaptive.lowLabel
        },
        {
          field: 'highColor',
          label: '高速颜色',
          color: linkage.speedAdaptive.highColor,
          colorLabel: linkage.speedAdaptive.highLabel
        }
      ],
      supportsThreshold: true,
      lowSpeed: linkage.speedAdaptive.lowSpeed,
      highSpeed: linkage.speedAdaptive.highSpeed,
      highBrightness: linkage.speedAdaptive.highBrightness
    }
  ]
}

Page({
  vehicleStateUnsubscribe: null,
  feedbackTimer: null,

  data: {
    themeMode: 'light',
    themeClass: 'theme-light',
    lightModes,
    ambientColors: AMBIENT_COLOR_OPTIONS,
    linkagePalette: LINKAGE_COLOR_OPTIONS,
    brightnessMarks: BRIGHTNESS_MARKS,
    selectedMode: '呼吸渐变',
    selectedColor: '冰蓝',
    selectedColorLabel: '冰蓝',
    colorActionText: '当前颜色',
    feedback: {
      visible: false,
      tone: 'info',
      title: '',
      detail: '',
      tag: '信息'
    },
    connection: {
      stage: '蓝牙未连接',
      device: '未选择设备',
      notify: '未订阅'
    },
    health: {
      label: '待连接',
      detail: '请先连接设备'
    },
    brightnessPreview: 80,
    isAdjustingBrightness: false,
    isAdjustingCustomColor: false,
    actionBusy: false,
    pendingSync: false,
    autoSyncTriggered: false,
    selectedColorOption: AMBIENT_COLOR_OPTIONS[0],
    customColor: {
      red: 116,
      green: 184,
      blue: 255,
      hex: '#74B8FF'
    },
    customColorStyle: 'background: #74B8FF; box-shadow: 0 0 0 10rpx rgba(116, 184, 255, 0.18);',
    smartLinkage: normalizeSmartLinkage(),
    linkageSummary: buildLinkageSummary(),
    linkageOverview: buildLinkageOverview(),
    linkageCards: buildLinkageCards(),
    ambient: {
      mode: '呼吸渐变',
      color: '冰蓝',
      brightness: 80,
      enabled: true
    }
  },

  onLoad() {
    this.syncTheme()
    this.refreshScenePresets()
  },

  syncTheme() {
    const themeMode = getApp().getUiState().themeMode || 'light'
    this.setData({
      themeMode,
      themeClass: `theme-${themeMode}`
    })
  },

  buildScenePatch(options = {}) {
    const sceneCenter = options.sceneCenter || getApp().getSceneCenterState()
    const vehicleState = options.vehicleState || ble.getVehicleState()
    const selectedColor = vehicleState.ambientColor || sceneCenter.selectedColor || this.data.selectedColor || '冰蓝'
    const savedCustomColor = buildCustomColor(sceneCenter.customAmbientColor || this.data.customColor)
    const customColor = this.data.isAdjustingCustomColor
      ? buildCustomColor(this.data.customColor)
      : savedCustomColor
    const selectedMode = vehicleState.ambientMode || sceneCenter.ambientMode || this.data.selectedMode || '呼吸渐变'
    const brightness = typeof vehicleState.ambientBrightness === 'number'
      ? vehicleState.ambientBrightness
      : (typeof sceneCenter.ambientBrightness === 'number' ? sceneCenter.ambientBrightness : this.data.ambient.brightness)
    const smartLinkage = normalizeSmartLinkage(vehicleState.ambientLinkage || sceneCenter.smartLinkage || this.data.smartLinkage)
    const patch = {
      selectedMode,
      selectedColor,
      selectedColorLabel: this.getColorLabel(selectedColor, customColor),
      colorActionText: getColorActionText(selectedColor, this.data.colorActionText),
      selectedColorOption: this.findColorOption(selectedColor, customColor),
      customColor,
      customColorStyle: this.buildCustomColorStyle(customColor),
      smartLinkage,
      linkageSummary: buildLinkageSummary(smartLinkage),
      linkageOverview: buildLinkageOverview(smartLinkage),
      linkageCards: buildLinkageCards(smartLinkage),
      'ambient.mode': selectedMode,
      'ambient.color': selectedColor,
      'ambient.brightness': brightness,
      'ambient.enabled': typeof vehicleState.ambientOn === 'boolean'
        ? vehicleState.ambientOn
        : (typeof sceneCenter.ambientEnabled === 'boolean' ? sceneCenter.ambientEnabled : this.data.ambient.enabled)
    }

    if (!this.data.isAdjustingBrightness) {
      patch.brightnessPreview = brightness
    }

    return patch
  },

  refreshScenePresets() {
    this.setData(this.buildScenePatch({
      sceneCenter: getApp().getSceneCenterState(),
      vehicleState: ble.getVehicleState()
    }))
  },

  findColorOption(colorName) {
    const customColor = arguments.length > 1 ? arguments[1] : this.data.customColor
    if (`${colorName}`.indexOf('#') === 0 || colorName === '自定义色') {
      const custom = `${colorName}`.indexOf('#') === 0
        ? buildCustomColor({ hex: colorName })
        : buildCustomColor(customColor)
      return {
        name: '自定义色',
        hex: custom.hex,
        glow: this.getCustomColorGlow(custom),
        desc: '三原色组合'
      }
    }

    return AMBIENT_COLOR_OPTIONS.find((item) => item.name === colorName) || AMBIENT_COLOR_OPTIONS[0]
  },

  getColorLabel(colorName, customColor = this.data.customColor) {
    if (`${colorName}`.indexOf('#') === 0) {
      return `自定义 ${buildCustomColor({ hex: colorName }).hex}`
    }

    if (colorName === '自定义色') {
      return `自定义 ${buildCustomColor(customColor).hex}`
    }

    return colorName || '冰蓝'
  },

  getCustomColorGlow(customColor = this.data.customColor) {
    const color = buildCustomColor(customColor)
    return `rgba(${color.red}, ${color.green}, ${color.blue}, 0.22)`
  },

  buildCustomColorStyle(customColor = this.data.customColor) {
    const color = buildCustomColor(customColor)
    return `background: ${color.hex}; box-shadow: 0 0 0 10rpx rgba(${color.red}, ${color.green}, ${color.blue}, 0.18);`
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 2 })
    }
    this.syncTheme()
    this.bindVehicleState()
    this.refreshScenePresets()
    this.refreshPageState()
    this.syncFeedback()
  },

  onHide() {
    this.unbindVehicleState()
    this.clearFeedbackTimer()
  },

  onUnload() {
    this.unbindVehicleState()
    this.clearFeedbackTimer()
  },

  clearFeedbackTimer() {
    if (this.feedbackTimer) {
      clearTimeout(this.feedbackTimer)
      this.feedbackTimer = null
    }
  },

  syncFeedback() {
    const app = getApp()
    const feedback = app.consumeFeedback()
    if (!feedback) {
      this.setData({ 'feedback.visible': false })
      return
    }

    this.setData({ feedback: normalizeFeedback(feedback) })
    this.clearFeedbackTimer()
    this.feedbackTimer = setTimeout(() => {
      this.setData({ 'feedback.visible': false })
      app.clearFeedback()
    }, 2200)
  },

  showPageFeedback(options = {}) {
    const app = getApp()
    app.showFeedback(options)
    this.syncFeedback()
  },

  bindVehicleState() {
    if (this.vehicleStateUnsubscribe) {
      return
    }

    this.vehicleStateUnsubscribe = ble.subscribeVehicleState((packet) => {
      this.applyVehicleState(packet.vehicleState)
      this.refreshPageState()
    })
    ble.emitCurrentVehicleState()
  },

  unbindVehicleState() {
    if (this.vehicleStateUnsubscribe) {
      this.vehicleStateUnsubscribe()
      this.vehicleStateUnsubscribe = null
    }
  },

  applyVehicleState(vehicleState = {}) {
    const sceneCenter = getApp().getSceneCenterState()
    this.setData(this.buildScenePatch({
      sceneCenter,
      vehicleState
    }))
  },

  refreshPageState() {
    const bleStatus = ble.getBleStatus()
    const vehicleState = ble.getVehicleState()
    this.applyVehicleState(vehicleState)
    this.setData({
      'connection.stage': bleStatus.connected ? (bleStatus.mockMode ? '模拟已连接' : '蓝牙已连接') : '蓝牙未连接',
      'connection.device': bleStatus.deviceName || '未选择设备',
      'connection.notify': bleStatus.notifyEnabled ? '通知已订阅' : '通知未开启',
      health: ble.getConnectionHealth()
    })

    if (bleStatus.connected && this.data.pendingSync && !this.data.autoSyncTriggered) {
      this.setData({ autoSyncTriggered: true })
      setTimeout(() => {
        this.syncToDevice({ silent: true })
      }, 60)
    }
  },

  ensureConnected() {
    if (ble.getBleStatus().connected) {
      return true
    }

    this.showPageFeedback({
      tone: 'warn',
      title: '请先连接蓝牙设备',
      detail: '连接成功后，场景页才可下发氛围灯颜色、亮度和联动规则。'
    })
    return false
  },

  openDeviceManager() {
    if (wx.switchTab) {
      wx.switchTab({ url: '/pages/home/index' })
    }
  },

  async syncToDevice(options = {}) {
    const { silent = false } = options
    if (this.data.actionBusy) {
      return
    }

    if (!ble.getBleStatus().connected) {
      if (!silent) {
        this.showPageFeedback({
          tone: 'warn',
          title: '请先连接蓝牙设备',
          detail: '连接成功后，才能同步灯效与联动配置。'
        })
      }
      return
    }

    const enabled = !!this.data.ambient.enabled
    const mode = this.data.ambient.mode
    const color = this.data.ambient.color
    const brightness = this.data.brightnessPreview
    const smartLinkage = normalizeSmartLinkage(this.data.smartLinkage)

    try {
      await this.withActionBusy(async () => {
        await ble.sendCommand('ambientSwitch', { enabled })
        await ble.sendCommand('ambientColor', { color })
        await ble.sendCommand('ambientMode', {
          mode,
          color,
          brightness
        })
        await ble.sendCommand('ambientBrightness', { brightness })
        await ble.sendCommand('ambientLinkage', { smartLinkage })
      })
      this.setData({ pendingSync: false })
      if (silent) {
        wx.showToast({
          title: '已自动同步',
          icon: 'none'
        })
      } else {
        this.showPageFeedback({
          tone: 'success',
          title: '配置已同步',
          detail: '当前灯效与联动配置已同步到设备。'
        })
      }
    } catch (error) {
      this.setData({ pendingSync: true })
      if (silent) {
        wx.showToast({
          title: '自动同步失败',
          icon: 'none'
        })
      } else {
        this.showPageFeedback({
          tone: 'warn',
          title: '同步失败',
          detail: '请检查蓝牙连接状态后重试。'
        })
      }
    }
    this.refreshPageState()
  },

  withActionBusy(task) {
    if (this.data.actionBusy) {
      return Promise.resolve()
    }
    this.setData({ actionBusy: true })
    return Promise.resolve()
      .then(() => task())
      .finally(() => {
        this.setData({ actionBusy: false })
      })
  },

  ensureActionAvailable() {
    if (!this.data.actionBusy) {
      return true
    }
    wx.showToast({
      title: '处理中...',
      icon: 'none'
    })
    return false
  },

  handleCustomColorChanging(event) {
    const channel = event.currentTarget.dataset.channel
    const nextColor = buildCustomColor(Object.assign({}, this.data.customColor, {
      [channel]: Number(event.detail.value)
    }))

    this.setData({
      isAdjustingCustomColor: true,
      customColor: nextColor,
      customColorStyle: this.buildCustomColorStyle(nextColor)
    })
  },

  handleCustomColorChange(event) {
    const channel = event.currentTarget.dataset.channel
    const nextColor = buildCustomColor(Object.assign({}, this.data.customColor, {
      [channel]: Number(event.detail.value)
    }))

    getApp().updateSceneCenter({
      customAmbientColor: nextColor
    })

    this.setData({
      isAdjustingCustomColor: false,
      customColor: nextColor,
      customColorStyle: this.buildCustomColorStyle(nextColor)
    })
  },

  async selectMode(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { mode } = event.currentTarget.dataset
    const app = getApp()
    this.setData({
      selectedMode: mode,
      'ambient.mode': mode
    })
    app.updateSceneCenter({ ambientMode: mode })
    if (!ble.getBleStatus().connected) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: '灯效模式已保存',
        detail: `${mode} 已保存在本地，连接后可继续同步。`
      })
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('ambientMode', {
        mode,
        color: this.data.ambient.color,
        brightness: this.data.ambient.brightness
      })
      this.showPageFeedback({
        tone: 'success',
        title: '灯效模式已切换',
        detail: '首页与场景页会同步更新当前灯效状态。'
      })
      this.setData({ pendingSync: false })
    })
    this.refreshPageState()
  },

  async selectColor(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { color } = event.currentTarget.dataset
    const app = getApp()
    this.setData({
      selectedColor: color,
      selectedColorLabel: this.getColorLabel(color),
      colorActionText: '已选择颜色',
      selectedColorOption: this.findColorOption(color),
      'ambient.color': color
    })
    app.updateSceneCenter({ selectedColor: color })
    if (!ble.getBleStatus().connected) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: '氛围灯颜色已保存',
        detail: `${color} 已保存在本地，连接后可继续同步。`
      })
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('ambientColor', { color })
      this.showPageFeedback({
        tone: 'success',
        title: '氛围灯颜色已更新',
        detail: `${color} 已写入当前氛围灯颜色。`
      })
      this.setData({ pendingSync: false })
    })
    this.refreshPageState()
  },

  async applyCustomColor() {
    if (!this.ensureActionAvailable()) {
      return
    }
    const customColor = buildCustomColor(this.data.customColor)
    this.setData({
      customColor,
      customColorStyle: this.buildCustomColorStyle(customColor),
      selectedColor: customColor.hex,
      selectedColorLabel: this.getColorLabel(customColor.hex, customColor),
      colorActionText: '已写入颜色',
      selectedColorOption: this.findColorOption(customColor.hex, customColor),
      'ambient.color': customColor.hex
    })

    getApp().updateSceneCenter({
      selectedColor: customColor.hex,
      customAmbientColor: customColor
    })

    if (!ble.getBleStatus().connected) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: '自定义颜色已保存',
        detail: `${customColor.hex} 已保存在本地，可继续通过基础三原色组合调整。`
      })
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('ambientColor', {
        color: customColor.hex,
        colorType: 'custom',
        rgb: {
          red: customColor.red,
          green: customColor.green,
          blue: customColor.blue
        }
      })
      this.showPageFeedback({
        tone: 'success',
        title: '自定义颜色已写入',
        detail: `${customColor.hex} 已写入当前氛围灯状态，属于基础三原色组合色彩。`
      })
      this.setData({ pendingSync: false })
    })
    this.refreshPageState()
  },

  previewBrightness(event) {
    const value = Number(event.detail.value)
    this.setData({
      isAdjustingBrightness: true,
      brightnessPreview: value
    })
  },

  async commitBrightness(event) {
    const brightness = Number(event.detail.value)
    this.setData({ isAdjustingBrightness: false })
    await this.setBrightness(brightness)
  },

  async selectBrightnessPreset(event) {
    const { value } = event.currentTarget.dataset
    await this.setBrightness(Number(value))
  },

  async setBrightness(nextBrightness) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const brightness = Math.min(100, Math.max(10, Number(nextBrightness) || this.data.ambient.brightness))
    this.setData({
      brightnessPreview: brightness
    })
    getApp().updateSceneCenter({ ambientBrightness: brightness })

    if (!ble.getBleStatus().connected) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: '亮度配置已保存',
        detail: `${brightness}% 已保存在本地，连接后可继续同步。`
      })
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('ambientBrightness', { brightness })
      this.showPageFeedback({
        tone: 'success',
        title: '氛围灯亮度已更新',
        detail: `${brightness}% 已写入当前氛围灯亮度。`
      })
      this.setData({ pendingSync: false })
    })
    this.refreshPageState()
  },

  async toggleAmbient() {
    if (!this.ensureActionAvailable()) {
      return
    }
    const nextEnabled = !this.data.ambient.enabled
    const app = getApp()
    app.updateSceneCenter({
      ambientEnabled: nextEnabled
    })
    this.setData({
      'ambient.enabled': nextEnabled
    })
    if (!ble.getBleStatus().connected) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: nextEnabled ? '氛围灯已设为开启' : '氛围灯已设为关闭',
        detail: '当前未连接设备，连接后会按当前开关状态继续同步。'
      })
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('ambientSwitch', {
        enabled: nextEnabled
      })
      this.showPageFeedback({
        tone: 'success',
        title: nextEnabled ? '氛围灯已开启' : '氛围灯已关闭',
        detail: '颜色、亮度和模式配置会继续保留。'
      })
      this.setData({ pendingSync: false })
    })
    this.refreshPageState()
  },

  async persistSmartLinkage(nextSmartLinkage, feedbackOptions = {}) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const smartLinkage = normalizeSmartLinkage(nextSmartLinkage)
    getApp().updateSceneCenter({ smartLinkage })
    this.setData({
      smartLinkage,
      linkageOverview: buildLinkageOverview(smartLinkage),
      linkageSummary: buildLinkageSummary(smartLinkage),
      linkageCards: buildLinkageCards(smartLinkage)
    })

    if (!ble.getBleStatus().connected) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: feedbackOptions.offlineTitle || '联动配置已保存',
        detail: feedbackOptions.offlineDetail || '当前未连接设备，配置已保存在本地。'
      })
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('ambientLinkage', { smartLinkage })
      this.showPageFeedback({
        tone: 'success',
        title: feedbackOptions.title || '智能联动已同步',
        detail: feedbackOptions.detail || '联动规则已下发到设备配置。'
      })
      this.setData({ pendingSync: false })
    })
    this.refreshPageState()
  },

  async toggleLinkageRule(event) {
    const { rule } = event.currentTarget.dataset
    const currentRule = Object.assign({}, this.data.smartLinkage[rule])
    const nextEnabled = !currentRule.enabled
    const nextSmartLinkage = Object.assign({}, this.data.smartLinkage, {
      [rule]: Object.assign({}, currentRule, { enabled: nextEnabled })
    })
    await this.persistSmartLinkage(nextSmartLinkage, {
      title: `${LINKAGE_META[rule].title}${nextEnabled ? '已开启' : '已关闭'}`,
      detail: nextEnabled ? '该联动将独立待命，并可与其他规则并行。' : '该联动已从并行规则中移除。'
    })
  },

  async selectLinkageColor(event) {
    const { rule, field, color, label } = event.currentTarget.dataset
    const currentRule = Object.assign({}, this.data.smartLinkage[rule])
    const labelField = field === 'color' ? 'label' : `${field.slice(0, -5)}Label`
    const nextSmartLinkage = Object.assign({}, this.data.smartLinkage, {
      [rule]: Object.assign({}, currentRule, {
        [field]: color,
        [labelField]: label || getColorName(color)
      })
    })
    await this.persistSmartLinkage(nextSmartLinkage, {
      title: `${LINKAGE_META[rule].title}颜色已更新`,
      detail: `${label || getColorName(color)} 已设为当前联动颜色。`
    })
  },

  async adjustSpeedThreshold(event) {
    const { field, delta } = event.currentTarget.dataset
    const currentRule = Object.assign({}, this.data.smartLinkage.speedAdaptive)
    const step = Number(delta) || 0
    let nextValue = Number(currentRule[field]) + step
    if (field === 'lowSpeed') {
      nextValue = Math.max(0, Math.min(currentRule.highSpeed - 10, nextValue))
    } else {
      nextValue = Math.min(180, Math.max(currentRule.lowSpeed + 10, nextValue))
    }
    const nextSmartLinkage = Object.assign({}, this.data.smartLinkage, {
      speedAdaptive: Object.assign({}, currentRule, {
        [field]: nextValue
      })
    })
    await this.persistSmartLinkage(nextSmartLinkage, {
      title: '车速阈值已更新',
      detail: field === 'lowSpeed'
        ? `低速阈值调整为 ${nextValue}km/h。`
        : `高速阈值调整为 ${nextValue}km/h。`
    })
  },

  async updateSpeedBrightness(event) {
    const value = Math.max(40, Math.min(100, Number(event.detail.value) || this.data.smartLinkage.speedAdaptive.highBrightness))
    const nextSmartLinkage = Object.assign({}, this.data.smartLinkage, {
      speedAdaptive: Object.assign({}, this.data.smartLinkage.speedAdaptive, {
        highBrightness: value
      })
    })
    await this.persistSmartLinkage(nextSmartLinkage, {
      title: '高速亮度已更新',
      detail: `高速模式亮度设为 ${value}%。`
    })
  }
})
