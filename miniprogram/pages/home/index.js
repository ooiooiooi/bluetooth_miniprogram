const { homeQuickActions } = require('../../utils/defaults')
const ble = require('../../utils/ble')

Page({
  vehicleStateUnsubscribe: null,
  discoveryPollingTimer: null,
  discoveryAutoStopTimer: null,
  discoveryWaitResolve: null,
  discoverySessionId: 0,
  refreshBleStatusTimer: null,
  bleInitializationPromise: null,
  feedbackTimer: null,
  actionVisualTimer: null,
  data: {
    themeMode: 'light',
    themeClass: 'theme-light',
    statusText: '蓝牙已连接，可正常控制',
    actionBusy: false,
    refreshBusy: false,
    nicknameEditing: false,
    menuRightReserve: 104,
    scanning: false,
    deviceDialogVisible: false,
    selectedDeviceId: '',
    deviceConnectingId: '',
    lastDevice: null,
    discoveredDevices: [],
    feedback: {
      visible: false,
      tone: 'info',
      title: '',
      detail: ''
    },
    health: {
      tone: 'warn',
      label: '待连接',
      rssiText: '-- dBm',
      modeText: '--',
      syncText: '--:--',
      detail: '请先连接设备'
    },
    recentEvents: [],
    connectionLogs: [],
    protocolDebug: {
      lastCommand: '--',
      txFrame: '--',
      rxFrame: '--'
    },
    overview: {
      readiness: '待连接',
      lockState: '状态未知',
      cabinState: '--',
      sceneState: '未同步'
    },
    connection: {
      stageText: '待连接',
      stageTone: 'dim',
      notifyText: '未订阅',
      notifyTone: 'dim',
      signalText: '-- dBm',
      serviceText: '--',
      channelText: '--',
      errorText: '无异常'
    },
    vehicle: {
      name: '',
      alias: '',
      avatarUrl: '',
      avatarText: '车',
      ownerName: '车主',
      coverImage: '',
      authorization: '待连接',
      connection: '蓝牙未连接',
      device: '未选择设备',
      lastSync: '--:--'
    },
    climate: {
      enabled: false,
      targetTemp: '--',
      cabinTemp: '--',
      mode: '未接入'
    },
    ambient: {
      enabled: false,
      mode: '未同步',
      color: '未同步',
      brightness: 0
    },
    speaker: {
      recent: '无',
      status: '未知',
      latency: '--'
    },
    sceneSummary: {
      ambientZone: '未同步',
      ambientColor: '未同步',
      ambientMode: '未同步',
      ambientBrightness: 0
    },
    keySummary: {
      bleCount: 0,
      nfcCount: 0,
      shareCount: 0,
      protection: '访客协议待接入',
      primary: '未绑定',
      bindingReady: false
    },
    heroVisual: {
      tone: 'idle',
      label: '状态未知',
      detail: '连接设备后读取状态',
      climateGlow: false,
      trunkOpen: false
    },
    actionVisual: {
      currentKey: '',
      lastCompletedKey: ''
    },
    quickActions: homeQuickActions
  },

  onLoad(options) {
    this.syncLayoutMetrics()
    if (options && options.shareId) {
      // 如果是通过分享卡片进入，重定向到专门的访客页面
      const target = encodeURIComponent(options.target || '访客')
      const period = encodeURIComponent(options.period || '今日有效')
      const vehicle = encodeURIComponent(options.vehicle || '车辆')
      const token = encodeURIComponent(options.token || '')
      const expiresAt = options.expiresAt || '0'
      const shareId = options.shareId
      
      wx.reLaunch({
        url: `/pages/guest/index?shareId=${shareId}&target=${target}&period=${period}&vehicle=${vehicle}&token=${token}&expiresAt=${expiresAt}`
      })
    }
  },

  onShow() {
    try {
      if (typeof this.getTabBar === 'function' && this.getTabBar()) {
        this.getTabBar().setData({ selected: 0 })
      }
      this.syncTheme()
      this.bindVehicleState()
      this.initializeBle()
      this.syncFeedback()
    } catch (error) {
      console.error('[HOME][startup] onShow failed', error)
      throw error
    }
  },

  onHide() {
    this.stopDiscoverySession({ silent: true })
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ visible: true })
    }
    this.unbindVehicleState()
    this.clearRefreshBleStatusTimer()
    this.clearFeedbackTimer()
    this.clearActionVisualTimer()
  },

  onUnload() {
    this.stopDiscoverySession({ silent: true })
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ visible: true })
    }
    this.unbindVehicleState()
    this.clearRefreshBleStatusTimer()
    this.clearFeedbackTimer()
    this.clearActionVisualTimer()
  },

  async onPullDownRefresh() {
    await this.runRefreshFlow({ source: 'pull' })
  },

  clearFeedbackTimer() {
    if (this.feedbackTimer) {
      clearTimeout(this.feedbackTimer)
      this.feedbackTimer = null
    }
  },

  clearActionVisualTimer() {
    if (this.actionVisualTimer) {
      clearTimeout(this.actionVisualTimer)
      this.actionVisualTimer = null
    }
  },

  clearRefreshBleStatusTimer() {
    if (this.refreshBleStatusTimer) {
      clearTimeout(this.refreshBleStatusTimer)
      this.refreshBleStatusTimer = null
    }
  },

  syncLayoutMetrics() {
    let windowWidth = 375
    try {
      const windowInfo = typeof wx.getWindowInfo === 'function'
        ? wx.getWindowInfo()
        : (typeof wx.getSystemInfoSync === 'function' ? wx.getSystemInfoSync() : {})
      windowWidth = Number(windowInfo.windowWidth) || windowWidth
    } catch (error) {
      windowWidth = 375
    }

    let menuRightReserve = 104
    try {
      if (typeof wx.getMenuButtonBoundingClientRect === 'function') {
        const menuRect = wx.getMenuButtonBoundingClientRect()
        if (menuRect && Number(menuRect.left) > 0) {
          menuRightReserve = Math.max(88, Math.ceil(windowWidth - Number(menuRect.left) + 12))
        }
      }
    } catch (error) {
      menuRightReserve = 104
    }
    this.setData({ menuRightReserve })
  },

  applyWechatProfile(profilePatch = {}) {
    const nextPatch = {}
    if (typeof profilePatch.nickName === 'string') {
      const nickname = `${profilePatch.nickName}`.trim().slice(0, 16)
      if (nickname) {
        nextPatch.nickname = nickname
      }
    }
    if (typeof profilePatch.avatarUrl === 'string' && profilePatch.avatarUrl) {
      nextPatch.avatarUrl = profilePatch.avatarUrl
    }
    if (!Object.keys(nextPatch).length) {
      return false
    }
    getApp().updateUserProfile(Object.assign(nextPatch, {
      wechatAuthStatus: 'granted',
      wechatAuthPrompted: true
    }))
    this.refreshBleStatus({ lightweight: true })
    return true
  },

  persistLocalImage(filePath = '') {
    return new Promise((resolve) => {
      if (!filePath || typeof wx.saveFile !== 'function' || !/^wxfile:\/\//.test(filePath)) {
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

  async handleChooseWechatAvatar(event) {
    const avatarUrl = event && event.detail && event.detail.avatarUrl
    if (!avatarUrl) {
      return
    }

    const savedAvatarUrl = await this.persistLocalImage(avatarUrl)
    const patch = { avatarUrl: savedAvatarUrl }
    this.applyWechatProfile(patch)
  },

  handleWechatNicknameInput(event) {
    const nickname = `${event && event.detail ? event.detail.value || '' : ''}`.trim()
    this._pendingNickname = nickname
    this.setData({ 'vehicle.ownerName': nickname || '' })
  },

  beginNicknameEdit() {
    this.setData({ nicknameEditing: true })
  },

  handleWechatNicknameBlur(event) {
    let nickname = `${event && event.detail ? event.detail.value || '' : ''}`.trim()
    if (!nickname && this._pendingNickname) {
      nickname = this._pendingNickname
    }
    if (!nickname) {
      this._pendingNickname = ''
      this.setData({ nicknameEditing: false })
      this.refreshBleStatus({ lightweight: true })
      return
    }
    const applied = this.applyWechatProfile({ nickName: nickname })
    if (!applied) {
      this.setData({ nicknameEditing: false })
      this.refreshBleStatus({ lightweight: true })
      return
    }
    this._pendingNickname = ''
    this.setData({ nicknameEditing: false })
  },

  uploadVehicleImage() {
    const hasCustomImage = !!this.data.vehicle.coverImage
    const selectImage = () => {
      const onPickSuccess = async (filePath) => {
        if (!filePath) {
          return
        }
        const savedFilePath = await this.persistLocalImage(filePath)
        getApp().updateUserProfile({ vehicleImage: savedFilePath })
        this.refreshBleStatus({ lightweight: true })
      }

      if (typeof wx.chooseMedia === 'function') {
        wx.chooseMedia({
          count: 1,
          mediaType: ['image'],
          success: (resultInfo) => {
            const file = resultInfo.tempFiles && resultInfo.tempFiles[0]
            onPickSuccess(file && file.tempFilePath)
          }
        })
        return
      }

      wx.chooseImage({
        count: 1,
        success: (resultInfo) => {
          const filePath = resultInfo.tempFilePaths && resultInfo.tempFilePaths[0]
          onPickSuccess(filePath)
        }
      })
    }

    if (!hasCustomImage) {
      selectImage()
      return
    }

    wx.showActionSheet({
      itemList: ['选择新图片', '恢复默认车图'],
      success: (result) => {
        if (result.tapIndex === 0) {
          selectImage()
          return
        }
        getApp().updateUserProfile({ vehicleImage: '' })
        this.refreshBleStatus({ lightweight: true })
      }
    })
  },

  scheduleBleStatusRefresh(options = {}) {
    const { delay = 80 } = options
    this.clearRefreshBleStatusTimer()
    this.refreshBleStatusTimer = setTimeout(() => {
      this.refreshBleStatusTimer = null
      this.refreshBleStatus(options)
    }, delay)
  },

  getSignalMeta(rssi) {
    if (typeof rssi !== 'number') {
      return {
        label: '信号未知',
        tone: 'dim',
        score: 0
      }
    }

    if (rssi >= -64) {
      return {
        label: '近距稳定',
        tone: 'good',
        score: 3
      }
    }

    if (rssi >= -75) {
      return {
        label: '可正常连接',
        tone: 'info',
        score: 2
      }
    }

    return {
      label: '偏弱，建议靠近',
      tone: 'warn',
      score: 1
    }
  },

  async runRefreshFlow(options = {}) {
    const { source = 'manual' } = options

    if (this.data.refreshBusy) {
      if (source === 'pull') {
        wx.stopPullDownRefresh()
      }
      return
    }

    this.setData({ refreshBusy: true })

    try {
      await this.initializeBle()

      if (!ble.getBleStatus().connected || !ble.getDiscoveredDevices().length) {
        await this.refreshDiscovery({
          silent: true,
          duration: 1600
        })
      } else {
        this.refreshBleStatus()
      }

    } catch (error) {
      this.showPageFeedback({
        tone: 'warn',
        title: '刷新未完成',
        detail: '请检查蓝牙权限、系统开关，稍后再试一次。'
      })
    } finally {
      this.setData({ refreshBusy: false })
      this.refreshBleStatus()
      if (source === 'pull') {
        wx.stopPullDownRefresh()
      }
    }
  },

  updateQuickActions(currentKey = this.data.actionVisual.currentKey, lastCompletedKey = this.data.actionVisual.lastCompletedKey) {
    const quickActions = homeQuickActions.map((item) => {
      return Object.assign({}, item, {
        active: false, // 取消状态关联
        busy: currentKey === item.key,
        completed: lastCompletedKey === item.key
      })
    })

    this.setData({ quickActions })
  },

  updateHeroVisual(vehicleState = {}) {
    const trunkOpen = !!vehicleState.trunkOpen
    const climateGlow = !!vehicleState.climateOn
    let tone = 'locked'
    let label = '闭锁中枢'
    let detail = '车身状态稳定'

    if (vehicleState.lockState === 'unlocked') {
      tone = 'unlocked'
      label = '授权已开启'
      detail = '车辆当前处于可进入状态'
    }

    if (climateGlow) {
      tone = 'climate'
      label = '座舱已唤醒'
      detail = `空调目标 ${vehicleState.targetTemp || this.data.climate.targetTemp}°C`
    }

    if (trunkOpen) {
      tone = 'trunk'
      label = '尾箱已开启'
      detail = '请确认后方安全距离'
    }

    this.setData({
      heroVisual: {
        tone,
        label,
        detail,
        climateGlow,
        trunkOpen
      }
    })
  },

  markActionComplete(key) {
    this.clearActionVisualTimer()
    this.setData({
      'actionVisual.currentKey': '',
      'actionVisual.lastCompletedKey': key
    })
    this.updateQuickActions('', key)
    this.actionVisualTimer = setTimeout(() => {
      this.setData({
        'actionVisual.lastCompletedKey': ''
      })
      this.updateQuickActions('', '')
    }, 1800)
  },

  syncFeedback() {
    const app = getApp()
    const feedback = app.consumeFeedback()
    if (!feedback) {
      this.setData({
        'feedback.visible': false
      })
      return
    }

    this.setData({
      feedback
    })
    this.clearFeedbackTimer()
    this.feedbackTimer = setTimeout(() => {
      this.setData({
        'feedback.visible': false
      })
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

  toggleThemeMode() {
    const nextMode = this.data.themeMode === 'dark' ? 'light' : 'dark'
    const nextUiState = getApp().setThemeMode(nextMode)
    this.setData({
      themeMode: nextUiState.themeMode,
      themeClass: `theme-${nextUiState.themeMode}`
    })
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ themeMode: nextUiState.themeMode })
    }
  },

  async initializeBle() {
    if (ble.getBleStatus().adapterReady) return true
    if (this.bleInitializationPromise) return this.bleInitializationPromise

    this.bleInitializationPromise = ble.initBle()
      .then(() => {
        return true
      })
      .catch((error) => {
        console.warn('[HOME][startup] initializeBle -> initBle failed', error)
        return false
      })
      .then((ready) => {
        this.refreshBleStatus()
        this.bleInitializationPromise = null
        return ready
      })
    return this.bleInitializationPromise
  },

  bindVehicleState() {
    if (this.vehicleStateUnsubscribe) {
      return
    }

    this.vehicleStateUnsubscribe = ble.subscribeVehicleState((packet) => {
      this.applyVehicleState(packet.vehicleState, packet.message)
      this.refreshBleStatus()
    })
    ble.emitCurrentVehicleState()
  },

  unbindVehicleState() {
    if (this.vehicleStateUnsubscribe) {
      this.vehicleStateUnsubscribe()
      this.vehicleStateUnsubscribe = null
    }
  },

  applyVehicleState(vehicleState = {}, message = '') {
    const statusText = message || this.buildStatusText(vehicleState)

    this.setData({
      statusText,
      'vehicle.authorization': vehicleState.authorization || '待连接',
      'climate.enabled': !!vehicleState.climateOn,
      'climate.targetTemp': vehicleState.targetTemp || this.data.climate.targetTemp,
      'climate.cabinTemp': vehicleState.cabinTemp || this.data.climate.cabinTemp,
      'ambient.enabled': !!vehicleState.ambientOn,
      'ambient.mode': vehicleState.ambientMode || this.data.ambient.mode,
      'ambient.color': vehicleState.ambientColor || this.data.ambient.color,
      'ambient.brightness': vehicleState.ambientBrightness || this.data.ambient.brightness,
      'speaker.status': vehicleState.speakerStatus || this.data.speaker.status,
      'speaker.recent': vehicleState.recentSpeakerPreset || this.data.speaker.recent,
      'speaker.latency': vehicleState.latency || this.data.speaker.latency
    })
    this.updateHeroVisual(vehicleState)
    this.updateQuickActions()
  },

  buildStatusText(vehicleState = {}) {
    if (!ble.getBleStatus().connected) {
      return '蓝牙适配器已就绪，请先连接设备'
    }

    const ambientText = vehicleState.ambientOn ? `氛围灯 ${vehicleState.ambientMode || '已开启'}` : '氛围灯未开启'
    const voiceText = vehicleState.voiceModuleEnabled ? '语音模块已开启' : '语音模块未开启'
    return `${ambientText}，${voiceText}`
  },

  refreshBleStatus(options = {}) {
    const { lightweight = false } = options
    const app = getApp()
    const profile = app.getUserProfile()
    const keyCenter = app.getKeyCenterState()
    const sceneCenter = app.getSceneCenterState()
    const bleStatus = ble.getBleStatus()
    const vehicleState = ble.getVehicleState()
    const discoveredDevices = ble.getDiscoveredDevices()
    const lastDevice = bleStatus.lastDevice || ble.getLastDevice()
    const connected = bleStatus.connected
    const rememberedSelectedId = lastDevice && discoveredDevices.some((item) => item.deviceId === lastDevice.deviceId)
      ? lastDevice.deviceId
      : ''
    const fallbackSelectedId = rememberedSelectedId || (connected
      ? bleStatus.deviceId
      : ((discoveredDevices[0] && discoveredDevices[0].deviceId) || ''))
    const selectedDeviceId = discoveredDevices.some((item) => item.deviceId === this.data.selectedDeviceId)
      ? this.data.selectedDeviceId
      : fallbackSelectedId
    const activeDevice = discoveredDevices.find((item) => item.deviceId === (bleStatus.connected ? bleStatus.deviceId : selectedDeviceId))
    const serviceTail = bleStatus.serviceId ? bleStatus.serviceId.slice(-8) : '--'
    const channelTail = bleStatus.notifyCharacteristicId ? bleStatus.notifyCharacteristicId.slice(-8) : '--'
    const health = ble.getConnectionHealth()
    const lockState = vehicleState.lockState === 'unlocked' ? '已开锁' : '已闭锁'
    const displayDevices = discoveredDevices.map((item, index) => {
      const signalMeta = this.getSignalMeta(item.RSSI)
      const recommended = !!item.isVehicleCandidate || !!(lastDevice && lastDevice.deviceId === item.deviceId)
      const isSelected = item.deviceId === selectedDeviceId
      const isConnectedDevice = connected && item.deviceId === bleStatus.deviceId
      const isConnectingDevice = item.deviceId === this.data.deviceConnectingId
      const isLastDevice = !!(lastDevice && lastDevice.deviceId === item.deviceId)
      return Object.assign({}, item, {
        signalLabel: signalMeta.label,
        signalTone: signalMeta.tone,
        recommended,
        isLastDevice,
        primaryTag: item.isVehicleCandidate
          ? '车盒候选'
          : (isLastDevice ? '最近连接' : ''),
        badgeText: isConnectedDevice
          ? '已连接'
          : (isConnectingDevice ? '连接中...' : (isSelected ? '已选中' : `${item.RSSI || '--'} dBm`)),
        badgeTone: isConnectedDevice || isSelected ? 'good' : (isConnectingDevice ? 'warn' : 'dim')
      })
    })
    const statusText = connected
      ? this.buildStatusText(vehicleState)
      : bleStatus.adapterReady
        ? '蓝牙适配器已就绪，请先连接设备'
        : '蓝牙不可用，请检查权限或系统开关'
    const bindingReady = ble.hasBindingCredentials()
    const authorized = ble.isAuthorized()
    const bleKeyCount = bindingReady
      ? keyCenter.keyList.filter((item) => item.type === 'BLE' && item.status === '已激活').length
      : 0
    const nfcKeyCount = 0
    const shareCount = 0
    const primarySummary = !bindingReady
      ? '暂未绑定车盒'
      : (!connected ? '本机凭证已保存' : (authorized ? `主钥匙可用 · ${lockState}` : '连接后等待鉴权'))

    const dataPatch = {
      themeMode: app.getUiState().themeMode || 'light',
      themeClass: `theme-${app.getUiState().themeMode || 'light'}`,
      scanning: bleStatus.scanning,
      selectedDeviceId,
      lastDevice,
      discoveredDevices: displayDevices,
      health,
      'overview.readiness': connected ? '蓝牙已连接' : (bleStatus.adapterReady ? '待连接' : '蓝牙未就绪'),
      'overview.lockState': lockState,
      'overview.cabinState': connected && typeof vehicleState.cabinTemp === 'number' ? `${vehicleState.cabinTemp}°C` : '未接入',
      'overview.sceneState': connected
        ? `${vehicleState.ambientMode || '未知模式'} · ${vehicleState.ambientZone || '未知分区'}`
        : '未同步',
      'ambient.enabled': typeof vehicleState.ambientOn === 'boolean'
        ? vehicleState.ambientOn
        : (typeof sceneCenter.ambientEnabled === 'boolean' ? sceneCenter.ambientEnabled : this.data.ambient.enabled),
      'sceneSummary.ambientZone': vehicleState.ambientZone || sceneCenter.ambientZone || this.data.sceneSummary.ambientZone,
      'sceneSummary.ambientColor': vehicleState.ambientColor || sceneCenter.selectedColor || this.data.sceneSummary.ambientColor,
      'sceneSummary.ambientMode': vehicleState.ambientMode || sceneCenter.ambientMode || this.data.sceneSummary.ambientMode,
      'sceneSummary.ambientBrightness': typeof vehicleState.ambientBrightness === 'number'
        ? vehicleState.ambientBrightness
        : (sceneCenter.ambientBrightness || this.data.sceneSummary.ambientBrightness),
      'keySummary.bleCount': bleKeyCount,
      'keySummary.nfcCount': nfcKeyCount,
      'keySummary.shareCount': shareCount,
      'keySummary.protection': '访客协议待接入',
      'keySummary.primary': primarySummary,
      'keySummary.bindingReady': bindingReady,
      statusText,
      'connection.stageText': connected ? '蓝牙已连接' : (this.data.actionBusy ? '连接中' : (bleStatus.adapterReady ? '待连接' : '蓝牙未就绪')),
      'connection.stageTone': connected ? 'good' : (this.data.actionBusy ? 'warn' : 'dim'),
      'connection.notifyText': bleStatus.notifyEnabled ? '已订阅' : '未订阅',
      'connection.notifyTone': bleStatus.notifyEnabled ? 'good' : 'dim',
      'connection.signalText': activeDevice && typeof activeDevice.RSSI === 'number' ? `${activeDevice.RSSI} dBm` : '-- dBm',
      'connection.serviceText': serviceTail,
      'connection.channelText': channelTail,
      'connection.errorText': bleStatus.lastError || '无异常',
      'connection.deviceId': bleStatus.deviceId || '',
      'vehicle.authorization': vehicleState.authorization || (connected ? '待鉴权' : '待连接'),
      'vehicle.connection': connected ? '蓝牙已连接' : '蓝牙未连接',
      'vehicle.device': bleStatus.deviceName || '未选择设备',
      'vehicle.lastSync': bleStatus.lastSync || '--:--',
      'vehicle.name': profile.vehicleName || this.data.vehicle.name,
      'vehicle.alias': `${profile.nickname || '车主'}的座驾`,
      'vehicle.ownerName': profile.nickname || '车主',
      'vehicle.avatarUrl': profile.avatarUrl || '',
      'vehicle.avatarText': profile.avatarText || `${profile.nickname || '车主'}`.slice(0, 1),
      'vehicle.coverImage': profile.vehicleImage || ''
    }

    if (!lightweight) {
      const protocolDebug = ble.getProtocolDebugSnapshot()
      const txPacket = protocolDebug.lastTxPacket
      const rxPacket = protocolDebug.lastRxPacket
      dataPatch.recentEvents = ble.getRecentVehicleEvents()
      dataPatch.connectionLogs = ble.getConnectionLogs()
      dataPatch['protocolDebug.lastCommand'] = (txPacket && txPacket.command) || '--'
      dataPatch['protocolDebug.txFrame'] = txPacket ? JSON.stringify(txPacket) : '--'
      dataPatch['protocolDebug.rxFrame'] = rxPacket ? JSON.stringify(rxPacket) : '--'
    }

    this.setData(dataPatch)
    this.updateHeroVisual(vehicleState)
    this.updateQuickActions()
  },

  async handleConnectAction() {
    const bleStatus = ble.getBleStatus()

    if (bleStatus.connected) {
      await ble.disconnectDevice()
      this.refreshBleStatus()
      this.showPageFeedback({
        tone: 'info',
        title: '蓝牙已断开',
        detail: '你可以重新选择设备，或使用快速重连。'
      })
      return
    }

    this.openDeviceDialog()
  },

  async quickReconnect() {
    const lastDevice = ble.getLastDevice()

    if (!lastDevice || !lastDevice.deviceId) {
      this.showPageFeedback({
        tone: 'warn',
        title: '暂无最近设备',
        detail: '先完成一次成功连接后，首页会记住最近设备。'
      })
      return
    }

    this.setData({
      selectedDeviceId: lastDevice.deviceId,
      actionBusy: true
    })
    this.refreshBleStatus()

    try {
      await this.startDiscoverySession({ duration: 1800 })
      const devices = ble.getDiscoveredDevices()
      const target = devices.find((item) => item.deviceId === lastDevice.deviceId)

      if (!target) {
        this.showPageFeedback({
          tone: 'warn',
          title: '未发现最近设备',
          detail: '请靠近车盒并重新搜索，确认设备已上电。'
        })
        return
      }

      await ble.connectDevice({
        deviceId: target.deviceId,
        name: target.name
      })
      this.showPageFeedback({
        tone: 'success',
        title: '蓝牙已重连',
        detail: `当前设备 ${target.name} 已重新连接。`
      })
    } catch (error) {
      this.showPageFeedback({
        tone: 'warn',
        title: '快速重连失败',
        detail: '可以打开设备选择弹层，手动挑选附近设备。'
      })
    } finally {
      await this.stopDiscoverySession({ silent: true })
      this.setData({ actionBusy: false })
      this.refreshBleStatus()
    }
  },

  copyDebugPayload(event) {
    const { type } = event.currentTarget.dataset
    const content = type === 'rx' ? this.data.protocolDebug.rxFrame : this.data.protocolDebug.txFrame

    if (!content || content === '--') {
      wx.showToast({
        title: '暂无可复制内容',
        icon: 'none'
      })
      return
    }

    wx.setClipboardData({
      data: content,
      success: () => {
        wx.showToast({
          title: '已复制到剪贴板',
          icon: 'none'
        })
      }
    })
  },

  clearConnectionLogs() {
    ble.clearConnectionLogs()
    this.refreshBleStatus()
    wx.showToast({
      title: '日志已清空',
      icon: 'none'
    })
  },

  openDeviceDialog() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ visible: false })
    }
    // 1. 先立刻弹出 UI，不阻塞渲染
    this.setData({
      deviceDialogVisible: true
    }, () => {
      // 2. 在 UI 渲染完成后的下一个事件循环再启动繁重的蓝牙扫描逻辑
      setTimeout(() => {
        this.refreshDiscovery({
          silent: true,
          keepDialogVisible: true,
          duration: 3200
        })
      }, 100)
    })
  },

  closeDeviceDialog() {
    this.stopDiscoverySession({ silent: true })
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ visible: true })
    }
    this.setData({
      deviceDialogVisible: false,
      deviceConnectingId: ''
    })
    this.refreshBleStatus()
  },

  async selectDevice(event) {
    const { deviceId } = event.currentTarget.dataset
    this.setData({
      selectedDeviceId: deviceId,
      deviceConnectingId: ''
    })
    this.refreshBleStatus()
    
    // 直接调用连接逻辑
    await this.confirmSelectedDevice()
  },

  async confirmSelectedDevice() {
    const { selectedDeviceId } = this.data
    const devices = ble.getDiscoveredDevices()
    const target = devices.find((item) => item.deviceId === selectedDeviceId)

    if (!target) {
      this.showPageFeedback({
        tone: 'warn',
        title: '请先选择设备',
        detail: '当前已发现设备列表中还没有选中项。'
      })
      return
    }

    this.setData({
      actionBusy: true,
      deviceConnectingId: target.deviceId
    })
    this.refreshBleStatus()

    try {
      // iOS 和开发者工具在扫描期间直接建立 GATT 连接容易失败。
      await this.stopDiscoverySession({ silent: true })
      await ble.connectDevice({
        deviceId: target.deviceId,
        name: target.name
      })
      if (typeof this.getTabBar === 'function' && this.getTabBar()) {
        this.getTabBar().setData({ visible: true })
      }
      this.setData({
        deviceDialogVisible: false
      })
      const authorized = ble.isAuthorized()
      this.showPageFeedback({
        tone: authorized ? 'success' : 'info',
        title: authorized ? '蓝牙已连接' : '蓝牙通道已连接',
        detail: authorized
          ? `${target.name} 已连接并通过鉴权，可以继续下发控车指令。`
          : `${target.name} 的服务和通知通道已就绪；请先完成车盒绑定和鉴权，再执行控车操作。`
      })
    } catch (error) {
      const currentError = ble.getBleStatus().lastError
      this.showPageFeedback({
        tone: 'warn',
        title: '连接失败，请重试',
        detail: currentError || (error && (error.message || error.errMsg)) || '建议重新搜索后再连接，或检查蓝牙权限。'
      })
    } finally {
      await this.stopDiscoverySession({ silent: true })
      this.setData({
        actionBusy: false,
        deviceConnectingId: ''
      })
      this.refreshBleStatus()
    }
  },

  async refreshDiscovery(options = {}) {
    const { silent = false, duration = 2600 } = options
    let discoverySession = null
    this.setData({ actionBusy: true })
    this.refreshBleStatus()

    try {
      discoverySession = await this.startDiscoverySession({ duration })
    } catch (error) {
      if (!silent) {
        this.showPageFeedback({
          tone: 'warn',
          title: '刷新失败',
          detail: '请检查蓝牙是否开启，或稍后再次尝试。'
        })
      }
    } finally {
      await this.stopDiscoverySession({
        silent: true,
        sessionId: discoverySession && discoverySession.sessionId
      })
      this.setData({
        actionBusy: !!this.data.deviceConnectingId
      })
      this.refreshBleStatus()
    }
  },

  clearDiscoveryTimers() {
    if (this.discoveryPollingTimer) {
      clearInterval(this.discoveryPollingTimer)
      this.discoveryPollingTimer = null
    }

    if (this.discoveryAutoStopTimer) {
      clearTimeout(this.discoveryAutoStopTimer)
      this.discoveryAutoStopTimer = null
    }
    if (this.discoveryWaitResolve) {
      const resolve = this.discoveryWaitResolve
      this.discoveryWaitResolve = null
      resolve()
    }
  },

  async startDiscoverySession(options = {}) {
    const { duration = 2600 } = options
    this.clearDiscoveryTimers()
    const sessionId = this.discoverySessionId + 1
    this.discoverySessionId = sessionId
    const adapterReady = await this.initializeBle()
    if (sessionId !== this.discoverySessionId) {
      return { sessionId, cancelled: true }
    }
    if (!adapterReady) {
      throw new Error(ble.getBleStatus().lastError || '蓝牙适配器初始化失败')
    }
    await ble.startDiscovery()
    if (sessionId !== this.discoverySessionId) {
      try {
        await ble.stopDiscovery()
      } catch (error) {
        // The session was already cancelled; there is no UI error to surface.
      }
      return { sessionId, cancelled: true }
    }
    this.refreshBleStatus()
    this.discoveryPollingTimer = setInterval(() => {
      if (sessionId !== this.discoverySessionId) return
      this.scheduleBleStatusRefresh({
        delay: 0,
        lightweight: true
      })
    }, 1200)

    if (duration > 0) {
      await new Promise((resolve) => {
        this.discoveryWaitResolve = resolve
        this.discoveryAutoStopTimer = setTimeout(() => {
          this.discoveryAutoStopTimer = null
          this.discoveryWaitResolve = null
          resolve()
        }, duration)
      })
    }
    return {
      sessionId,
      cancelled: sessionId !== this.discoverySessionId
    }
  },

  async stopDiscoverySession(options = {}) {
    const { silent = false, sessionId = null } = options
    if (sessionId !== null && sessionId !== this.discoverySessionId) {
      return
    }
    this.discoverySessionId += 1
    this.clearDiscoveryTimers()
    try {
      await ble.stopDiscovery()
    } catch (error) {
      if (!silent) {
        console.warn('stopDiscoverySession failed', error)
      }
    }
  },

  confirmSensitiveAction(key, label) {
    const promptMap = {
      unlock: {
        title: '确认开锁',
        content: '请确认车辆周边安全后再执行开锁。'
      },
      lock: {
        title: '确认闭锁',
        content: '请确认车门已关闭，再执行闭锁。'
      },
      trunk: {
        title: '确认尾箱操作',
        content: '请确认尾箱后方留有安全距离。'
      }
    }

    const prompt = promptMap[key]
    if (!prompt) {
      return Promise.resolve(true)
    }

    return new Promise((resolve) => {
      wx.showModal({
        title: prompt.title,
        content: prompt.content,
        confirmText: label,
        success: (result) => resolve(!!result.confirm),
        fail: () => resolve(false)
      })
    })
  },

  openDeviceManager() {
    this.handleConnectAction()
  },

  openSceneTab() {
    this.navigateToTab('/pages/scene/index')
  },

  openKeyTab() {
    this.navigateToTab('/pages/key/index')
  },

  openVoiceTab() {
    this.navigateToTab('/pages/mine/index')
  },

  navigateToTab(url) {
    if (this.data.deviceDialogVisible) {
      this.setData({
        deviceDialogVisible: false
      })
    }
    this.stopDiscoverySession({ silent: true })
    wx.switchTab({ url })
  },

  noop() {},

  toggleAmbientLight() {
    const bleStatus = ble.getBleStatus()
    if (!bleStatus.connected) {
      this.showPageFeedback({
        tone: 'warn',
        title: '请先连接蓝牙设备',
        detail: '连接成功后，才能控制氛围灯开关。'
      })
      return
    }

    if (ble.getVehicleState().authorization !== '已授权') {
      this.showPageFeedback({
        tone: 'warn',
        title: '设备未鉴权',
        detail: '正在等待设备安全校验，请稍后再试。'
      })
      return
    }

    const currentEnabled = !!this.data.ambient.enabled
    const nextEnabled = !currentEnabled

    // 乐观更新 UI
    this.setData({
      'ambient.enabled': nextEnabled
    })

    ble.sendCommand('ambient.switch', { enabled: nextEnabled })
      .then(() => {
        this.showPageFeedback({
          tone: 'success',
          title: `氛围灯已${nextEnabled ? '开启' : '关闭'}`,
          detail: '指令已成功下发至设备。'
        })
      })
      .catch((error) => {
        // 如果发送失败，把开关状态回滚回去
        this.setData({
          'ambient.enabled': currentEnabled
        })
        this.showPageFeedback({
          tone: 'warn',
          title: '发送失败',
          detail: error.message || '请检查蓝牙连接状态。'
        })
      })
  },



  async handleQuickAction(event) {
    const { key, label } = event.currentTarget.dataset
    if (!key) {
      return
    }

    const bleStatus = ble.getBleStatus()
    if (!bleStatus.connected) {
      this.showPageFeedback({
        tone: 'warn',
        title: '请先连接蓝牙设备',
        detail: '连接成功后，才能发送控车指令。'
      })
      return
    }

    if (ble.getVehicleState().authorization !== '已授权') {
      this.showPageFeedback({
        tone: 'warn',
        title: '设备未鉴权',
        detail: '正在等待设备安全校验，无法下发指令。'
      })
      return
    }

    const confirmed = await this.confirmSensitiveAction(key, label)
    if (!confirmed) {
      return
    }

    this.setData({
      'actionVisual.currentKey': key
    })
    this.updateQuickActions()

    ble.sendCommand(key)
      .then(() => {
        this.markActionComplete(key)
        this.showPageFeedback({
          tone: 'success',
          title: `${label}指令已发送`,
          detail: '指令已成功下发至设备。'
        })
      })
      .catch((error) => {
        this.setData({
          'actionVisual.currentKey': ''
        })
        this.updateQuickActions()
        this.showPageFeedback({
          tone: 'warn',
          title: '发送失败',
          detail: error.message || '请检查蓝牙连接状态。'
        })
      })
  },

})
