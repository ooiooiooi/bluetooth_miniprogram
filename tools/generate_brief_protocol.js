#!/usr/bin/env node

const fs = require('fs')
const path = require('path')
const protocol = require('../miniprogram/utils/protocol')
const { COMMANDS, STATUS_CODES } = require('../miniprogram/utils/commands')
const { FIELD_DEFS } = require('../miniprogram/utils/tlv')

const OUTPUT = path.resolve(__dirname, '../.doc_work/hardware_protocol.md')
const DEVICE_ID = 'A1B2C3'
const commands = Object.values(COMMANDS).sort((left, right) => (
  left.messageType - right.messageType || left.subCommand - right.subCommand
))

const samples = {
  'auth.challenge': { purpose: 'login', timestamp: 1716912345678 },
  'auth.bind': {
    deviceId: 'dev-1', deviceName: '车盒', challengeId: 'bind-001',
    clientNonce: 'client-001', proof: '2B182434AF8E335D', timestamp: 1716912345678
  },
  'auth.login': {
    token: '9F24A8C1D63047B5', deviceId: 'dev-1', challengeId: 'login-001',
    clientNonce: 'client-002', proof: '6211A67C3C274D91', timestamp: 1716912346678
  },
  'system.ping': {},
  'vehicle.unlock': {},
  'vehicle.lock': {},
  'vehicle.find': {},
  'proximity.config': {
    proximityUnlockEnabled: true, unlockPulseMs: 350, unlockRepeatIntervalMs: 0,
    unlockRepeatCount: 0, lockPulseMs: 350, lockRepeatIntervalMs: 0,
    lockRepeatCount: 0, lockActionDelayMs: 2000, connectionDistance: 6,
    unlockDistance: 80, lockDistance: 90
  },
  'ambient.mode': { mode: '音乐律动', hex: '#74B8FF', value: 80 },
  'ambient.color': { hex: '#FF3366' },
  'ambient.brightness': { value: 65 },
  'ambient.switch': { enabled: true },
  'ambient.zone': { zone: '全车同步' },
  'ambient.linkage': { ambientLinkage: { rule: 'welcome', enabled: true, color: '#74B8FF' } },
  'speaker.play': { text: '', preset: '自定义音效1', source: 'custom', fileName: 'alert.mp3', playerName: '', live: false },
  'speaker.stop': {},
  'speaker.volume': { volume: 70 },
  'speaker.template': { templateId: 'welcome', templateName: '上车欢迎', enabled: true },
  'voice.module': { enabled: true },
  'voice.rule': { templateId: 'welcome', rule: 'doorOpen', state: true },
  'voice.content': { templateId: 'welcome', content: '欢迎上车', templateName: '上车欢迎' },
  'speaker.sound': { source: 'custom', soundId: 'custom-1', soundName: '自定义音效1', fileName: 'alert.mp3', templateId: 'welcome' },
  'data.start': { fileName: 'alert.mp3', size: 5, checksum: 'D05374DC381D9B52806446A71C8E79B1', chunkSize: 120 },
  'data.chunk': { sessionId: 1, offset: 0, data: 'AAECAwQ=' },
  'data.finish': { sessionId: 1, size: 5, checksum: 'D05374DC381D9B52806446A71C8E79B1' },
  'device.status': {}
}

const returnedValues = {
  'auth.challenge': { challengeId: 'challenge-001', deviceNonce: 'nonce-001', authMode: 'login', pairingReady: false },
  'auth.bind': { authorization: '已绑定待鉴权', masterToken: '9F24A8C1D63047B5' },
  'auth.login': { authorization: '已授权' },
  'system.ping': { battery: 87, rssi: -52, lockState: 'locked' },
  'vehicle.unlock': { lockState: 'unlocked' },
  'ambient.switch': { ambientOn: true },
  'proximity.config': samples['proximity.config'],
  'data.start': { sessionId: 1, chunkSize: 120 },
  'device.status': {
    battery: 87, rssi: -52, lockState: 'locked', ambientOn: true,
    ambientBrightness: 65, ambientMode: '音乐律动', ambientColor: '#74B8FF',
    speakerStatus: '待机', speakerVolume: 70, authorization: '已授权'
  }
}

