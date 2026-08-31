const MESSAGE_TYPES = {
  register: 0x01,
  control: 0x02,
  reboot: 0x03,
  bindPhone: 0x04,
  unbindPhone: 0x05,
  upload: 0x06,
  setting: 0x07,
  query: 0x08,
  refresh: 0x09,
  gpsUpload: 0x0A,
  ota: 0x0B
}

const STATUS_CODES = {
  0: '成功',
  1: '设备忙碌',
  2: '命令不支持',
  3: '参数错误',
  4: '未鉴权/鉴权失败',
  5: '执行超时',
  6: '绑定窗口关闭/安全校验失败'
}

const COMMANDS = {
  authChallenge: {
    key: 'authChallenge', name: 'auth.challenge', messageType: MESSAGE_TYPES.register,
    subCommand: 0x01, label: '鉴权挑战', desc: '发起安全挑战'
  },
  authBind: {
    key: 'authBind', name: 'auth.bind', messageType: MESSAGE_TYPES.register,
    subCommand: 0x03, label: '设备绑定', desc: '首绑车盒'
  },
  authLogin: {
    key: 'authLogin', name: 'auth.login', messageType: MESSAGE_TYPES.register,
    subCommand: 0x02, label: '连接鉴权', desc: '授权登录'
  },
  systemPing: {
    key: 'systemPing', name: 'system.ping', messageType: MESSAGE_TYPES.query,
    subCommand: 0x01, label: '心跳包', desc: '心跳及状态同步'
  },
  deviceStatus: {
    key: 'deviceStatus', name: 'device.status', messageType: MESSAGE_TYPES.upload,
    subCommand: 0x80, label: '设备状态上报', desc: '硬件主动状态上报'
  },
  unlock: {
    key: 'unlock', name: 'vehicle.unlock', messageType: MESSAGE_TYPES.control,
    subCommand: 0x01, label: '开锁', desc: '车辆解锁'
  },
  lock: {
    key: 'lock', name: 'vehicle.lock', messageType: MESSAGE_TYPES.control,
    subCommand: 0x04, label: '闭锁', desc: '车辆闭锁'
  },
  find: {
    key: 'find', name: 'vehicle.find', messageType: MESSAGE_TYPES.control,
    subCommand: 0x03, label: '寻车', desc: '寻车提醒'
  },
  proximityConfig: {
    key: 'proximityConfig', name: 'proximity.config', messageType: MESSAGE_TYPES.setting,
    subCommand: 0x20, label: '蓝牙钥匙配置', desc: '靠近开锁与点动参数'
  },
  ambientMode: {
    key: 'ambientMode', name: 'ambient.mode', messageType: MESSAGE_TYPES.setting,
    subCommand: 0x30, label: '氛围灯模式', desc: '氛围灯模式'
  },
  ambientColor: {
    key: 'ambientColor', name: 'ambient.color', messageType: MESSAGE_TYPES.setting,
    subCommand: 0x31, label: '氛围灯颜色', desc: '氛围灯颜色'
  },
  ambientBrightness: {
    key: 'ambientBrightness', name: 'ambient.brightness', messageType: MESSAGE_TYPES.setting,
    subCommand: 0x32, label: '氛围灯亮度', desc: '氛围灯亮度'
  },
  ambientSwitch: {
    key: 'ambientSwitch', name: 'ambient.switch', messageType: MESSAGE_TYPES.setting,
    subCommand: 0x33, label: '氛围灯开关', desc: '氛围灯开关'
  },
  ambientZone: {
    key: 'ambientZone', name: 'ambient.zone', messageType: MESSAGE_TYPES.setting,
    subCommand: 0x34, label: '氛围灯分区', desc: '氛围灯分区'
  },
  ambientLinkage: {
    key: 'ambientLinkage', name: 'ambient.linkage', messageType: MESSAGE_TYPES.setting,
    subCommand: 0x35, label: '氛围灯智能联动', desc: '智能联动'
  },
  speakerPlay: {
    key: 'speakerPlay', name: 'speaker.play', messageType: MESSAGE_TYPES.control,
    subCommand: 0x40, label: '对外喊话', desc: '对外喊话/音效播放'
  },
  speakerStop: {
    key: 'speakerStop', name: 'speaker.stop', messageType: MESSAGE_TYPES.control,
    subCommand: 0x41, label: '停止喊话', desc: '停止外放'
  },
  speakerVolume: {
    key: 'speakerVolume', name: 'speaker.volume', messageType: MESSAGE_TYPES.setting,
    subCommand: 0x42, label: '播报音量', desc: '外放音量'
  },
  speakerTemplate: {
    key: 'speakerTemplate', name: 'speaker.template', messageType: MESSAGE_TYPES.setting,
    subCommand: 0x43, label: '播报模板', desc: '切换播报模板'
  },
  voiceModule: {
    key: 'voiceModule', name: 'voice.module', messageType: MESSAGE_TYPES.setting,
    subCommand: 0x44, label: '车内播报模块', desc: '语音模块开关'
  },
  voiceRule: {
    key: 'voiceRule', name: 'voice.rule', messageType: MESSAGE_TYPES.setting,
    subCommand: 0x45, label: '播报规则', desc: '触发规则开关'
  },
  voiceContent: {
    key: 'voiceContent', name: 'voice.content', messageType: MESSAGE_TYPES.setting,
    subCommand: 0x46, label: '播报内容', desc: '自定义播报文本'
  },
  speakerSound: {
    key: 'speakerSound', name: 'speaker.sound', messageType: MESSAGE_TYPES.setting,
    subCommand: 0x47, label: '场景音效', desc: '为播报场景绑定音效'
  },
  dataStart: {
    key: 'dataStart', name: 'data.start', messageType: MESSAGE_TYPES.ota,
    subCommand: 0x01, label: '开始文件传输', desc: '初始化音效/升级文件传输'
  },
  dataChunk: {
    key: 'dataChunk', name: 'data.chunk', messageType: MESSAGE_TYPES.ota,
    subCommand: 0x02, label: '文件分片', desc: '传输文件分片数据'
  },
  dataFinish: {
    key: 'dataFinish', name: 'data.finish', messageType: MESSAGE_TYPES.ota,
    subCommand: 0x03, label: '完成文件传输', desc: '校验并写入文件'
  }
}

function getCommandMeta(commandKeyOrName) {
  return Object.values(COMMANDS).find((item) => (
    item.key === commandKeyOrName || item.name === commandKeyOrName
  )) || null
}

function getCommandByWire(messageType, subCommand) {
  return Object.values(COMMANDS).find((item) => (
    item.messageType === messageType && item.subCommand === subCommand
  )) || null
}

module.exports = {
  MESSAGE_TYPES,
  COMMANDS,
  STATUS_CODES,
  getCommandMeta,
  getCommandByWire
}
