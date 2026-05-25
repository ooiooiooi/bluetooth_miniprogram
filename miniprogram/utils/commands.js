const COMMANDS = {
  unlock: {
    key: 'unlock',
    name: 'vehicle.unlock',
    code: '0x10',
    label: '开锁'
  },
  lock: {
    key: 'lock',
    name: 'vehicle.lock',
    code: '0x11',
    label: '闭锁'
  },
  find: {
    key: 'find',
    name: 'vehicle.find',
    code: '0x12',
    label: '寻车'
  },
  trunk: {
    key: 'trunk',
    name: 'vehicle.trunk',
    code: '0x13',
    label: '尾箱'
  },
  climate: {
    key: 'climate',
    name: 'climate.switch',
    code: '0x20',
    label: '空调开关'
  },
  climateTemperature: {
    key: 'climateTemperature',
    name: 'climate.temperature',
    code: '0x21',
    label: '空调温度'
  },
  ambientMode: {
    key: 'ambientMode',
    name: 'ambient.mode',
    code: '0x30',
    label: '氛围灯模式'
  },
  ambientColor: {
    key: 'ambientColor',
    name: 'ambient.color',
    code: '0x31',
    label: '氛围灯颜色'
  },
  ambientBrightness: {
    key: 'ambientBrightness',
    name: 'ambient.brightness',
    code: '0x32',
    label: '氛围灯亮度'
  },
  ambientSwitch: {
    key: 'ambientSwitch',
    name: 'ambient.switch',
    code: '0x33',
    label: '氛围灯开关'
  },
  ambientZone: {
    key: 'ambientZone',
    name: 'ambient.zone',
    code: '0x34',
    label: '氛围灯分区'
  },
  ambientLinkage: {
    key: 'ambientLinkage',
    name: 'ambient.linkage',
    code: '0x35',
    label: '氛围灯智能联动'
  },
  speakerPlay: {
    key: 'speakerPlay',
    name: 'speaker.play',
    code: '0x40',
    label: '对外喊话'
  },
  speakerStop: {
    key: 'speakerStop',
    name: 'speaker.stop',
    code: '0x41',
    label: '停止喊话'
  },
  speakerVolume: {
    key: 'speakerVolume',
    name: 'speaker.volume',
    code: '0x42',
    label: '播报音量'
  },
  speakerTemplate: {
    key: 'speakerTemplate',
    name: 'speaker.template',
    code: '0x43',
    label: '播报模板'
  },
  voiceModule: {
    key: 'voiceModule',
    name: 'voice.module',
    code: '0x44',
    label: '车内播报模块'
  },
  voiceRule: {
    key: 'voiceRule',
    name: 'voice.rule',
    code: '0x45',
    label: '播报规则'
  },
  voiceContent: {
    key: 'voiceContent',
    name: 'voice.content',
    code: '0x46',
    label: '播报内容'
  },
  speakerSound: {
    key: 'speakerSound',
    name: 'speaker.sound',
    code: '0x47',
    label: '音效下发'
  }
}

const STATUS_CODES = {
  0: '成功',
  1: '设备忙碌',
  2: '命令不支持',
  3: '参数错误',
  4: '蓝牙未连接',
  5: '执行超时'
}

function getCommandMeta(commandKeyOrName) {
  const list = Object.values(COMMANDS)
  return list.find((item) => item.key === commandKeyOrName || item.name === commandKeyOrName) || null
}

module.exports = {
  COMMANDS,
  STATUS_CODES,
  getCommandMeta
}
