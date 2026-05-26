const homeQuickActions = [
  { key: 'unlock', label: '开锁', hint: '二次确认', accent: 'cyan', iconPath: '/assets/icons/unlock.svg' },
  { key: 'lock', label: '闭锁', hint: '安全优先', accent: 'blue', iconPath: '/assets/icons/lock.svg' },
  { key: 'find', label: '寻车', hint: '声光提醒', accent: 'teal', iconPath: '/assets/icons/find.svg' },
  { key: 'trunk', label: '尾箱', hint: '直接下发', accent: 'amber', iconPath: '/assets/icons/trunk.svg' },
  { key: 'climate', label: '空调', hint: '快速启停', accent: 'purple', iconPath: '/assets/icons/climate.svg' }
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

const defaultKeyList = [
  { id: 1, name: '我的蓝牙主钥匙', type: 'BLE', owner: '当前账号', status: '已激活' }
]

const defaultShareRecords = []

const lightModes = [
  '固定颜色',
  '呼吸渐变',
  '流水跑马',
  '音乐律动',
  '迎宾模式'
]

const defaultAmbientColors = ['冰蓝', '流光紫', '极昼白', '霓虹粉', '星云青']
const defaultAmbientZones = ['全车同步', '主驾', '副驾', '后排']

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
  welcome: true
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

const defaultCustomSoundSlots = [
  { id: 'custom-1', name: '自定义音效 1', status: '待上传', fileName: '未选择文件', tempFilePath: '' },
  { id: 'custom-2', name: '自定义音效 2', status: '待上传', fileName: '未选择文件', tempFilePath: '' }
]

const defaultDevices = [
  { id: 1, name: '猫哥车盒 Pro', status: '已连接', signal: 'RSSI -58' },
  { id: 2, name: '副驾驶 NFC 模块', status: '待配对', signal: '未启用' }
]

const defaultKeyActivityFeed = [
  { id: 'feed-init', title: '钥匙中心已准备就绪', time: '刚刚' }
]

const defaultSafetyState = {
  safeCode: '已设置',
  emergencyMode: false,
  shareProtection: '已开启'
}

function clone(data) {
  return JSON.parse(JSON.stringify(data))
}

module.exports = {
  homeQuickActions,
  defaultProfile,
  defaultKeyList,
  defaultShareRecords,
  lightModes,
  defaultAmbientColors,
  defaultAmbientZones,
  defaultPresets,
  defaultVoiceTemplates,
  defaultVoiceRules,
  defaultCustomSoundSlots,
  defaultSmartLinkage,
  defaultDevices,
  defaultKeyActivityFeed,
  defaultSafetyState,
  clone
}
