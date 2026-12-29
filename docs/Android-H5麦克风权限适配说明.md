# Android 端加载 HTML5 后无法使用麦克风 —— 适配说明

## 一、问题根因

Android 与浏览器不同，H5 调用 `navigator.mediaDevices.getUserMedia({ audio: true })` 时存在**两层独立的授权**，
任意一层不满足都会失败：

| 层级 | 说明 | 不满足时的表现 |
| --- | --- | --- |
| ① App 运行时权限 | Android 6.0+ 需要在运行时向用户申请 `RECORD_AUDIO`、`MODIFY_AUDIO_SETTINGS` | `NotReadableError: Could not start audio source` |
| ② WebView 授权通道 | WebView 的 `WebChromeClient.onPermissionRequest()` **默认不重写 = 直接拒绝**，必须由宿主 App 显式调用 `PermissionRequest.grant()` | `NotAllowedError` / `Permission denied`，且不会弹任何系统授权框 |

另外两个常见坑：

- **缺少 `MODIFY_AUDIO_SETTINGS`**：即使麦克风已授权，打开音频流仍会失败（报 "Could not start audio source"）。
- **`file://` 安全上下文**：`getUserMedia` 要求 secure context。Chromium 内核把 `file://` 视为可信来源，
  大多数机器可用；但个别 ROM / WebView 版本会拦。此时请改用 `https://` 或 `http://127.0.0.1` 加载（见第六节）。

---

## 二、本次改动的文件

### 1. `manifest.json` —— 补齐权限声明

在 `app-plus.distribute.android.permissions` 中**新增**：

```xml
<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS"/>
```

原有已有 `RECORD_AUDIO`、`CAMERA`、`INTERNET`。
顺带在 `distribute.ios.plistcmds` 补了 `NSMicrophoneUsageDescription`（iOS WKWebView 采集必需）。

> ⚠️ 改完 manifest 必须**重新打包**（云打包 / 制作自定义基座）。
> 标准真机运行基座不会带上新增权限，会出现"改了没效果"的假象。

### 2. `utils/android-media-permission.js` —— 新增（核心）

导出能力：

| 方法 | 作用 |
| --- | --- |
| `isAndroidApp()` | 判断是否为 App 端 Android |
| `checkSelfPermission(p)` / `hasAllPermissions(list)` | 检查运行时权限 |
| `requestPermissions(list)` | 申请运行时权限，返回 `granted / deniedPresent / deniedAlways` |
| `ensureMediaPermission({ includeVideo })` | 一键申请麦克风（可选摄像头）权限 |
| `openAppPermissionSettings()` | 跳转本应用的系统权限设置页 |
| `hookWebviewMediaPermission()` | 找到承载 H5 的原生 WebView，替换 `WebChromeClient`，在 `onPermissionRequest` 中 grant 麦克风/摄像头 |
| `hookWebviewMediaPermissionWithRetry(opts)` | 同上，`<web-view>` 子窗口未就绪时轮询等待（默认 200ms × 30 次） |
| `setCommunicationMode(bool)` | 备用：切到 `MODE_IN_COMMUNICATION`，个别机型"打不开音频源"时可尝试 |

`hookWebviewMediaPermission()` 的定位策略（多重兜底）：

1. `当前页面 webview.children()[0]` —— `<web-view>` 组件正是以子窗口形式挂在页面上；
2. 遍历 Activity 的 `DecorView` 视图树，收集所有 `android.webkit.WebView`（跳过 uni-app 页面自身，用 `System.identityHashCode` 去重/排除）；
3. 对每个 WebView 设置 `setMediaPlaybackRequiresUserGesture(false)`、`setDomStorageEnabled(true)`、
   `setAllowUniversalAccessFromFileURLs(true)` 等，再注入自定义 `WebChromeClient`。

权限放行逻辑（遵循 Android 官方建议，**不做无脑 `grant(getResources())`**）：

- 只放行 `android.webkit.resource.AUDIO_CAPTURE` 和 `VIDEO_CAPTURE`，其余资源一律 `deny()`；
- 放行前先检查 App 层运行时权限，缺失则先弹系统授权框，用户同意后再 grant；拒绝则 deny。

