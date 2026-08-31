const { spawnSync } = require('child_process')

const protocol = require('../miniprogram/utils/protocol')
const { computeAuthProof } = require('../miniprogram/utils/auth')
const TRANSPORT_KEY_HEX = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'

function runSimulatorE2E(requests = [], options = {}) {
  const { pythonSetup = '', pythonSimSetup = '' } = options
  const pyCode = `
import json
from tools.ble_hardware_simulator import ProtocolSimulator, decode_frame, build_frame

${pythonSetup}

requests = json.loads(${JSON.stringify(JSON.stringify(requests))})
sim = ProtocolSimulator()
${pythonSimSetup}
results = []

for item in requests:
    request = decode_frame(bytes.fromhex(item["frameHex"]))
    response = sim.handle(request)
    results.append({
        "name": item["name"],
        "command": item["command"],
        "request": request,
        "response": response,
        "responseHex": build_frame(response).hex(),
        "bound": sim.bound,
        "authorized": sim.authorized,
        "pairingReady": sim.pairing_ready,
        "simState": sim.state,
    })

print(json.dumps(results, ensure_ascii=False))
`

  const result = spawnSync('python3', ['-c', pyCode], {
    cwd: process.cwd(),
    encoding: 'utf8'
  })

  if (result.status !== 0) {
    console.error('STDOUT:', result.stdout)
    console.error('STDERR:', result.stderr)
  }
  expect(result.status).toBe(0)
  const lines = (result.stdout || '').trim().split('\n').filter(Boolean)
  expect(lines.length).toBeGreaterThan(0)
  return JSON.parse(lines[lines.length - 1])
}

function runPythonDecodeFailure(frameHex) {
  const pyCode = `
from tools.ble_hardware_simulator import decode_frame

try:
    decode_frame(bytes.fromhex(${JSON.stringify(frameHex)}))
    print("OK")
except Exception as exc:
    print(str(exc))
`
  const result = spawnSync('python3', ['-c', pyCode], {
    cwd: process.cwd(),
    encoding: 'utf8'
  })
  expect(result.status).toBe(0)
  const lines = (result.stdout || '').trim().split('\\n').filter(Boolean)
  return lines[lines.length - 1] || ''
}

function createProofPayload({ purpose, deviceId, challengeId, deviceNonce, clientNonce, timestamp }) {
  return {
    deviceId,
    challengeId,
    clientNonce,
    timestamp,
    proof: computeAuthProof(TRANSPORT_KEY_HEX, {
      purpose,
      deviceId,
      challengeId,
      deviceNonce,
      clientNonce,
      timestamp
    })
  }
}

