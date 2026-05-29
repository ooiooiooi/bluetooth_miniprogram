# 车载蓝牙硬件对接功能协议文档 (V1.0)

## 一、基础框架要求

### 1.1 协议基础与数据格式
由于小程序端处理字符串与 JSON 性能较好，本协议默认采用 **JSON 文本帧**进行通信。针对极低功耗或 MTU 受限的蓝牙模块（如 MTU=23），支持降级为 `compact` 压缩格式。

**下发指令（Request）数据结构：**
```json
{
  "version": "v1",          // 协议版本
  "seq": 1001,              // 请求序列号（自增，用于回执匹配和防重放）
  "type": "command",        // 帧类型：command / auth / heartbeat / data
  "command": "vehicle.lock",// 指令标识符
  "commandCode": "0x11",    // 指令 Hex 码（供单片机快速 switch/case）
  "payload": {              // 具体业务参数
    "action": "execute"
  },
  "timestamp": 1716912345678// 时间戳（用于离线鉴权防重放）
}
```

**硬件回执（Response/Notify）数据结构：**
```json
{
  "seq": 1001,              // 对应下发时的序列号（异步回调）
  "code": 0,                // 状态码：0代表成功，非0代表失败
  "message": "成功",         // 状态描述
  "type": "notify",         // 帧类型：notify(异步上报) / response(指令回执)
  "event": "state_changed", // 触发事件
  "command": "vehicle.lock",// 关联指令
  "payload": {},            // 返回的数据
  "vehicleDelta": {         // 设备状态增量更新，小程序收到后将与本地 State 合并
    "lockState": "locked"
  }
}
```

### 1.2 状态码规范 (STATUS_CODES)
| 状态码 | 含义 | 硬件处理逻辑 | 小程序处理逻辑 |
| --- | --- | --- | --- |
| `0` | 成功 | 指令执行成功并回传状态 | 更新本地状态，解除 loading |
| `1` | 设备忙碌 | 正在执行其他指令或处于锁定态 | 提示“设备忙”，进入重试队列 |
| `2` | 命令不支持 | 收到无法解析的 `commandCode` | 提示“固件不支持此功能” |
| `3` | 参数错误 | `payload` 格式错误或超出阈值 | 拦截并丢弃，记录错误日志 |
| `4` | 未鉴权/鉴权失败 | 收到无合法 Token 的业务指令 | 主动断开连接 (防蹭连) |
| `5` | 执行超时 | 单片机内部驱动外设超时 | 返回错误并复位外设状态 |

### 1.3 通信与超时规范
- **MTU 协商**：连接建立后必须首先发起 MTU 协商（建议 MTU >= 256）。若不支持，单包最大长度限制为 20 Bytes，必须进行分包传输。
- **超时机制**：所有 `command` 类型指令发出后，启动 3000ms 的超时倒计时。若超时未收到相同 `seq` 的 `response`，视为失败。
- **防粘包/半包**：硬件端接收数据应以 `\n` 或 `\0` 为包结束符，或通过 JSON 的 `{}` 括号闭合计数器进行拼包。

---

## 二、核心流程与指令规范

### 2.1 设备绑定与鉴权流程 (离线安全架构)
> **背景**：系统为纯离线无后端架构，必须通过初始动态密码进行握手。当前小程序端尚未实现自动发送 `auth.bind` 或 `auth.login` 的功能，仅通过模拟连接状态。未来商业化落地时，需要前端配合硬件补充真实的 Token 握手校验逻辑。

1. **出厂状态**：硬件处于“开放广播”状态，广播名含 `MAC` 或产品前缀。
2. **首次绑定 (Auth-Bind)**：
   - 小程序扫描随车二维码获取 `Initial_Key`。
   - 下发 `auth.bind` 指令，`payload: { "key": "Initial_Key" }`。
   - 硬件校验通过后，生成一个长期的 `Master_Token` 回传给小程序，并关闭“开放广播”，转为“隐藏/加密广播”。