### 3. `pages/webview/webview.vue` —— 加入授权引导 + 桥接

- 进入页面时先检查麦克风权限；未授权则展示**说明性引导卡片**（告知用途），用户点"立即授权"才触发系统弹窗；
- 用户勾选"不再询问"时，弹窗引导跳转到**系统设置页**手动开启；
- 支持"先跳过，直接打开"，不阻塞 H5 加载；
- 右下角常驻 🎙️ 按钮，可随时复查/重新申请权限（未授权时显示 ⚠️）；
- H5 加载前 + 加载后各做一次 WebView 授权桥接，防止 `<web-view>` 内部重建 WebView 导致注入失效；
- 顺手修掉了原文件中两处乱码中文注释（"设置页面标题"、"加载失败"）。

---

## 三、H5（HTML 控制器页）侧需要配合的写法

### 1. 必须在**用户手势**中触发采集

不要在 `window.onload` / `mounted` 里直接调用。虽然宿主已设置 `setMediaPlaybackRequiresUserGesture(false)`，
但 Chromium 对 getUserMedia 的手势要求仍建议遵守：

```js
document.getElementById('startBtn').addEventListener('click', async () => {
  try {
 const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
 window.__micStream = stream
  } catch (err) {
 console.error('getUserMedia failed:', err.name, err.message)
 alert('麦克风打开失败：' + err.message)
  }
})
```

### 2. 加上前置能力检测与降级提示

```js
function checkMicEnv() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
 // 非安全上下文（http 明文 + 非 localhost）时会走到这里
 return '当前页面不在安全上下文中，无法调用麦克风。请使用 https 或本地打包加载。'
  }
  return ''
}
```

### 3. 可选：由 H5 主动向 App 索要权限

如果 H5 发现自己拿不到权限，可以通知宿主 App 重新走一遍授权流程：

```js
// H5 内（需先在页面中引入 uni.webview.js）
uni.postMessage({ data: { type: 'requestMicPermission' } })
```

`webview.vue` 的 `@message` 已监听该消息，会触发 `doRequestMicPermission()`。

---

## 四、打包与验证步骤

1. `manifest.json` 改完后：**发行 → 原生App-云打包**（或制作自定义基座）；
2. 安装 APK，打开卡片进入控制器页；
3. 首次进入应看到"需要麦克风权限"引导卡 → 点"立即授权" → 系统弹窗选"仅使用期间允许"；
4. 进入 H5 后右下角按钮显示 🎙️（代表权限正常），点语音功能即可使用；
5. 若失败，用 Chrome 的 `chrome://inspect` 远程调试 WebView Console，看具体错误名。

---

## 五、排错清单

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 完全不弹系统授权框 | ① 没调用运行时权限申请 ② 用的是标准运行基座 | 确认已走 `ensureMediaPermission()`；重新打包安装包 |
| `NotAllowedError` / `Permission denied` | WebView 层没 grant | 看控制台是否打印 `WebChromeClient 已注入`，若 0 个说明未定位到 WebView，参考第七节兜底方案 |
| `NotReadableError: Could not start audio source` | 缺 `MODIFY_AUDIO_SETTINGS`；或麦克风被其它应用占用 | 补齐权限并重新打包；杀掉占用麦克风的应用 |
| `navigator.mediaDevices` 为 undefined | 页面不在安全上下文（file:// 在某些 ROM 被拦） | 改用 https 或本地 http 加载 |
| 加了权限还是不行 | 用户之前勾过"不再询问" | 系统设置 → 应用 → 麦克风 → 允许；或走 `openAppPermissionSettings()` |
| USB 调试/自定义基座正常，正式包不行 | 基座权限与最终包不一致 | 只会出在没重新打包的情况，重新打包即可 |

---

## 六、兜底方案 A：改 https / http 加载本地 H5

若确认 `file://` 在你的目标机型上不被视为安全上下文，最简单的办法是把同一个 HTML 放到远端 https 地址，
在 App 的卡片里录入该地址即可（`webview.vue` 本来就支持 `http/https`）。

## 七、兜底方案 B：自建 WebView 替代 `<web-view>` 组件

