const {
  clone,
  defaultBleKeyConfig,
  normalizeBleKeyConfig
} = require('../../utils/defaults')
const ble = require('../../utils/ble')

const DEFAULT_PAIRING_SECRET = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'

const KEY_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'BLE', label: 'BLE' },
  { id: 'NFC', label: 'NFC' },
  { id: 'pending', label: '未激活' }
]

const KEY_CAPABILITIES = {
  bleBinding: true,
  nfcBinding: false,
  guestShare: false,
  deviceUnbind: false
}

function buildKeyStatistics(keyList = [], shareRecords = []) {
  return {
    active: keyList.filter((item) => item.status === '已激活' || item.status === '已绑定').length,
    shared: shareRecords.filter((item) => item.status !== '已撤销' && item.controlReady).length,
    ble: keyList.filter((item) => item.type === 'BLE').length,
    nfc: keyList.filter((item) => item.type === 'NFC').length
  }
}

function filterKeyList(keyList = [], filterId = 'all') {
  if (filterId === 'all') {
    return keyList
  }

  if (filterId === 'pending') {
    return keyList.filter((item) => item.status.indexOf('未激活') !== -1)
  }

  return keyList.filter((item) => item.type === filterId)
}

function normalizeShareTarget(value = '') {
  return value.trim().replace(/\s+/g, ' ')
}

function getShareExpiresAt(period, now = Date.now()) {
  if (period === '永久有效') return 0
  if (period === '48 小时') return now + (48 * 60 * 60 * 1000)
  const endOfToday = new Date(now)
  endOfToday.setHours(23, 59, 59, 999)
  return endOfToday.getTime()
}

