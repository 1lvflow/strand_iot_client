/**
 * Android WebView 麦克风 / 摄像头权限适配模块（仅 App 端可用）
 *
 * ── 为什么需要这个文件 ────────────────────────────────────────────────────
 * Android 上 H5 调用 navigator.mediaDevices.getUserMedia() 需要同时满足两层授权：
 *
 *   第 1 层：App 运行时权限（Android 6.0+）
 *           RECORD_AUDIO            麦克风
 *           MODIFY_AUDIO_SETTINGS   缺它会导致打开流时报 "Could not start audio source"
 *           CAMERA                  摄像头（如 H5 还用到 video）
 *
 *   第 2 层：WebView 的 WebChromeClient.onPermissionRequest()
 *           Android WebView 的默认实现是「不处理」→ 等价于 deny()，
 *           即使系统权限已授予，getUserMedia 依旧抛 NotAllowedError / Permission denied。
 *           必须由宿主 App 显式调用 PermissionRequest.grant()。
 *
 * 本模块负责：
 *   1. ensureMediaPermission()  申请第 1 层权限，并处理「拒绝/永久拒绝」引导到系统设置
 *   2. hookWebviewMediaPermission()  找到承载 H5 的原生 WebView，
 *      替换 WebChromeClient，在 onPermissionRequest 里 grant AUDIO / VIDEO
 *   3. openAppPermissionSettings()   跳转到本应用的系统权限设置页
 *
 * 注意：修改 manifest.json 权限后必须【重新打包】(云打包 / 制作自定义基座)，
 *       标准真机运行基座不会带上新权限。
 */

const LOG_TAG = '[WebViewMicPerm]'

/** 麦克风所需的 Android 运行时权限 */
export const AUDIO_PERMISSIONS = [
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS'
]

/** 摄像头所需的 Android 运行时权限 */
export const VIDEO_PERMISSIONS = ['android.permission.CAMERA']

/** PermissionRequest 资源常量 */
export const RES_AUDIO_CAPTURE = 'android.webkit.resource.AUDIO_CAPTURE'
export const RES_VIDEO_CAPTURE = 'android.webkit.resource.VIDEO_CAPTURE'

/* ────────────────────────────── 基础工具 ────────────────────────────── */

function log(...args) {
  console.log(LOG_TAG, ...args)
}

function warn(...args) {
  console.warn(LOG_TAG, ...args)
}

/** 判断是否为 App 端的 Android 平台 */
export function isAndroidApp() {
  return (
    typeof plus !== 'undefined' &&
    plus.os &&
    plus.os.name === 'Android'
  )
}

function getMainActivity() {
  return plus.android.runtimeMainActivity()
}

/** importClass 结果缓存：避免每次反射都走 importClass（开销不小，且轮询时会反复命中） */
const _classCache = {}

function javaClass(name) {
  if (!_classCache[name]) {
    _classCache[name] = plus.android.importClass(name)
  }
  return _classCache[name]
}

/** Java 对象身份标识，用于去重 / 排除指定实例 */
function identityKey(obj) {
  try {
    return String(plus.android.invoke(javaClass('java.lang.System'), 'identityHashCode', obj))
  } catch (e) {
    return null
  }
}

/** 类名继承链缓存：同一个 View 类只需解析一次 */
const _classChainCache = {}

function getClassName(obj) {
  try {
    const cls = plus.android.invoke(obj, 'getClass')
    return String(plus.android.invoke(cls, 'getName'))
  } catch (e) {
    return ''
  }
}

/** 判断 Java 对象是否为 targetClass 本身或其子类 */
function isSubclassOf(obj, targetClass) {
  try {
    const key = getClassName(obj)
    if (!key) return false
    let chain = _classChainCache[key]
    if (!chain) {
      chain = []
      let cls = plus.android.invoke(obj, 'getClass')
      let guard = 0
      while (cls && guard++ < 12) {
        const name = String(plus.android.invoke(cls, 'getName'))
        if (!name || name === 'java.lang.Object') break
        chain.push(name)
        cls = plus.android.invoke(cls, 'getSuperclass')
      }
      _classChainCache[key] = chain
    }
    return chain.indexOf(targetClass) !== -1
  } catch (e) {
    /* ignore */
  }
  return false
}