const fieldNotes = {
  purpose: 'bind 或 login',
  timestamp: 'Unix 毫秒时间',
  proof: '16 个大写十六进制字符',
  proximityUnlockEnabled: '是否启用靠近开锁',
  connectionDistance: '蓝牙连接阈值，推荐 6',
  unlockDistance: '开锁阈值，推荐 80',
  lockDistance: '闭锁阈值，推荐 90；至少比开锁阈值大 5',
  unlockPulseMs: '开锁点动时长，100-2000 ms',
  lockPulseMs: '闭锁点动时长，100-2000 ms',
  unlockRepeatIntervalMs: '开锁重复间隔；0 表示不重复',
  lockRepeatIntervalMs: '闭锁重复间隔；0 表示不重复',
  unlockRepeatCount: '开锁重复次数，0-10',
  lockRepeatCount: '闭锁重复次数，0-10',
  lockActionDelayMs: '闭锁动作延时，0-10000 ms',
  value: '亮度 0-100',
  volume: '音量 10-100',
  hex: '#RRGGBB',
  data: '文件分片的 Base64 文本',
  checksum: '文件 MD5，32 个大写十六进制字符',
  chunkSize: '原始文件分片字节数，当前使用 120',
  offset: '原始文件偏移量，必须连续',
  size: '原始文件总字节数，最大 524288',
  source: 'preset、custom、cabin-mic、karaoke-no-mic 或 music',
  rule: 'doorOpen、doorClose、lock、unlock、welcome、turnLeft、turnRight 或 reverse'
}

function hex2(value) {
  return Number(value).toString(16).padStart(2, '0').toUpperCase()
}

function frameHex(frame) {
  return Buffer.from(frame).toString('hex').toUpperCase()
}

function wrapHex(value, bytesPerLine = 28) {
  return (value.match(/.{2}/g) || []).reduce((lines, byte, index) => {
    if (index % bytesPerLine === 0) lines.push([])
    lines[lines.length - 1].push(byte)
    return lines
  }, []).map((line) => line.join(' ')).join('\n')
}

function requestFields(name) {
  return protocol.REQUEST_PAYLOAD_FIELDS[name] || []
}

function responseFields(name) {
  return [...(protocol.RESPONSE_PAYLOAD_FIELDS[name] || []), ...(protocol.RESPONSE_DELTA_FIELDS[name] || [])]
}

function fieldsText(names) {
  return names.length ? names.join(' → ') : '无'
}

function fieldRule(name) {
  if (fieldNotes[name]) return fieldNotes[name]
  const kind = FIELD_DEFS[name].kind
  if (kind === 'string') return 'UTF-8 文本，不带结尾 00'
  if (kind === 'bool') return 'false=00，true=01'
  if (kind === 'json') return '紧凑 UTF-8 JSON'
  if (kind === 'uint8') return '0-255'
  if (kind === 'uint16') return '0-65535，大端序'
  if (kind === 'uint32') return '0-4294967295，大端序'
  if (kind === 'uint64') return '非负安全整数，大端序'
  if (kind === 'int16') return '-32768 至 32767，大端补码'
  return '按字段类型编码'
}

function commandRows(group) {
  return commands.filter((command) => group.includes(command.name)).map((command) => {
    const reply = responseFields(command.name)
    const replyText = reply.length ? `Result → ${fieldsText(reply)}` : 'Result'
    return `| ${command.label} | ${hex2(command.messageType)} | ${hex2(command.subCommand)} | ${fieldsText(requestFields(command.name))} | ${replyText} |`
  }).join('\n')
}