describe('protocol <-> simulator e2e', () => {
  beforeEach(() => {
    jest.resetModules()
    protocol.setProtocolConfig({ version: 'v1.2', frameMode: 'simple', encryptionType: 0, encryptionKeyHex: '' })
  })

  test('macOS Bless UUID-string write callback should queue a valid response', () => {
    const pyCode = `
import json
import tools.ble_hardware_simulator as sim

class Characteristic:
    value = None

class FakeServer:
    def __init__(self):
        self.characteristic = Characteristic()
    def get_characteristic(self, _uuid):
        return self.characteristic

queued = []
sim.server = FakeServer()
sim.schedule_notification = lambda frame, label, delay_ms=0: queued.append((bytes(frame), label, delay_ms)) or True
request = sim.build_frame({
    "type": "command",
    "command": "system.ping",
    "commandCode": sim.COMMANDS["system.ping"]["messageType"],
    "subCommand": sim.COMMANDS["system.ping"]["subCommand"],
    "deviceIdentifierHex": "A1B2C3",
    "payload": {},
})
sim.write_request(sim.WRITE_UUID, bytearray(request))
response = sim.decode_frame(queued[0][0])
print(json.dumps({
    "writeStored": sim.server.characteristic.value == bytearray(request),
    "queued": len(queued),
    "command": response["command"],
    "code": response["code"],
}))
`
    const result = spawnSync('python3', ['-c', pyCode], {
      cwd: process.cwd(),
      encoding: 'utf8'
    })
    expect(result.status).toBe(0)
    const output = JSON.parse((result.stdout || '').trim().split('\n').filter(Boolean).pop())
    expect(output).toEqual({ writeStored: true, queued: 1, command: 'system.ping', code: 0 })
  })

  test('simulator should expire pairing windows and one-time challenges after 60 seconds', () => {
    const pyCode = `
import json
from tools.ble_hardware_simulator import ProtocolSimulator

sim = ProtocolSimulator()
sim.pairing_window_expires_at -= 61
bind_challenge = sim.issue_challenge("bind")
login_challenge = sim.issue_challenge("login")
sim.challenge_sessions[login_challenge["challengeId"]]["issuedAt"] -= 61
verified = sim.verify_proof("login", {
    "deviceId": "box-001",
    "challengeId": login_challenge["challengeId"],
    "clientNonce": "expired-client",
    "proof": "0000000000000000",
    "timestamp": 1,
})
print(json.dumps({"pairingReady": bind_challenge["pairingReady"], "verified": verified}))
`
    const result = spawnSync('python3', ['-c', pyCode], {
      cwd: process.cwd(),
      encoding: 'utf8'
    })
    expect(result.status).toBe(0)
    const output = JSON.parse((result.stdout || '').trim().split('\n').filter(Boolean).pop())
    expect(output).toEqual({ pairingReady: false, verified: false })
  })

  test('bind challenge issued while pairing is closed must not become valid after reopening', () => {
    const pyCode = `
import json
from tools.ble_hardware_simulator import ProtocolSimulator

sim = ProtocolSimulator()
sim.update_runtime({"pairingReady": False})
challenge = sim.issue_challenge("bind")
stored_before = challenge["challengeId"] in sim.challenge_sessions
sim.update_runtime({"pairingReady": True})
stored_after = challenge["challengeId"] in sim.challenge_sessions
print(json.dumps({"ready": challenge["pairingReady"], "storedBefore": stored_before, "storedAfter": stored_after}))
`
    const result = spawnSync('python3', ['-c', pyCode], { cwd: process.cwd(), encoding: 'utf8' })
    expect(result.status).toBe(0)
    const output = JSON.parse((result.stdout || '').trim().split('\n').filter(Boolean).pop())
    expect(output).toEqual({ ready: false, storedBefore: false, storedAfter: false })
  })

  test('should complete challenge -> bind -> challenge -> login -> control -> ping flow across JS and Python implementations', () => {
    const bindProof = createProofPayload({
      purpose: 'bind',
      deviceId: 'box-001',
      challengeId: 'bind-challenge-001',
      deviceNonce: 'bind-nonce-001',
      clientNonce: 'bind-client-001',
      timestamp: 1710000000100
    })
    const loginProof = createProofPayload({
      purpose: 'login',
      deviceId: 'box-001',
      challengeId: 'login-challenge-002',
      deviceNonce: 'login-nonce-002',
      clientNonce: 'login-client-001',
      timestamp: 1710000000300
    })
    const scenarios = [
      {
        name: 'bind-challenge',
        command: 'auth.challenge',
        payload: {
          purpose: 'bind',
          timestamp: 1710000000000
        }
      },
      {
        name: 'bind',
        command: 'auth.bind',
        payload: {
          deviceId: 'box-001',
          deviceName: '测试盒子',
          ...bindProof
        }
      },
      {
        name: 'login-challenge',
        command: 'auth.challenge',
        payload: {
          purpose: 'login',
          timestamp: 1710000000200
        }
      },
      {
        name: 'login',
        command: 'auth.login',
        payload: {
          token: 'sim-master-token',
          ...loginProof
        }
      },
      {
        name: 'unlock',
        command: 'vehicle.unlock',
        payload: {}
      },
      {
        name: 'ambient-color',
        command: 'ambient.color',
        payload: {
          hex: '#12ABEF'
        }
      },
      {
        name: 'voice-rule',
        command: 'voice.rule',
        payload: {
          templateId: 'voice-welcome',
          rule: 'doorOpen',
          state: false
        }
      },
      {
        name: 'ping',
        command: 'system.ping',
        payload: {}
      }
    ]

    const requests = scenarios.map((item) => {
      const encoded = protocol.encodeCommand(item.command, item.payload)
      return {
        name: item.name,
        command: item.command,
        frameHex: Buffer.from(encoded.frame).toString('hex')
      }
    })

    const results = runSimulatorE2E(requests)
    let vehicleState = protocol.getDefaultVehicleState()

    expect(results).toHaveLength(scenarios.length)
    expect(results[0].request.commandCode).toBe('0x01')
    expect(results[0].request.subCommand).toBe(0x01)
    expect(results[1].request.commandCode).toBe('0x01')
    expect(results[1].request.subCommand).toBe(0x03)
    expect(results[1].request.payload).not.toHaveProperty('key')
    expect(results[4].request.commandCode).toBe('0x02')
    expect(results[4].request.subCommand).toBe(0x01)
    expect(results[5].request.commandCode).toBe('0x07')
    expect(results[5].request.subCommand).toBe(0x31)
    expect(results[6].request.commandCode).toBe('0x07')
    expect(results[6].request.subCommand).toBe(0x45)

    const bindChallenge = protocol.decodeResponse(Buffer.from(results[0].responseHex, 'hex'), { encryptionKeyHex: TRANSPORT_KEY_HEX })
    expect(bindChallenge.ok).toBe(true)
    expect(bindChallenge.payload.challengeId).toBe('bind-challenge-001')
    expect(bindChallenge.payload.pairingReady).toBe(true)

    const bind = protocol.decodeResponse(Buffer.from(results[1].responseHex, 'hex'), { encryptionKeyHex: TRANSPORT_KEY_HEX })
    if (!bind.ok) {
      console.error('BIND FAILED:', bind)
    }
    expect(bind.ok).toBe(true)
    expect(bind.vehicleDelta.masterToken).toBe('sim-master-token')
    vehicleState = protocol.mergeVehicleState(vehicleState, bind.vehicleDelta)

    const loginChallenge = protocol.decodeResponse(Buffer.from(results[2].responseHex, 'hex'), { encryptionKeyHex: TRANSPORT_KEY_HEX })
    expect(loginChallenge.ok).toBe(true)
    expect(loginChallenge.payload.challengeId).toBe('login-challenge-002')

    const login = protocol.decodeResponse(Buffer.from(results[3].responseHex, 'hex'), { encryptionKeyHex: TRANSPORT_KEY_HEX })
    expect(login.ok).toBe(true)
    expect(login.vehicleDelta.authorization).toBe('已授权')
    vehicleState = protocol.mergeVehicleState(vehicleState, login.vehicleDelta)

    const unlock = protocol.decodeResponse(Buffer.from(results[4].responseHex, 'hex'), { encryptionKeyHex: TRANSPORT_KEY_HEX })
    expect(unlock.ok).toBe(true)
    expect(unlock.seq).toBe(0)
    expect(unlock.command).toBe('vehicle.unlock')
    expect(unlock.vehicleDelta.lockState).toBe('unlocked')
    expect(results[4].simState.lockState).toBe('unlocked')

    const ambientColor = protocol.decodeResponse(Buffer.from(results[5].responseHex, 'hex'), { encryptionKeyHex: TRANSPORT_KEY_HEX })
    expect(ambientColor.ok).toBe(true)
    expect(ambientColor.vehicleDelta.ambientColor).toBe('#12ABEF')
    expect(results[5].simState.ambientColor).toBe('#12ABEF')

    const voiceRule = protocol.decodeResponse(Buffer.from(results[6].responseHex, 'hex'), { encryptionKeyHex: TRANSPORT_KEY_HEX })
    expect(voiceRule.ok).toBe(true)
    expect(voiceRule.vehicleDelta.voiceRules.doorOpen).toBe(false)
    expect(results[6].simState.voiceRules.doorOpen).toBe(false)

    const ping = protocol.decodeResponse(Buffer.from(results[7].responseHex, 'hex'), { encryptionKeyHex: TRANSPORT_KEY_HEX })
    expect(ping.ok).toBe(true)
    expect(ping.type).toBe('response')
    expect(ping.payload.battery).toBe(87)
    expect(ping.payload.lockState).toBe('unlocked')

    expect(vehicleState.authorization).toBe('已授权')
    expect(results[7].simState.ambientColor).toBe('#12ABEF')
    expect(results[7].simState.voiceRules.doorOpen).toBe(false)
  })

  test('should reject protected command before authorization', () => {
    const encoded = protocol.encodeCommand('voice.module', { enabled: false })
    const results = runSimulatorE2E([
      {
        name: 'voice-module-without-auth',
        command: 'voice.module',
        frameHex: Buffer.from(encoded.frame).toString('hex')
      }
    ])

    const decoded = protocol.decodeResponse(Buffer.from(results[0].responseHex, 'hex'), { encryptionKeyHex: TRANSPORT_KEY_HEX })
    expect(decoded.ok).toBe(false)
    expect(decoded.code).toBe(4)
  })

  test('should validate, persist and echo proximity key configuration', () => {
    const payload = {
      proximityUnlockEnabled: true,
      unlockPulseMs: 420,
      unlockRepeatIntervalMs: 0,
      unlockRepeatCount: 0,
      lockPulseMs: 380,
      lockRepeatIntervalMs: 0,
      lockRepeatCount: 0,
      lockActionDelayMs: 1800,
      connectionDistance: 6,
      unlockDistance: 76,
      lockDistance: 88
    }
    const encoded = protocol.encodeCommand('proximity.config', payload)
    const results = runSimulatorE2E([{
      name: 'proximity-config',
      command: 'proximity.config',
      frameHex: Buffer.from(encoded.frame).toString('hex')
    }], {
      pythonSimSetup: 'sim.bound = True\nsim.authorized = True'
    })

    const decoded = protocol.decodeResponse(Buffer.from(results[0].responseHex, 'hex'), { encryptionKeyHex: TRANSPORT_KEY_HEX })
    expect(results[0].request.commandCode).toBe('0x07')
    expect(results[0].request.subCommand).toBe(0x20)
    expect(decoded.ok).toBe(true)
    expect(decoded.payload).toEqual(payload)
    expect(results[0].simState.proximityConfig).toEqual(payload)
  })

  test('should reject invalid proximity configuration without overwriting persisted values', () => {
    const defaultPayload = {
      proximityUnlockEnabled: true,
      unlockPulseMs: 350,
      unlockRepeatIntervalMs: 0,
      unlockRepeatCount: 0,
      lockPulseMs: 350,
      lockRepeatIntervalMs: 0,
      lockRepeatCount: 0,
      lockActionDelayMs: 2000,
      connectionDistance: 6,
      unlockDistance: 80,
      lockDistance: 90
    }
    const invalidPayloads = [
      Object.assign({}, defaultPayload, { unlockDistance: 88, lockDistance: 90 }),
      Object.assign({}, defaultPayload, { unlockRepeatCount: 1, unlockRepeatIntervalMs: 0 })
    ]
    const requests = invalidPayloads.map((payload, index) => {
      const encoded = protocol.encodeCommand('proximity.config', payload)
      return {
        name: `invalid-proximity-config-${index + 1}`,
        command: 'proximity.config',
        frameHex: Buffer.from(encoded.frame).toString('hex')
      }
    })
    const results = runSimulatorE2E(requests, {
      pythonSimSetup: 'sim.bound = True\nsim.authorized = True'
    })

    expect(results.map((item) => item.response.code)).toEqual([3, 3])
    expect(results[1].simState.proximityConfig).toEqual(defaultPayload)
  })

  test('should decode hardware proactive status upload without a pending request', () => {
    const encoded = protocol.encodeResponse('device.status', {
      battery: 86,
      rssi: -48,
      lockState: 'locked',
      ambientOn: true,
      ambientBrightness: 72,
      ambientMode: '音乐律动',
      ambientColor: '#74B8FF',
      speakerStatus: '播放中',
      speakerVolume: 66,
      authorization: '已授权'
    }, { type: 'notify' })

    const decoded = protocol.decodeResponse(encoded.frame)
    expect(decoded.command).toBe('device.status')
    expect(decoded.payload).toMatchObject({ battery: 86, rssi: -48, lockState: 'locked' })
    expect(decoded.vehicleDelta).toMatchObject({
      ambientOn: true,
      ambientBrightness: 72,
      speakerStatus: '播放中',
      speakerVolume: 66
    })
  })

  test('should reject bind when pairing window is closed', () => {
    const bindChallenge = protocol.encodeCommand('auth.challenge', {
      purpose: 'bind',
      timestamp: 1710000010000
    })
    const bindProof = createProofPayload({
      purpose: 'bind',
      deviceId: 'box-closed',
      challengeId: 'bind-challenge-001',
      deviceNonce: 'bind-nonce-001',
      clientNonce: 'bind-client-closed',
      timestamp: 1710000010100
    })
    const bindRequest = protocol.encodeCommand('auth.bind', {
      deviceId: 'box-closed',
      deviceName: '未开窗设备',
      ...bindProof
    })

    const results = runSimulatorE2E([
      {
        name: 'bind-challenge',
        command: 'auth.challenge',
        frameHex: Buffer.from(bindChallenge.frame).toString('hex')
      },
      {
        name: 'bind',
        command: 'auth.bind',
        frameHex: Buffer.from(bindRequest.frame).toString('hex')
      }
    ], {
      pythonSimSetup: 'sim.pairing_ready = False'
    })

    const challengeDecoded = protocol.decodeResponse(Buffer.from(results[0].responseHex, 'hex'), { encryptionKeyHex: TRANSPORT_KEY_HEX })
    expect(challengeDecoded.ok).toBe(true)
    expect(challengeDecoded.payload.pairingReady).toBe(false)

    const bindDecoded = protocol.decodeResponse(Buffer.from(results[1].responseHex, 'hex'), { encryptionKeyHex: TRANSPORT_KEY_HEX })
    expect(bindDecoded.ok).toBe(false)
    expect(bindDecoded.code).toBe(6)
  })

  test('successful bind should close pairing window and reject challenge replay', () => {
    const timestamp = 1710000000100
    const proof = createProofPayload({
      purpose: 'bind',
      deviceId: 'box-001',
      challengeId: 'bind-challenge-001',
      deviceNonce: 'bind-nonce-001',
      clientNonce: 'bind-client-replay',
      timestamp
    })
    const scenarios = [
      ['auth.challenge', { purpose: 'bind', timestamp: timestamp - 100 }],
      ['auth.bind', { deviceId: 'box-001', deviceName: '测试盒子', ...proof }],
      ['auth.bind', { deviceId: 'box-001', deviceName: '测试盒子', ...proof }]
    ]
    const requests = scenarios.map(([command, payload], index) => {
      const encoded = protocol.encodeCommand(command, payload, { seq: index + 1 })
      return { name: command, command, frameHex: Buffer.from(encoded.frame).toString('hex') }
    })
    const results = runSimulatorE2E(requests)

    expect(results[1].response.code).toBe(0)
    expect(results[1].pairingReady).toBe(false)
    expect(results[2].response.code).toBe(6)
  })

  test('should use the cloud frame header, big-endian length and SUM16 across JS and Python', () => {
    const encoded = protocol.encodeCommand('system.ping', {}, { seq: 0x2A })
    const frame = Buffer.from(encoded.frame)

    expect(frame[0]).toBe(0xEF)
    expect(frame[4]).toBe(0x01)
    expect(frame[5]).toBe(0x01)
    expect(frame[6]).toBe(0x08)
    expect(frame[7]).toBe(0x00)
    expect(frame[8]).toBe(0x00)
    expect(frame.readUInt16BE(9)).toBe(1)
    expect(frame[11]).toBe(0x01)
    expect(frame.readUInt16BE(frame.length - 2)).toBe(protocol.checksum16(frame.subarray(0, -2)))

    const results = runSimulatorE2E([{ name: 'ping', command: 'system.ping', frameHex: frame.toString('hex') }])
    const response = Buffer.from(results[0].responseHex, 'hex')
    expect(response[0]).toBe(0xFE)
    expect(response[6]).toBe(0x08)
    expect(response[11]).toBe(0x01)
    expect(protocol.decodeResponse(response)).toMatchObject({ ok: true, seq: 0, command: 'system.ping' })
  })

  test('cloud-document ping vectors should stay byte-for-byte stable', () => {
    const request = protocol.encodeCommand('system.ping', {}, { deviceIdentifierHex: 'A1B2C3' })
    expect(Buffer.from(request.frame).toString('hex').toUpperCase()).toBe(
      'EFA1B2C301010800000001010311'
    )

    const response = protocol.encodeResponse('system.ping', {
      battery: 87,
      rssi: -52,
      lockState: 'locked'
    }, { deviceIdentifierHex: 'A1B2C3' })
    expect(Buffer.from(response.frame).toString('hex').toUpperCase()).toBe(
      'FEA1B2C30101080000000E0100015702FFCC066C6F636B656407CA'
    )
  })

  test('XTEA-CTR payloads should round-trip between JS and the Python simulator', () => {
    protocol.setProtocolConfig({
      version: 'v1.2',
      frameMode: 'simple',
      encryptionType: 1,
      encryptionKeyHex: TRANSPORT_KEY_HEX
    })
    const encoded = protocol.encodeCommand('ambient.color', { hex: '#12ABEF' }, {
      deviceIdentifierHex: 'A1B2C3',
      encryptionSeed: 0x5A
    })
    const requestFrame = Buffer.from(encoded.frame)
    expect(requestFrame[7]).toBe(1)
    expect(requestFrame[8]).toBe(0x5A)
    expect(requestFrame.subarray(11, -2).includes(Buffer.from('#12ABEF'))).toBe(false)

    const [result] = runSimulatorE2E([{
      name: 'encrypted-ambient-color',
      command: 'ambient.color',
      frameHex: requestFrame.toString('hex')
    }], { pythonSimSetup: 'sim.bound = True\nsim.authorized = True' })
    const responseFrame = Buffer.from(result.responseHex, 'hex')
    expect(responseFrame[7]).toBe(1)
    expect(responseFrame[8]).toBeGreaterThan(0)
    expect(protocol.decodeResponse(responseFrame)).toMatchObject({
      ok: true,
      command: 'ambient.color',
      vehicleDelta: { ambientColor: '#12ABEF' }
    })
  })

  test('failed replies should contain only SubCommand and Result', () => {
    const response = Buffer.from(protocol.encodeResponse('auth.login', {}, {
      code: 4,
      deviceIdentifierHex: 'A1B2C3'
    }).frame)
    expect(response.readUInt16BE(9)).toBe(2)
    expect(response.subarray(11, -2).toString('hex').toUpperCase()).toBe('0204')
    expect(protocol.decodeResponse(response)).toMatchObject({
      ok: false,
      code: 4,
      command: 'auth.login'
    })
  })

  test('should keep extended speaker.play payload fields across JS and Python implementations', () => {
    const speakerBindChallengeRequest = protocol.encodeCommand('auth.challenge', {
      purpose: 'bind',
      timestamp: 1710000003900
    })
    const speakerBindProof = createProofPayload({
      purpose: 'bind',
      deviceId: 'box-speaker',
      challengeId: 'bind-challenge-001',
      deviceNonce: 'bind-nonce-001',
      clientNonce: 'speaker-bind-client',
      timestamp: 1710000004000
    })
    const bindRequest = protocol.encodeCommand('auth.bind', {
      deviceId: 'box-speaker',
      deviceName: '播报盒子',
      ...speakerBindProof
    })
    const speakerLoginChallengeRequest = protocol.encodeCommand('auth.challenge', {
      purpose: 'login',
      timestamp: 1710000004900
    })
    const speakerLoginProof = createProofPayload({
      purpose: 'login',
      deviceId: 'box-speaker',
      challengeId: 'login-challenge-002',
      deviceNonce: 'login-nonce-002',
      clientNonce: 'speaker-login-client',
      timestamp: 1710000005000
    })
    const loginRequest = protocol.encodeCommand('auth.login', {
      token: 'sim-master-token',
      ...speakerLoginProof
    })
    const playRequest = protocol.encodeCommand('speaker.play', {
      preset: '无麦K歌',
      source: 'karaoke-no-mic',
      playerName: '车载蓝牙播放器',
      live: true,
      fileName: 'karaoke.mp3'
    })

    const results = runSimulatorE2E([
      {
        name: 'speaker-bind-challenge',
        command: 'auth.challenge',
        frameHex: Buffer.from(speakerBindChallengeRequest.frame).toString('hex')
      },
      {
        name: 'speaker-bind',
        command: 'auth.bind',
        frameHex: Buffer.from(bindRequest.frame).toString('hex')
      },
      {
        name: 'speaker-login-challenge',
        command: 'auth.challenge',
        frameHex: Buffer.from(speakerLoginChallengeRequest.frame).toString('hex')
      },
      {
        name: 'speaker-login',
        command: 'auth.login',
        frameHex: Buffer.from(loginRequest.frame).toString('hex')
      },
      {
        name: 'extended-speaker-play',
        command: 'speaker.play',
        frameHex: Buffer.from(playRequest.frame).toString('hex')
      }
    ])

    expect(results[4].request.payload.preset).toBe('无麦K歌')
    expect(results[4].request.payload.source).toBe('karaoke-no-mic')
    expect(results[4].request.payload.playerName).toBe('车载蓝牙播放器')
    expect(results[4].request.payload).not.toHaveProperty('keyMap')
    expect(results[4].request.payload.live).toBe(true)
    expect(results[4].request.payload.fileName).toBe('karaoke.mp3')

    const decoded = protocol.decodeResponse(Buffer.from(results[4].responseHex, 'hex'))
    expect(decoded.ok).toBe(true)
    expect(decoded.vehicleDelta.speakerStatus).toBe('播放中')
    expect(results[4].simState.speakerStatus).toBe('播放中')
    expect(results[4].simState.recentSpeakerPreset).toBe('无麦K歌')
  })

  test('python decoder should reject unknown command and malformed ordered payload', () => {
    protocol.setProtocolConfig({ version: 'v1.2', frameMode: 'simple', encryptionType: 0, encryptionKeyHex: '' })
    const encoded = protocol.encodeCommand('system.ping', {})

    const unknownWireFrame = Buffer.from(encoded.frame)
    unknownWireFrame[6] = 0x6F
    unknownWireFrame.writeUInt16BE(protocol.checksum16(unknownWireFrame.subarray(0, -2)), unknownWireFrame.length - 2)
    expect(runPythonDecodeFailure(unknownWireFrame.toString('hex'))).toMatch(/unknown message/i)

    const challenge = protocol.encodeCommand('auth.challenge', { purpose: 'bind', timestamp: 1 })
    const malformedSimpleFrame = Buffer.from(challenge.frame)
    malformedSimpleFrame[12] = 0xFF
    malformedSimpleFrame.writeUInt16BE(protocol.checksum16(malformedSimpleFrame.subarray(0, -2)), malformedSimpleFrame.length - 2)
    expect(runPythonDecodeFailure(malformedSimpleFrame.toString('hex'))).toMatch(/invalid field length/i)
  })

  test('custom sound should upload, bind to a scene and play in one flow', () => {
    const checksum = 'd05374dc381d9b52806446a71c8e79b1'
    const requests = [
      ['data.start', { fileName: 'alert.mp3', size: 5, checksum, chunkSize: 120 }],
      ['data.chunk', { sessionId: 1, offset: 0, data: 'AAECAwQ=' }],
      ['data.finish', { sessionId: 1, size: 5, checksum }],
      ['speaker.sound', {
        source: 'custom',
        soundId: 'custom-1',
        soundName: '自定义音效 1',
        fileName: 'alert.mp3',
        templateId: 'voice-welcome'
      }],
      ['speaker.play', { preset: '自定义音效 1', source: 'custom', fileName: 'alert.mp3' }]
    ].map(([command, payload], index) => {
      const encoded = protocol.encodeCommand(command, payload, { seq: index + 1 })
      return { name: command, command, frameHex: Buffer.from(encoded.frame).toString('hex') }
    })

    const results = runSimulatorE2E(requests, {
      pythonSimSetup: 'sim.bound = True\nsim.authorized = True'
    })

    expect(results.map((item) => item.response.code)).toEqual([0, 0, 0, 0, 0])
    expect(results[0].response.payload.sessionId).toBe(1)
    expect(results[0].request.payload.size).toBe(5)
    expect(results[1].request.payload.offset).toBe(0)
    expect(results[3].response.vehicleDelta.speakerSound.templateId).toBe('voice-welcome')
    expect(results[4].response.vehicleDelta.speakerStatus).toBe('播放中')
  })

  test('custom sound commands should reject files that have not finished uploading', () => {
    const scenarios = [
      ['speaker.sound', {
        source: 'custom',
        soundId: 'custom-1',
        soundName: '自定义音效 1',
        fileName: 'missing.mp3',
        templateId: 'voice-welcome'
      }],
      ['speaker.play', { preset: '自定义音效 1', source: 'custom', fileName: 'missing.mp3' }],
      ['speaker.sound', {
        source: 'preset',
        soundId: 'welcome',
        soundName: '迎宾外放'
      }]
    ]
    const requests = scenarios.map(([command, payload], index) => {
      const encoded = protocol.encodeCommand(command, payload, { seq: index + 1 })
      return { name: command, command, frameHex: Buffer.from(encoded.frame).toString('hex') }
    })

    const results = runSimulatorE2E(requests, {
      pythonSimSetup: 'sim.bound = True\nsim.authorized = True'
    })

    expect(results.map((item) => item.response.code)).toEqual([3, 3, 3])
  })

  test('all authorized business commands should return matching cloud-frame acknowledgements', () => {
    const checksum = 'd05374dc381d9b52806446a71c8e79b1'
    const scenarios = [
      ['vehicle.unlock', {}],
      ['vehicle.lock', {}],
      ['vehicle.find', {}],
      ['ambient.switch', { enabled: true }],
      ['ambient.mode', { mode: '音乐律动', hex: '#74B8FF', value: 80 }],
      ['ambient.color', { hex: '#FF3366' }],
      ['ambient.brightness', { value: 65 }],
      ['ambient.zone', { zone: '全车同步' }],
      ['ambient.linkage', { ambientLinkage: { rule: 'welcome', enabled: true, color: '#74B8FF' } }],
      ['speaker.play', { preset: '车内喊话', source: 'cabin-mic', live: true }],
      ['speaker.volume', { volume: 70 }],
      ['speaker.template', { templateId: 'voice-welcome', templateName: '欢迎模板', enabled: true }],
      ['voice.module', { enabled: true }],
      ['voice.rule', { templateId: 'voice-welcome', rule: 'doorOpen', state: true }],
      ['voice.content', { templateId: 'voice-welcome', content: '欢迎上车', templateName: '欢迎模板' }],
      ['speaker.sound', { source: 'preset', soundId: 'welcome', soundName: '迎宾外放', fileName: '', templateId: 'voice-welcome' }],
      ['speaker.stop', {}],
      ['data.start', { fileName: 'alert.mp3', size: 5, checksum, chunkSize: 120 }],
      ['data.chunk', { sessionId: 1, offset: 0, data: 'AAECAwQ=' }],
      ['data.finish', { sessionId: 1, size: 5, checksum }]
    ]
    const requests = scenarios.map(([command, payload], index) => {
      const encoded = protocol.encodeCommand(command, payload, { seq: index + 1 })
      return { name: command, command, frameHex: Buffer.from(encoded.frame).toString('hex') }
    })

    const results = runSimulatorE2E(requests, {
      pythonSimSetup: 'sim.bound = True\nsim.authorized = True'
    })

    results.forEach((result, index) => {
      const requestFrame = Buffer.from(requests[index].frameHex, 'hex')
      const responseFrame = Buffer.from(result.responseHex, 'hex')
      const decoded = protocol.decodeResponse(Buffer.from(result.responseHex, 'hex'))
      expect(decoded.ok).toBe(true)
      expect(responseFrame[0]).toBe(0xFE)
      expect(responseFrame.subarray(1, 4)).toEqual(requestFrame.subarray(1, 4))
      expect(responseFrame[6]).toBe(requestFrame[6])
      expect(decoded.subCommand).toBe(result.request.subCommand)
      expect(decoded.seq).toBe(0)
      expect(decoded.command).toBe(scenarios[index][0])
    })
  })

  test('ambient linkage rule patches should fit one-byte fields and merge on the simulator', () => {
    const patches = [
      { rule: 'welcome', enabled: true, color: '#74B8FF' },
      { rule: 'turnSignal', enabled: true, leftColor: '#FFB800', rightColor: '#5AD7C8' },
      { rule: 'brakeAlert', enabled: true, color: '#FF5B5B' },
      {
        rule: 'speedAdaptive',
        enabled: true,
        lowSpeed: 20,
        highSpeed: 80,
        lowColor: '#74B8FF',
        highColor: '#FF5B5B',
        highBrightness: 90
      }
    ]
    const requests = patches.map((ambientLinkage, index) => {
      const payload = { ambientLinkage }
      expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).toBeLessThan(256)
      const encoded = protocol.encodeCommand('ambient.linkage', payload, { seq: index + 1 })
      return {
        name: `ambient-linkage-${ambientLinkage.rule}`,
        command: 'ambient.linkage',
        frameHex: Buffer.from(encoded.frame).toString('hex')
      }
    })

    const results = runSimulatorE2E(requests, {
      pythonSimSetup: 'sim.bound = True\nsim.authorized = True'
    })

    expect(results.map((item) => item.response.code)).toEqual([0, 0, 0, 0])
    expect(results[3].simState.ambientLinkage).toEqual({
      welcome: { enabled: true, color: '#74B8FF' },
      turnSignal: { enabled: true, leftColor: '#FFB800', rightColor: '#5AD7C8' },
      brakeAlert: { enabled: true, color: '#FF5B5B' },
      speedAdaptive: {
        enabled: true,
        lowSpeed: 20,
        highSpeed: 80,
        lowColor: '#74B8FF',
        highColor: '#FF5B5B',
        highBrightness: 90
      }
    })
  })

  test('simulator should reject malformed ambient linkage patches', () => {
    const invalidPatches = [
      { rule: 'unknown', enabled: true, color: '#74B8FF' },
      { rule: 'welcome', enabled: true, color: '冰蓝' },
      { rule: 'speedAdaptive', enabled: true, lowSpeed: 90, highSpeed: 80, lowColor: '#74B8FF', highColor: '#FF5B5B', highBrightness: 90 },
      { welcome: { enabled: true } }
    ]
    const requests = invalidPatches.map((ambientLinkage, index) => {
      const encoded = protocol.encodeCommand('ambient.linkage', { ambientLinkage })
      return { name: `invalid-linkage-${index}`, command: 'ambient.linkage', frameHex: Buffer.from(encoded.frame).toString('hex') }
    })
    const results = runSimulatorE2E(requests, {
      pythonSimSetup: 'sim.bound = True\nsim.authorized = True'
    })
    expect(results.map((item) => item.response.code)).toEqual([3, 3, 3, 3])
  })

  test('custom sound transfer should reject wrong offset and wrong checksum', () => {
    const checksum = 'd05374dc381d9b52806446a71c8e79b1'
    const scenarios = [
      ['data.start', { fileName: 'alert.mp3', size: 5, checksum, chunkSize: 120 }],
      ['data.chunk', { sessionId: 1, offset: 2, data: 'AAECAwQ=' }],
      ['data.finish', { sessionId: 1, size: 5, checksum: '00000000000000000000000000000000' }]
    ]
    const requests = scenarios.map(([command, payload], index) => {
      const encoded = protocol.encodeCommand(command, payload, { seq: index + 1 })
      return { name: command, command, frameHex: Buffer.from(encoded.frame).toString('hex') }
    })
    const results = runSimulatorE2E(requests, {
      pythonSimSetup: 'sim.bound = True\nsim.authorized = True'
    })

    expect(results[0].response.code).toBe(0)
    expect(results[1].response.code).toBe(3)
    expect(results[2].response.code).toBe(3)
  })

  test('custom sound start should reject oversized files, bad checksums and oversized chunks', () => {
    const scenarios = [
      ['data.start', { fileName: 'large.mp3', size: 512 * 1024 + 1, checksum: 'd05374dc381d9b52806446a71c8e79b1', chunkSize: 120 }],
      ['data.start', { fileName: 'bad.mp3', size: 5, checksum: 'not-md5', chunkSize: 120 }],
      ['data.start', { fileName: 'chunk.mp3', size: 5, checksum: 'd05374dc381d9b52806446a71c8e79b1', chunkSize: 121 }]
    ]
    const requests = scenarios.map(([command, payload], index) => {
      const encoded = protocol.encodeCommand(command, payload)
      return { name: `invalid-data-start-${index}`, command, frameHex: Buffer.from(encoded.frame).toString('hex') }
    })
    const results = runSimulatorE2E(requests, {
      pythonSimSetup: 'sim.bound = True\nsim.authorized = True'
    })
    expect(results.map((item) => item.response.code)).toEqual([3, 3, 3])
  })

  test('hardware value ranges should match the mini program controls', () => {
    const scenarios = [
      ['speaker.volume', { volume: 9 }],
      ['speaker.volume', { volume: 10 }],
      ['speaker.volume', { volume: 100 }],
      ['speaker.volume', { volume: 101 }],
      ['ambient.brightness', { value: 0 }],
      ['ambient.brightness', { value: 100 }],
      ['ambient.brightness', { value: 101 }],
      ['ambient.mode', { mode: '音乐律动', value: 101 }]
    ]
    const requests = scenarios.map(([command, payload], index) => {
      const encoded = protocol.encodeCommand(command, payload, { seq: index + 1 })
      return { name: command, command, frameHex: Buffer.from(encoded.frame).toString('hex') }
    })
    const results = runSimulatorE2E(requests, {
      pythonSimSetup: 'sim.bound = True\nsim.authorized = True'
    })

    expect(results.map((item) => item.response.code)).toEqual([3, 0, 0, 3, 0, 0, 3, 3])
  })
})
