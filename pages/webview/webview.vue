<template>
  <view class="webview-page">
    <web-view 
      v-if="webUrl && !authPending"
      :src="webUrl" 
      @message="onMessage"
      @error="onError"
      @load="onLoad"
    />

    <!-- 权限申请中 / 等待授权 -->
    <view v-if="authPending" class="perm-mask">
      <view class="perm-card">
        <text class="perm-icon">🎙️</text>
        <text class="perm-title">需要麦克风权限</text>
        <text class="perm-desc">该控制器需要通过麦克风识别语音口令。请点击下方的"立即授权"，并在系统弹窗中选择"允许"。</text>
        <view class="perm-btn primary" @click="doRequestMicPermission">
          <text class="perm-btn-text">{{ hasAsked ? '重新授权' : '立即授权' }}</text>
        </view>
        <view class="perm-btn ghost" @click="skipAuth">
          <text class="perm-btn-text ghost-text">先跳过，直接打开</text>
        </view>
      </view>
    </view>

    <!-- 右下角常驻麦克风授权入口 -->
    <view v-if="webUrl && !authPending" class="mic-float" @click="recheckMicPermission">
      <text class="mic-float-icon">{{ micGranted ? '🎙️' : '⚠️' }}</text>
    </view>
  </view>
</template>

<script>
import {
  isAndroidApp,
  ensureMediaPermission,
  hasAllPermissions,
  AUDIO_PERMISSIONS,
  openAppPermissionSettings,
  hookWebviewMediaPermissionWithRetry,
  resetMediaHookCache
} from '../../utils/android-media-permission.js'

