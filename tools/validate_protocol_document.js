#!/usr/bin/env node

const fs = require('fs')
const path = require('path')
const protocol = require('../miniprogram/utils/protocol')
const { COMMANDS } = require('../miniprogram/utils/commands')

const sourcePath = path.resolve(__dirname, '../.doc_work/hardware_protocol.md')
const markdown = fs.readFileSync(sourcePath, 'utf8')
const commands = Object.values(COMMANDS)

function hex2(value) {
  return Number(value).toString(16).padStart(2, '0').toUpperCase()
}

protocol.setProtocolConfig({
  version: 'v1.2',
  frameMode: 'simple',
  encryptionType: 0,
  encryptionKeyHex: ''
})

for (const command of commands) {
  const rowPrefix = `| ${command.label} | ${hex2(command.messageType)} | ${hex2(command.subCommand)} |`
  if (!markdown.includes(rowPrefix)) throw new Error(`命令表缺少或写错：${command.label}`)
}

for (const wrongTerm of ['AA 55', 'CRC16/MODBUS', '协议 V2.0', '当前 GATT 连接仍可继续使用']) {
  if (markdown.includes(wrongTerm)) throw new Error(`正文仍含已废弃内容：${wrongTerm}`)
}

for (const required of [
  '《云平台与设备通信协议 V1.1》',
  '小程序发送 EF',
  '完整帧长度是 13 + LEN',
  '失败回复：SubCommand + Result',
  '页面没有按键映射',
  '空口报文没有 SEQ',
  '关闭当前 GATT',
  'XTEA-CTR'
]) {
  if (!markdown.includes(required)) throw new Error(`正文缺少：${required}`)
}

const hexBlocks = markdown.match(/(?:[0-9A-F]{2}[ \n]){12,}[0-9A-F]{2}/g) || []
const decoded = []
for (const block of hexBlocks) {
  const compact = block.replace(/\s/g, '')
  if (!compact.startsWith('EF') && !compact.startsWith('FE')) continue
  try {
    decoded.push({ compact, frame: protocol.decodeResponse(Buffer.from(compact, 'hex')) })
  } catch (error) {
    throw new Error(`文档报文无法解码：${compact.slice(0, 32)}... ${error.message}`)
  }
}

if (decoded.length < 9) throw new Error(`可解码报文过少：${decoded.length}`)
if (!decoded.some(({ frame }) => frame.command === 'system.ping' && frame.type === 'command')) {
  throw new Error('缺少心跳请求测试向量')
}
if (!decoded.some(({ frame }) => frame.command === 'system.ping' && frame.type === 'response')) {
  throw new Error('缺少心跳回复测试向量')
}
if (!decoded.some(({ frame }) => frame.command === 'device.status' && frame.type === 'notify')) {
  throw new Error('缺少状态主动上报测试向量')
}
if (!decoded.some(({ compact }) => compact === 'EFA1B2C301010800000001010311')) {
  throw new Error('心跳请求字节向量与实现不一致')
}

console.log(`validated protocol V1.2: ${commands.length} commands, ${decoded.length} frame vectors`)