function buildResponse(name) {
  const values = returnedValues[name] || {}
  const payload = {}
  const vehicleDelta = {}
  ;(protocol.RESPONSE_PAYLOAD_FIELDS[name] || []).forEach((field) => { payload[field] = values[field] })
  ;(protocol.RESPONSE_DELTA_FIELDS[name] || []).forEach((field) => { vehicleDelta[field] = values[field] })
  return protocol.encodeResponse(name, payload, {
    type: name === 'device.status' ? 'notify' : 'response',
    deviceIdentifierHex: DEVICE_ID,
    vehicleDelta
  })
}

function vector(name) {
  const command = commands.find((item) => item.name === name)
  const response = buildResponse(name)
  const lines = [command.label]
  if (name !== 'device.status') {
    const request = protocol.encodeCommand(name, samples[name], { deviceIdentifierHex: DEVICE_ID })
    lines.push(`小程序发送：\n${wrapHex(frameHex(request.frame))}`)
  }
  lines.push(`${name === 'device.status' ? '车盒主动上报' : '车盒成功回复'}：\n${wrapHex(frameHex(response.frame))}`)
  return lines.join('\n')
}

protocol.setProtocolConfig({
  version: 'v1.2',
  frameMode: 'simple',
  encryptionType: 0,
  encryptionKeyHex: ''
})

const usedFields = [...new Set(commands.flatMap((command) => [
  ...requestFields(command.name), ...responseFields(command.name)
]))]
const fieldRows = usedFields.map((name) => (
  `| ${name} | ${FIELD_DEFS[name].kind} | ${fieldRule(name)} |`
)).join('\n')
const resultRows = Object.entries(STATUS_CODES).map(([code, label]) => (
  `| ${hex2(code)} | ${label} |`
)).join('\n')