function isWebViewInstance(obj) {
  return (
    isSubclassOf(obj, 'android.webkit.WebView') ||
    isSubclassOf(obj, 'com.tencent.smtt.sdk.WebView') // 兼容 X5 内核
  )
}

/* ────────────────────── 第 1 层：App 运行时权限 ────────────────────── */

/** 检查单个运行时权限是否已授予 */
export function checkSelfPermission(permission) {
  try {
    const main = getMainActivity()
    const result = plus.android.invoke(main, 'checkSelfPermission', permission)
    // PackageManager.PERMISSION_GRANTED === 0
    return Number(result) === 0
  } catch (e) {
    warn('checkSelfPermission 失败:', permission, e && e.message)
    return false
  }
}

/** 检查一组权限是否全部已授予 */
export function hasAllPermissions(permissions) {
  if (!isAndroidApp()) return true
  return permissions.every((p) => checkSelfPermission(p))
}

/**
 * 申请运行时权限
 * @param {Array<String>} permissions
 * @returns {Promise<{granted:Array, deniedPresent:Array, deniedAlways:Array, allGranted:Boolean}>}
 */
export function requestPermissions(permissions) {
  return new Promise((resolve) => {
    if (!isAndroidApp()) {
      resolve({
        granted: permissions.slice(),
        deniedPresent: [],
        deniedAlways: [],
        allGranted: true
      })
      return
    }
    plus.android.requestPermissions(
      permissions,
      (result) => {
        const granted = result.granted || []
        const deniedPresent = result.deniedPresent || []
        const deniedAlways = result.deniedAlways || []
        log('requestPermissions =>', JSON.stringify({ granted, deniedPresent, deniedAlways }))
        resolve({
          granted,
          deniedPresent,
          deniedAlways,
          allGranted: granted.length > 0 && deniedPresent.length === 0 && deniedAlways.length === 0
        })
      },
      (err) => {
        warn('requestPermissions error:', err && err.message)
        resolve({ granted: [], deniedPresent: permissions.slice(), deniedAlways: [], allGranted: false })
      }
    )
  })
}

/**
 * 确保已获得麦克风权限（已授予则静默通过）
 * @param {Object} opts { includeVideo:Boolean }
 */
export function ensureMediaPermission(opts = {}) {
  const permissions = AUDIO_PERMISSIONS.concat(opts.includeVideo ? VIDEO_PERMISSIONS : [])
  if (hasAllPermissions(permissions)) {
    return Promise.resolve({ granted: permissions.slice(), deniedPresent: [], deniedAlways: [], allGranted: true })
  }
  return requestPermissions(permissions)
}

/** 跳转到本应用的系统权限设置页 */
export function openAppPermissionSettings() {
  try {
    const main = getMainActivity()
    const Intent = plus.android.importClass('android.content.Intent')
    const Settings = plus.android.importClass('android.provider.Settings')
    const Uri = plus.android.importClass('android.net.Uri')
    const intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
    const packageName = plus.android.invoke(main, 'getPackageName')
    plus.android.invoke(intent, 'setData', Uri.parse('package:' + packageName))
    main.startActivity(intent)
    return true
  } catch (e) {
    warn('打开系统设置失败:', e && e.message)
    return false
  }
}

/**
 * 切换 AudioManager 到通话模式（VOICE_COMMUNICATION 音频源）
 * 少数机型 WebView 采集失败 ("Could not start audio source") 时可尝试开启。
 * 副作用：音频路由可能切到听筒，用完请 setCommunicationMode(false)。
 */
export function setCommunicationMode(enabled) {
  try {
    const main = getMainActivity()
    const AudioManager = plus.android.importClass('android.media.AudioManager')
    const am = plus.android.invoke(main, 'getSystemService', 'audio')
    if (!am) return false
    const mode = enabled
      ? Number(plus.android.getAttribute(AudioManager, 'MODE_IN_COMMUNICATION'))
      : Number(plus.android.getAttribute(AudioManager, 'MODE_NORMAL'))
    plus.android.invoke(am, 'setMode', mode)
    return true
  } catch (e) {
    warn('setCommunicationMode 失败:', e && e.message)
    return false
  }
}

