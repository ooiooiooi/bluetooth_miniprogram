const ble = require('../../utils/ble')

Page({
  vehicleStateUnsubscribe: null,
  discoveryAutoStopTimer: null,
  discoveryPollingTimer: null,
  discoveryWaitResolve: null,
  discoverySessionId: 0,
  
  data: {
    guestInfo: {
      target: '访客',
      period: '今日有效',
      shareId: '',
      token: '',
      expiresAt: 0
    },
    grantValid: false,
    grantRecognized: false,
    grantExpired: false,
    protocolSupported: false,
    vehicleName: '车辆',
    statusText: '待连接',
    connected: false,
    
    deviceDialogVisible: false,
    actionBusy: false,
    scanning: false,
    discoveredDevices: [],
    selectedDeviceId: '',
    
    connection: {
      stageText: '待连接',
      stageTone: 'dim'
    },
    heroVisual: {
      tone: 'locked'
    },
    
    feedback: {
      visible: false,
      tone: 'info',
      title: '',
      detail: ''
    }
  },

  onLoad(options) {
    if (options) {
      const expiresAt = Number(options.expiresAt || 0)
      const token = decodeURIComponent(options.token || '')
      const grantExpired = !!expiresAt && expiresAt <= Date.now()
      const grantRecognized = !!options.shareId && !!token && !grantExpired
      this.setData({
        guestInfo: {
          target: decodeURIComponent(options.target || '访客'),
          period: decodeURIComponent(options.period || '今日有效'),
          shareId: options.shareId || '',
          token,
          expiresAt
        },
        grantValid: false,
        grantRecognized,
        grantExpired,
        vehicleName: decodeURIComponent(options.vehicle || '车辆')
      })
    }
  },

  onShow() {
    this.bindVehicleState()
    this.refreshBleStatus()
  },

  onHide() {
    this.stopDiscoverySession({ silent: true })
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ visible: true })
    }
    this.unbindVehicleState()
  },

  onUnload() {
    this.stopDiscoverySession({ silent: true })
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ visible: true })
    }
    this.unbindVehicleState()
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
    const lockState = vehicleState.lockState === 'unlocked' ? '已开锁' : '已闭锁'
    const statusText = message || (ble.getBleStatus().connected ? `蓝牙已连接 · ${lockState}` : '待连接')
    
    let tone = 'locked'
    if (vehicleState.lockState === 'unlocked') {
      tone = 'unlocked'
    }

    this.setData({
      statusText,
      'heroVisual.tone': tone
    })
  },

  refreshBleStatus() {
    const bleStatus = ble.getBleStatus()
    const connected = bleStatus.connected
    const lastDevice = typeof ble.getLastDevice === 'function' ? ble.getLastDevice() : null
    const discoveredDevices = ble.getDiscoveredDevices().map((item) => {
      const isLastDevice = !!(lastDevice && lastDevice.deviceId === item.deviceId)
      return Object.assign({}, item, {
        isLastDevice,
        selectable: !!item.isVehicleCandidate || isLastDevice
      })
    })
    const selectedDeviceId = discoveredDevices.some((item) => item.deviceId === this.data.selectedDeviceId && item.selectable)
      ? this.data.selectedDeviceId
      : ((discoveredDevices.find((item) => item.selectable) || {}).deviceId || '')
    
    this.setData({
      connected,
      discoveredDevices,
      selectedDeviceId,
      scanning: !!bleStatus.scanning,
      'connection.stageText': connected ? '蓝牙已连接' : (this.data.actionBusy ? '连接中' : (bleStatus.adapterReady ? '待连接' : '蓝牙未就绪')),
      'connection.stageTone': connected ? 'good' : (this.data.actionBusy ? 'warn' : 'dim')
    })
    
    this.applyVehicleState(ble.getVehicleState())
  },

  showPageFeedback(options = {}) {
    this.setData({
      feedback: {
        visible: true,
        tone: options.tone || 'info',
        title: options.title || '提示',
        detail: options.detail || ''
      }
    })
    
    setTimeout(() => {
      this.setData({
        'feedback.visible': false
      })
    }, 2200)
  },

  handleConnect() {
    if (!this.data.protocolSupported) {
      this.showPageFeedback({
        tone: 'info',
        title: '访客控车待协议接入',
        detail: '当前协议没有访客凭证登录指令，暂不允许连接控车。'
      })
      return
    }
    const bleStatus = ble.getBleStatus()
    if (!bleStatus.adapterReady) {
      ble.initBle().then(() => {
        this.openDeviceDialog()
      }).catch(() => {
        this.showPageFeedback({ tone: 'warn', title: '蓝牙不可用', detail: '请检查系统蓝牙和微信权限。' })
      })
      return
    }
    this.openDeviceDialog()
  },
  
  async handleDisconnect() {
    await ble.disconnectDevice()
    this.refreshBleStatus()
    this.showPageFeedback({
      tone: 'info',
      title: '蓝牙已断开',
      detail: '你可以重新选择设备后再继续操作。'
    })
  },

  openDeviceDialog() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ visible: false })
    }
    this.setData({
      deviceDialogVisible: true
    }, () => {
      setTimeout(() => {
        this.refreshDiscovery({ silent: true, keepDialogVisible: true })
      }, 100)
    })
  },

  closeDeviceDialog() {
    this.stopDiscoverySession({ silent: true })
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ visible: true })
    }
    this.setData({
      deviceDialogVisible: false
    })
  },

  async refreshDiscovery(options = {}) {
    const { silent = false, keepDialogVisible = false, duration = 2600 } = options
    if (this.data.actionBusy) {
      return
    }
    let discoverySession = null
    this.setData({ actionBusy: true, scanning: true })
    
    try {
      discoverySession = await this.startDiscoverySession({ duration })
    } catch (error) {
      if (!silent) {
        this.showPageFeedback({
          tone: 'warn',
          title: '刷新失败',
          detail: '请检查蓝牙是否开启。'
        })
      }
    } finally {
      await this.stopDiscoverySession({
        silent: true,
        sessionId: discoverySession && discoverySession.sessionId
      })
      this.setData({
        actionBusy: false,
        scanning: false,
        deviceDialogVisible: keepDialogVisible ? true : this.data.deviceDialogVisible
      })
      this.refreshBleStatus()
    }
  },

  async startDiscoverySession(options = {}) {
    const { duration = 2600 } = options
    this.clearDiscoveryTimers()
    const sessionId = this.discoverySessionId + 1
    this.discoverySessionId = sessionId
    if (!ble.getBleStatus().adapterReady) {
      await ble.initBle()
    }
    if (sessionId !== this.discoverySessionId) {
      return { sessionId, cancelled: true }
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

    this.discoveryPollingTimer = setInterval(() => {
      if (sessionId !== this.discoverySessionId) return
      this.refreshBleStatus()
    }, 1000)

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

  selectDevice(event) {
    const { deviceId } = event.currentTarget.dataset
    const target = this.data.discoveredDevices.find((item) => item.deviceId === deviceId)
    if (!target || !target.selectable || this.data.actionBusy) {
      return
    }
    this.setData({
      selectedDeviceId: deviceId
    })
  },

  async confirmSelectedDevice() {
    if (this.data.actionBusy) {
      return
    }
    const { selectedDeviceId } = this.data
    const devices = ble.getDiscoveredDevices()
    const target = devices.find((item) => item.deviceId === selectedDeviceId)
    const lastDevice = typeof ble.getLastDevice === 'function' ? ble.getLastDevice() : null
    const selectable = !!(target && (target.isVehicleCandidate || (lastDevice && lastDevice.deviceId === target.deviceId)))

    if (!selectable) {
      this.showPageFeedback({ tone: 'warn', title: '请选择车盒设备' })
      return
    }

    this.setData({ actionBusy: true })

    try {
      await this.stopDiscoverySession({ silent: true })
      await ble.connectDevice({
        deviceId: target.deviceId,
        name: target.name
      })
      this.setData({ deviceDialogVisible: false })
      const guestControlReady = this.data.protocolSupported && ble.isAuthorized()
      this.showPageFeedback({
        tone: guestControlReady ? 'success' : 'info',
        title: guestControlReady ? '蓝牙已连接' : '蓝牙通道已连接',
        detail: guestControlReady
          ? `${target.name} 已通过访客鉴权，可以执行授权范围内的操作。`
          : `${target.name} 的蓝牙通道已建立；访客凭证协议尚未接入，暂不能控车。`
      })
    } catch (error) {
      this.showPageFeedback({
        tone: 'warn',
        title: '连接失败',
        detail: ble.getBleStatus().lastError || (error && (error.message || error.errMsg)) || '请靠近车辆后重试。'
      })
    } finally {
      await this.stopDiscoverySession({ silent: true })
      this.setData({ actionBusy: false })
      this.refreshBleStatus()
    }
  },

  confirmSensitiveAction(label) {
    return new Promise((resolve) => {
      const promptMap = {
        开锁: {
          title: '确认开锁',
          content: '请确认车辆周边安全后再执行开锁。'
        },
        闭锁: {
          title: '确认闭锁',
          content: '请确认车门已关闭，再执行闭锁。'
        },
        尾箱: {
          title: '确认尾箱操作',
          content: '请确认尾箱后方留有安全距离。'
        }
      }
      const prompt = promptMap[label] || {
        title: `确认${label}`,
        content: `请确认车辆周边安全后再执行${label}。`
      }
      wx.showModal({
        title: prompt.title,
        content: prompt.content,
        confirmText: label,
        success: (result) => resolve(!!result.confirm),
        fail: () => resolve(false)
      })
    })
  },

  async handleQuickAction(event) {
    const { key, label } = event.currentTarget.dataset

    if (!this.data.protocolSupported) {
      this.showPageFeedback({
        tone: 'info',
        title: '访客控车待协议接入',
        detail: '客户端不会使用车主主令牌代替访客凭证。'
      })
      return
    }

    if (!this.data.grantValid) {
      this.showPageFeedback({ tone: 'warn', title: '授权已失效', detail: '该访客钥匙已过期，请联系车主重新分享。' })
      return
    }

    if (!ble.getBleStatus().connected) {
      this.showPageFeedback({ tone: 'warn', title: '请先连接蓝牙设备', detail: '连接成功后才可以发送访客操作指令。' })
      return
    }

    if (!ble.isAuthorized()) {
      this.showPageFeedback({ tone: 'warn', title: '设备未鉴权', detail: '安全校验未完成，当前无法发送访客操作指令。' })
      return
    }

    const confirmed = await this.confirmSensitiveAction(label)
    if (!confirmed) {
      return
    }

    ble.sendCommand(key)
      .then(() => {
        this.showPageFeedback({ tone: 'success', title: `${label}指令已发送`, detail: '指令已下发到车辆。' })
      })
      .catch(() => {
        this.showPageFeedback({ tone: 'warn', title: '发送失败', detail: '请检查蓝牙连接状态后重试。' })
      })
  },
  
  noop() {}
})