function createShareToken() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`.toUpperCase()
}

const CONFIG_NUMBER_RULES = {
  unlockPulseMs: { label: '开锁点动时间', min: 100, max: 3000 },
  unlockRepeatIntervalMs: { label: '开锁重复间隔', min: 0, max: 10000 },
  unlockRepeatCount: { label: '开锁重复次数', min: 0, max: 10 },
  lockPulseMs: { label: '关锁点动时间', min: 100, max: 3000 },
  lockRepeatIntervalMs: { label: '关锁重复间隔', min: 0, max: 10000 },
  lockRepeatCount: { label: '关锁重复次数', min: 0, max: 10 },
  lockActionDelayMs: { label: '关锁动作延时', min: 0, max: 10000 }
}

const PROXIMITY_CONFIG_FIELDS = [
  'proximityUnlockEnabled',
  'unlockPulseMs',
  'unlockRepeatIntervalMs',
  'unlockRepeatCount',
  'lockPulseMs',
  'lockRepeatIntervalMs',
  'lockRepeatCount',
  'lockActionDelayMs',
  'connectionDistance',
  'unlockDistance',
  'lockDistance'
]

function getConfigSyncLabel(config = {}) {
  if (config.syncStatus === 'syncing') return '正在同步到车盒'
  if (config.syncStatus === 'synced') return '已同步到车盒'
  if (config.syncStatus === 'unsupported') return '本机已保存 · 车盒待升级'
  return config.updatedAt ? '本机已保存 · 待连接同步' : '使用推荐默认值'
}

function buildProximityPayload(config = {}) {
  return PROXIMITY_CONFIG_FIELDS.reduce((payload, field) => {
    payload[field] = config[field]
    return payload
  }, {})
}

function validateConfigForm(form = {}) {
  const nextConfig = Object.assign({}, form)
  const numberFields = Object.keys(CONFIG_NUMBER_RULES)
  for (let index = 0; index < numberFields.length; index += 1) {
    const field = numberFields[index]
    const rule = CONFIG_NUMBER_RULES[field]
    const rawValue = `${form[field] === undefined ? '' : form[field]}`.trim()
    const value = Number(rawValue)
    if (!rawValue || !Number.isInteger(value) || value < rule.min || value > rule.max) {
      return { ok: false, message: `${rule.label}请输入 ${rule.min} - ${rule.max} 的整数` }
    }
    nextConfig[field] = value
  }

  nextConfig.connectionDistance = Number(form.connectionDistance)
  nextConfig.unlockDistance = Number(form.unlockDistance)
  nextConfig.lockDistance = Number(form.lockDistance)
  if (nextConfig.lockDistance < nextConfig.unlockDistance + 5) {
    return { ok: false, message: '关锁距离需至少比开锁距离大 5，避免车辆在临界位置反复开关锁' }
  }
  if (nextConfig.unlockRepeatCount > 0 && nextConfig.unlockRepeatIntervalMs < 100) {
    return { ok: false, message: '启用开锁重复动作时，重复间隔不能小于 100ms' }
  }
  if (nextConfig.lockRepeatCount > 0 && nextConfig.lockRepeatIntervalMs < 100) {
    return { ok: false, message: '启用关锁重复动作时，重复间隔不能小于 100ms' }
  }
  return { ok: true, config: normalizeBleKeyConfig(nextConfig) }
}

Page({
  vehicleStateUnsubscribe: null,
  feedbackTimer: null,

  data: {
    themeMode: 'light',
    themeClass: 'theme-light',
    capabilities: KEY_CAPABILITIES,
    keyFilters: KEY_FILTERS,
    activeFilter: 'all',
    keyList: [],
    filteredKeyList: [],
    shareRecords: [],
    safety: {
      safeCode: '协议待接入',
      emergencyMode: false,
      shareProtection: '协议待接入'
    },
    feedback: {
      visible: false,
      tone: 'info',
      title: '',
      detail: ''
    },
    selectedKey: null,
    editingShareRecord: null,
    activeShareRecord: null,
    dialogVisible: false,
    dialogMode: 'detail',
    selectedKeyActionLabel: '立即激活',
    shareForm: {
      target: '新访客',
      period: '永久有效'
    },
    bindForm: {
      secret: DEFAULT_PAIRING_SECRET
    },
    configKeyName: '',
    configForm: normalizeBleKeyConfig(defaultBleKeyConfig),
    configAdvancedOpen: false,
    configSaving: false,
    configSyncLabel: '使用推荐默认值',
    activityFeed: [
      { id: 'feed-init', title: '钥匙中心已准备就绪', time: '刚刚' }
    ],
    connection: {
      stage: '蓝牙未连接',
      device: '未选择设备',
      lockState: '待连接'
    },
    health: {
      label: '待连接',
      detail: '请先连接设备'
    },
    statistics: {
      active: 0,
      shared: 0,
      ble: 0,
      nfc: 0
    }
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 1 })
    }
    this.syncTheme()
    this.bindVehicleState()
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

    this.setData({ feedback })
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

  bindVehicleState() {
    if (this.vehicleStateUnsubscribe) {
      return
    }

    this.vehicleStateUnsubscribe = ble.subscribeVehicleState(() => {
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

  refreshPageState() {
    const app = getApp()
    const bleStatus = ble.getBleStatus()
    const vehicleState = ble.getVehicleState()
    let keyCenter = app.getKeyCenterState()
    if (ble.isAuthorized() && ble.hasBindingCredentials()) {
      const connectedKey = keyCenter.keyList.find((item) => (
        item.type === 'BLE' && (!item.deviceId || item.deviceId === bleStatus.deviceId)
      ))
      if (connectedKey && connectedKey.status !== '已激活') {
        app.updateKeyStatus(connectedKey.id, '已激活')
        keyCenter = app.getKeyCenterState()
      }
    }
    const filteredKeyList = filterKeyList(keyCenter.keyList, this.data.activeFilter)
    const statistics = buildKeyStatistics(keyCenter.keyList, keyCenter.shareRecords)

    this.setData({
      themeMode: app.getUiState().themeMode || 'light',
      themeClass: `theme-${app.getUiState().themeMode || 'light'}`,
      keyList: keyCenter.keyList,
      filteredKeyList,
      shareRecords: keyCenter.shareRecords,
      activityFeed: keyCenter.activityFeed,
      safety: keyCenter.safety,
      'connection.stage': bleStatus.connected ? '蓝牙已连接' : '待连接',
      'connection.device': bleStatus.deviceName || '未选择设备',
      'connection.lockState': vehicleState.lockState === 'unlocked' ? '当前车辆已开锁' : '当前车辆已闭锁',
      health: ble.getConnectionHealth(),
      statistics
    })
  },

  appendFeed(title) {
    const app = getApp()
    this.setData({
      activityFeed: app.pushKeyActivity(title)
    })
  },

  openKeyDetail(event) {
    const { id } = event.currentTarget.dataset
    const selectedKey = this.data.keyList.find((item) => `${item.id}` === `${id}`) || null
    this.setData({
      selectedKey,
      dialogVisible: !!selectedKey,
      dialogMode: 'detail',
      selectedKeyActionLabel: selectedKey && selectedKey.type === 'BLE'
        ? '绑定状态只读'
        : (selectedKey && selectedKey.status.indexOf('已') === 0 ? '改为未激活' : '立即激活')
    })
  },

  openKeyConfig(event) {
    const eventId = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.id
      : ''
    const selectedKey = eventId
      ? this.data.keyList.find((item) => `${item.id}` === `${eventId}`)
      : this.data.selectedKey
    this.openKeyConfigForKey(selectedKey)
  },

  openKeyConfigForKey(selectedKey) {
    if (!selectedKey || selectedKey.type !== 'BLE') {
      this.showPageFeedback({
        tone: 'warn',
        title: '请选择蓝牙钥匙',
        detail: '靠近开锁参数仅适用于已经绑定的 BLE 主钥匙。'
      })
      return
    }
    const configForm = normalizeBleKeyConfig(selectedKey.config)
    this.setData({
      selectedKey: Object.assign({}, selectedKey, { config: configForm }),
      dialogVisible: true,
      dialogMode: 'config',
      configKeyName: selectedKey.name || '我的主钥匙 (手机)',
      configForm,
      configAdvancedOpen: !!configForm.advancedEnabled,
      configSaving: false,
      configSyncLabel: getConfigSyncLabel(configForm)
    })
  },

  closeDialog() {
    this.setData({
      dialogVisible: false,
      dialogMode: 'detail',
      editingShareRecord: null,
      activeShareRecord: null,
      bindForm: {
        secret: DEFAULT_PAIRING_SECRET
      },
      configSaving: false
    })
  },

  updateBindSecret(event) {
    const value = (event.detail.value || '').toUpperCase().replace(/[^0-9A-F]/g, '').slice(0, 32)
    this.setData({
      'bindForm.secret': value
    })
  },

  updateConfigKeyName(event) {
    this.setData({
      configKeyName: `${event.detail.value || ''}`.slice(0, 16)
    })
  },

  updateConfigSwitch(event) {
    this.setData({
      'configForm.proximityUnlockEnabled': !!event.detail.value
    })
  },

  updateConfigNumber(event) {
    const field = event.currentTarget.dataset.field
    if (!CONFIG_NUMBER_RULES[field]) return
    const value = `${event.detail.value || ''}`.replace(/[^0-9]/g, '').slice(0, 5)
    this.setData({
      [`configForm.${field}`]: value
    })
  },

  updateConfigSlider(event) {
    const field = event.currentTarget.dataset.field
    if (!['connectionDistance', 'unlockDistance', 'lockDistance'].includes(field)) return
    this.setData({
      [`configForm.${field}`]: Number(event.detail.value)
    })
  },

  toggleConfigAdvanced() {
    const configAdvancedOpen = !this.data.configAdvancedOpen
    this.setData({
      configAdvancedOpen,
      'configForm.advancedEnabled': configAdvancedOpen
    })
  },

  resetKeyConfig() {
    const configForm = normalizeBleKeyConfig(defaultBleKeyConfig)
    this.setData({
      configForm,
      configAdvancedOpen: false,
      configSyncLabel: '已恢复推荐值 · 尚未保存'
    })
  },

  showKeyConfigHelp() {
    wx.showModal({
      title: '参数说明',
      content: '连接距离决定手机开始维持蓝牙通道的范围；开锁距离应小于关锁距离，并至少保留 5 档回差，避免在临界位置反复开关锁。点动和延时参数必须按车盒接线与车型实测调整。',
      showCancel: false,
      confirmText: '知道了'
    })
  },

  showSafeCodeDialog() {
    this.setData({
      dialogVisible: true,
      dialogMode: 'safe-code',
      selectedKey: null
    })
  },

  openShareDialog(event) {
    if (!KEY_CAPABILITIES.guestShare) {
      this.showUnsupportedFeature('访客钥匙')
      return
    }
    const selectedKey = event && event.currentTarget && event.currentTarget.dataset && event.currentTarget.dataset.id
      ? this.data.keyList.find((item) => `${item.id}` === `${event.currentTarget.dataset.id}`) || this.data.keyList[0] || null
      : (this.data.selectedKey || this.data.keyList[0] || null)

    this.setData({
      dialogVisible: true,
      dialogMode: 'share',
      selectedKey,
      activeShareRecord: null,
      selectedKeyActionLabel: selectedKey && selectedKey.status.indexOf('已') === 0 ? '改为未激活' : '立即激活',
      shareForm: {
        target: selectedKey && selectedKey.owner !== '当前账号' ? selectedKey.owner : '新访客',
        period: '永久有效'
      }
    })
  },

  addKey(type = 'BLE') {
    if (type === 'BLE') {
      this.bindConnectedDevice()
      return null
    }
    this.showUnsupportedFeature('NFC 绑定')
    return null
  },

  createShareRecord() {
    if (!KEY_CAPABILITIES.guestShare) {
      this.showUnsupportedFeature('访客钥匙')
      return
    }
    const app = getApp()
    const selectedKey = this.data.selectedKey || this.data.keyList[0]
    if (!selectedKey) {
      this.showPageFeedback({
        tone: 'warn',
        title: '暂无可分享钥匙',
        detail: '请先添加钥匙，或从现有列表中选择一把钥匙。'
      })
      return
    }

    const shareForm = clone(this.data.shareForm)
    const target = normalizeShareTarget(shareForm.target)
    const period = shareForm.period || '今日有效'
    if (!target) {
      this.showPageFeedback({
        tone: 'warn',
        title: '请填写授权对象',
        detail: '保存分享前，请先输入访客名称或联系人备注。'
      })
      return
    }

    const duplicatedShare = this.data.shareRecords.find((item) => item.target === target && item.period === period && item.name.indexOf(selectedKey.name) !== -1)
    if (duplicatedShare) {
      this.showPageFeedback({
        tone: 'info',
        title: '已存在相同分享',
        detail: `${target} 当前已经有一条 ${period} 的授权记录。`
      })
      return
    }

    const createdAt = Date.now()
    const shareItem = app.createShareRecord({
      name: `${selectedKey.name} 共享授权`,
      keyId: selectedKey.id,
      keyName: selectedKey.name,
      target,
      period,
      status: '有效',
      createdAt,
      expiresAt: getShareExpiresAt(period, createdAt),
      shareToken: createShareToken()
    })
    this.setData({
      dialogVisible: true,
      dialogMode: 'share-success',
      activeShareRecord: shareItem,
      editingShareRecord: null
    })
    this.appendFeed(`已创建 ${selectedKey.name} 分享授权`)
    this.refreshPageState()
  },

  openShareEditDialog(event) {
    const { id } = event.currentTarget.dataset
    const editingShareRecord = this.data.shareRecords.find((item) => `${item.id}` === `${id}`) || null
    if (!editingShareRecord) {
      return
    }

    this.setData({
      dialogVisible: true,
      dialogMode: 'share-edit',
      editingShareRecord,
      shareForm: {
        target: editingShareRecord.target || '新访客',
        period: editingShareRecord.period || '永久有效'
      }
    })
  },

  updateShareRecord() {
    const app = getApp()
    const editingShareRecord = this.data.editingShareRecord
    if (!editingShareRecord) {
      return
    }

    const shareForm = clone(this.data.shareForm)
    const target = normalizeShareTarget(shareForm.target)
    const period = shareForm.period || editingShareRecord.period
    if (!target) {
      this.showPageFeedback({
        tone: 'warn',
        title: '请填写授权对象',
        detail: '保存前请先补全访客名称，避免后续无法区分授权记录。'
      })
      return
    }

    app.updateShareRecord(editingShareRecord.id, {
      target,
      period,
      status: '有效',
      expiresAt: getShareExpiresAt(period)
    })
    this.setData({
      dialogVisible: false,
      dialogMode: 'detail',
      editingShareRecord: null
    })
    this.appendFeed(`已更新 ${editingShareRecord.name} 有效期`)
    this.refreshPageState()
    this.showPageFeedback({
      tone: 'success',
      title: '分享记录已更新',
      detail: '授权对象和有效期已同步调整。'
    })
  },

  revokeShareRecord() {
    const app = getApp()
    const editingShareRecord = this.data.editingShareRecord
    if (!editingShareRecord) return

    app.updateShareRecord(editingShareRecord.id, {
      status: '已撤销',
      revokedAt: Date.now()
    })
    this.setData({
      dialogVisible: false,
      dialogMode: 'detail',
      editingShareRecord: null,
      activeShareRecord: null
    })
    this.appendFeed(`已撤销 ${editingShareRecord.name}`)
    this.refreshPageState()
    this.showPageFeedback({
      tone: 'info',
      title: '本地分享记录已撤销',
      detail: '该记录从未下发到车盒，仅保留撤销状态供本机查看。'
    })
  },

  refreshSafeCode() {
    this.closeDialog()
    this.showUnsupportedFeature('安全码')
  },

  toggleEmergencyMode() {
    this.showUnsupportedFeature('紧急授权')
  },

  showUnsupportedFeature(feature) {
    this.showPageFeedback({
      tone: 'info',
      title: `${feature}待协议接入`,
      detail: `当前车盒协议尚未定义${feature}指令，客户端不会伪造成功状态。`
    })
  },

  setFilter(event) {
    const { filter } = event.currentTarget.dataset
    this.setData({
      activeFilter: filter,
      filteredKeyList: filterKeyList(this.data.keyList, filter)
    })
  },

  updateShareTarget(event) {
    this.setData({
      'shareForm.target': event.detail.value.slice(0, 16)
    })
  },

  chooseSharePeriod(event) {
    const { period } = event.currentTarget.dataset
    this.setData({
      'shareForm.period': period
    })
  },

  toggleSelectedKeyStatus() {
    const app = getApp()
    const selectedKey = this.data.selectedKey
    if (!selectedKey) {
      return
    }

    if (selectedKey.type === 'BLE') {
      this.showPageFeedback({
        tone: 'warn',
        title: 'BLE 钥匙状态不可手动切换',
        detail: '蓝牙钥匙激活状态必须以绑定和鉴权结果为准，请使用绑定车盒流程更新状态。'
      })
      return
    }

    const nextStatus = selectedKey.status.indexOf('已') === 0 ? '未激活' : '已激活'
    app.updateKeyStatus(selectedKey.id, nextStatus)
    this.setData({
      selectedKey: Object.assign({}, selectedKey, { status: nextStatus }),
      dialogVisible: false,
      selectedKeyActionLabel: nextStatus.indexOf('已') === 0 ? '改为未激活' : '立即激活'
    })
    this.appendFeed(`${selectedKey.name} 已切换为${nextStatus}`)
    this.refreshPageState()
    this.showPageFeedback({
      tone: 'success',
      title: '钥匙状态已更新',
      detail: `${selectedKey.name} 当前状态为 ${nextStatus}。`
    })
  },

  saveKeyConfig() {
    const selectedKey = this.data.selectedKey
    if (!selectedKey || selectedKey.type !== 'BLE' || this.data.configSaving) return

    const keyName = `${this.data.configKeyName || ''}`.trim()
    if (!keyName) {
      this.showPageFeedback({
        tone: 'warn',
        title: '请填写钥匙名称',
        detail: '钥匙名称用于区分本机绑定记录，不能为空。'
      })
      return
    }

    const validation = validateConfigForm(this.data.configForm)
    if (!validation.ok) {
      this.showPageFeedback({
        tone: 'warn',
        title: '配置参数有误',
        detail: validation.message
      })
      return
    }

    const app = getApp()
    const now = Date.now()
    const pendingConfig = Object.assign({}, validation.config, {
      advancedEnabled: this.data.configAdvancedOpen,
      syncStatus: 'pending',
      updatedAt: now,
      syncedAt: 0
    })
    let updatedKey = app.updateKeyConfig(selectedKey.id, {
      name: keyName,
      config: pendingConfig
    })
    if (!updatedKey) {
      this.showPageFeedback({
        tone: 'warn',
        title: '钥匙记录不存在',
        detail: '本机钥匙可能已被删除，请关闭弹窗后刷新页面。'
      })
      return
    }

    const bleStatus = ble.getBleStatus()
    if (!bleStatus.connected || !bleStatus.notifyEnabled || !ble.isAuthorized()) {
      this.setData({
        selectedKey: updatedKey,
        configForm: pendingConfig,
        configSyncLabel: getConfigSyncLabel(pendingConfig)
      })
      this.refreshPageState()
      this.showPageFeedback({
        tone: 'info',
        title: '配置已保存到本机',
        detail: '车盒连接并完成鉴权后，再次保存即可同步到设备。'
      })
      return
    }

    const syncingConfig = Object.assign({}, pendingConfig, { syncStatus: 'syncing' })
    updatedKey = app.updateKeyConfig(selectedKey.id, { name: keyName, config: syncingConfig })
    this.setData({
      selectedKey: updatedKey,
      configForm: syncingConfig,
      configSaving: true,
      configSyncLabel: getConfigSyncLabel(syncingConfig)
    })

    ble.sendCommand('proximity.config', buildProximityPayload(syncingConfig)).then((result) => {
      const deviceConfig = normalizeBleKeyConfig(Object.assign({}, syncingConfig, result.payload || {}, {
        syncStatus: 'synced',
        updatedAt: now,
        syncedAt: Date.now()
      }))
      const syncedKey = app.updateKeyConfig(selectedKey.id, { name: keyName, config: deviceConfig })
      this.setData({
        selectedKey: syncedKey,
        configForm: deviceConfig,
        configSaving: false,
        configSyncLabel: getConfigSyncLabel(deviceConfig)
      })
      this.refreshPageState()
      this.appendFeed(`${keyName} 配置已同步到车盒`)
      this.showPageFeedback({
        tone: 'success',
        title: '钥匙配置已生效',
        detail: '车盒已确认靠近开锁、距离与点动参数。'
      })
    }).catch((error) => {
      const errorMessage = error && error.message ? error.message : ''
      const unsupported = (error && error.code === 2) || errorMessage.indexOf('不支持') !== -1
      const fallbackConfig = Object.assign({}, pendingConfig, {
        syncStatus: unsupported ? 'unsupported' : 'pending'
      })
      const fallbackKey = app.updateKeyConfig(selectedKey.id, { name: keyName, config: fallbackConfig })
      this.setData({
        selectedKey: fallbackKey,
        configForm: fallbackConfig,
        configSaving: false,
        configSyncLabel: getConfigSyncLabel(fallbackConfig)
      })
      this.refreshPageState()
      this.showPageFeedback({
        tone: unsupported ? 'info' : 'warn',
        title: unsupported ? '本机已保存，车盒待升级' : '本机已保存，同步失败',
        detail: unsupported
          ? '当前车盒固件未实现 proximity.config，升级固件后可再次同步。'
          : (errorMessage || '请确认蓝牙连接和鉴权状态后重试。')
      })
    })
  },

  removeSelectedKey() {
    const selectedKey = this.data.selectedKey
    if (!selectedKey) {
      return
    }

    wx.showModal({
      title: '删除本机钥匙',
      content: selectedKey.type === 'BLE'
        ? '将清除本机配对密钥和绑定令牌。车盒端解绑仍需通过车盒恢复配对。'
        : '将从本机删除这条钥匙记录。',
      confirmText: '确认删除',
      confirmColor: '#D9485F',
      success: (result) => {
        if (!result.confirm) return
        const app = getApp()
        if (selectedKey.type === 'BLE') {
          ble.clearBindingCredentials()
          if (ble.getBleStatus().connected) ble.disconnectDevice().catch(() => {})
        }
        app.removeKey(selectedKey.id)
        this.setData({
          selectedKey: null,
          dialogVisible: false,
          dialogMode: 'detail'
        })
        this.appendFeed(`${selectedKey.name} 已从钥匙中心移除`)
        this.refreshPageState()
        this.showPageFeedback({
          tone: 'info',
          title: '本机钥匙已删除',
          detail: selectedKey.type === 'BLE'
            ? '本机密钥与令牌已清除；车盒端解绑需恢复配对。'
            : `${selectedKey.name} 已从当前账号移除。`
        })
      }
    })
  },

  noop() {},

  buildBindPayload(bleStatus = {}) {
    return {
      deviceId: bleStatus.deviceId || '',
      deviceName: bleStatus.deviceName || ''
    }
  },

  openBindDialog() {
    const bleStatus = ble.getBleStatus()
    this.setData({
      dialogVisible: true,
      dialogMode: 'bind',
      selectedKey: null,
      editingShareRecord: null,
      activeShareRecord: null,
      bindForm: {
        secret: DEFAULT_PAIRING_SECRET
      },
      'connection.device': bleStatus.deviceName || '未选择设备'
    })
  },

  bindConnectedDevice() {
    const bleStatus = ble.getBleStatus()

    if (!bleStatus.connected || !bleStatus.deviceId) {
      this.showPageFeedback({
        tone: 'warn',
        title: '请先连接设备',
        detail: '蓝牙连接成功后，才可以下发绑定指令。'
      })
      return
    }

    if (this.data.keyList.some((item) => item.type === 'BLE') && ble.hasBindingCredentials()) {
      this.showPageFeedback({
        tone: 'warn',
        title: '已绑定主钥匙',
        detail: '当前账号已经绑定了车盒，无需重复绑定。'
      })
      return
    }

    this.openBindDialog()
  },

  scanToBindDevice() {
    this.bindConnectedDevice()
  },

  confirmBindDialog() {
    const bleStatus = ble.getBleStatus()
    const secret = this.data.bindForm.secret
    try {
      ble.setDeviceSecretHex(secret)
      this.setData({ dialogVisible: false, dialogMode: 'detail' })
      this.executeAuthBind(this.buildBindPayload(bleStatus))
    } catch (error) {
      this.showPageFeedback({
        tone: 'warn',
        title: '配对密钥无效',
        detail: error.message
      })
    }
  },

  executeAuthBind(bindPayload) {
    const app = getApp()
    const bleStatus = ble.getBleStatus()
    let bindingCommitted = false
    let boundKeyId = ''

    if (!bleStatus.connected || !bleStatus.deviceId || !bleStatus.notifyEnabled || !bleStatus.writeCharacteristicId) {
      this.showPageFeedback({
        tone: 'warn',
        title: '蓝牙通道未就绪',
        detail: '请断开当前设备，重新连接带 FFE0 服务的车盒设备后再绑定。'
      })
      return
    }

    wx.showLoading({ title: '正在绑定设备...', mask: true })

    ble.requestAuthChallenge('bind').then((challengePayload) => {
      if (!challengePayload.pairingReady) {
        throw new Error('设备未进入本地配对窗口，请先在车盒上触发配对操作')
      }

      return ble.sendCommand('auth.bind', ble.buildChallengeProofPayload('bind', challengePayload, bindPayload))
    }).then((result) => {
      const vehicleDelta = result && result.vehicleDelta ? result.vehicleDelta : {}
      const masterToken = ble.setMasterToken(vehicleDelta.masterToken)
      bindingCommitted = true

      const existingBleKey = app.getKeyCenterState().keyList.find((item) => item.type === 'BLE')
      if (existingBleKey) {
        app.updateKeyConfig(existingBleKey.id, {
          deviceId: bleStatus.deviceId,
          deviceName: bleStatus.deviceName
        })
        app.updateKeyStatus(existingBleKey.id, '待鉴权')
        boundKeyId = existingBleKey.id
      } else {
        const pendingKey = app.addKey({
          type: 'BLE',
          name: '我的主钥匙 (手机)',
          owner: '主车主',
          status: '待鉴权',
          deviceId: bleStatus.deviceId,
          deviceName: bleStatus.deviceName,
          config: normalizeBleKeyConfig(defaultBleKeyConfig)
        })
        boundKeyId = pendingKey.id
      }

      return ble.requestAuthChallenge('login').then((challengePayload) => {
        return ble.sendCommand('auth.login', ble.buildChallengeProofPayload('login', challengePayload, {
          token: masterToken
        }))
      })
    }).then(() => {
      app.updateKeyStatus(boundKeyId, '已激活')
      const boundKey = app.getKeyCenterState().keyList.find((item) => `${item.id}` === `${boundKeyId}`)
      wx.hideLoading()
      this.refreshPageState()
      this.openKeyConfigForKey(boundKey)
      this.showPageFeedback({
        tone: 'success',
        title: '设备绑定成功',
        detail: '主钥匙已生成，请继续确认靠近开锁与点动参数。'
      })
    }).catch((err) => {
      wx.hideLoading()
      if (!bindingCommitted) {
        ble.clearBindingCredentials()
      }
      this.refreshPageState()
      this.showPageFeedback({
        tone: 'warn',
        title: bindingCommitted ? '绑定已保存，鉴权未完成' : '绑定失败',
        detail: bindingCommitted
          ? '车盒已保存主钥匙，请保持当前凭证并重新连接，系统会再次尝试登录。'
          : (err.message || '连接设备超时或校验失败，请重试。')
      })
    })
  },

  handleAction(event) {
    const { title } = event.currentTarget.dataset

    if (title === '添加 BLE') {
      this.bindConnectedDevice()
      return
    }

    if (title === '添加 NFC') {
      this.showUnsupportedFeature('NFC 绑定')
      return
    }

    if (title === '分享钥匙') {
      this.showUnsupportedFeature('访客钥匙')
      return
    }

    if (title === '安全码') {
      this.showSafeCodeDialog()
      return
    }
  },

  onShareAppMessage(options = {}) {
    return {
      title: '我的智能车盒',
      path: '/pages/home/index'
    }
  }
})