/* ──────────────── 第 2 层：WebView 的 onPermissionRequest ──────────────── */

/** 当前 JS 上下文所在的原生 WebView */
function getCurrentNativeWebView() {
  try {
    if (typeof plus.android.currentWebview === 'function') {
      return plus.android.currentWebview()
    }
  } catch (e) {
    /* ignore */
  }
  return null
}

/** 由 plus WebviewObject 取得原生 android.webkit.WebView */
function getNativeViewFromWebview(wv) {
  if (!wv) return null
  const candidates = ['nativeInstanceObject', 'getAndroidView', 'getNativeView', 'instanceObject']
  for (let i = 0; i < candidates.length; i++) {
    const name = candidates[i]
    if (typeof wv[name] === 'function') {
      try {
        const v = wv[name]()
        if (v) return v
      } catch (e) {
        /* 继续尝试下一个 */
      }
    }
  }
  return null
}

/** 当前页面的 plus WebviewObject */
function getCurrentAppWebview() {
  try {
    const pages = getCurrentPages()
    const page = pages && pages.length ? pages[pages.length - 1] : null
    if (page) {
      if (typeof page.$getAppWebview === 'function') {
        const wv = page.$getAppWebview()
        if (wv) return wv
      }
      const proxy = page.$vm || page.$vmProxy || null
      if (proxy && typeof proxy.$getAppWebview === 'function') {
        const wv = proxy.$getAppWebview()
        if (wv) return wv
      }
    }
  } catch (e) {
    warn('从 getCurrentPages 获取 webview 失败:', e && e.message)
  }
  try {
    // 兜底：plus 标准 API，取当前 JS 上下文所在的窗口
    if (typeof plus.webview !== 'undefined' && typeof plus.webview.currentWebview === 'function') {
      return plus.webview.currentWebview()
    }
  } catch (e) {
    warn('plus.webview.currentWebview 失败:', e && e.message)
  }
  return null
}

/** 遍历 Activity 视图树，收集所有原生 WebView */
function collectWebViewsFromDecorView() {
  const result = []
  try {
    const main = getMainActivity()
    const window = plus.android.invoke(main, 'getWindow')
    const root = plus.android.invoke(window, 'getDecorView')
    if (!root) return result

    const stack = [root]
    let guard = 0
    while (stack.length && guard++ < 400) {
      const view = stack.pop()
      if (!view) continue
      try {
        if (isWebViewInstance(view)) result.push(view)
        if (isSubclassOf(view, 'android.view.ViewGroup')) {
          const count = Number(plus.android.invoke(view, 'getChildCount')) || 0
          for (let i = 0; i < count; i++) {
            const child = plus.android.invoke(view, 'getChildAt', i)
            if (child) stack.push(child)
          }
        }
      } catch (e) {
        /* ignore */
      }
    }
  } catch (e) {
    warn('遍历视图树失败:', e && e.message)
  }
  return result
}

/** 收集需要挂载授权能力的原生 WebView（children 命中即短路，不走重活） */
function collectTargetNativeWebViews(allowScan) {
  const appWebview = getCurrentAppWebview()

  // 路径 1（快）：<web-view> 作为子窗口 append 在当前页面上
  try {
    const children = appWebview && typeof appWebview.children === 'function' ? appWebview.children() : []
    if (children && children.length) {
      const views = []
      for (let i = 0; i < children.length; i++) {
        const nv = getNativeViewFromWebview(children[i])
        if (nv) views.push(nv)
      }
      if (views.length) return views
    }
  } catch (e) {
    warn('读取子 webview 失败:', e && e.message)
  }

  if (!allowScan) {
    // 刚进页面时先只走快路径，把重活挪到后面几次，避免拖慢首帧和返回响应
    return []
  }

  // 路径 2（慢）：遍历整个 Activity 视图树。
  // 必须排除 uni-app 页面自身的 WebView —— 换掉它的 WebChromeClient 会影响
  // 页面自带的能力（如 onShowFileChooser）。尽可能多渠道识别出「自己」。
  const selfKeys = {}
  const tryMark = (v) => {
    if (!v) return
    const k = identityKey(v)
    if (k) selfKeys[k] = true
  }
  tryMark(getCurrentNativeWebView())
  tryMark(getNativeViewFromWebview(appWebview))

  const pending = []
  const seen = {}
  const all = collectWebViewsFromDecorView()
  for (let i = 0; i < all.length; i++) {
    const key = identityKey(all[i])
    if (key && seen[key]) continue
    if (key && selfKeys[key]) continue
    if (key) seen[key] = true
    pending.push(all[i])
  }
  return pending
}

