const ble = require('../../utils/ble')
const { normalizeAmbientColorHex, normalizeAmbientMode } = require('../../utils/defaults')

const VOICE_RULE_ITEMS = [
  { key: 'welcome', label: '上车欢迎' },
  { key: 'doorOpen', label: '开门播报' },
  { key: 'doorClose', label: '关门播报' },
  { key: 'unlock', label: '开锁提醒' },
  { key: 'lock', label: '闭锁提醒' },
  { key: 'turnLeft', label: '左转提示' },
  { key: 'turnRight', label: '右转提示' },
  { key: 'reverse', label: '倒车提示' }
]

const QUICK_VOICE_SNIPPETS = [
  '欢迎上车',
  '请注意关门',
  '车辆已闭锁',
  '请系好安全带'
]

const PRESET_SOUND_ITEMS = [
  { id: 'horn-soft', name: '礼貌提醒', desc: '轻柔短音' },
  { id: 'find-car', name: '寻车提示', desc: '短促提示' },
  { id: 'warning', name: '安全警示', desc: '醒目警示' },
  { id: 'welcome', name: '迎宾外放', desc: '上车欢迎' }
]

const CUSTOM_SOUND_SLOTS = [
  { id: 'custom-1', name: '自定义音效 1', status: '待选择', fileName: '未选择文件', tempFilePath: '', transferred: false, transferProgress: 0 },
  { id: 'custom-2', name: '自定义音效 2', status: '待选择', fileName: '未选择文件', tempFilePath: '', transferred: false, transferProgress: 0 }
]

const VOICE_CONTENT_LIMIT = 48
const MAX_CUSTOM_SOUND_FILE_SIZE = 512 * 1024
const MIN_SOUND_CHUNK_SIZE = 32
const MAX_SOUND_CHUNK_SIZE = 120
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

function cloneData(value) {
  return JSON.parse(JSON.stringify(value))
}

function utf8ByteLength(value) {
  let length = 0
  for (const char of String(value || '')) {
    const codePoint = char.codePointAt(0)
    if (codePoint <= 0x7F) length += 1
    else if (codePoint <= 0x7FF) length += 2
    else if (codePoint <= 0xFFFF) length += 3
    else length += 4
  }
  return length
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
    welcome: true,
    turnLeft: false,
    turnRight: false,
    reverse: false
  }, rules || {})
}

function getTemplateDisplayName(template) {
  return template ? template.name : '待选择模板'
}

function normalizeSoundBinding(binding = {}) {
  return Object.assign({}, DEFAULT_TEMPLATE_SOUND, binding || {})
}

function buildSoundBindingFromMeta(sound = {}) {
  return normalizeSoundBinding({
    source: sound.source || DEFAULT_TEMPLATE_SOUND.source,
    soundId: sound.soundId || sound.id || DEFAULT_TEMPLATE_SOUND.soundId,
    soundName: sound.soundName || sound.name || DEFAULT_TEMPLATE_SOUND.soundName
  })
}

function isSameVoiceRules(left = {}, right = {}) {
  const normalizedLeft = normalizeVoiceRules(left)
  const normalizedRight = normalizeVoiceRules(right)
  return VOICE_RULE_ITEMS.every((item) => !!normalizedLeft[item.key] === !!normalizedRight[item.key])
}

function isSameSoundBinding(left = {}, right = {}) {
  const normalizedLeft = normalizeSoundBinding(left)
  const normalizedRight = normalizeSoundBinding(right)
  return normalizedLeft.source === normalizedRight.source
    && normalizedLeft.soundId === normalizedRight.soundId
    && normalizedLeft.soundName === normalizedRight.soundName
}

function isSameVoiceTemplateConfig(template, content, rules, soundBinding) {
  return !!template
    && template.content === content
    && isSameVoiceRules(template.rules, rules)
    && isSameSoundBinding(template.soundBinding, soundBinding)
}

function normalizeCustomSoundSlots(slots = []) {
  const source = Array.isArray(slots) && slots.length ? slots : CUSTOM_SOUND_SLOTS
  return CUSTOM_SOUND_SLOTS.map((defaultSlot) => {
    const savedSlot = source.find((item) => item && item.id === defaultSlot.id)
    const slot = Object.assign({}, defaultSlot, savedSlot || {})
    delete slot.keyMap
    if (!slot.tempFilePath) {
      slot.status = '待选择'
      slot.transferred = false
      slot.transferProgress = 0
    } else if (slot.status !== '上传中') {
      slot.status = slot.transferred ? '车盒就绪' : '本地就绪'
      slot.transferProgress = slot.transferred ? 100 : 0
    }
    return slot
  })
}

