const {
  lightModes,
  defaultSmartLinkage,
  clone,
  normalizeAmbientColorHex,
  normalizeSmartLinkage: normalizeSmartLinkageDefaults
} = require('../../utils/defaults')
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

function clampHueValue(value) {
  return Math.min(360, Math.max(0, Number(value) || 0))
}

function clampPercentValue(value) {
  return Math.min(100, Math.max(0, Number(value) || 0))
}

function toHexPart(value) {
  return clampColorValue(value).toString(16).padStart(2, '0').toUpperCase()
}

function rgbToHex(red, green, blue) {
  return `#${toHexPart(red)}${toHexPart(green)}${toHexPart(blue)}`
}

function normalizeHexInput(value = '') {
  let normalized = `${value}`.replace(/[^#0-9a-fA-F]/g, '').toUpperCase()
  if (normalized && normalized.charAt(0) !== '#') {
    normalized = `#${normalized}`
  }
  return normalized.slice(0, 7)
}

function toAlphaNumber(alpha = 100) {
  return Math.min(1, Math.max(0, (Number(alpha) || 0) / 100))
}

function toRgba(red, green, blue, alpha = 100) {
  return `rgba(${clampColorValue(red)}, ${clampColorValue(green)}, ${clampColorValue(blue)}, ${toAlphaNumber(alpha)})`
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

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h, s, v = max;
  const d = max - min;
  s = max === 0 ? 0 : d / max;
  if (max === min) {
    h = 0; // achromatic
  } else {
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      case b: h = (r - g) / d + 4; break;
    }
    h /= 6;
  }
  return { h: Math.round(h * 360), s: Math.round(s * 100), v: Math.round(v * 100) };
}

function hsvToRgb(h, s, v) {
  h /= 360; s /= 100; v /= 100;
  let r, g, b;
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  switch (i % 6) {
    case 0: r = v, g = t, b = p; break;
    case 1: r = q, g = v, b = p; break;
    case 2: r = p, g = v, b = t; break;
    case 3: r = p, g = q, b = v; break;
    case 4: r = t, g = p, b = v; break;
    case 5: r = v, g = p, b = q; break;
  }
  return { r: Math.round(r * 255), g: Math.round(g * 255), b: Math.round(b * 255) };
}

function buildCustomColor(input = {}) {
  let red, green, blue, alpha = 100;
  if (input.hex) {
    const res = hexToRgb(input.hex);
    red = res.red; green = res.green; blue = res.blue;
    alpha = input.alpha !== undefined ? input.alpha : 100;
  } else if (input.h !== undefined) {
    const res = hsvToRgb(
      clampHueValue(input.h),
      clampPercentValue(input.s !== undefined ? input.s : 100),
      clampPercentValue(input.v !== undefined ? input.v : 100)
    );
    red = res.r; green = res.g; blue = res.b;
    alpha = input.alpha !== undefined ? input.alpha : 100;
  } else {
    red = input.red || 0; green = input.green || 0; blue = input.blue || 0;
    alpha = input.alpha !== undefined ? input.alpha : 100;
  }

  red = clampColorValue(red);
  green = clampColorValue(green);
  blue = clampColorValue(blue);
  alpha = clampPercentValue(alpha);

  const hsv = rgbToHsv(red, green, blue);
  const hexNoAlpha = rgbToHex(red, green, blue);
  const hex = hexNoAlpha;

  return {
    red,
    green,
    blue,
    alpha,
    hex,
    hexNoAlpha,
    h: hsv.h,
    s: hsv.s,
    v: hsv.v,
    rgba: toRgba(red, green, blue, alpha),
    key: `${hexNoAlpha}-${alpha}`
  };
}

const DEFAULT_CUSTOM_COLOR = buildCustomColor({ hex: '#74B8FF' })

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
  return normalizeSmartLinkageDefaults(input)
}

function buildLinkageCommandPayloads(input = {}) {
  const linkage = normalizeSmartLinkage(input)
  return [
    {
      rule: 'welcome',
      enabled: linkage.welcome.enabled,
      color: linkage.welcome.color
    },
    {
      rule: 'turnSignal',
      enabled: linkage.turnSignal.enabled,
      leftColor: linkage.turnSignal.leftColor,
      rightColor: linkage.turnSignal.rightColor
    },
    {
      rule: 'brakeAlert',
      enabled: linkage.brakeAlert.enabled,
      color: linkage.brakeAlert.color
    },
    {
      rule: 'speedAdaptive',
      enabled: linkage.speedAdaptive.enabled,
      lowSpeed: linkage.speedAdaptive.lowSpeed,
      highSpeed: linkage.speedAdaptive.highSpeed,
      lowColor: linkage.speedAdaptive.lowColor,
      highColor: linkage.speedAdaptive.highColor,
      highBrightness: linkage.speedAdaptive.highBrightness
    }
  ]
}

