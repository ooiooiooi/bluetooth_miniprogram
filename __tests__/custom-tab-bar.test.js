const simulate = require('miniprogram-simulate')
const path = require('path')

describe('custom-tab-bar', () => {
  let id

  beforeAll(() => {
    id = simulate.load(path.join(__dirname, '../miniprogram/custom-tab-bar/index'))
  })

  beforeEach(() => {
    global.getCurrentPages = jest.fn(() => [{ route: 'pages/home/index' }])
    global.getApp = jest.fn(() => ({
      getUiState: () => ({ themeMode: 'light' })
    }))
    global.wx = {
      switchTab: jest.fn()
    }
  })

  test('should render properly and have initial state', () => {
    const comp = simulate.render(id)
    const parent = document.createElement('parent-wrapper')
    comp.attach(parent)

    expect(comp.data.selected).toBe(0)
    expect(comp.data.list.length).toBe(4)

    const labels = comp.querySelectorAll('.custom-tab-bar__label')
    expect(labels.length).toBe(4)
    expect(labels[0].dom.innerHTML).toContain('首页')
    expect(labels[1].dom.innerHTML).toContain('蓝牙钥匙')
  })

  test('should change active tab when clicked', async () => {
    const comp = simulate.render(id)
    const parent = document.createElement('parent-wrapper')
    comp.attach(parent)

    const items = comp.querySelectorAll('.custom-tab-bar__item')
    // Click second item
    items[1].dispatchEvent('tap')
    
    await simulate.sleep(10)
    
    // check if it triggered switchTab
    expect(global.wx.switchTab).toHaveBeenCalledWith({ url: '/pages/key/index' })
  })
})
