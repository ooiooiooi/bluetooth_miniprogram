/* global getCurrentPages */

Component({
  data: {
    selected: 0,
    themeMode: 'light',
    color: '#8a93a5',
    selectedColor: '#256cff',
    list: [
      {
        pagePath: '/pages/home/index',
        text: '首页',
        short: '首'
      },
      {
        pagePath: '/pages/key/index',
        text: '蓝牙钥匙',
        short: '钥'
      },
      {
        pagePath: '/pages/scene/index',
        text: '氛围灯',
        short: '灯'
      },
      {
        pagePath: '/pages/mine/index',
        text: '语音控制',
        short: '音'
      }
    ]
  },
  methods: {
    switchTab(event) {
      const { path, index } = event.currentTarget.dataset
      const nextIndex = Number(index)
      if (!Number.isNaN(nextIndex) && nextIndex === this.data.selected) {
        return
      }
      if (!Number.isNaN(nextIndex)) {
        this.setData({ selected: nextIndex })
      }
      wx.switchTab({ url: path })
    },
    updateSelected() {
      const pages = getCurrentPages()
      const currentPage = pages[pages.length - 1]
      if (!currentPage) {
        return
      }

      const route = `/${currentPage.route}`
      const selected = this.data.list.findIndex((item) => item.pagePath === route)
      if (selected >= 0) {
        this.setData({ selected })
      }
    },
    refreshTheme() {
      const app = typeof getApp === 'function' ? getApp() : null
      const uiState = app && typeof app.getUiState === 'function'
        ? app.getUiState()
        : { themeMode: 'light' }
      this.setData({
        themeMode: uiState.themeMode || 'light'
      })
    }
  },
  lifetimes: {
    attached() {
      this.updateSelected()
      this.refreshTheme()
    }
  },
  pageLifetimes: {
    show() {
      this.updateSelected()
      this.refreshTheme()
    }
  }
})