async function sendLinkageConfig(smartLinkage) {
  const payloads = buildLinkageCommandPayloads(smartLinkage)
  for (const ambientLinkage of payloads) {
    await ble.sendCommand('ambientLinkage', { ambientLinkage })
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
    customColor: DEFAULT_CUSTOM_COLOR,
    customColorStyle: '',
    savedColors: [],
    isColorPickerOpen: false,
    tempColor: DEFAULT_CUSTOM_COLOR,
    tempColorStyle: '',
    tempHexInput: DEFAULT_CUSTOM_COLOR.hex,
    backupColor: null,
    colorBoardRect: null,
    hueTrackRect: null,
    alphaTrackRect: null,
    colorBoardStyle: '',
    colorBoardCursorStyle: '',
    hueThumbStyle: '',
    alphaThumbStyle: '',
    smartLinkage: normalizeSmartLinkage(),
    linkageSummary: buildLinkageSummary(),
    linkageOverview: buildLinkageOverview(),
    linkageCards: buildLinkageCards(),
    expandedLinkagePalette: '',
    pickerMode: 'ambient', // 'ambient' or 'linkage'
    pickerLinkageRule: '',
    pickerLinkageField: '',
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
    const app = getApp()
    const sceneCenter = app.getSceneCenterState()
    const currentCustomColor = buildCustomColor(sceneCenter.customAmbientColor || this.data.customColor)
    const savedColors = (app.getSceneCenterState().savedColors || []).map((item) => buildCustomColor(item))
    this.setData({
      customColor: currentCustomColor,
      savedColors,
      customColorStyle: this.buildCustomColorStyle(currentCustomColor),
      tempColor: currentCustomColor,
      tempColorStyle: this.buildTempColorStyle(currentCustomColor),
      tempHexInput: currentCustomColor.hex,
      colorBoardStyle: this.buildColorBoardStyle(currentCustomColor),
      hueThumbStyle: this.buildHueThumbStyle(currentCustomColor),
      alphaThumbStyle: this.buildAlphaThumbStyle(currentCustomColor)
    })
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
    const selectedColorOption = this.findColorOption(selectedColor, customColor)
    const ambientColorHex = normalizeAmbientColorHex(selectedColor, selectedColorOption.hex)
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
      selectedColorOption,
      customColor,
      customColorStyle: this.buildCustomColorStyle(customColor),
      smartLinkage,
      linkageSummary: buildLinkageSummary(smartLinkage),
      linkageOverview: buildLinkageOverview(smartLinkage),
      linkageCards: buildLinkageCards(smartLinkage),
      'ambient.mode': selectedMode,
      'ambient.color': ambientColorHex,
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
    const patch = this.buildScenePatch({
      sceneCenter: getApp().getSceneCenterState(),
      vehicleState: ble.getVehicleState()
    })
    patch.savedColors = (getApp().getSceneCenterState().savedColors || []).map((item) => buildCustomColor(item))
    this.setData(patch)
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
        desc: '自由调色'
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
    return `background: ${color.rgba}; box-shadow: 0 0 0 10rpx rgba(${color.red}, ${color.green}, ${color.blue}, 0.18);`
  },

  buildTempColorStyle(customColor = this.data.tempColor) {
    const color = buildCustomColor(customColor)
    return `background: ${color.rgba}; box-shadow: 0 10rpx 24rpx rgba(${color.red}, ${color.green}, ${color.blue}, 0.24);`
  },

  buildColorBoardStyle(customColor = this.data.tempColor) {
    const color = buildCustomColor(customColor)
    return `color: hsl(${color.h}, 100%, 50%); opacity: ${Math.max(0, Math.min(1, color.alpha / 100))};`
  },

  buildColorBoardCursorStyle(customColor = this.data.tempColor, rect = this.data.colorBoardRect) {
    const color = buildCustomColor(customColor)
    if (!rect || !rect.width || !rect.height) {
      return `left: 12px; top: 12px; background: ${color.hex};`
    }

    const inset = 14
    const usableWidth = Math.max(0, rect.width - inset * 2)
    const usableHeight = Math.max(0, rect.height - inset * 2)
    const left = inset + (color.s / 100) * usableWidth
    const top = inset + ((100 - color.v) / 100) * usableHeight
    return [
      `left: ${left}px`,
      `top: ${top}px`,
      `background: ${color.hex}`,
      `box-shadow: 0 6rpx 20rpx rgba(${color.red}, ${color.green}, ${color.blue}, 0.28)`
    ].join('; ')
  },

  buildHueThumbStyle(customColor = this.data.tempColor, rect = this.data.hueTrackRect) {
    const color = buildCustomColor(customColor)
    if (!rect || !rect.width) {
      return `left: 0px; background: hsl(${color.h}, 100%, 50%);`
    }
    return [
      `left: ${(color.h / 360) * rect.width}px`,
      `background: hsl(${color.h}, 100%, 50%)`,
      `box-shadow: 0 8rpx 18rpx rgba(${color.red}, ${color.green}, ${color.blue}, 0.24)`
    ].join('; ')
  },

  buildAlphaThumbStyle(customColor = this.data.tempColor, rect = this.data.alphaTrackRect) {
    const color = buildCustomColor(customColor)
    if (!rect || !rect.width) {
      return `left: 0px; background: ${color.rgba};`
    }
    return [
      `left: ${(color.alpha / 100) * rect.width}px`,
      `background: ${color.rgba}`,
      `box-shadow: 0 8rpx 18rpx rgba(${color.red}, ${color.green}, ${color.blue}, 0.24)`
    ].join('; ')
  },

  measureColorControls(callback) {
    const query = wx.createSelectorQuery().in(this)
    let boardRect = null
    let hueRect = null
    let alphaRect = null
    query.select('#scene-color-board').boundingClientRect((rect) => {
      boardRect = rect ? {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height
      } : null
    })
    query.select('#scene-hue-track').boundingClientRect((rect) => {
      hueRect = rect ? {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height
      } : null
    })
    query.select('#scene-alpha-track').boundingClientRect((rect) => {
      alphaRect = rect ? {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height
      } : null
    })
    query.exec(() => {
      this.setData({
        colorBoardRect: boardRect,
        hueTrackRect: hueRect,
        alphaTrackRect: alphaRect,
        colorBoardStyle: this.buildColorBoardStyle(this.data.tempColor),
        colorBoardCursorStyle: this.buildColorBoardCursorStyle(this.data.tempColor, boardRect),
        hueThumbStyle: this.buildHueThumbStyle(this.data.tempColor, hueRect),
        alphaThumbStyle: this.buildAlphaThumbStyle(this.data.tempColor, alphaRect)
      })
      if (callback) {
        callback({
          colorBoardRect: boardRect,
          hueTrackRect: hueRect,
          alphaTrackRect: alphaRect
        })
      }
    })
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
      'connection.stage': bleStatus.connected ? '蓝牙已连接' : '蓝牙未连接',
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

  ensureAuthorized() {
    if (!this.ensureConnected()) {
      return false
    }
    if (ble.isAuthorized()) {
      return true
    }
    this.showPageFeedback({
      tone: 'warn',
      title: '设备未鉴权',
      detail: '请先完成设备安全校验，再下发氛围灯配置。'
    })
    return false
  },

  canSyncAmbientColor() {
    const bleStatus = ble.getBleStatus()
    if (!bleStatus.connected || !ble.isAuthorized()) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      return false
    }
    return true
  },

  deferSyncWhenUnavailable(options = {}) {
    if (ble.getBleStatus().connected && ble.isAuthorized()) {
      return false
    }

    this.setData({ pendingSync: true, autoSyncTriggered: false })
    this.showPageFeedback({
      tone: 'info',
      title: options.title || '配置已保存',
      detail: ble.getBleStatus().connected
        ? (options.unauthorizedDetail || '设备已连接但尚未完成安全校验，当前配置已保存在本地，鉴权完成后会继续同步。')
        : (options.offlineDetail || '当前未连接设备，配置已保存在本地。')
    })
    return true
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

    if (!this.ensureAuthorized()) {
      if (!silent) {
        this.showPageFeedback({
          tone: 'warn',
          title: '设备不可用',
          detail: '请先连接并完成设备鉴权，再同步灯效与联动配置。'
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
        await ble.sendCommand('ambientColor', { hex: color })
        await ble.sendCommand('ambientMode', {
          mode,
          color,
          brightness
        })
        await ble.sendCommand('ambientBrightness', { brightness })
        await sendLinkageConfig(smartLinkage)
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

  noop() {},

  async selectMode(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { mode } = event.currentTarget.dataset
    const app = getApp()
    const previousMode = this.data.ambient.mode
    this.setData({
      selectedMode: mode,
      'ambient.mode': mode
    })
    app.updateSceneCenter({ ambientMode: mode })
    if (!this.ensureAuthorized()) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: '灯效模式已保存',
        detail: `${mode} 已保存在本地，连接后可继续同步。`
      })
      return
    }

    try {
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
    } catch (error) {
      app.updateSceneCenter({ ambientMode: previousMode })
      this.setData({ selectedMode: previousMode, 'ambient.mode': previousMode })
      this.showPageFeedback({
        tone: 'warn',
        title: '灯效模式切换失败',
        detail: error.message || '设备未确认新的灯效模式，页面已恢复。'
      })
    }
    this.refreshPageState()
  },

  async selectColor(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { color, name } = event.currentTarget.dataset
    const previousColor = this.data.selectedColor
    const app = getApp()

    // Determine the logical name to store and display
    const logicalName = name || color

    this.setData({
      selectedColor: logicalName,
      selectedColorLabel: this.getColorLabel(color),
      colorActionText: '已选择颜色',
      selectedColorOption: this.findColorOption(logicalName),
      'ambient.color': color
    })
    app.updateSceneCenter({ selectedColor: logicalName, customAmbientColor: buildCustomColor({ hex: color }) })
    if (!this.canSyncAmbientColor()) {
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('ambientColor', { hex: color })
      this.setData({ pendingSync: false })
    }).catch(() => {
      const previousColorHex = normalizeAmbientColorHex(
        previousColor,
        this.findColorOption(previousColor).hex
      )
      this.setData({
        selectedColor: previousColor,
        selectedColorLabel: this.getColorLabel(previousColor),
        selectedColorOption: this.findColorOption(previousColor),
        'ambient.color': previousColorHex
      })
      app.updateSceneCenter({ selectedColor: previousColor })
      wx.showToast({
        title: '颜色更新失败',
        icon: 'none'
      })
    })
    this.refreshPageState()
  },

  async applyCustomColor() {
    if (!this.ensureActionAvailable()) {
      return
    }
    const customColor = buildCustomColor(this.data.customColor)
    this.setData({
      isAdjustingCustomColor: false,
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

    if (!this.canSyncAmbientColor()) {
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('ambientColor', {
        hex: customColor.hex,
        colorType: 'custom',
        rgb: {
          red: customColor.red,
          green: customColor.green,
          blue: customColor.blue
        }
      })
      this.setData({ pendingSync: false })
    }).catch(() => {
      wx.showToast({
        title: '颜色写入失败',
        icon: 'none'
      })
    })
    this.refreshPageState()
  },

  toggleLinkageColorPalette(event) {
    const { rule, field } = event.currentTarget.dataset
    const targetKey = `${rule}-${field}`
    this.setData({
      expandedLinkagePalette: this.data.expandedLinkagePalette === targetKey ? '' : targetKey
    })
  },

  openColorPicker(event) {
    let mode = 'ambient'
    let rule = ''
    let field = ''
    let initialColorHex = this.data.customColor.hex

    if (event && event.currentTarget && event.currentTarget.dataset) {
      const ds = event.currentTarget.dataset
      if (ds.mode === 'linkage') {
        mode = 'linkage'
        rule = ds.rule
        field = ds.field
        initialColorHex = ds.color || '#74B8FF'
      }
    }

    const current = buildCustomColor({ hex: initialColorHex })
    this.setData({
      isColorPickerOpen: true,
      pickerMode: mode,
      pickerLinkageRule: rule,
      pickerLinkageField: field,
      tempColor: current,
      tempColorStyle: this.buildTempColorStyle(current),
      tempHexInput: current.hex,
      backupColor: current,
      colorBoardStyle: this.buildColorBoardStyle(current),
      colorBoardCursorStyle: this.buildColorBoardCursorStyle(current),
      hueThumbStyle: this.buildHueThumbStyle(current),
      alphaThumbStyle: this.buildAlphaThumbStyle(current)
    })
    wx.nextTick(() => {
      this.measureColorControls()
    })
  },

  closeColorPicker() {
    this.setData({
      isColorPickerOpen: false,
      isAdjustingCustomColor: false
    })
    if (this.data.backupColor) {
      this.setData({
        customColor: this.data.backupColor,
        customColorStyle: this.buildCustomColorStyle(this.data.backupColor),
        tempColor: this.data.backupColor,
        tempColorStyle: this.buildTempColorStyle(this.data.backupColor),
        tempHexInput: this.data.backupColor.hex,
        colorBoardStyle: this.buildColorBoardStyle(this.data.backupColor),
        colorBoardCursorStyle: this.buildColorBoardCursorStyle(this.data.backupColor),
        hueThumbStyle: this.buildHueThumbStyle(this.data.backupColor),
        alphaThumbStyle: this.buildAlphaThumbStyle(this.data.backupColor),
        backupColor: null
      })
      this.refreshPageState()
    }
  },

  async confirmColorPicker() {
    this.setData({
      isColorPickerOpen: false,
      isAdjustingCustomColor: false,
      backupColor: null
    })

    if (this.data.pickerMode === 'linkage') {
      const { pickerLinkageRule, pickerLinkageField, tempColor } = this.data
      if (pickerLinkageRule && pickerLinkageField) {
        const currentRule = Object.assign({}, this.data.smartLinkage[pickerLinkageRule])
        const labelField = pickerLinkageField === 'color' ? 'label' : `${pickerLinkageField.slice(0, -5)}Label`
        const nextSmartLinkage = Object.assign({}, this.data.smartLinkage, {
          [pickerLinkageRule]: Object.assign({}, currentRule, {
            [pickerLinkageField]: tempColor.hex,
            [labelField]: `自定义 ${tempColor.hex}`
          })
        })
        await this.persistSmartLinkage(nextSmartLinkage, {
          title: `${LINKAGE_META[pickerLinkageRule].title}颜色已更新`,
          detail: `自定义 ${tempColor.hex} 已设为当前联动颜色。`
        })
      }
    } else {
      await this.applyCustomColor()
    }
  },

  updateColorFromBoardEvent(event) {
    const rect = this.data.colorBoardRect
    if (!rect || !rect.width || !rect.height) {
      this.measureColorControls((controls) => {
        if (controls && controls.colorBoardRect) {
          this.updateColorFromBoardEvent(event)
        }
      })
      return
    }

    const detail = event.detail || {}
    const point = (event.touches && event.touches[0])
      || (event.changedTouches && event.changedTouches[0])
      || detail

    let offsetX
    let offsetY
    if (
      typeof detail.x === 'number' &&
      typeof detail.y === 'number' &&
      detail.x >= 0 &&
      detail.y >= 0 &&
      detail.x <= rect.width &&
      detail.y <= rect.height
    ) {
      offsetX = detail.x
      offsetY = detail.y
    } else {
      const rawX = point.clientX !== undefined
        ? point.clientX
        : (point.pageX !== undefined ? point.pageX : point.x)
      const rawY = point.clientY !== undefined
        ? point.clientY
        : (point.pageY !== undefined ? point.pageY : point.y)
      if (rawX === undefined || rawY === undefined) {
        return
      }
      offsetX = rawX - rect.left
      offsetY = rawY - rect.top
    }

    if (offsetX === undefined || offsetY === undefined) {
      return
    }

    offsetX = Math.min(rect.width, Math.max(0, offsetX))
    offsetY = Math.min(rect.height, Math.max(0, offsetY))
    this.updateTempColorState({
      s: Math.round((offsetX / rect.width) * 100),
      v: Math.round(100 - (offsetY / rect.height) * 100)
    })
  },

  handleColorBoardTap(event) {
    this.measureColorControls((controls) => {
      if (controls && controls.colorBoardRect) {
        this.updateColorFromBoardEvent(event)
      }
    })
  },

  handleColorBoardTouchStart(event) {
    this.measureColorControls((controls) => {
      if (controls && controls.colorBoardRect) {
        this.updateColorFromBoardEvent(event)
      }
    })
  },

  handleColorBoardTouch(event) {
    this.updateColorFromBoardEvent(event)
  },

  updateTrackValueFromEvent(event, field) {
    const rectField = field === 'h' ? 'hueTrackRect' : 'alphaTrackRect'
    const rect = this.data[rectField]
    if (!rect || !rect.width) {
      this.measureColorControls((controls) => {
        if (controls && controls[rectField]) {
          this.updateTrackValueFromEvent(event, field)
        }
      })
      return
    }

    const point = (event.touches && event.touches[0])
      || (event.changedTouches && event.changedTouches[0])
      || (event.detail || {})
    const detail = event.detail || {}
    let offsetX
    if (
      typeof detail.x === 'number' &&
      detail.x >= 0 &&
      detail.x <= rect.width
    ) {
      offsetX = detail.x
    } else {
      const rawX = point.clientX !== undefined
        ? point.clientX
        : (point.pageX !== undefined ? point.pageX : point.x)
      if (rawX === undefined) {
        return
      }
      offsetX = rawX - rect.left
    }

    offsetX = Math.min(rect.width, Math.max(0, offsetX))
    const ratio = rect.width ? (offsetX / rect.width) : 0
    if (field === 'h') {
      this.updateTempColorState({ h: Math.round(ratio * 360) })
    } else if (field === 'alpha') {
      this.updateTempColorState({ alpha: Math.round(ratio * 100) })
    }
  },

  handleAlphaTrackTap(event) {
    this.updateTrackValueFromEvent(event, 'alpha')
  },

  handleAlphaTrackTouchStart(event) {
    this.updateTrackValueFromEvent(event, 'alpha')
  },

  handleAlphaTrackTouch(event) {
    this.updateTrackValueFromEvent(event, 'alpha')
  },

  handleHueTrackTap(event) {
    this.updateTrackValueFromEvent(event, 'h')
  },

  handleHueTrackTouchStart(event) {
    this.updateTrackValueFromEvent(event, 'h')
  },

  handleHueTrackTouch(event) {
    this.updateTrackValueFromEvent(event, 'h')
  },

  handleHexInput(event) {
    const value = normalizeHexInput(event.detail.value)
    this.setData({ tempHexInput: value })
    if (/^#[0-9A-F]{6}$/.test(value)) {
      this.updateTempColorState({ hex: value })
    }
  },

  handleHexBlur(event) {
    const value = normalizeHexInput(event.detail.value)
    if (/^#[0-9A-F]{6}$/.test(value)) {
      this.updateTempColorState({ hex: value })
      return
    }
    this.setData({ tempHexInput: this.data.tempColor.hex })
  },

  selectTempColorPreset(event) {
    const { key } = event.currentTarget.dataset
    const nextColor = (this.data.savedColors || []).find((item) => item.key === key)
    if (nextColor) {
      this.updateTempColorState(nextColor)
    }
  },

  updateTempColorState(colorObj) {
    const nextInput = Object.assign({}, this.data.tempColor || this.data.customColor, colorObj)
    if ('h' in colorObj || 's' in colorObj || 'v' in colorObj) {
      delete nextInput.hex
      delete nextInput.red
      delete nextInput.green
      delete nextInput.blue
      delete nextInput.rgba
      delete nextInput.hexNoAlpha
    } else if ('hex' in colorObj || 'red' in colorObj) {
      delete nextInput.h
      delete nextInput.s
      delete nextInput.v
    }
    const customColor = buildCustomColor(nextInput)
    this.setData({
      isAdjustingCustomColor: true,
      tempColor: customColor,
      tempColorStyle: this.buildTempColorStyle(customColor),
      tempHexInput: customColor.hex,
      customColor: customColor,
      customColorStyle: this.buildCustomColorStyle(customColor),
      colorBoardStyle: this.buildColorBoardStyle(customColor),
      colorBoardCursorStyle: this.buildColorBoardCursorStyle(customColor),
      hueThumbStyle: this.buildHueThumbStyle(customColor),
      alphaThumbStyle: this.buildAlphaThumbStyle(customColor),
      selectedColor: customColor.hex,
      selectedColorLabel: this.getColorLabel(customColor.hex, customColor),
      colorActionText: '预览颜色',
      selectedColorOption: this.findColorOption(customColor.hex, customColor),
      'ambient.color': customColor.hex
    })
  },

  saveCurrentColor() {
    const currentColor = buildCustomColor(this.data.tempColor)
    const savedColors = this.data.savedColors || []
    if (savedColors.some((c) => c.key === currentColor.key)) {
      wx.showToast({ title: '已在色板中', icon: 'none' })
      return
    }
    if (savedColors.length >= 20) {
      wx.showToast({ title: '色板已满，请先删除', icon: 'none' })
      return
    }
    const newColors = [...savedColors, currentColor]
    this.setData({ savedColors: newColors })
    getApp().updateSceneCenter({ savedColors: newColors })
    wx.showToast({ title: '已存入色板', icon: 'success' })
  },

  removeSavedColor(event) {
    const { key } = event.currentTarget.dataset
    const savedColors = this.data.savedColors || []
    const newColors = savedColors.filter((c) => c.key !== key)
    this.setData({ savedColors: newColors })
    getApp().updateSceneCenter({ savedColors: newColors })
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
    const previousBrightness = this.data.brightnessPreview
    const brightness = Math.min(100, Math.max(10, Number(nextBrightness) || this.data.ambient.brightness))
    this.setData({
      brightnessPreview: brightness
    })
    getApp().updateSceneCenter({ ambientBrightness: brightness })

    if (!this.ensureAuthorized()) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: '亮度配置已保存',
        detail: `${brightness}% 已保存在本地，连接后可继续同步。`
      })
      return
    }

    try {
      await this.withActionBusy(async () => {
        await ble.sendCommand('ambientBrightness', { brightness })
        this.showPageFeedback({
          tone: 'success',
          title: '氛围灯亮度已更新',
          detail: `${brightness}% 已写入当前氛围灯亮度。`
        })
        this.setData({ pendingSync: false })
      })
    } catch (error) {
      getApp().updateSceneCenter({ ambientBrightness: previousBrightness })
      this.setData({ brightnessPreview: previousBrightness })
      this.showPageFeedback({
        tone: 'warn',
        title: '亮度更新失败',
        detail: error.message || '设备未确认亮度变更，页面已恢复。'
      })
    }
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
    if (!this.ensureAuthorized()) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: nextEnabled ? '氛围灯已设为开启' : '氛围灯已设为关闭',
        detail: '当前未连接设备，连接后会按当前开关状态继续同步。'
      })
      return
    }

    try {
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
    } catch (error) {
      app.updateSceneCenter({ ambientEnabled: !nextEnabled })
      this.setData({ 'ambient.enabled': !nextEnabled })
      this.showPageFeedback({
        tone: 'warn',
        title: '氛围灯开关失败',
        detail: error.message || '设备未确认电源状态，页面已恢复。'
      })
    }
    this.refreshPageState()
  },

  async persistSmartLinkage(nextSmartLinkage, feedbackOptions = {}) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const previousSmartLinkage = normalizeSmartLinkage(this.data.smartLinkage)
    const smartLinkage = normalizeSmartLinkage(nextSmartLinkage)
    const app = getApp()
    app.updateSceneCenter({ smartLinkage })
    this.setData({
      smartLinkage,
      linkageOverview: buildLinkageOverview(smartLinkage),
      linkageSummary: buildLinkageSummary(smartLinkage),
      linkageCards: buildLinkageCards(smartLinkage)
    })

    if (this.deferSyncWhenUnavailable({
      title: feedbackOptions.offlineTitle || '联动配置已保存',
      offlineDetail: feedbackOptions.offlineDetail || '当前未连接设备，配置已保存在本地。',
      unauthorizedDetail: feedbackOptions.unauthorizedDetail || '设备已连接但尚未完成安全校验，当前联动配置已保存在本地，鉴权完成后会继续同步。'
    })) {
      return
    }

    try {
      await this.withActionBusy(async () => {
        await sendLinkageConfig(smartLinkage)
        this.showPageFeedback({
          tone: 'success',
          title: feedbackOptions.title || '智能联动已同步',
          detail: feedbackOptions.detail || '联动规则已下发到设备配置。'
        })
        this.setData({ pendingSync: false })
      })
    } catch (error) {
      app.updateSceneCenter({ smartLinkage: previousSmartLinkage })
      this.setData({
        smartLinkage: previousSmartLinkage,
        linkageOverview: buildLinkageOverview(previousSmartLinkage),
        linkageSummary: buildLinkageSummary(previousSmartLinkage),
        linkageCards: buildLinkageCards(previousSmartLinkage)
      })
      this.showPageFeedback({
        tone: 'warn',
        title: '智能联动同步失败',
        detail: error.message || '设备未确认联动配置，页面已恢复。'
      })
    }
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
