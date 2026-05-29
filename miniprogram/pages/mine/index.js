const ble = require('../../utils/ble')

const VOICE_RULE_ITEMS = [
  { key: 'welcome', label: '上车欢迎' },
  { key: 'doorOpen', label: '开门播报' },
  { key: 'doorClose', label: '关门播报' },
  { key: 'unlock', label: '开锁提醒' },
  { key: 'lock', label: '闭锁提醒' }
]

const QUICK_VOICE_SNIPPETS = [
  '欢迎上车',
  '请注意关门',
  '车辆已闭锁',
  '请系好安全带'
]

const PRESET_SOUND_ITEMS = [
  { id: 'horn-soft', name: '礼貌提醒', desc: '低强度提示音，适合近距离提醒', keyMap: '方向盘 * 键' },
  { id: 'find-car', name: '寻车提示', desc: '短促声光提示，方便停车场找车', keyMap: '中控快捷键' },
  { id: 'warning', name: '安全警示', desc: '高识别度提示音，用于复杂路况', keyMap: '长按喊话键' },
  { id: 'welcome', name: '迎宾外放', desc: '上车场景提示音，不可修改', keyMap: '自动触发' }
]

const CUSTOM_SOUND_SLOTS = [
  { id: 'custom-1', name: '自定义音效 1', status: '待上传', fileName: '未选择文件', tempFilePath: '' },
  { id: 'custom-2', name: '自定义音效 2', status: '待上传', fileName: '未选择文件', tempFilePath: '' }
]

const DRIVING_SOUND_ITEMS = [
  { key: 'unlock', label: '开锁音效', trigger: '车身开锁信号', enabled: true },
  { key: 'lock', label: '闭锁音效', trigger: '车身闭锁信号', enabled: true },
  { key: 'leftTurn', label: '左转提示', trigger: '左转向灯信号', enabled: false },
  { key: 'rightTurn', label: '右转提示', trigger: '右转向灯信号', enabled: false },
  { key: 'reverse', label: '倒车提示', trigger: '倒车信号', enabled: true }
]

const VOICE_CONTENT_LIMIT = 48
const DEFAULT_TEMPLATE_SOUND = {
  source: 'preset',
  soundId: 'welcome',
  soundName: '迎宾外放'
}

function normalizeFeedback(feedback = {}) {
  const tone = feedback.tone || 'info'
  return {
    visible: !!feedback.visible,
    tone,
    title: feedback.title || '',
    detail: feedback.detail || ''
  }
}

function normalizeVoiceTemplates(templates = []) {
  if (!Array.isArray(templates)) {
    return []
  }

  return templates.map((item, index) => Object.assign({
    id: `voice-${Date.now()}-${index}`,
    name: `自定义播报 ${index + 1}`,
    content: '新的播报内容',
    category: '自定义',
    rules: normalizeVoiceRules(),
    soundBinding: DEFAULT_TEMPLATE_SOUND
  }, item, {
    rules: normalizeVoiceRules(item && item.rules),
    soundBinding: normalizeSoundBinding(item && item.soundBinding)
  }))
}

function normalizeVoiceRules(rules = {}) {
  return Object.assign({
    doorOpen: true,
    doorClose: true,
    lock: true,
    unlock: true,
    welcome: true
  }, rules || {})
}

function getTemplateDisplayName(template) {
  return template ? template.name : '待选择模板'
}

function normalizeSoundBinding(binding = {}) {
  return Object.assign({}, DEFAULT_TEMPLATE_SOUND, binding || {})
}

function normalizeCustomSoundSlots(slots = []) {
  const source = Array.isArray(slots) && slots.length ? slots : CUSTOM_SOUND_SLOTS
  return CUSTOM_SOUND_SLOTS.map((defaultSlot) => {
    const savedSlot = source.find((item) => item && item.id === defaultSlot.id)
    return Object.assign({}, defaultSlot, savedSlot || {})
  })
}