若日志显示 `hookWebviewMediaPermission` 一直返回 0（定位不到 `<web-view>` 的原生实例），
可改为自己创建子 WebView，对它的掌控力最强：

```js
const pages = getCurrentPages()
const currentWebview = pages[pages.length - 1].$getAppWebview()

const wv = plus.webview.create('', 'custom-webview', {
  plusrequire: 'none',
  'uni-app': 'none', // 不加载 uni-app 渲染层，避免样式冲突
  top: uni.getSystemInfoSync().statusBarHeight + 44
})
wv.loadURL(url)
currentWebview.append(wv)

// 之后对 wv 做同样的 hook
const nativeView = wv.nativeInstanceObject && wv.nativeInstanceObject()
if (nativeView) { /* 注入 WebChromeClient */ }
```

---

## 八、返回链路与性能说明

### 为什么点返回会卡 / 不立刻退出

1. **`<web-view>` 自带浏览历史**：uni-app 处理返回时会先让 `<web-view>` 后退它自己的历史记录，
   H5 有多层跳转（SPA 尤其明显）时要点好几次才能真正退出页面。
   → 现在的做法是 **不拦截返回**，但在返回前先把承载 H5 的子窗口 `close('none')` 移除掉，
   这样返回时 web-view 已无历史可退，就自然落到"退出页面"上。

2. **授权轮询挤占主线程**：定位原生 WebView 需要 Java 反射， 高频 `setInterval` 轮询会持续占用主线程，导致返回点击掉帧。已改为退避 + 缓存（见下）。

### 重要：这个页面的 `onBackPress` 不能 return true

踩过的坑：如果在 `onBackPress` 里 `return true` 拦截，再自己调 `uni.navigateBack()`，
结果会是**返回彻底失效**——因为含 `<web-view>` 的页面里，`uni.navigateBack()` 会被 web-view
抢去先做 H5 历史后退，默认流程又被 `return true` 拦掉了，H5 没历史可退时就什么都不发生，
页面卡死退不出去（点击返回、侧滑返回全部无反应）。

正确写法：`return false` 交回 uni-app 默认流程，只做清理工作。
`webview.vue` 里已加了注释说明，改动前请先读那段注释。

保留了 400ms 的兜底定时器：如果子窗口移除后页面仍未退出，会再强制 `uni.navigateBack()` 一次，
`onHide` / `onUnload` 都会清理它。若希望 H5 自己处理后退历史，删掉 `onBackPress` 即可。

### 已做的性能优化措施

- `setTimeout` 递增退避（前几轮 120ms，之后 240ms），命中后立即停止，最坏约 1.6s
- 前 3 次只走 `children()` 快路径，**第 4 次起才允许扫描整棵视图树**
- `importClass` 结果、Java 类继承链全部做缓存，避免重复反射
- 注入过的 WebView 记录 identityHashCode，不重复 `setWebChromeClient`
- `onHide` / `onUnload` / `onBackPress` 都会立即停掉轮询

### 注入记录必须回收：`onUnload` 里调用 `resetMediaHookCache()`。
   原生 WebView 被回收后 `identityHashCode` 会被复用，不清缓存会让下一次进入页面的 wv
   被误判为"已注入"从而跳过注入，麦克风再次失效。

### 页面内的控制开关

`webview.vue` 的 `startHook()` 有保底限制：`_hookStarts >= 2` 或 `_hookFailed` 之后不再重试，
避免找不到 WebView 时无限次反射拖垮页面。真机上若长期打印
`未找到可用的原生 WebView`，说明 `<web-view>` 的实例定位在你的环境里不成立，请走第七节的兜底方案 B。

---

## 九、备注

- iOS 端 WKWebView 会在首次 `getUserMedia` 时自行弹系统框，前提是 `Info.plist` 里有
  `NSMicrophoneUsageDescription`，本次已在 manifest 的 `plistcmds` 中声明。
- 若后续还要支持摄像头，把 `ensureMediaPermission({ includeVideo: true })` 打开即可，
  WebChromeClient 侧已同时放行 `AUDIO_CAPTURE` 和 `VIDEO_CAPTURE`。