export default {
  data() {
    return {
      webUrl: '',
      authPending: false,   // 是否正在等待用户授权
      micGranted: true,     // App 层麦克风运行时权限
      hasAsked: false,      // 是否已经弹过一次系统授权框
      _cancelHook: null,
      _backWatch: null,
      _hooked: 0,
      _hookStarts: 0,
      _hookFailed: false
    }
  },
  onLoad(options) {
    if (options && options.url) {
      let url = decodeURIComponent(options.url)
      if (url.startsWith('http') || url.startsWith('file://')) {
        // 把 App 解析的 IP 直连地址、会话号和卡片 ID 带到页面：
        // 前两者供 HTML 替换接口域名，卡片 ID 供注入脚本隔离 localStorage
        const apiBase = uni.getStorageSync('api_ip_base')
        const sid = uni.getStorageSync('api_session_id')
        const cardId = options.cardId ? decodeURIComponent(options.cardId) : ''
        const params = []
        if (apiBase && sid && url.indexOf('__apiBase=') === -1) {
          params.push('__apiBase=' + encodeURIComponent(apiBase))
          params.push('__sid=' + encodeURIComponent(sid))
        }
        if (cardId && url.indexOf('__cardId=') === -1) {
          params.push('__cardId=' + encodeURIComponent(cardId))
        }
        if (params.length) {
          url += (url.indexOf('#') === -1 ? '#' : '&') + params.join('&')
        }
        this.webUrl = url
      }
      if (options.title) {
        uni.setNavigationBarTitle({ title: decodeURIComponent(options.title) })
      }
    }

    // #ifdef APP-PLUS
    if (this.webUrl) {
      this.prepareMediaPermission()
    }
    // #endif
  },
  onHide() {
    // 页面被覆盖时先停掉轮询，不在后台空转
    this.stopHook()
    this.clearBackWatch()
  },
  onUnload() {
    this.stopHook()
    this.clearBackWatch()
    // #ifdef APP-PLUS
    // 原生 WebView 即将被回收，清掉注入记录，避免下次进入误判为已注入
    resetMediaHookCache()
    // #endif
  },
  // #ifdef APP-PLUS
  /**
   * 处理返回。
   *
   * 这里绝对不能 return true 去拦截：含 <web-view> 的页面里，
   * uni.navigateBack() 会被 web-view 抢去先做 H5 的历史后退，
   * 一旦再拦截掉默认逻辑，页面就再也退不出去（点返回毫无反应）。
   *
   * 可行的做法是「不拦截」，但先把承载 H5 的子窗口移除掉，
   * 这样返回时 web-view 已经没有历史可退，就会直接落到退出页面上。
   */
  onBackPress(options) {
    // 自己发起的导航回调，不做处理，避免和 uni-app 的默认流程打架
    if (options && options.from === 'navigateBack') return false

    this.stopHook()
    this.dismissChildWebviews()

    // 兜底：极少数机型在子窗口移除后仍不退出，400ms 后强制退一次
    this._backWatch = setTimeout(() => {
      this._backWatch = null
      const pages = getCurrentPages()
      const top = pages && pages.length ? pages[pages.length - 1] : null
      const stillHere = top && (top.route === 'pages/webview/webview' || top.$page && top.$page.path === 'pages/webview/webview')
      if (stillHere && pages.length > 1) {
        console.warn('[WebView] 返回未生效，强制退出')
        uni.navigateBack({ delta: 1 })
      }
    }, 400)

    return false
  },
  // #endif
  methods: {
    /** 清理返回兜底定时器 */
    clearBackWatch() {
      if (this._backWatch) {
        clearTimeout(this._backWatch)
        this._backWatch = null
      }
    },

    /** 停止 WebView 授权轮询 */
    stopHook() {
      if (this._cancelHook) {
        this._cancelHook()
        this._cancelHook = null
      }
    },

    /**
     * 移除 <web-view> 创建的子窗口。
     * 子窗口还在时，返回会被它消费去后退 H5 历史（尤其是 SPA），
     * 表现为「点了返回只退了一步页面，要连点好几次才出去」。
     */
    dismissChildWebviews() {
      try {
        const pages = getCurrentPages()
        const page = pages && pages.length ? pages[pages.length - 1] : null
        if (!page || typeof page.$getAppWebview !== 'function') return
        const parent = page.$getAppWebview()
        if (!parent || typeof parent.children !== 'function') return
        const children = parent.children() || []
        for (let i = 0; i < children.length; i++) {
          const wv = children[i]
          try {
            // 'none' 表示无过渡动画，同步移除，避免在返回过程中抖动
            if (wv && typeof wv.close === 'function') wv.close('none')
          } catch (e) {
            /* 子窗口可能已被销毁，忽略 */
          }
        }
      } catch (e) {
        console.warn('[WebView] 移除子窗口失败:', e && e.message)
      }
    },
    /**
     * 进入页面后先确保麦克风权限 + 给 WebView 打通授权通道
     */
    prepareMediaPermission() {
      if (!isAndroidApp()) return

      if (hasAllPermissions(AUDIO_PERMISSIONS)) {
        this.micGranted = true
        this.authPending = false
        this.startHook()
        return
      }

      // 尚未授权：先展示用途说明，再由用户主动触发系统弹窗
      this.micGranted = false
      this.authPending = true
    },

    doRequestMicPermission() {
      if (!isAndroidApp()) {
        this.authPending = false
        return
      }
      ensureMediaPermission({ includeVideo: false }).then((res) => {
        this.hasAsked = true
        if (res.allGranted) {
          this.micGranted = true
          this.authPending = false
          uni.showToast({ title: '麦克风权限已开启', icon: 'success' })
          this.startHook()
          return
        }
        if (res.deniedAlways && res.deniedAlways.length > 0) {
          // 用户勾选了"不再询问"，只能去系统设置里手动开
          uni.showModal({
            title: '麦克风权限被禁止',
            content: '麦克风权限已被永久拒绝，需要到系统设置中手动开启后才能使用语音控制。是否前往设置？',
            confirmText: '去设置',
            cancelText: '取消',
            success: (r) => {
              if (r.confirm) {
                openAppPermissionSettings()
              } else {
                this.authPending = false
              }
            }
          })
          return
        }
        uni.showToast({ title: '未获得麦克风权限，语音功能不可用', icon: 'none' })
      })
    },

    skipAuth() {
      this.authPending = false
      this.startHook()
    },

    /**
     * 重新检查权限，未授权则重新引导授权
     */
    recheckMicPermission() {
      if (!isAndroidApp()) {
        uni.showToast({ title: '当前非 Android App 环境', icon: 'none' })
        return
      }
      if (hasAllPermissions(AUDIO_PERMISSIONS)) {
        this.micGranted = true
        if (this._hooked === 0) this.startHook()
        uni.showToast({ title: '麦克风权限正常', icon: 'none' })
        return
      }
      this.micGranted = false
      this.hasAsked = true
      uni.showModal({
        title: '麦克风权限未开启',
        content: '语音控制需要麦克风权限。是否现在授权？',
        confirmText: '去授权',
        cancelText: '取消',
        success: (r) => {
          if (r.confirm) this.doRequestMicPermission()
        }
      })
    },

    /**
     * 给承载 H5 的 WebView 注入 WebChromeClient，
     * 让网页的 getUserMedia 请求能被宿主 App grant
     */
    startHook() {
      if (!isAndroidApp()) return
      // 已经有成果、或者已经失败过两轮就不用再试了，避免反复反射拖慢页面
      if (this._hooked > 0 || this._hookFailed || this._hookStarts >= 2) return
      this._hookStarts++

      // 需要等 <web-view> 渲染出来拿到实例，用 nextTick + 短轮询
      this.$nextTick(() => {
        this._cancelHook = hookWebviewMediaPermissionWithRetry({
          retry: 10,
          interval: 120,
          onDone: (n) => {
            this._cancelHook = null
            this._hooked = n
            if (n > 0) {
              console.log('[WebView] 媒体授权桥接成功, 数量:', n)
            } else {
              this._hookFailed = true
              console.warn('[WebView] 未找到原生 WebView，如无法录音请检查是否已正式打包')
            }
          }
        })
      })
    },

    /**
     * H5 -> App 的消息通道。
     * H5 可以主动请求授权：
     *   uni.postMessage({ data: { type: 'requestMicPermission' } })
     */
    onMessage(e) {
      const raw = e && e.detail && e.detail.data
      const list = Array.isArray(raw) ? raw : [raw]
      const msg = list[list.length - 1]
      console.log('webview message:', JSON.stringify(msg))
      if (!msg) return
      if (msg.type === 'requestMicPermission') {
        this.doRequestMicPermission()
      }
    },

    onError(e) {
      console.error('webview error:', e && e.detail && e.detail.src)
      uni.showToast({ title: '加载失败', icon: 'none' })
    },

    onLoad() {
      console.log('webview loaded')
      // H5 加载完成后再补一次 hook，防止 <web-view> 内部重建了 WebView
      if (isAndroidApp() && this._hooked === 0) {
        this.startHook()
      }
    }
  }
}
</script>