function getSoundMeta(soundBinding = DEFAULT_TEMPLATE_SOUND, customSoundSlots = CUSTOM_SOUND_SLOTS) {
  if (soundBinding.source === 'custom') {
    const slot = customSoundSlots.find((item) => item.id === soundBinding.soundId)
    return {
      source: 'custom',
      id: soundBinding.soundId,
      name: soundBinding.soundName || (slot && slot.name) || '自定义音效',
      fileName: slot && slot.fileName ? slot.fileName : '未选择文件',
      status: slot && slot.status ? slot.status : '待上传'
    }
  }

  const preset = PRESET_SOUND_ITEMS.find((item) => item.id === soundBinding.soundId)
  return {
    source: 'preset',
    id: soundBinding.soundId,
    name: soundBinding.soundName || (preset && preset.name) || '迎宾外放',
    fileName: '',
    status: '预置'
  }
}

function normalizeDrivingSoundItems(items = []) {
  if (!Array.isArray(items) || !items.length) {
    return DRIVING_SOUND_ITEMS
  }

  return DRIVING_SOUND_ITEMS.map((defaultItem) => {
    const savedItem = items.find((item) => item && item.key === defaultItem.key)
    return Object.assign({}, defaultItem, savedItem || {})
  })
}

Page({
  feedbackTimer: null,
  data: {
    themeMode: 'light',
    themeClass: 'theme-light',
    voiceRuleItems: VOICE_RULE_ITEMS,
    quickVoiceSnippets: QUICK_VOICE_SNIPPETS,
    presetSounds: PRESET_SOUND_ITEMS,
    customSoundSlots: CUSTOM_SOUND_SLOTS,
    drivingSoundItems: DRIVING_SOUND_ITEMS,
    voiceContentLimit: VOICE_CONTENT_LIMIT,
    voiceTemplates: [],
    selectedVoiceTemplateId: 'voice-welcome',
    selectedTemplateSound: {
      source: 'preset',
      id: 'welcome',
      name: '迎宾外放',
      fileName: '',
      status: '预置'
    },
    customVoiceContent: '',
    speaker: {
      volume: 70,
      moduleEnabled: true,
      status: '空闲中',
      recent: '上车欢迎'
    },
    broadcast: {
      activeMode: '待机',
      musicOutOn: false,
      karaokeOn: false,
      playerName: '未绑定播放器',
      currentSound: '无外放'
    },
    voiceRules: {
      doorOpen: true,
      doorClose: true,
      lock: true,
      unlock: true,
      welcome: true
    },
    nearbyDeviceCount: 0,
    connection: {
      stage: '蓝牙未连接',
      adapter: '适配器待检查',
      notify: '通知未开启'
    },
    bleConnected: false,
    actionBusy: false,
    pendingSync: false,
    autoSyncTriggered: false,
    feedback: {
      visible: false,
      tone: 'info',
      title: '',
      detail: ''
    }
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 })
    }
    this.syncTheme()
    this.refreshPageState()
    this.syncFeedback()
  },

  onHide() {
    this.clearFeedbackTimer()
  },

  onUnload() {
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

  syncTheme() {
    const themeMode = getApp().getUiState().themeMode || 'light'
    this.setData({
      themeMode,
      themeClass: `theme-${themeMode}`
    })
  },

  getSelectedTemplate() {
    return this.data.voiceTemplates.find((item) => item.id === this.data.selectedVoiceTemplateId) || null
  },

  persistVoiceTemplates(nextTemplates, extraPatch = {}) {
    return getApp().updateSceneCenter(Object.assign({
      voiceTemplates: nextTemplates
    }, extraPatch))
  },

  updateSelectedTemplateConfig(patch = {}) {
    const nextTemplates = this.data.voiceTemplates.map((item) => {
      if (item.id !== this.data.selectedVoiceTemplateId) {
        return item
      }
      return Object.assign({}, item, patch)
    })
    const updatedTemplate = nextTemplates.find((item) => item.id === this.data.selectedVoiceTemplateId) || null
    this.setData({
      voiceTemplates: nextTemplates
    })
    this.persistVoiceTemplates(nextTemplates, {
      customVoiceContent: updatedTemplate ? updatedTemplate.content : this.data.customVoiceContent
    })
    return updatedTemplate
  },

  refreshPageState() {
    const app = getApp()
    const bleStatus = ble.getBleStatus()
    const discoveredDevices = ble.getDiscoveredDevices()
    const rawSceneCenter = app.getSceneCenterState() || {}
    const sceneCenter = Object.assign({}, rawSceneCenter, {
      voiceTemplates: normalizeVoiceTemplates(rawSceneCenter.voiceTemplates),
      customVoiceContent: rawSceneCenter.customVoiceContent || '',
      customSoundSlots: normalizeCustomSoundSlots(rawSceneCenter.customSoundSlots),
      drivingSoundItems: normalizeDrivingSoundItems(rawSceneCenter.drivingSoundItems),
      selectedVoiceTemplateId: rawSceneCenter.selectedVoiceTemplateId || 'voice-welcome',
      voiceModuleEnabled: typeof rawSceneCenter.voiceModuleEnabled === 'boolean' ? rawSceneCenter.voiceModuleEnabled : true,
      speakerVolume: typeof rawSceneCenter.speakerVolume === 'number' ? rawSceneCenter.speakerVolume : 70
    })
    const vehicleState = ble.getVehicleState()
    const selectedTemplate = sceneCenter.voiceTemplates.find((item) => item.id === sceneCenter.selectedVoiceTemplateId)
    const activeRules = normalizeVoiceRules(selectedTemplate && selectedTemplate.rules)
    const selectedTemplateSound = getSoundMeta(
      normalizeSoundBinding(selectedTemplate && selectedTemplate.soundBinding),
      sceneCenter.customSoundSlots
    )

    this.setData({
      themeMode: app.getUiState().themeMode || 'light',
      themeClass: `theme-${app.getUiState().themeMode || 'light'}`,
      voiceTemplates: sceneCenter.voiceTemplates,
      selectedVoiceTemplateId: sceneCenter.selectedVoiceTemplateId,
      selectedTemplateSound,
      customVoiceContent: (selectedTemplate && selectedTemplate.content) || sceneCenter.customVoiceContent,
      customSoundSlots: sceneCenter.customSoundSlots,
      drivingSoundItems: sceneCenter.drivingSoundItems,
      voiceRules: activeRules,
      'speaker.volume': sceneCenter.speakerVolume,
      'speaker.moduleEnabled': sceneCenter.voiceModuleEnabled,
      'speaker.status': vehicleState.speakerStatus || '空闲中',
      'speaker.recent': getTemplateDisplayName(selectedTemplate),
      'connection.stage': bleStatus.connected ? `蓝牙已连接 · ${bleStatus.deviceName}` : '蓝牙未连接',
      'connection.adapter': bleStatus.adapterReady ? (bleStatus.mockMode ? '当前为模拟模式' : '适配器已就绪') : '蓝牙适配器未就绪',
      'connection.notify': bleStatus.notifyEnabled ? '通知已订阅' : '通知未开启',
      bleConnected: !!bleStatus.connected,
      nearbyDeviceCount: discoveredDevices.length
    })

    if (bleStatus.connected && this.data.pendingSync && !this.data.autoSyncTriggered) {
      this.setData({ autoSyncTriggered: true })
      setTimeout(() => {
        this.syncToDevice({ silent: true })
      }, 60)
    }
  },

  getValidatedVoiceContent() {
    const content = (this.data.customVoiceContent || '').trim()
    if (!content) {
      this.showPageFeedback({
        tone: 'warn',
        title: '播报内容不能为空',
        detail: '请先输入需要写入控制模块的播报内容。'
      })
      return ''
    }

    if (content.length > VOICE_CONTENT_LIMIT) {
      this.showPageFeedback({
        tone: 'warn',
        title: '播报内容过长',
        detail: `当前最多支持 ${VOICE_CONTENT_LIMIT} 个字，请精简后再保存。`
      })
      return ''
    }

    return content
  },

  ensureConnected() {
    if (ble.getBleStatus().connected) {
      return true
    }

    this.showPageFeedback({
      tone: 'warn',
      title: '请先连接蓝牙设备',
      detail: '连接成功后，预置音效、自定义音效、实时喊话和 K 歌指令才可以下发到控制模块。'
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
      detail: '请先完成设备安全校验，再下发语音与音效相关指令。'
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

    if (!this.ensureAuthorized()) {
      if (!silent) {
        this.showPageFeedback({
          tone: 'warn',
          title: '设备不可用',
          detail: '请先连接并完成设备鉴权，再同步语音模块配置。'
        })
      }
      return
    }

    const template = this.data.voiceTemplates.find((item) => item.id === this.data.selectedVoiceTemplateId)
    const soundBinding = normalizeSoundBinding(template && template.soundBinding)
    const soundMeta = getSoundMeta(soundBinding, this.data.customSoundSlots)
    const content = silent
      ? ((this.data.customVoiceContent || '').trim().slice(0, VOICE_CONTENT_LIMIT))
      : (this.getValidatedVoiceContent() || '')
    const enabled = !!this.data.speaker.moduleEnabled
    const volume = this.data.speaker.volume
    const rules = Object.assign({}, this.data.voiceRules)

    try {
      await this.withActionBusy(async () => {
        await ble.sendCommand('voiceModule', { enabled })
        await ble.sendCommand('speakerVolume', { volume })
        await Promise.all(Object.keys(rules).map((ruleKey) => {
          return ble.sendCommand('voiceRule', {
            ruleKey,
            enabled: !!rules[ruleKey]
          })
        }))
        if (template) {
          await ble.sendCommand('speakerTemplate', {
            templateId: template.id,
            templateName: template.name
          })
        }
        if (content) {
          await ble.sendCommand('voiceContent', {
            content,
            templateName: template ? template.name : '自定义播报'
          })
        }
        await ble.sendCommand('speakerSound', {
          source: soundBinding.source,
          soundId: soundBinding.soundId,
          soundName: soundMeta.name,
          fileName: soundMeta.fileName
        })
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
          detail: '当前语音模板、规则开关、音效绑定与模块配置已同步到设备。'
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

  async toggleTemplateSwitch(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { id } = event.currentTarget.dataset
    const targetTemplate = this.data.voiceTemplates.find((t) => t.id === id)
    if (!targetTemplate) {
      return
    }

    const nextEnabled = !targetTemplate.enabled
    const nextTemplates = this.data.voiceTemplates.map((t) => (
      t.id === id ? Object.assign({}, t, { enabled: nextEnabled }) : t
    ))

    getApp().updateSceneCenter({ voiceTemplates: nextTemplates })
    this.setData({ voiceTemplates: nextTemplates })

    if (!ble.getBleStatus().connected) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: '模板开关已保存',
        detail: `模板 ${targetTemplate.name} 已${nextEnabled ? '开启' : '关闭'}。`
      })
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('speakerTemplate', {
        templateId: targetTemplate.id,
        templateName: targetTemplate.name,
        enabled: nextEnabled
      })
      this.showPageFeedback({
        tone: 'success',
        title: '模板状态已下发',
        detail: `模板 ${targetTemplate.name} 的状态已更新到设备。`
      })
      this.setData({ pendingSync: false })
    })
    this.refreshPageState()
  },

  async selectVoiceTemplate(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { id } = event.currentTarget.dataset
    const template = this.data.voiceTemplates.find((item) => item.id === id)
    if (!template) {
      return
    }

    const app = getApp()
    app.updateSceneCenter({
      selectedVoiceTemplateId: template.id,
      customVoiceContent: template.content
    })
    this.setData({
      selectedVoiceTemplateId: template.id,
      customVoiceContent: template.content,
      voiceRules: normalizeVoiceRules(template.rules),
      selectedTemplateSound: getSoundMeta(template.soundBinding, this.data.customSoundSlots),
      'speaker.recent': template.name
    })
    if (!ble.getBleStatus().connected) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: '播报模板已保存',
        detail: '当前未连接设备，连接后会按当前模板继续同步。'
      })
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('speakerTemplate', {
        templateId: template.id,
        templateName: template.name
      })
      await ble.sendCommand('voiceContent', {
        content: template.content,
        templateName: template.name
      })
      await ble.sendCommand('speakerSound', {
        source: template.soundBinding.source,
        soundId: template.soundBinding.soundId,
        soundName: template.soundBinding.soundName
      })
      this.showPageFeedback({
        tone: 'success',
        title: '播报模板已切换',
        detail: '后续播报会按当前模板、规则开关和绑定音效执行。'
      })
      this.setData({ pendingSync: false })
    })
    this.refreshPageState()
  },

  updateVoiceContent(event) {
    const content = (event.detail.value || '').slice(0, VOICE_CONTENT_LIMIT)
    this.setData({
      customVoiceContent: content
    })
    this.updateSelectedTemplateConfig({ content })
  },

  insertQuickVoiceSnippet(event) {
    const { text } = event.currentTarget.dataset
    const current = this.data.customVoiceContent || ''
    const merged = `${current}${current ? '，' : ''}${text || ''}`.slice(0, VOICE_CONTENT_LIMIT)
    this.setData({
      customVoiceContent: merged
    })
    this.updateSelectedTemplateConfig({ content: merged })
  },

  async pushVoiceContent() {
    if (!this.ensureActionAvailable()) {
      return
    }
    if (!this.ensureAuthorized()) {
      return
    }

    const content = this.getValidatedVoiceContent()
    if (!content) {
      return
    }

    const template = this.data.voiceTemplates.find((item) => item.id === this.data.selectedVoiceTemplateId)
    await this.withActionBusy(async () => {
      await ble.sendCommand('voiceContent', {
        content,
        templateName: template ? template.name : '自定义播报'
      })
      await ble.sendCommand('speakerSound', {
        source: this.data.selectedTemplateSound.source,
        soundId: this.data.selectedTemplateSound.id,
        soundName: this.data.selectedTemplateSound.name,
        fileName: this.data.selectedTemplateSound.fileName
      })
      this.showPageFeedback({
        tone: 'success',
        title: '播报模板已写入',
        detail: '控制模块会使用当前内容、规则开关和绑定音效执行播报。'
      })
      this.setData({ pendingSync: false })
    })
    this.refreshPageState()
  },

  addVoiceTemplate() {
    const app = getApp()
    const content = this.getValidatedVoiceContent()
    if (!content) {
      return
    }

    const duplicatedTemplate = this.data.voiceTemplates.find((item) => item.content === content)
    if (duplicatedTemplate) {
      this.showPageFeedback({
        tone: 'info',
        title: '已有相同模板',
        detail: `${duplicatedTemplate.name} 已包含这条播报内容，无需重复保存。`
      })
      return
    }

    const createdTemplate = app.addVoiceTemplate({
      name: `自定义播报 ${this.data.voiceTemplates.length + 1}`,
      content,
      category: '自定义',
      rules: normalizeVoiceRules(this.data.voiceRules),
      soundBinding: normalizeSoundBinding({
        source: this.data.selectedTemplateSound.source,
        soundId: this.data.selectedTemplateSound.id,
        soundName: this.data.selectedTemplateSound.name
      })
    })
    app.updateSceneCenter({
      selectedVoiceTemplateId: createdTemplate.id,
      customVoiceContent: createdTemplate.content
    })
    this.refreshPageState()
    this.showPageFeedback({
      tone: 'success',
      title: '模板已保存',
      detail: `${createdTemplate.name} 已加入语音模板列表。`
    })
  },

  removeVoiceTemplate(event) {
    const { id } = event.currentTarget.dataset
    const targetTemplate = this.data.voiceTemplates.find((item) => item.id === id)
    if (targetTemplate && targetTemplate.category !== '自定义') {
      this.showPageFeedback({
        tone: 'warn',
        title: '预置模板不可删除',
        detail: '默认模板会保留在系统里，你可以切换到其它模板或新增自定义模板。'
      })
      return
    }

    const app = getApp()
    const nextSceneState = app.removeVoiceTemplate(id)
    this.setData({
      selectedVoiceTemplateId: nextSceneState.selectedVoiceTemplateId,
      customVoiceContent: nextSceneState.customVoiceContent
    })
    this.refreshPageState()
    this.showPageFeedback({
      tone: 'info',
      title: '模板已删除',
      detail: '当前语音模板列表已更新。'
    })
  },

  async toggleVoiceRule(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { rule } = event.currentTarget.dataset
    const enabled = !this.data.voiceRules[rule]
    const nextRules = Object.assign({}, this.data.voiceRules, {
      [rule]: enabled
    })
    this.updateSelectedTemplateConfig({
      rules: nextRules
    })
    this.setData({
      voiceRules: nextRules
    })
    if (!ble.getBleStatus().connected) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: '规则配置已保存',
        detail: '当前未连接设备，连接后会按当前规则继续同步。'
      })
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('voiceRule', {
        ruleKey: rule,
        enabled
      })
      this.showPageFeedback({
        tone: 'success',
        title: enabled ? '规则已开启' : '规则已关闭',
        detail: '当前模板的规则开关已同步到控制模块。'
      })
      this.setData({ pendingSync: false })
    })
    this.refreshPageState()
  },

  async toggleVoiceModule() {
    if (!this.ensureActionAvailable()) {
      return
    }
    const enabled = !this.data.speaker.moduleEnabled
    const app = getApp()
    app.updateSceneCenter({
      voiceModuleEnabled: enabled
    })
    this.setData({
      'speaker.moduleEnabled': enabled
    })
    if (!ble.getBleStatus().connected) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: '语音模块配置已保存',
        detail: `当前已设为${enabled ? '开启' : '关闭'}，连接后会继续同步。`
      })
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('voiceModule', { enabled })
      this.showPageFeedback({
        tone: 'success',
        title: enabled ? '语音模块已开启' : '语音模块已关闭',
        detail: '开门、关门等事件是否播报会受这个开关影响。'
      })
      this.setData({ pendingSync: false })
    })
    this.refreshPageState()
  },

  async adjustSpeakerVolume(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { step } = event.currentTarget.dataset
    const nextVolume = Math.min(100, Math.max(10, this.data.speaker.volume + Number(step)))
    const app = getApp()
    app.updateSceneCenter({
      speakerVolume: nextVolume
    })
    this.setData({
      'speaker.volume': nextVolume
    })
    if (!ble.getBleStatus().connected) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: '播报音量已保存',
        detail: `${nextVolume}% 已保存在本地，连接后会继续同步。`
      })
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('speakerVolume', { volume: nextVolume })
      this.showPageFeedback({
        tone: 'success',
        title: '播报音量已更新',
        detail: `后续播报和提示音会按 ${nextVolume}% 音量执行。`
      })
      this.setData({ pendingSync: false })
    })
    this.refreshPageState()
  },

  async startLiveBroadcast() {
    if (!this.ensureActionAvailable()) {
      return
    }
    if (!this.ensureAuthorized()) {
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('speakerPlay', {
        preset: '实时喊话',
        live: true
      })
      this.setData({
        'broadcast.activeMode': '实时喊话',
        'broadcast.currentSound': '拾音器实时外放'
      })
      this.showPageFeedback({
        tone: 'success',
        title: '实时播报已开启',
        detail: '当前语音外放通道已切换到实时播报模式。'
      })
    })
    this.refreshPageState()
  },

  async startCabinBroadcast() {
    if (!this.ensureActionAvailable()) {
      return
    }
    if (!this.ensureAuthorized()) {
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('speakerPlay', {
        preset: '车内喊话',
        source: 'cabin-mic',
        live: true
      })
      this.setData({
        'broadcast.activeMode': '车内喊话',
        'broadcast.currentSound': '车内拾音器'
      })
      this.showPageFeedback({
        tone: 'success',
        title: '车内喊话已开启',
        detail: '已通过蓝牙下发拾音器外放指令。'
      })
    })
    this.refreshPageState()
  },

  async toggleNoMicKaraoke() {
    if (!this.ensureActionAvailable()) {
      return
    }
    if (!this.ensureAuthorized()) {
      return
    }

    const enabled = !this.data.broadcast.karaokeOn
    await this.withActionBusy(async () => {
      if (enabled) {
        await ble.sendCommand('speakerPlay', {
          preset: '无麦K歌',
          source: 'karaoke-no-mic',
          playerName: this.data.broadcast.playerName
        })
      } else {
        await ble.sendCommand('speakerStop')
      }

      this.setData({
        'broadcast.karaokeOn': enabled,
        'broadcast.activeMode': enabled ? '无麦K歌' : '待机',
        'broadcast.currentSound': enabled ? '播放器伴奏' : '无外放'
      })
      this.showPageFeedback({
        tone: enabled ? 'success' : 'info',
        title: enabled ? '无麦K歌已开启' : '无麦K歌已关闭',
        detail: enabled ? '已通过蓝牙下发播放器伴奏外放指令。' : '外放通道已停止。'
      })
    })
    this.refreshPageState()
  },

  async playPresetSound(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { id } = event.currentTarget.dataset
    const preset = this.data.presetSounds.find((item) => item.id === id)
    if (!preset || !this.ensureAuthorized()) {
      return
    }

    this.setData({
      'broadcast.activeMode': '预置音效',
      'broadcast.currentSound': preset.name
    })

    await this.withActionBusy(async () => {
      await ble.sendCommand('speakerPlay', {
        preset: preset.name,
        source: 'preset',
        keyMap: preset.keyMap
      })
      this.showPageFeedback({
        tone: 'success',
        title: '预置音效已开始外放',
        detail: `${preset.name} 已开始外放，${preset.keyMap} 可映射为快捷键。`
      })
    })
    this.refreshPageState()
  },

  mapPresetToKey(event) {
    const { id } = event.currentTarget.dataset
    const preset = this.data.presetSounds.find((item) => item.id === id)
    if (!preset) {
      return
    }

    this.setData({
      'broadcast.currentSound': preset.name
    })
    this.showPageFeedback({
      tone: 'info',
      title: '预置音效映射已保存',
      detail: `${preset.name} 当前映射到 ${preset.keyMap}。`
    })
  },

  uploadCustomSound(event) {
    const { id } = event.currentTarget.dataset
    const slot = this.data.customSoundSlots.find((item) => item.id === id)
    if (!slot) {
      return
    }

    const applyFile = (fileName, tempFilePath = '') => {
      const nextSlots = this.data.customSoundSlots.map((item) => (
        item.id === id
          ? Object.assign({}, item, {
            status: '已上传',
            fileName: fileName || '自定义音效文件',
            tempFilePath: tempFilePath || ''
          })
          : item
      ))
      this.setData({ customSoundSlots: nextSlots })
      getApp().updateSceneCenter({ customSoundSlots: nextSlots })
      this.showPageFeedback({
        tone: 'success',
        title: '自定义音效已保存',
        detail: `${slot.name} 已上传，可设为模板音效或下发到控制模块。`
      })
    }

    if (typeof wx.chooseMessageFile === 'function') {
      wx.chooseMessageFile({
        count: 1,
        type: 'file',
        success: (result) => {
          const file = result.tempFiles && result.tempFiles[0]
          applyFile(file && file.name, file && file.path)
        },
        fail: () => {
          applyFile('演示音效.mp3')
        }
      })
      return
    }

    applyFile('演示音效.mp3')
  },

  async playCustomSound(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { id } = event.currentTarget.dataset
    const slot = this.data.customSoundSlots.find((item) => item.id === id)
    if (!slot || !this.ensureAuthorized()) {
      return
    }

    if (slot.status !== '已上传') {
      this.showPageFeedback({
        tone: 'warn',
        title: '请先上传音效',
        detail: `${slot.name} 还没有可外放的音频文件。`
      })
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('speakerPlay', {
        preset: slot.name,
        source: 'custom',
        fileName: slot.fileName
      })
      this.setData({
        'broadcast.activeMode': '自定义音效',
        'broadcast.currentSound': slot.name
      })
      this.showPageFeedback({
        tone: 'success',
        title: '自定义音效已开始外放',
        detail: `${slot.name} 正在播放，当前文件为 ${slot.fileName}。`
      })
    })
    this.refreshPageState()
  },

  selectTemplateSound(event) {
    const { id, source } = event.currentTarget.dataset
    const soundMeta = getSoundMeta({
      source,
      soundId: id
    }, this.data.customSoundSlots)
    this.setData({
      selectedTemplateSound: soundMeta
    })
    this.updateSelectedTemplateConfig({
      soundBinding: {
        source,
        soundId: id,
        soundName: soundMeta.name
      }
    })
    this.showPageFeedback({
      tone: 'info',
      title: '模板音效已更新',
      detail: `${soundMeta.name} 已绑定到当前播报模板。`
    })
  },

  async sendSoundToDevice(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    if (!this.ensureAuthorized()) {
      return
    }
    const { id, source } = event.currentTarget.dataset
    const soundMeta = getSoundMeta({
      source,
      soundId: id
    }, this.data.customSoundSlots)
    if (source === 'custom' && soundMeta.status !== '已上传') {
      this.showPageFeedback({
        tone: 'warn',
        title: '请先上传音效',
        detail: `${soundMeta.name} 还没有可下发的音频文件。`
      })
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('speakerSound', {
        source,
        soundId: id,
        soundName: soundMeta.name,
        fileName: soundMeta.fileName
      })
      this.showPageFeedback({
        tone: 'success',
        title: '音效已下发',
        detail: `${soundMeta.name} 已下发到设备，可用于后续播报或事件提示。`
      })
    })
    this.refreshPageState()
  },

  async toggleMusicOut() {
    if (!this.ensureActionAvailable()) {
      return
    }
    if (!this.ensureAuthorized()) {
      return
    }

    const enabled = !this.data.broadcast.musicOutOn
    await this.withActionBusy(async () => {
      if (enabled) {
        await ble.sendCommand('speakerPlay', {
          preset: '外放音乐',
          source: 'music'
        })
        await ble.sendCommand('ambientMode', {
          mode: '音乐律动',
          color: '星云青',
          brightness: 80
        })
        getApp().updateSceneCenter({
          ambientMode: '音乐律动',
          selectedColor: '星云青',
          ambientBrightness: 80
        })
      } else {
        await ble.sendCommand('speakerStop')
      }

      this.setData({
        'broadcast.musicOutOn': enabled,
        'broadcast.activeMode': enabled ? '外放音乐' : this.data.broadcast.activeMode,
        'broadcast.currentSound': enabled ? '外放音乐' : this.data.broadcast.currentSound
      })
      this.showPageFeedback({
        tone: 'success',
        title: enabled ? '音乐外放已开启' : '音乐外放已关闭',
        detail: enabled ? '氛围灯已自动切换为音乐律动模式。' : '外放通道已停止播放。'
      })
    })
    this.refreshPageState()
  },

  bindKaraokePlayer() {
    const nextName = this.data.broadcast.playerName === '未绑定播放器'
      ? '车载蓝牙播放器'
      : '未绑定播放器'
    this.setData({
      'broadcast.playerName': nextName
    })
    this.showPageFeedback({
      tone: 'info',
      title: '播放器绑定已更新',
      detail: nextName === '未绑定播放器' ? 'K歌功能开启前需要重新绑定。' : `${nextName} 可用于 K 歌伴奏。`
    })
  },

  async triggerDrivingSound(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { key } = event.currentTarget.dataset
    const sound = this.data.drivingSoundItems.find((item) => item.key === key)
    if (!sound || !this.ensureAuthorized()) {
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('speakerPlay', {
        preset: sound.label,
        source: 'vehicle-signal',
        trigger: sound.trigger
      })
      this.setData({
        'broadcast.activeMode': '行车音效',
        'broadcast.currentSound': sound.label
      })
      this.showPageFeedback({
        tone: 'success',
        title: '行车音效已开始外放',
        detail: `${sound.label} 已按 ${sound.trigger} 触发。`
      })
    })
    this.refreshPageState()
  },

  toggleDrivingSound(event) {
    const { key } = event.currentTarget.dataset
    const nextItems = this.data.drivingSoundItems.map((item) => (
      item.key === key ? Object.assign({}, item, { enabled: !item.enabled }) : item
    ))
    const current = nextItems.find((item) => item.key === key)
    getApp().updateSceneCenter({
      drivingSoundItems: nextItems
    })
    this.setData({ drivingSoundItems: nextItems })
    this.showPageFeedback({
      tone: 'info',
      title: '行车音效配置已保存',
      detail: current
        ? `${current.label} 当前已设为${current.enabled ? '开启' : '关闭'}。`
        : '当前配置已更新。'
    })
  },

  async stopBroadcast() {
    if (!this.ensureActionAvailable()) {
      return
    }
    if (!this.ensureAuthorized()) {
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('speakerStop')
      this.setData({
        'broadcast.musicOutOn': false,
        'broadcast.karaokeOn': false,
        'broadcast.activeMode': '待机',
        'broadcast.currentSound': '无外放'
      })
      this.showPageFeedback({
        tone: 'info',
        title: '语音外放已停止',
        detail: '当前语音外放通道已恢复空闲状态。'
      })
    })
    this.refreshPageState()
  }
})
