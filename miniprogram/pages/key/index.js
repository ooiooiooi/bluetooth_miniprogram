const { clone } = require('../../utils/mock')
const ble = require('../../utils/ble')

const KEY_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'BLE', label: 'BLE' },
  { id: 'NFC', label: 'NFC' },
  { id: 'pending', label: '待激活' }
]

function buildKeyStatistics(keyList = [], shareRecords = []) {
  return {
    active: keyList.length,
    shared: shareRecords.length,
    ble: keyList.filter((item) => item.type === 'BLE').length,
    nfc: keyList.filter((item) => item.type === 'NFC').length
  }
}

function filterKeyList(keyList = [], filterId = 'all') {
  if (filterId === 'all') {
    return keyList
  }

  if (filterId === 'pending') {
    return keyList.filter((item) => item.status.indexOf('待') !== -1)
  }

  return keyList.filter((item) => item.type === filterId)
}

function normalizeShareTarget(value = '') {
  return value.trim().replace(/\s+/g, ' ')
}

Page({
  vehicleStateUnsubscribe: null,
  feedbackTimer: null,

  data: {
    themeMode: 'light',
    themeClass: 'theme-light',
    keyFilters: KEY_FILTERS,
    activeFilter: 'all',
    keyList: [],
    filteredKeyList: [],
    shareRecords: [],
    safety: {
      safeCode: '已设置',
      emergencyMode: false,
      shareProtection: '已开启'
    },
    feedback: {
      visible: false,
      tone: 'info',
      title: '',
      detail: ''
    },
    selectedKey: null,
    editingShareRecord: null,
    dialogVisible: false,
    dialogMode: 'detail',
    selectedKeyActionLabel: '立即激活',
    shareForm: {
      target: '新访客',
      period: '永久有效'
    },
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
    const keyCenter = app.getKeyCenterState()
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
      selectedKeyActionLabel: selectedKey && selectedKey.status.indexOf('已') === 0 ? '改为待激活' : '立即激活'
    })
  },

  closeDialog() {
    this.setData({
      dialogVisible: false,
      dialogMode: 'detail',
      editingShareRecord: null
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
    const selectedKey = event && event.currentTarget && event.currentTarget.dataset && event.currentTarget.dataset.id
      ? this.data.keyList.find((item) => `${item.id}` === `${event.currentTarget.dataset.id}`) || this.data.keyList[0] || null
      : (this.data.selectedKey || this.data.keyList[0] || null)

    this.setData({
      dialogVisible: true,
      dialogMode: 'share',
      selectedKey,
      selectedKeyActionLabel: selectedKey && selectedKey.status.indexOf('已') === 0 ? '改为待激活' : '立即激活',
      shareForm: {
        target: selectedKey && selectedKey.owner !== '当前账号' ? selectedKey.owner : '新访客',
        period: '永久有效'
      }
    })
  },

  addKey(type = 'BLE') {
    const app = getApp()
    const createdKey = app.addKey({
      name: `${type === 'BLE' ? '临时 BLE 钥匙' : '备用 NFC'} ${this.data.keyList.length + 1}`,
      type,
      owner: '当前账号',
      status: type === 'BLE' ? '待激活' : '已绑定'
    })
    this.appendFeed(`已添加 ${createdKey.name}`)
    this.refreshPageState()
    this.showPageFeedback({
      tone: 'success',
      title: type === 'BLE' ? '已添加 BLE 钥匙' : '已添加 NFC 钥匙',
      detail: `${createdKey.name} 已加入钥匙中心。`
    })
  },

  createShareRecord() {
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
    const period = shareForm.period || '待生效'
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

    const shareItem = app.createShareRecord({
      name: `${selectedKey.name} 共享授权`,
      target,
      period
    })
    this.setData({ dialogVisible: false })
    this.appendFeed(`已创建 ${selectedKey.name} 分享授权`)
    this.refreshPageState()
    
    // 引导用户使用右上角转发
    wx.showModal({
      title: '分享已创建',
      content: `已为 ${shareItem.target} 创建 ${period} 的授权记录。点击右上角 [...] 将此钥匙通过微信发送给好友。`,
      confirmText: '去分享',
      showCancel: false
    })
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
      period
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

  refreshSafeCode() {
    const app = getApp()
    const nextSafety = app.updateSafetyState({
      safeCode: '刚刚已确认',
      shareProtection: '已开启'
    })
    this.setData({
      safety: nextSafety,
      dialogVisible: false
    })
    this.appendFeed('安全码已重新确认')
    this.showPageFeedback({
      tone: 'info',
      title: '安全码状态已更新',
      detail: '当前钥匙分享与高风险操作仍会走安全码保护。'
    })
  },

  toggleEmergencyMode() {
    const app = getApp()
    const nextSafety = app.updateSafetyState({
      emergencyMode: !this.data.safety.emergencyMode
    })
    this.setData({ safety: nextSafety })
    this.appendFeed(nextSafety.emergencyMode ? '已开启紧急授权模式' : '已关闭紧急授权模式')
    this.showPageFeedback({
      tone: nextSafety.emergencyMode ? 'warn' : 'info',
      title: nextSafety.emergencyMode ? '紧急授权模式已开启' : '紧急授权模式已关闭',
      detail: nextSafety.emergencyMode
        ? '当前会保留临时授权入口，建议尽快回到常规分享流程。'
        : '钥匙中心已恢复常规授权管理模式。'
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

    const nextStatus = selectedKey.status.indexOf('已') === 0 ? '待激活' : '已激活'
    app.updateKeyStatus(selectedKey.id, nextStatus)
    this.setData({
      selectedKey: Object.assign({}, selectedKey, { status: nextStatus }),
      dialogVisible: false,
      selectedKeyActionLabel: nextStatus.indexOf('已') === 0 ? '改为待激活' : '立即激活'
    })
    this.appendFeed(`${selectedKey.name} 已切换为${nextStatus}`)
    this.refreshPageState()
    this.showPageFeedback({
      tone: 'success',
      title: '钥匙状态已更新',
      detail: `${selectedKey.name} 当前状态为 ${nextStatus}。`
    })
  },

  removeSelectedKey() {
    const app = getApp()
    const selectedKey = this.data.selectedKey
    if (!selectedKey) {
      return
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
      title: '钥匙已删除',
      detail: `${selectedKey.name} 已从当前账号的钥匙列表中移除。`
    })
  },

  noop() {},

  scanToBindDevice() {
    wx.scanCode({
      onlyFromCamera: false,
      scanType: ['qrCode'],
      success: (res) => {
        const result = res.result || ''
        if (result.includes('mock-key') || result.includes('bluetooth')) {
          this.executeAuthBind(result)
        } else {
          this.showPageFeedback({
            tone: 'warn',
            title: '无效二维码',
            detail: '请扫描随车附带的专属绑定二维码。'
          })
        }
      },
      fail: () => {
        // scan cancelled or failed
      }
    })
  },

  executeAuthBind(qrContent) {
    wx.showLoading({ title: '正在绑定设备...', mask: true })
    const app = getApp()
    const bleStatus = ble.getBleStatus()

    if (!bleStatus.connected || !bleStatus.deviceId) {
      wx.hideLoading()
      this.showPageFeedback({
        tone: 'warn',
        title: '请先连接设备',
        detail: '完成蓝牙连接后，再扫描绑定二维码。'
      })
      return
    }

    ble.sendCommand('auth.bind', { key: qrContent }).then((result) => {
      const vehicleDelta = result && result.vehicleDelta ? result.vehicleDelta : {}
      const storage = typeof wx !== 'undefined' ? wx : null
      if (storage && vehicleDelta.masterToken && typeof storage.setStorageSync === 'function') {
        storage.setStorageSync('bluetoothMini.masterToken', vehicleDelta.masterToken)
      }

      if (!storage || !vehicleDelta.masterToken) {
        throw new Error('设备未返回绑定凭证')
      }

      return ble.sendCommand('auth.login', {
        token: vehicleDelta.masterToken,
        timestamp: Date.now()
      })
    }).then(() => {
      app.addKey({
        type: 'BLE',
        name: '我的主钥匙 (手机)',
        owner: '主车主',
        status: '已激活'
      })
      wx.hideLoading()
      this.refreshPageState()
      this.showPageFeedback({
        tone: 'success',
        title: '设备绑定成功',
        detail: '主钥匙已生成，现在可以控制车辆了。'
      })
    }).catch((err) => {
      wx.hideLoading()
      this.showPageFeedback({
        tone: 'warn',
        title: '绑定失败',
        detail: err.message || '连接设备超时或校验失败，请重试。'
      })
    })
  },

  handleAction(event) {
    const { title } = event.currentTarget.dataset

    if (title === '添加 BLE') {
      if (this.data.keyList.some(k => k.type === 'BLE')) {
        this.showPageFeedback({
          tone: 'warn',
          title: '已绑定主钥匙',
          detail: '当前账号已经绑定了车盒，无需重复添加。'
        })
        return
      }
      this.addKey('BLE')
      return
    }

    if (title === '添加 NFC') {
      this.addKey('NFC')
      return
    }

    if (title === '分享钥匙') {
      this.openShareDialog()
      return
    }

    if (title === '安全码') {
      this.showSafeCodeDialog()
      return
    }
  },

  onShareAppMessage() {
    const profile = this.data.profile
    const latestShare = this.data.shareRecords[0] // 取最近生成的一条分享记录作为分享内容

    if (!latestShare) {
      return {
        title: '我的智能车盒',
        path: '/pages/home/index'
      }
    }

    return {
      title: `${profile.nickname} 分享了一把临时钥匙给您`,
      path: `/pages/home/index?shareId=${latestShare.id}&target=${encodeURIComponent(latestShare.target)}&period=${encodeURIComponent(latestShare.period)}&vehicle=${encodeURIComponent(profile.vehicleName)}`,
      imageUrl: '' // 可以配置一张带有车辆或者钥匙图案的封面图
    }
  }
})