3. **日常连接鉴权 (Auth-Login)**：
   - 手机连上蓝牙后，必须在 **3秒内** 下发 `auth.login`，`payload: { "token": "Master_Token", "timestamp": "当前时间戳" }`。
   - 硬件若在 3秒内 未收到合法 Token，或时间戳与上次相比发生倒流（防重放攻击），必须**主动断开蓝牙连接**（防蹭连物理防呆）。

### 2.2 自动连接与心跳机制
- **心跳包 (Heartbeat)**：
  - 小程序每 5 秒下发一次 `system.ping`。硬件收到后需在 100ms 内回复当前电量、RSSI 信号强度及门锁状态。
- **PEPS (无感解闭锁) 策略**：
  - 小程序通过监听硬件广播包的 RSSI 值进行测距。
  - **靠近解锁**：当 RSSI > -65dBm 且持续 2 秒，下发 `vehicle.unlock`。
  - **远离闭锁**：当 RSSI < -85dBm 且持续 3 秒，下发 `vehicle.lock`。
- **断线重连机制**：连接意外断开后，小程序启动指数退避重连（1s, 2s, 4s, 8s），直至硬件重新进入可连接范围。

### 2.3 核心车控功能指令表

| 指令标识 (command) | Code | 说明 | Payload 参数示例 | 期望回执 (vehicleDelta) | 注意事项与执行约束 |
| --- | --- | --- | --- | --- | --- |
| `auth.bind` | `0x01` | 设备首次绑定 | `{"key": "Initial_Key"}` | `{"authorization": "已绑定待鉴权"}` | 仅在设备处于出厂广播状态且未被绑定时下发有效，绑定成功后设备将拒绝其他 bind 请求。 |
| `auth.login` | `0x02` | 连接鉴权 | `{"token": "Master_Token", "timestamp": 123456}` | `{"authorization": "已授权"}` | 蓝牙建立连接后的首条必发指令，若 3 秒内未收到或鉴权失败，硬件需主动断开连接。防重放时间戳必须大于上次成功登录的值。 |
| `system.ping` | `0x03` | 心跳包 | `{}` | `{}` | 每 5 秒下发一次，用于保持蓝牙连接活跃及获取实时电量、信号强度等底层状态，失败可触发重连机制。 |
| `vehicle.unlock` | `0x10` | 车辆解锁 | `{}` | `{"lockState": "unlocked"}` | 涉及核心安全，必须鉴权通过后才可执行，锁车状态下应优先响应。 |
| `vehicle.lock` | `0x11` | 车辆闭锁 | `{}` | `{"lockState": "locked"}` | 若车辆正处于其他耗电业务（如外放喊话），应优先切断相关业务再闭锁。 |
| `vehicle.find` | `0x12` | 寻车提醒 | `{}` | `{"speakerStatus": "执行寻车中"}` | 硬件需联动车灯双闪及喇叭短鸣 3 次，结束后自动恢复空闲状态，无须再下发停止指令。 |
| `ambient.mode` | `0x30` | 氛围灯模式 | `{"mode": "呼吸渐变"}` | `{"ambientMode": "呼吸渐变"}` | 仅当氛围灯开关为 `ON` 时执行，若处于 `OFF`，硬件可自动点亮或拒绝执行（视整车策略而定）。 |
| `ambient.color` | `0x31` | 氛围灯颜色 | `{"hex": "#FF0000"}` | `{"ambientColor": "#FF0000"}` | 极高频指令。用户在调色板滑动时产生大量指令，硬件必须实现**指令队列覆盖**（丢弃积压，只取最新）防止 I2C/PWM 堵塞。 |
| `ambient.brightness` | `0x32` | 氛围灯亮度 | `{"value": 80}` | `{"ambientBrightness": 80}` | 亮度范围 `10-100`，不建议降至 0（0应使用开关指令控制），同属高频指令，需注意防洪泛。 |
| `ambient.switch` | `0x33` | 氛围灯开关 | `{"enabled": true}` | `{"ambientOn": true}` | 控制全车氛围灯总电源。 |
| `ambient.zone` | `0x34` | 氛围灯分区 | `{"zone": "前排"}` | `{"ambientZone": "前排"}` | 控制特定区域氛围灯。 |
| `ambient.linkage` | `0x35` | 氛围灯智能联动 | `{"rule": "speed", "enabled": true, ...}` | `{"ambientLinkage": {...}}` | 启用联动时，硬件需自行根据车速、车门状态等传感器数据覆写氛围灯逻辑，此时手动下发的颜色指令优先级可被暂时降级。 |
| `speaker.play` | `0x40` | 对外喊话 | `{"text": "让一让"}` | `{"speakerStatus": "playing"}` | 涉及音频模块供电，建议下发前检查电量。执行时若被其他更高优先级音频（如锁车提示音）打断，需回传中断状态。 |
| `speaker.stop` | `0x41` | 停止喊话 | `{}` | `{"speakerStatus": "空闲中"}` | 强行打断当前所有音频输出。 |
| `speaker.volume` | `0x42` | 播报音量 | `{"volume": 70}` | `{"speakerVolume": 70}` | 音量范围 `0-100`。 |
| `speaker.template` | `0x43` | 播报模板 | `{"templateId": "voice-welcome"}` | `{"selectedVoiceTemplateId": "voice-welcome"}` | 切换预设的语音模板。 |
| `voice.module` | `0x44` | 车内播报模块 | `{"enabled": true}` | `{"voiceModuleEnabled": true}` | 控制车内语音播报模块的总开关。 |
| `voice.rule` | `0x45` | 车内播报规则 | `{"rule": "doorOpen", "state": true}` | `{"voiceRules": {"doorOpen": true}}` | 控制车内语音模块的触发逻辑，断电后需持久化保存在硬件 Flash/EEPROM 中。 |
| `voice.content` | `0x46` | 播报内容 | `{"content": "欢迎上车"}` | `{"customVoiceContent": "欢迎上车"}` | 下发自定义的 TTS 文本供车内播报使用。 |
| `speaker.sound` | `0x47` | 音效下发 | `{"soundId": "welcome"}` | `{"speakerSound": {...}}` | 下发特定音效的触发指令。 |

