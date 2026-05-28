const fs = require('fs')
const path = require('path')
const vm = require('vm')

describe('scene color math', () => {
  let context

  beforeAll(() => {
    const code = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/scene/index.js'), 'utf8')
    const pureCode = code.replace(/Page\(\{[\s\S]*\}\)/, '')
    
    context = vm.createContext({
      console,
      Math,
      parseInt,
      Number,
      String,
      Object,
      require: () => ({ lightModes: [], defaultSmartLinkage: [], clone: (x) => JSON.parse(JSON.stringify(x)) })
    })
    vm.runInContext(pureCode, context)
  })

  test('rgbToHsv should convert correctly', () => {
    const { rgbToHsv } = context
    expect(rgbToHsv(255, 0, 0)).toEqual({ h: 0, s: 100, v: 100 })
    expect(rgbToHsv(0, 255, 0)).toEqual({ h: 120, s: 100, v: 100 })
    expect(rgbToHsv(0, 0, 255)).toEqual({ h: 240, s: 100, v: 100 })
    expect(rgbToHsv(0, 255, 255)).toEqual({ h: 180, s: 100, v: 100 })
  })

  test('hsvToRgb should convert correctly', () => {
    const { hsvToRgb } = context
    expect(hsvToRgb(0, 100, 100)).toEqual({ r: 255, g: 0, b: 0 })
    expect(hsvToRgb(120, 100, 100)).toEqual({ r: 0, g: 255, b: 0 })
    expect(hsvToRgb(180, 100, 100)).toEqual({ r: 0, g: 255, b: 255 })
  })

  test('buildCustomColor should generate full color object from rgb', () => {
    const { buildCustomColor } = context
    const color = buildCustomColor({ red: 0, green: 255, blue: 255 })
    expect(color.hexNoAlpha.toUpperCase()).toBe('#00FFFF')
    expect(color.h).toBe(180)
    expect(color.s).toBe(100)
    expect(color.v).toBe(100)
  })

  test('buildCustomColor should generate full color object from hsv', () => {
    const { buildCustomColor } = context
    const color = buildCustomColor({ h: 180, s: 100, v: 100 })
    expect(color.hexNoAlpha.toUpperCase()).toBe('#00FFFF')
    expect(color.red).toBe(0)
    expect(color.green).toBe(255)
    expect(color.blue).toBe(255)
  })
})