const markdown = `# 蓝牙车盒通信协议 V1.2

车盒固件与微信小程序联调用，2026-08-31。

报文外层沿用《云平台与设备通信协议 V1.1》：方向帧头、3 字节设备标识、设备类型、厂家、消息类型、加密信息、信息长度、消息内容、累加和。BLE 只替换传输通道，不改变这套结构。

## 1. BLE 通道

| 项目 | 值 |
| :--- | :--- |
| Service | 0000FFE0-0000-1000-8000-00805F9B34FB |
| 小程序写入 | 0000FFE1-0000-1000-8000-00805F9B34FB，Write |
| 车盒回复 | 0000FFE2-0000-1000-8000-00805F9B34FB，Notify |
| MTU | 优先 247；协商失败按 MTU 23 使用 |
| 默认分片 | 20 字节 |

有些蓝牙模块只暴露一个同时支持 Write 和 Notify 的特征，也可以使用。一次 Write 或 Notify 不一定是一整帧。两端都要缓存数据，收到 11 字节帧头后读取 LEN，再按 13 + LEN 取出完整帧。

GATT 建链并开启 Notify 后，即视为蓝牙已连接。首次使用走绑定；已有凭证在后台登录；登录成功后才能控车、调灯或下发音效。心跳用于鉴权后的在线检查和状态同步，不参与蓝牙连接成功判定。

## 2. 报文格式

多字节数字一律高位在前。

| 顺序 | 字段 | 长度 | 说明 |
| :--- | :--- | :--- | :--- |
| 1 | SOF | 1B | 小程序发送 EF；车盒回复或主动上报 FE |
| 2 | DeviceId | 3B | 回复原样带回请求值；主动上报使用车盒配置值 |
| 3 | DeviceType | 1B | 固定 01 |
| 4 | Vendor | 1B | 固定 01 |
| 5 | MsgType | 1B | 消息类型，见命令表 |
| 6 | EncType | 1B | 00 明文；01 XTEA-CTR |
| 7 | EncSeed | 1B | 明文填 00；加密填 01-FF |
| 8 | LEN | 2B | PAYLOAD 字节数，大端序 |
| 9 | PAYLOAD | LEN | 业务内容 |
| 10 | SUM16 | 2B | 从 SOF 累加到 PAYLOAD 末尾，取低 16 位，大端序 |

完整帧长度是 13 + LEN。当前 PAYLOAD 上限 4096 字节。SUM16 只能发现传输错误，不能代替鉴权。

### 心跳报文

小程序发送：

\`\`\`
EF A1 B2 C3 01 01 08 00 00 00 01 01 03 11
\`\`\`

车盒回复电量 87、RSSI -52、门锁 locked：

\`\`\`
FE A1 B2 C3 01 01 08 00 00 00 0E 01 00 01 57
02 FF CC 06 6C 6F 63 6B 65 64 07 CA
\`\`\`

## 3. PAYLOAD

请求格式：SubCommand + 字段长度和值 + 字段长度和值……

成功回复：SubCommand + Result(00) + 回复字段长度和值……

失败回复：SubCommand + Result。失败时到这里结束，不附加文字和空字段。

字段没有 Tag，只能按命令表中的顺序读。每个字段先放 1 字节长度，再放字段值；没有值时长度写 00。单个字段不能超过 255 字节，帧尾也不能夹带其他数据。

| 类型 | 写法 |
| :--- | :--- |
| uint8 / bool | 1 字节；bool 只能是 00 或 01 |
| uint16 / uint32 / uint64 | 大端序 |
| int16 | 大端补码 |
| string | UTF-8，不带结尾 00 |
| json | 紧凑 UTF-8 JSON |

Result 使用下面几个值：

| Result | 含义 |
| :--- | :--- |
${resultRows}

## 4. 命令表

### 绑定、状态和车辆控制

| 功能 | 消息类型 | 子命令 | 请求字段顺序 | 成功回复字段顺序 |
| :--- | :--- | :--- | :--- | :--- |
${commandRows(['auth.challenge', 'auth.bind', 'auth.login', 'system.ping', 'vehicle.unlock', 'vehicle.lock', 'vehicle.find', 'proximity.config', 'device.status'])}

设备状态是车盒主动上报，小程序不发送这条请求。

### 氛围灯

| 功能 | 消息类型 | 子命令 | 请求字段顺序 | 成功回复字段顺序 |
| :--- | :--- | :--- | :--- | :--- |
${commandRows(['ambient.mode', 'ambient.color', 'ambient.brightness', 'ambient.switch', 'ambient.zone', 'ambient.linkage'])}

### 语音、音效和文件

| 功能 | 消息类型 | 子命令 | 请求字段顺序 | 成功回复字段顺序 |
| :--- | :--- | :--- | :--- | :--- |
${commandRows(['speaker.play', 'speaker.stop', 'speaker.volume', 'speaker.template', 'voice.module', 'voice.rule', 'voice.content', 'speaker.sound', 'data.start', 'data.chunk', 'data.finish'])}

页面没有按键映射。自定义音效的使用顺序是：上传文件、绑定播报场景、试听或等待场景触发。文件上传成功，不代表已经绑定到某个场景。

## 5. 绑定与登录

首次绑定：小程序先请求 bind 挑战。车盒返回 challengeId、deviceNonce、authMode 和 pairingReady。小程序用二维码中的 deviceSecret 计算 proof，再发绑定请求。校验通过后，车盒保存主设备并返回 masterToken。绑定窗口关闭、挑战过期或 proof 不对，返回 06。

日常连接：先请求 login 挑战，再带 masterToken 和 proof 登录。登录成功返回 authorization=已授权。没有登录时，开锁、灯光、语音和文件命令返回 04。

proof 的原文是下面这行 UTF-8 文本：

\`\`\`
purpose|deviceId|challengeId|deviceNonce|clientNonce|timestamp
\`\`\`

文本补 00 到 8 字节整数倍。用 16 字节 deviceSecret 做 32 轮 XTEA 链式计算，输出 8 字节结果，写成 16 个大写十六进制字符。deviceSecret 不放进报文。

## 6. 控车、钥匙和音效

控制或设置成功后，车盒返回实际状态，不直接照抄请求值。动作没执行、参数没保存时不能回复成功。

蓝牙钥匙配置包含 11 个参数。距离关系不合法、点动时间越界或重复次数越界时返回 03，保留原配置。成功配置要写入掉电存储。

自定义音效分三步传文件：开始传输拿 sessionId；按连续 offset 发送 Base64 分片；完成时核对文件大小和 MD5。随后再用场景音效命令把文件绑定到 templateId。分片缺失、offset 不连续、大小或 MD5 不符，返回 03，并清理未完成会话。

## 7. 字段规则

| 字段 | 类型 | 规则 |
| :--- | :--- | :--- |
${fieldRows}

## 8. 可选的 PAYLOAD 加密

第一阶段联调可以全部使用 EncType=00。启用 EncType=01 前，两端要先有相同的 16 字节 deviceSecret。

XTEA-CTR 只处理 PAYLOAD，外层帧头、LEN 和 SUM16 保持明文。每 8 字节生成一个计数块：DeviceType(1) + Vendor(1) + MsgType(1) + 00(1) + EncSeed(1) + BlockIndex(3)。BlockIndex 从 0 开始，大端序。计数块做 32 轮 XTEA 后，与 PAYLOAD 异或；不足 8 字节的最后一块只取所需字节。

每个加密帧使用新的非零 EncSeed。明文帧的 EncSeed 必须是 00。

## 9. 收包和超时

车盒收到数据后按这个顺序处理：找 EF、等满 11 字节、读大端 LEN、等满 13 + LEN、校验设备类型和厂家、校验 SUM16、解密、读取 MsgType 与 SubCommand、按固定顺序解析字段、检查鉴权和参数、执行动作、回复实际结果。

同一连接一次只等待一条命令。空口报文没有 SEQ，回复按 DeviceId + MsgType + SubCommand 匹配。车盒应在 3 秒内回复，每个请求只回一次。

连接时不等应用报文：GATT 建链并开启 Notify 即为连接成功。后台登录超时保留 GATT；用户主动发送的绑定、控制、设置或文件命令超时才关闭当前 GATT 并重连，迟到回复直接丢弃。

\`\`\`c
while (uart_has_data()) {
    rx_push(uart_read_byte());

    while (rx_size() >= 11) {
        drop_until_byte(0xEF);
        if (rx_size() < 11) break;

        uint16_t len = ((uint16_t)rx[9] << 8) | rx[10];
        if (len > 4096) { drop_one_byte(); continue; }
        if (rx_size() < 13 + len) break;

        if (!sum16_ok(rx, 13 + len)) {
            drop_one_byte();
            continue;
        }

        handle_frame(rx, 13 + len);
        drop_bytes(13 + len);
    }
}
\`\`\`

坏 SOF、错误 LEN、错误 SUM16、未知命令、缺字段、多余字段和越界参数都不能触发硬件动作。

## 10. 联调报文

下面的报文由当前小程序编解码器生成，可以直接放进 C 单元测试。

\`\`\`
${vector('system.ping')}
${vector('vehicle.unlock')}
${vector('ambient.switch')}
${vector('data.start')}
${vector('device.status')}
\`\`\`

## 11. 交付前检查

1. 心跳、绑定、登录和 22 条业务命令都能收到对应回复。
2. 报文拆成多次 Write 或 Notify 后仍能拼回；两帧粘在一起也能逐帧取出。
3. 坏 SUM16、超长 LEN、未知命令和尾随字节不会执行动作。
4. 未登录返回 04，错误参数返回 03，绑定窗口关闭返回 06。
5. 后台登录超时保留 BLE；业务命令超时断开重连，迟到回复不串命令。
6. DeviceId、MsgType 和 SubCommand 与请求一致。
7. 明文与 XTEA-CTR 两种报文都通过同一套测试向量。
8. 蓝牙钥匙配置和已完成的音效文件断电后仍能恢复。
`

fs.mkdirSync(path.dirname(OUTPUT), { recursive: true })
fs.writeFileSync(OUTPUT, markdown)
console.log(OUTPUT)