/** 放行 / 拒绝一次来自网页的权限申请 */
function handlePermissionRequest(request) {
  try {
    const raw = plus.android.invoke(request, 'getResources') || []
    const requested = (Array.isArray(raw) ? raw.slice() : [String(raw)]).map((r) => String(r))

    // 只放行我们明确支持的资源，其它一律拒绝（避免误授权未知资源）
    const wanted = requested.filter(
      (r) => r === RES_AUDIO_CAPTURE || r === RES_VIDEO_CAPTURE
    )
    log('onPermissionRequest =>', requested.join(','), '放行:', wanted.join(','))

    if (wanted.length === 0) {
      plus.android.invoke(request, 'deny')
      return
    }

    const needAudio = wanted.indexOf(RES_AUDIO_CAPTURE) !== -1
    const needVideo = wanted.indexOf(RES_VIDEO_CAPTURE) !== -1
    const missing = []
    const target = needAudio ? AUDIO_PERMISSIONS.slice() : []
    if (needVideo) target.push.apply(target, VIDEO_PERMISSIONS)
    target.forEach((p) => {
      if (!checkSelfPermission(p)) missing.push(p)
    })

    const grant = () => {
      try {
        plus.android.invoke(request, 'grant', wanted)
        log('PermissionRequest.grant =>', wanted.join(','))
      } catch (e) {
        warn('grant 失败:', e && e.message)
        try {
          plus.android.invoke(request, 'deny')
        } catch (e2) {
          /* ignore */
        }
      }
    }

    if (missing.length === 0) {
      grant()
      return
    }

    log('App 侧还缺少权限:', missing.join(','))
    plus.android.requestPermissions(
      missing,
      () => grant(),
      () => {
        try {
          plus.android.invoke(request, 'deny')
        } catch (e) {
          /* ignore */
        }
      }
    )
  } catch (e) {
    warn('处理 PermissionRequest 异常:', e && e.message)
  }
}

/** 已注入过自定义 WebChromeClient 的原生 WebView，避免重复 setWebChromeClient */
const _hookedViews = {}

/** 给指定原生 WebView 做媒体相关设置 + 注入自定义 WebChromeClient */
function installMediaWebChromeClient(nativeWebView) {
  const key = identityKey(nativeWebView)
  if (key && _hookedViews[key]) return true // 已注入过，直接跳过
  try {
    // 1. WebSettings：放宽 file:// 限制，去掉采集需要用户手势的限制
    const settings = plus.android.invoke(nativeWebView, 'getSettings')
    if (settings) {
      const apply = (method, value) => {
        try {
          plus.android.invoke(settings, method, value)
        } catch (e) {
          /* 该 ROM 无此方法，忽略 */
        }
      }
      apply('setJavaScriptEnabled', true)
      apply('setDomStorageEnabled', true)
      apply('setDatabaseEnabled', true)
      apply('setMediaPlaybackRequiresUserGesture', false) // 允许非用户手势触发采集
      apply('setAllowFileAccess', true)
      apply('setAllowContentAccess', true)
      apply('setAllowFileAccessFromFileURLs', true)
      apply('setAllowUniversalAccessFromFileURLs', true)
      apply('setUseWideViewPort', true)
      apply('setLoadWithOverviewMode', true)
      apply('setSavePassword', false)
      apply('setAllowRunningInsecureContent', true)
    }

    // 2. 自定义 WebChromeClient
    let client = null
    try {
      client = plus.android.implements('android.webkit.WebChromeClient', {
        onPermissionRequest: function (request) {
          handlePermissionRequest(request)
        },
        onPermissionRequestCanceled: function (request) {
          log('onPermissionRequestCanceled')
        }
      })
    } catch (e) {
      warn('plus.android.implements 失败:', e && e.message)
    }

    if (client) {
      plus.android.invoke(nativeWebView, 'setWebChromeClient', client)
      if (key) _hookedViews[key] = true
      log('WebChromeClient 已注入, WebView =>', key)
      return true
    }
    return false
  } catch (e) {
    warn('注入 WebChromeClient 失败:', e && e.message)
    return false
  }
}