<style lang="scss" scoped>
.webview-page {
  width: 100%;
  height: 100vh;
  background: #000;
  position: relative;
}

web-view {
  width: 100%;
  height: 100%;
}

/* 权限引导遮罩 */
.perm-mask {
  position: fixed;
  left: 0;
  right: 0;
  top: 0;
  bottom: 0;
  background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 999;
}

.perm-card {
  width: 600rpx;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 28rpx;
  padding: 50rpx 40rpx 40rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.perm-icon {
  font-size: 90rpx;
  margin-bottom: 24rpx;
}

.perm-title {
  font-size: 38rpx;
  font-weight: 600;
  color: #ffffff;
  margin-bottom: 24rpx;
}

.perm-desc {
  font-size: 27rpx;
  line-height: 1.7;
  color: rgba(255, 255, 255, 0.65);
  text-align: center;
  margin-bottom: 44rpx;
}

.perm-btn {
  width: 100%;
  height: 92rpx;
  border-radius: 16rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 20rpx;

  &.primary {
    background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  }

  &.ghost {
    background: transparent;
  }
}

.perm-btn-text {
  font-size: 32rpx;
  color: #ffffff;
  font-weight: 500;
}

.ghost-text {
  color: rgba(255, 255, 255, 0.5);
  font-weight: 400;
}

/* 右下角麦克风入口 */
.mic-float {
  position: fixed;
  right: 30rpx;
  bottom: calc(40rpx + env(safe-area-inset-bottom));
  width: 84rpx;
  height: 84rpx;
  border-radius: 50%;
  background: rgba(26, 26, 46, 0.75);
  border: 1px solid rgba(255, 255, 255, 0.15);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 998;
}

.mic-float-icon {
  font-size: 38rpx;
}
</style>