function buildSpeakerSoundPayload(source, id, name, fileName = '', templateId = '') {
  const payload = {
    source,
    soundId: id,
    soundName: name,
    fileName: fileName || ''
  }
  if (templateId) {
    payload.templateId = templateId
  }
  return payload
}

function formatFileSize(size = 0) {
  const bytes = Number(size) || 0
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  return `${Math.max(0.1, bytes / 1024).toFixed(bytes >= 10240 ? 0 : 1)} KB`
}

function decorateCustomSoundSlots(slots = [], connectedDeviceId = '') {
  return normalizeCustomSoundSlots(slots).map((slot) => {
    const readyOnCurrentDevice = !!(
      slot.transferred
      && connectedDeviceId
      && `${slot.transferredDeviceId || ''}` === `${connectedDeviceId}`
    )
    return Object.assign({}, slot, {
      readyOnCurrentDevice,
      fileSizeLabel: formatFileSize(slot.fileSize),
      status: slot.status === '上传中'
        ? '上传中'
        : (slot.tempFilePath ? (readyOnCurrentDevice ? '车盒就绪' : '本地就绪') : '待选择'),
      transferProgress: slot.status === '上传中'
        ? Math.max(0, Math.min(100, Number(slot.transferProgress) || 0))
        : (readyOnCurrentDevice ? 100 : 0)
    })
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
      status: slot && slot.status ? slot.status : '待选择'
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

Page({
  feedbackTimer: null,
  data: {
    themeMode: 'light',
    themeClass: 'theme-light',
    voiceRuleItems: VOICE_RULE_ITEMS,
    quickVoiceSnippets: QUICK_VOICE_SNIPPETS,
    presetSounds: PRESET_SOUND_ITEMS,
    customSoundSlots: CUSTOM_SOUND_SLOTS,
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
      status: '未知',
      recent: '无'
    },
    broadcast: {
      activeMode: '待机',
      musicOutOn: false,
      karaokeOn: false,
      playerName: '未绑定播放器',
      currentSound: '无外放',
      musicRestoreAmbient: null
    },
    voiceRules: {
      doorOpen: true,
      doorClose: true,
      lock: true,
      unlock: true,
      welcome: true,
      turnLeft: false,
      turnRight: false,
      reverse: false
    },
    nearbyDeviceCount: 0,
    connectedDeviceId: '',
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
    const connectedDeviceId = bleStatus.connected ? `${bleStatus.deviceId || ''}` : ''

    this.setData({
      themeMode: app.getUiState().themeMode || 'light',
      themeClass: `theme-${app.getUiState().themeMode || 'light'}`,
      voiceTemplates: sceneCenter.voiceTemplates,
      selectedVoiceTemplateId: sceneCenter.selectedVoiceTemplateId,
      selectedTemplateSound,
      presetSounds: PRESET_SOUND_ITEMS,
      customVoiceContent: (selectedTemplate && selectedTemplate.content) || sceneCenter.customVoiceContent,
      customSoundSlots: decorateCustomSoundSlots(sceneCenter.customSoundSlots, connectedDeviceId),
      voiceRules: activeRules,
      'speaker.volume': sceneCenter.speakerVolume,
      'speaker.moduleEnabled': sceneCenter.voiceModuleEnabled,
      'speaker.status': vehicleState.speakerStatus || '空闲中',
      'speaker.recent': getTemplateDisplayName(selectedTemplate),
      'connection.stage': bleStatus.connected ? `蓝牙已连接 · ${bleStatus.deviceName}` : '蓝牙未连接',
      'connection.adapter': bleStatus.adapterReady ? '适配器已就绪' : '蓝牙适配器未就绪',
      'connection.notify': bleStatus.notifyEnabled ? '通知已订阅' : '通知未开启',
      bleConnected: !!bleStatus.connected,
      connectedDeviceId,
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
      detail: ''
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
      detail: ''
    })
    return false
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
        : (options.offlineDetail || '当前未连接设备，配置已保存在本地，连接后会继续同步。')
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
        if (template) {
          await ble.sendCommand('speakerTemplate', {
            templateId: template.id,
            templateName: template.name,
            enabled: template.enabled !== false
          })
        }
        await Promise.all(Object.keys(rules).map((ruleKey) => {
          return ble.sendCommand('voiceRule', {
            templateId: template ? template.id : '',
            rule: ruleKey,
            state: !!rules[ruleKey]
          })
        }))
        if (content) {
          await ble.sendCommand('voiceContent', {
            templateId: template ? template.id : '',
            content,
            templateName: template ? template.name : '自定义播报'
          })
        }
        let syncedSound = soundMeta
        if (soundBinding.source === 'custom') {
          const customSlot = this.data.customSoundSlots.find((item) => item.id === soundBinding.soundId)
          syncedSound = await this.transferCustomSoundToDevice(customSlot)
        }
        await ble.sendCommand('speakerSound', buildSpeakerSoundPayload(
          soundBinding.source,
          soundBinding.soundId,
          soundMeta.name,
          syncedSound.fileName,
          template ? template.id : ''
        ))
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

  setBroadcastMode(activeMode, currentSound, options = {}) {
    this.setData({
      'broadcast.activeMode': activeMode,
      'broadcast.currentSound': currentSound,
      'broadcast.musicOutOn': !!options.musicOutOn,
      'broadcast.karaokeOn': !!options.karaokeOn
    })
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

    const app = getApp()
    const nextEnabled = !targetTemplate.enabled
    const previousTemplates = cloneData(this.data.voiceTemplates)
    const nextTemplates = previousTemplates.map((t) => (
      t.id === id ? Object.assign({}, t, { enabled: nextEnabled }) : t
    ))

    app.updateSceneCenter({ voiceTemplates: nextTemplates })
    this.setData({ voiceTemplates: nextTemplates })

    if (this.deferSyncWhenUnavailable({
      title: '模板开关已保存',
      offlineDetail: `模板 ${targetTemplate.name} 已${nextEnabled ? '开启' : '关闭'}。`,
      unauthorizedDetail: `模板 ${targetTemplate.name} 已${nextEnabled ? '开启' : '关闭'}，待设备完成安全校验后会继续同步。`
    })) {
      return
    }

    try {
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
    } catch (error) {
      app.updateSceneCenter({ voiceTemplates: previousTemplates })
      this.setData({ voiceTemplates: previousTemplates })
      this.showPageFeedback({
        tone: 'warn',
        title: '模板状态更新失败',
        detail: error.message || '设备未确认模板状态变更，页面已回滚到上一次成功状态。'
      })
    }
    this.refreshPageState()
  },

  selectVoiceTemplate(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { id } = event.currentTarget.dataset
    const template = this.data.voiceTemplates.find((item) => item.id === id)
    if (!template) {
      return
    }

    const app = getApp()
    const soundBinding = normalizeSoundBinding(template.soundBinding)
    const customSlot = soundBinding.source === 'custom'
      ? this.data.customSoundSlots.find((item) => item.id === soundBinding.soundId)
      : null
    const preset = soundBinding.source === 'preset'
      ? this.data.presetSounds.find((item) => item.id === soundBinding.soundId)
      : null
    const templateSound = preset
      ? Object.assign({ source: 'preset', fileName: '', status: '预置' }, preset)
      : getSoundMeta(soundBinding, this.data.customSoundSlots)
    app.updateSceneCenter({
      selectedVoiceTemplateId: template.id,
      customVoiceContent: template.content
    })
    this.setData({
      selectedVoiceTemplateId: template.id,
      customVoiceContent: template.content,
      voiceRules: normalizeVoiceRules(template.rules),
      selectedTemplateSound: templateSound,
      'speaker.recent': template.name
    })
    if (soundBinding.source === 'custom' && (!customSlot || !customSlot.tempFilePath)) {
      this.setData({ pendingSync: true })
    }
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
    const snippet = String(text || '').trim()
    const current = (this.data.customVoiceContent || '').trim()
    if (!snippet) {
      return
    }

    const clauses = current.split(/[，,。！？!?；;：:\s]+/).filter(Boolean)
    if (clauses[clauses.length - 1] === snippet) {
      return
    }

    const separator = current && !/[，,。！？!?；;：:]$/.test(current) ? '，' : ''
    const merged = `${current}${separator}${snippet}`.slice(0, VOICE_CONTENT_LIMIT)
    this.setData({
      customVoiceContent: merged
    })
    this.updateSelectedTemplateConfig({ content: merged })
  },

  async pushVoiceContent() {
    if (!this.ensureActionAvailable()) {
      return
    }
    const content = this.getValidatedVoiceContent()
    if (!content) {
      return
    }
    return this.syncToDevice()
  },

  addVoiceTemplate() {
    const app = getApp()
    const content = this.getValidatedVoiceContent()
    if (!content) {
      return
    }

    const rules = normalizeVoiceRules(this.data.voiceRules)
    const soundBinding = buildSoundBindingFromMeta(this.data.selectedTemplateSound)
    const duplicatedTemplate = this.data.voiceTemplates.find((item) => (
      isSameVoiceTemplateConfig(item, content, rules, soundBinding)
    ))
    if (duplicatedTemplate) {
      this.showPageFeedback({
        tone: 'info',
        title: '已有相同模板',
        detail: `${duplicatedTemplate.name} 的文案、触发条件和绑定音效一致，无需重复保存。`
      })
      return
    }

    const createdTemplate = app.addVoiceTemplate({
      name: `自定义播报 ${this.data.voiceTemplates.length + 1}`,
      content,
      category: '自定义',
      rules,
      soundBinding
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
    const previousRules = cloneData(this.data.voiceRules)
    const nextRules = Object.assign({}, this.data.voiceRules, {
      [rule]: enabled
    })
    this.updateSelectedTemplateConfig({
      rules: nextRules
    })
    this.setData({
      voiceRules: nextRules
    })
    if (this.deferSyncWhenUnavailable({
      title: '规则配置已保存',
      offlineDetail: '当前未连接设备，连接后会按当前规则继续同步。',
      unauthorizedDetail: '设备已连接但尚未完成安全校验，当前规则已保存在本地，鉴权完成后会继续同步。'
    })) {
      return
    }

    try {
      await this.withActionBusy(async () => {
        await ble.sendCommand('voiceRule', {
          templateId: this.data.selectedVoiceTemplateId,
          rule,
          state: enabled
        })
        this.showPageFeedback({
          tone: 'success',
          title: enabled ? '规则已开启' : '规则已关闭',
          detail: '当前模板的规则开关已同步到控制模块。'
        })
        this.setData({ pendingSync: false })
      })
    } catch (error) {
      this.updateSelectedTemplateConfig({
        rules: previousRules
      })
      this.setData({
        voiceRules: previousRules
      })
      this.showPageFeedback({
        tone: 'warn',
        title: '规则更新失败',
        detail: error.message || '设备未确认规则变更，页面已回滚到上一次成功状态。'
      })
    }
    this.refreshPageState()
  },

  async toggleVoiceModule() {
    if (!this.ensureActionAvailable()) {
      return
    }
    const enabled = !this.data.speaker.moduleEnabled
    const app = getApp()
    const previousEnabled = !!this.data.speaker.moduleEnabled
    app.updateSceneCenter({
      voiceModuleEnabled: enabled
    })
    this.setData({
      'speaker.moduleEnabled': enabled
    })
    if (this.deferSyncWhenUnavailable({
      title: '语音模块配置已保存',
      offlineDetail: `当前已设为${enabled ? '开启' : '关闭'}，连接后会继续同步。`,
      unauthorizedDetail: `当前已设为${enabled ? '开启' : '关闭'}，待设备完成安全校验后会继续同步。`
    })) {
      return
    }

    try {
      await this.withActionBusy(async () => {
        await ble.sendCommand('voiceModule', { enabled })
        this.showPageFeedback({
          tone: 'success',
          title: enabled ? '语音模块已开启' : '语音模块已关闭',
          detail: '开门、关门等事件是否播报会受这个开关影响。'
        })
        this.setData({ pendingSync: false })
      })
    } catch (error) {
      app.updateSceneCenter({
        voiceModuleEnabled: previousEnabled
      })
      this.setData({
        'speaker.moduleEnabled': previousEnabled
      })
      this.showPageFeedback({
        tone: 'warn',
        title: '语音模块更新失败',
        detail: error.message || '设备未确认语音模块状态，页面已回滚到上一次成功状态。'
      })
    }
    this.refreshPageState()
  },

  async adjustSpeakerVolume(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { step } = event.currentTarget.dataset
    const previousVolume = this.data.speaker.volume
    const nextVolume = Math.min(100, Math.max(10, this.data.speaker.volume + Number(step)))
    const app = getApp()
    app.updateSceneCenter({
      speakerVolume: nextVolume
    })
    this.setData({
      'speaker.volume': nextVolume
    })
    if (this.deferSyncWhenUnavailable({
      title: '播报音量已保存',
      offlineDetail: `${nextVolume}% 已保存在本地，连接后会继续同步。`,
      unauthorizedDetail: `${nextVolume}% 已保存在本地，待设备完成安全校验后会继续同步。`
    })) {
      return
    }

    try {
      await this.withActionBusy(async () => {
        await ble.sendCommand('speakerVolume', { volume: nextVolume })
        this.showPageFeedback({
          tone: 'success',
          title: '播报音量已更新',
          detail: `后续播报和提示音会按 ${nextVolume}% 音量执行。`
        })
        this.setData({ pendingSync: false })
      })
    } catch (error) {
      app.updateSceneCenter({
        speakerVolume: previousVolume
      })
      this.setData({
        'speaker.volume': previousVolume
      })
      this.showPageFeedback({
        tone: 'warn',
        title: '播报音量更新失败',
        detail: error.message || '设备未确认音量变更，页面已回滚到上一次成功状态。'
      })
    }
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
      this.setBroadcastMode('实时喊话', '拾音器实时外放')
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
      this.setBroadcastMode('车内喊话', '车内拾音器')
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
    if (enabled && this.data.broadcast.playerName === '未绑定播放器') {
      this.showPageFeedback({
        tone: 'warn',
        title: '请先绑定播放器',
        detail: '无麦 K 歌需要先绑定车载蓝牙播放器，再开启伴奏外放。'
      })
      return
    }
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

      this.setBroadcastMode(
        enabled ? '无麦K歌' : '待机',
        enabled ? '播放器伴奏' : '无外放',
        { karaokeOn: enabled }
      )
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

    await this.withActionBusy(async () => {
      await ble.sendCommand('speakerPlay', {
        preset: preset.name,
        source: 'preset'
      })
      this.setBroadcastMode('预置音效', preset.name)
      this.showPageFeedback({
        tone: 'success',
        title: `${preset.name} 正在播放`,
        detail: ''
      })
    })
    this.refreshPageState()
  },

  persistCustomSoundFile(filePath = '') {
    return new Promise((resolve) => {
      if (!filePath || typeof wx.saveFile !== 'function' || /^wxfile:\/\/usr\//.test(filePath)) {
        resolve(filePath)
        return
      }
      wx.saveFile({
        tempFilePath: filePath,
        success: (result) => resolve(result.savedFilePath || filePath),
        fail: () => resolve(filePath)
      })
    })
  },

  chooseCustomSoundFile(event) {
    const { id } = event.currentTarget.dataset
    const slot = this.data.customSoundSlots.find((item) => item.id === id)
    if (!slot) {
      return
    }

    const applyFile = (fileName, tempFilePath = '', fileSize = 0) => {
      const nextSlots = this.data.customSoundSlots.map((item) => (
        item.id === id
          ? Object.assign({}, item, {
            status: '本地就绪',
            fileName: fileName || '自定义音效文件',
            tempFilePath: tempFilePath || '',
            fileSize: Number(fileSize) || 0,
            transferred: false,
            transferredDeviceId: '',
            transferProgress: 0,
            checksum: ''
          })
          : item
      ))
      this.setData({ customSoundSlots: nextSlots })
      getApp().updateSceneCenter({ customSoundSlots: nextSlots })
      this.showPageFeedback({
        tone: 'success',
        title: '音效已选好',
        detail: '下一步上传到车盒'
      })
    }

    if (typeof wx.chooseMessageFile === 'function') {
      wx.chooseMessageFile({
        count: 1,
        type: 'file',
        extension: ['mp3', 'wav', 'aac', 'm4a'],
        success: async (result) => {
          const file = result.tempFiles && result.tempFiles[0]
          if (!file || !file.name) {
            this.showPageFeedback({
              tone: 'warn',
              title: '未选择音效文件',
              detail: `${slot.name} 未检测到可用文件，请重新选择后再上传。`
            })
            return
          }
          const fileSize = Number(file.size) || 0
          if (fileSize <= 0 || fileSize > MAX_CUSTOM_SOUND_FILE_SIZE) {
            this.showPageFeedback({
              tone: 'warn',
              title: fileSize > MAX_CUSTOM_SOUND_FILE_SIZE ? '音效文件过大' : '音效文件为空',
              detail: '请选择大小不超过 512 KB 的有效音频文件。'
            })
            return
          }
          if (utf8ByteLength(file.name) > 0xFF) {
            this.showPageFeedback({
              tone: 'warn',
              title: '音效文件名过长',
              detail: '文件名编码后不能超过 255 字节，请缩短文件名后重试。'
            })
            return
          }
          const savedFilePath = await this.persistCustomSoundFile(file.path)
          applyFile(file.name, savedFilePath, file.size)
        },
        fail: (error) => {
          if (/cancel/i.test(`${error && error.errMsg || ''}`)) {
            return
          }
          this.showPageFeedback({
            tone: 'warn',
            title: '选择文件失败',
            detail: ''
          })
        }
      })
      return
    }

    this.showPageFeedback({
      tone: 'warn',
      title: '当前环境不支持上传',
      detail: '请在支持文件选择能力的微信环境中重新上传自定义音效。'
    })
  },

  uploadCustomSound(event) {
    return this.chooseCustomSoundFile(event)
  },

  readSoundFile(filePath) {
    return new Promise((resolve, reject) => {
      if (!filePath || typeof wx.getFileSystemManager !== 'function') {
        reject(new Error('音效文件路径不可用'))
        return
      }
      wx.getFileSystemManager().readFile({
        filePath,
        success: (result) => resolve(result.data),
        fail: reject
      })
    })
  },

  getSoundFileDigest(filePath) {
    return new Promise((resolve) => {
      if (!filePath || typeof wx.getFileSystemManager !== 'function') {
        resolve('')
        return
      }
      wx.getFileSystemManager().getFileInfo({
        filePath,
        digestAlgorithm: 'md5',
        success: (result) => {
          const digest = String(result.digest || '').trim().toLowerCase()
          resolve(/^[0-9a-f]{32}$/.test(digest) ? digest : '')
        },
        fail: () => resolve('')
      })
    })
  },

  soundChunkToBase64(chunk) {
    if (typeof wx.arrayBufferToBase64 === 'function') {
      return wx.arrayBufferToBase64(chunk.buffer)
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(chunk).toString('base64')
    }
    throw new Error('当前环境不支持音频分片编码')
  },

  updateCustomSoundSlot(id, patch = {}, options = {}) {
    const rawSlots = this.data.customSoundSlots.map((item) => (
      item.id === id ? Object.assign({}, item, patch) : item
    ))
    const nextSlots = decorateCustomSoundSlots(rawSlots, this.data.connectedDeviceId)
    this.setData({ customSoundSlots: nextSlots })
    if (options.persist !== false) {
      getApp().updateSceneCenter({ customSoundSlots: nextSlots })
    }
    return nextSlots.find((item) => item.id === id) || null
  },

  async transferCustomSoundToDevice(slot) {
    if (!slot || !slot.tempFilePath) {
      throw new Error('请先选择本地音效文件')
    }
    const connectedDeviceId = `${ble.getBleStatus().deviceId || ''}`
    if (slot.transferred && connectedDeviceId && `${slot.transferredDeviceId || ''}` === connectedDeviceId) {
      return slot
    }
    if (Number(slot.fileSize) > MAX_CUSTOM_SOUND_FILE_SIZE) {
      throw new Error('音效文件不能超过 512 KB')
    }
    if (utf8ByteLength(slot.fileName) > 0xFF) {
      throw new Error('音效文件名编码后不能超过 255 字节')
    }

    this.updateCustomSoundSlot(slot.id, { status: '上传中', transferProgress: 0, transferred: false })
    try {
      const fileBuffer = await this.readSoundFile(slot.tempFilePath)
      const bytes = new Uint8Array(fileBuffer)
      if (!bytes.length) throw new Error('音效文件为空')
      if (bytes.length > MAX_CUSTOM_SOUND_FILE_SIZE) throw new Error('音效文件不能超过 512 KB')
      const checksum = await this.getSoundFileDigest(slot.tempFilePath)
      if (!checksum) throw new Error('无法计算音效文件校验值')
      const requestedChunkSize = 120

      const startResponse = await ble.sendCommand('dataStart', {
        fileName: slot.fileName,
        size: bytes.length,
        checksum,
        chunkSize: requestedChunkSize
      })
      const responsePayload = (startResponse && startResponse.payload) || {}
      const sessionId = Number(responsePayload.sessionId)
      const chunkSize = Number(responsePayload.chunkSize)
      if (!Number.isInteger(sessionId) || sessionId < 1 || sessionId > 0xFFFF) {
        throw new Error('车盒返回了无效的传输会话号')
      }
      if (!Number.isInteger(chunkSize) || chunkSize < MIN_SOUND_CHUNK_SIZE || chunkSize > MAX_SOUND_CHUNK_SIZE) {
        throw new Error('车盒返回了无效的音频分片大小')
      }

      let lastProgress = 0
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        const chunk = bytes.slice(offset, offset + chunkSize)
        await ble.sendCommand('dataChunk', {
          sessionId,
          offset,
          data: this.soundChunkToBase64(chunk)
        })
        const progress = Math.min(99, Math.round(((offset + chunk.length) / bytes.length) * 100))
        if (progress > lastProgress) {
          lastProgress = progress
          this.updateCustomSoundSlot(slot.id, {
            status: '上传中',
            transferProgress: progress
          }, { persist: false })
        }
      }

      await ble.sendCommand('dataFinish', {
        sessionId,
        size: bytes.length,
        checksum
      })

      return this.updateCustomSoundSlot(slot.id, {
        status: '车盒就绪',
        transferred: true,
        transferredDeviceId: connectedDeviceId,
        transferProgress: 100,
        fileSize: bytes.length,
        checksum
      })
    } catch (error) {
      this.updateCustomSoundSlot(slot.id, {
        status: '本地就绪',
        transferred: false,
        transferredDeviceId: '',
        transferProgress: 0
      })
      throw error
    }
  },

  async uploadSoundToDevice(event) {
    if (!this.ensureActionAvailable() || !this.ensureAuthorized()) {
      return
    }
    const { id } = event.currentTarget.dataset
    const slot = this.data.customSoundSlots.find((item) => item.id === id)
    if (!slot || !slot.tempFilePath) {
      this.showPageFeedback({ tone: 'warn', title: '请先选择音频', detail: '' })
      return
    }

    try {
      await this.withActionBusy(() => this.transferCustomSoundToDevice(slot))
      this.showPageFeedback({
        tone: 'success',
        title: '已上传到车盒',
        detail: '现在可以试听或应用到当前场景'
      })
    } catch (error) {
      this.showPageFeedback({
        tone: 'warn',
        title: '上传失败',
        detail: error.message || '请检查蓝牙连接后重试'
      })
    }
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

    if (!slot.tempFilePath) {
      this.showPageFeedback({
        tone: 'warn',
        title: '请先上传音效',
        detail: `${slot.name} 还没有可外放的音频文件。`
      })
      return
    }

    await this.withActionBusy(async () => {
      const transferredSlot = await this.transferCustomSoundToDevice(slot)
      await ble.sendCommand('speakerPlay', {
        preset: transferredSlot.name,
        source: 'custom',
        fileName: transferredSlot.fileName
      })
      this.setBroadcastMode('自定义音效', slot.name)
      this.showPageFeedback({
        tone: 'success',
        title: '自定义音效已开始外放',
        detail: `${slot.name} 正在播放，当前文件为 ${slot.fileName}。`
      })
    })
    this.refreshPageState()
  },

  async applySoundToCurrentScene(event) {
    if (!this.ensureActionAvailable()) {
      return
    }
    const { id, source } = event.currentTarget.dataset
    const template = this.getSelectedTemplate()
    if (!template) {
      this.showPageFeedback({ tone: 'warn', title: '请先选择播报场景', detail: '' })
      return
    }
    const customSlot = source === 'custom'
      ? this.data.customSoundSlots.find((item) => item.id === id)
      : null
    if (source === 'custom' && (!customSlot || !customSlot.tempFilePath)) {
      this.showPageFeedback({
        tone: 'warn',
        title: '请先选择音效文件',
        detail: ''
      })
      return
    }
    const preset = source === 'preset'
      ? this.data.presetSounds.find((item) => item.id === id)
      : null
    const soundMeta = source === 'preset' && preset
      ? Object.assign({ source: 'preset', fileName: '', status: '预置' }, preset)
      : getSoundMeta({ source, soundId: id }, this.data.customSoundSlots)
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

    if (!ble.getBleStatus().connected || !ble.isAuthorized()) {
      this.setData({ pendingSync: true, autoSyncTriggered: false })
      this.showPageFeedback({
        tone: 'info',
        title: `已用于${template.name}`,
        detail: '连接车盒后同步'
      })
      return
    }

    try {
      await this.withActionBusy(async () => {
        const transferredSlot = source === 'custom'
          ? await this.transferCustomSoundToDevice(customSlot)
          : null
        await ble.sendCommand('speakerTemplate', {
          templateId: template.id,
          templateName: template.name,
          enabled: template.enabled !== false
        })
        await ble.sendCommand('speakerSound', buildSpeakerSoundPayload(
          source,
          id,
          soundMeta.name,
          transferredSlot ? transferredSlot.fileName : soundMeta.fileName,
          template.id
        ))
      })
      this.setData({ pendingSync: false })
      this.showPageFeedback({
        tone: 'success',
        title: `已用于${template.name}`,
        detail: soundMeta.name
      })
    } catch (error) {
      this.setData({ pendingSync: true })
      this.showPageFeedback({
        tone: 'warn',
        title: '应用失败',
        detail: error.message || '请检查蓝牙连接后重试'
      })
    }
  },

  selectTemplateSound(event) {
    return this.applySoundToCurrentScene(event)
  },

  sendSoundToDevice(event) {
    return this.applySoundToCurrentScene(event)
  },

  async toggleMusicOut() {
    if (!this.ensureActionAvailable()) {
      return
    }
    if (!this.ensureAuthorized()) {
      return
    }

    const enabled = !this.data.broadcast.musicOutOn
    const app = getApp()
    const currentScene = app.getSceneCenterState() || {}
    const restoreAmbient = this.data.broadcast.musicRestoreAmbient || {
      ambientEnabled: currentScene.ambientEnabled !== false,
      ambientMode: normalizeAmbientMode(currentScene.ambientMode),
      selectedColor: currentScene.selectedColor || '冰蓝',
      ambientColorHex: normalizeAmbientColorHex(
        currentScene.selectedColor,
        currentScene.customAmbientColor && currentScene.customAmbientColor.hex
      ),
      ambientBrightness: Number(currentScene.ambientBrightness) || 80
    }

    try {
      await this.withActionBusy(async () => {
        if (enabled) {
          await ble.sendCommand('speakerPlay', {
            preset: '外放音乐',
            source: 'music'
          })
          try {
            await ble.sendCommand('ambientMode', {
              mode: '音乐律动',
              color: normalizeAmbientColorHex('星云青'),
              brightness: 80
            })
          } catch (error) {
            await ble.sendCommand('speakerStop').catch(() => {})
            throw error
          }
          app.updateSceneCenter({
            ambientMode: '音乐律动',
            selectedColor: '星云青',
            ambientBrightness: 80
          })
          this.setData({ 'broadcast.musicRestoreAmbient': restoreAmbient })
          this.setBroadcastMode('外放音乐', '外放音乐', { musicOutOn: true })
        } else {
          await ble.sendCommand('speakerStop')
          if (restoreAmbient.ambientEnabled) {
            await ble.sendCommand('ambientMode', {
              mode: normalizeAmbientMode(restoreAmbient.ambientMode),
              color: normalizeAmbientColorHex(
                restoreAmbient.ambientColorHex || restoreAmbient.selectedColor
              ),
              brightness: restoreAmbient.ambientBrightness
            })
          } else {
            await ble.sendCommand('ambientSwitch', { enabled: false })
          }
          app.updateSceneCenter(restoreAmbient)
          this.setData({ 'broadcast.musicRestoreAmbient': null })
          this.setBroadcastMode('待机', '无外放')
        }
        this.showPageFeedback({
          tone: 'success',
          title: enabled ? '音乐外放已开启' : '音乐外放已关闭',
          detail: enabled ? '氛围灯已自动切换为音乐律动模式。' : '外放已停止，氛围灯已恢复之前的设置。'
        })
      })
    } catch (error) {
      this.showPageFeedback({
        tone: 'warn',
        title: enabled ? '音乐外放开启失败' : '音乐外放关闭失败',
        detail: error.message || '控制模块未完整确认音乐与氛围灯联动。'
      })
    }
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

  async stopBroadcast() {
    if (!this.ensureActionAvailable()) {
      return
    }
    if (!this.ensureAuthorized()) {
      return
    }

    await this.withActionBusy(async () => {
      await ble.sendCommand('speakerStop')
      this.setBroadcastMode('待机', '无外放')
      this.showPageFeedback({
        tone: 'info',
        title: '语音外放已停止',
        detail: '当前语音外放通道已恢复空闲状态。'
      })
    })
    this.refreshPageState()
  }
})