/**
 * 清空注入记录
 * 页面销毁后原生 WebView 会被回收，identityKey 有机会复用到新实例上，
 * 所以退出页面时必须清掉，否则新开的页面会误判为「已注入」而跳过。
 */
export function resetMediaHookCache() {
  Object.keys(_hookedViews).forEach((k) => {
    delete _hookedViews[k]
  })
  Object.keys(_classChainCache).forEach((k) => {
    delete _classChainCache[k]
  })
  Object.keys(_classCache).forEach((k) => {
    delete _classCache[k]
  })
}

/**
 * 给承载 H5 的 WebView 挂载媒体授权能力
 * @returns {Number} 成功注入的 WebView 数量
 */
export function hookWebviewMediaPermission(opts = {}) {
  if (!isAndroidApp()) return 0
  const targets = collectTargetNativeWebViews(opts.scan !== false)
  if (!targets.length) return 0
  let count = 0
  for (let i = 0; i < targets.length; i++) {
    if (installMediaWebChromeClient(targets[i])) count++
  }
  log('本次注入 WebView 数量:', count, '(候选:', targets.length + ')')
  return count
}

/**
 * 带退避重试的挂载：<web-view> 子窗口未必立刻可用，需要等几帧。
 *
 * 这里刻意用 setTimeout 而不是 setInterval：每一轮都是一次 Java 反射调用，
 * 用 setInterval 会在页面切后台/返回时仍按时触发，挤占主线程导致点击返回卡顿。
 * 同时前后两次间隔递增，总时长约 1.6s，命中后立即停止。
 *
 * @param {Object} opts { retry:Number, interval:Number, onDone:Function }
 * @returns {Function} 停止轮询的函数，页面卸载时必须调用
 */
export function hookWebviewMediaPermissionWithRetry(opts = {}) {
  const retry = opts.retry || 10
  const base = opts.interval || 120
  let stopped = false
  let timer = null

  const stop = () => {
    stopped = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  if (!isAndroidApp()) {
    opts.onDone && opts.onDone(0)
    return stop
  }

  let times = 0
  let hooked = 0

  const tick = () => {
    if (stopped) return
    times++
    try {
      // 前 3 次只走 children 快路径；仍找不到才开启整棵视图树扫描
      const n = hookWebviewMediaPermission({ scan: times >= 3 })
      if (n > 0) hooked = n
    } catch (e) {
      warn('hook 异常:', e && e.message)
    }
    if (hooked > 0 || times >= retry) {
      stopped = true
      if (hooked === 0) warn('未找到可用的原生 WebView，媒体授权未生效')
      opts.onDone && opts.onDone(hooked)
      return
    }
    // 前几次快速探測，之后放慢，避免长时间空转占用主线程
    timer = setTimeout(tick, times < 4 ? base : 240)
  }

  timer = setTimeout(tick, 30)
  return stop
}

export default {
  isAndroidApp,
  AUDIO_PERMISSIONS,
  VIDEO_PERMISSIONS,
  checkSelfPermission,
  hasAllPermissions,
  requestPermissions,
  ensureMediaPermission,
  openAppPermissionSettings,
  setCommunicationMode,
  hookWebviewMediaPermission,
  hookWebviewMediaPermissionWithRetry,
  resetMediaHookCache
}