### 2.4 数据下发与断点续传流程 (大体积数据)
针对下发自定义音效文件（音频数据）或硬件 OTA 升级：
1. **启动传输 (data.start)**：
   - 下发：`payload: { "fileName": "alert.mp3", "size": 102400, "checksum": "MD5", "chunkSize": 256 }`。
   - 硬件收到后，分配缓存，返回允许传输的 `chunkSize` 和 `sessionId`。
2. **分片传输 (data.chunk)**：
   - 下发：`payload: { "sessionId": 1, "offset": 0, "data": "base64_string..." }`。
   - 硬件每收到 10 个包回复一次 ACK。若发生丢包，硬件回复 NACK 要求重传特定 offset 的包。
3. **传输完成 (data.finish)**：
   - 下发结束标志，硬件进行整体 MD5/CRC 校验，校验通过后写入 Flash。

---

## 三、交付与测试要求

### 3.1 异常处理清单
- **指令洪泛（High Concurrency）**：当用户在小程序端快速拖拽“氛围灯颜色滑块”时，会在 1 秒内产生几十条 `0x31` 颜色指令。硬件应具备**指令队列覆盖机制**（对于同类型指令，丢弃旧的，只执行队列尾部的最新指令），防止单片机 I2C/PWM 模块被阻塞。
- **并发冲突**：若在执行“开启尾箱”时收到“车辆闭锁”，硬件需进行逻辑互斥判断，优先保证安全级指令执行，并返回 `code: 1 (设备忙碌)` 给被拒绝的指令。
- **异常复位**：硬件若检测到蓝牙模块死机或内存溢出，需触发看门狗（Watchdog）复位，复位后重新进入待连接状态。

### 3.2 兼容性与稳定性测试规范
1. **多终端兼容测试**：必须覆盖 iOS (CoreBluetooth) 和 Android (各类定制系统底层协议栈)。重点测试安卓机型的 MTU 协商成功率。
2. **极端距离测试**：在蓝牙边缘信号处（RSSI -90dBm）进行指令下发，验证弱网环境下的丢包重传率及心跳超时机制是否正常断开。
3. **安全穿透测试**：使用抓包工具（如 Ellisys）抓取空中数据包，重放历史 `vehicle.unlock` 指令，验证硬件的防重放（时间戳+序列号）机制是否生效。