const ble = require('../../utils/ble')

Page({
  vehicleStateUnsubscribe: null,
  discoveryAutoStopTimer: null,
  
  data: {
    guestInfo: {
      target: '访客',
      period: '临时',
      shareId: ''
    },
    vehicleName: '车辆',
    statusText: '待连接',
    connected: false,
    
    deviceDialogVisible: false,
    actionBusy: false,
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
      this.setData({
        guestInfo: {
          target: decodeURIComponent(options.target || '访客'),
          period: decodeURIComponent(options.period || '临时'),
          shareId: options.shareId || ''
        },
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
    this.unbindVehicleState()
  },

  onUnload() {
    this.stopDiscoverySession({ silent: true })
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
    const discoveredDevices = ble.getDiscoveredDevices()
    
    this.setData({
      connected,
      discoveredDevices,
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
    this.setData({
      deviceDialogVisible: false
    })
  },

  async refreshDiscovery(options = {}) {
    const { silent = false, keepDialogVisible = false, duration = 2600 } = options
    this.setData({ actionBusy: true })
    
    try {
      await this.startDiscoverySession({ duration })
    } catch (error) {
      if (!silent) {
        this.showPageFeedback({
          tone: 'warn',
          title: '刷新失败',
          detail: '请检查蓝牙是否开启。'
        })
      }
    } finally {
      await this.stopDiscoverySession({ silent: true })
      this.setData({
        actionBusy: false,
        deviceDialogVisible: keepDialogVisible ? true : this.data.deviceDialogVisible
      })
      this.refreshBleStatus()
    }
  },

  async startDiscoverySession(options = {}) {
    const { duration = 2600 } = options
    if (this.discoveryAutoStopTimer) {
      clearTimeout(this.discoveryAutoStopTimer)
      this.discoveryAutoStopTimer = null
    }
    
    await ble.startDiscovery()
    
    // 定期刷新列表
    const poll = setInterval(() => {
      this.setData({ discoveredDevices: ble.getDiscoveredDevices() })
    }, 1000)
    
    if (duration > 0) {
      await new Promise((resolve) => {
        this.discoveryAutoStopTimer = setTimeout(() => {
          clearInterval(poll)
          resolve()
        }, duration)
      })
    }
  },

  async stopDiscoverySession() {
    if (this.discoveryAutoStopTimer) {
      clearTimeout(this.discoveryAutoStopTimer)
      this.discoveryAutoStopTimer = null
    }
    try {
      await ble.stopDiscovery()
    } catch (e) {}
  },

  selectDevice(event) {
    const { deviceId } = event.currentTarget.dataset
    this.setData({
      selectedDeviceId: deviceId
    })
  },

  async confirmSelectedDevice() {
    const { selectedDeviceId } = this.data
    const devices = ble.getDiscoveredDevices()
    const target = devices.find((item) => item.deviceId === selectedDeviceId)

    if (!target) {
      this.showPageFeedback({ tone: 'warn', title: '请先选择设备' })
      return
    }

    this.setData({ actionBusy: true })

    try {
      await ble.connectDevice({
        deviceId: target.deviceId,
        name: target.name
      })
      this.setData({ deviceDialogVisible: false })
      this.showPageFeedback({ tone: 'success', title: '蓝牙已连接', detail: `${target.name} 已连接，可继续执行访客操作。` })
    } catch (error) {
      this.showPageFeedback({ tone: 'warn', title: '连接失败', detail: '请靠近车辆后重试。' })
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
