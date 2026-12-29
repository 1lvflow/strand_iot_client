<script>
	// 调试日志开关：默认关闭，排查时改为 true
	const DEBUG_LOG = false
	/** 调试日志，默认不输出 */
	function debugLog() {
		if (DEBUG_LOG) console.log.apply(console, arguments)
	}
	// 上次预热时间戳，用于 5 分钟节流
	let lastWarmupAt = 0
	// 每个进程只清一次 WebView HTTP 缓存
	let cacheCleared = false
	// 保存解析出的 IP 直连地址（形如 http://47.100.139.238:8080）
	const API_BASE_KEY = 'api_ip_base'
	// 本次前台会话号，H5 用它判断“本次 IP 请求失败后不再替换”
	const API_SID_KEY = 'api_session_id'

	/** 异步解析 strandiot.top 的 IPv4（3s 超时），仅在 IP 变动时更新保存的直连地址 */
	function refreshApiIp() {
		if (typeof plus === 'undefined' || typeof uni === 'undefined') return
		uni.request({
			url: 'https://dns.alidns.com/resolve?name=strandiot.top&type=A',
			method: 'GET',
			timeout: 3000,
			success: (res) => {
				try {
					let data = res && res.data
					if (typeof data === 'string') data = JSON.parse(data)
					const answers = data && data.Answer
					let ip = ''
					if (Array.isArray(answers)) {
						for (let i = 0; i < answers.length; i++) {
							const item = answers[i]
							const val = item ? String(item.data || '') : ''
							if (Number(item && item.type) === 1 && /^\d+\.\d+\.\d+\.\d+$/.test(val)) {
								ip = val
								break
							}
						}
					}
					debugLog('[App] 域名解析结果:', ip)
					if (!ip) return
					const base = 'http://' + ip + ':8080'
					if (uni.getStorageSync(API_BASE_KEY) !== base) {
						uni.setStorageSync(API_BASE_KEY, base)
						debugLog('[App] 直连地址已更新:', base)
					} else {
						debugLog('[App] 直连地址未变:', base)
					}
				} catch (e) {
					debugLog('[App] 域名解析失败:', e && e.message)
				}
			},
			fail: (e) => {
				debugLog('[App] 域名解析失败:', e && e.errMsg)
			}
		})
	}

	/** 清理 WebView 的 HTTP 缓存，避免旧的 301/污染缓存导致页面请求失败（不影响 localStorage 卡片数据） */
	function clearWebViewCache() {
		if (cacheCleared || typeof plus === 'undefined' || !plus.android) return
		try {
			let native = null
			if (typeof plus.android.currentWebview === 'function') {
				native = plus.android.currentWebview()
			}
			if (!native && plus.webview && typeof plus.webview.currentWebview === 'function') {
				const cur = plus.webview.currentWebview()
				if (cur && typeof cur.nativeInstanceObject === 'function') {
					native = cur.nativeInstanceObject()
				}
			}
			if (!native) return
			plus.android.invoke(native, 'clearCache', true)
			cacheCleared = true
			debugLog('[App] WebView 缓存已清理')
		} catch (e) {
			console.warn('[App] 清理 WebView 缓存失败:', e && e.message)
		}
	}

	/** 打开 1px 隐藏 WebView 预热单个地址，loaded/error 后关闭，3s 超时兜底 */
	function warmupOne(url, id) {
		try {
			debugLog('[App] 预热请求:', url)
			const wv = plus.webview.create(url, id, {
				top: '0px',
				left: '0px',
				width: '1px',
				height: '1px',
				opacity: 0.01,
				scalable: false
			})
			if (!wv) return
			let closed = false
			/** 关闭预热窗口，防止残留或重复关闭 */
			const close = () => {
				if (closed) return
				closed = true
				try {
					wv.close('none')
				} catch (e) {}
			}
			wv.addEventListener('loaded', () => setTimeout(close, 100), false)
			wv.addEventListener('error', close, false)
			wv.show()
			setTimeout(close, 3000)
		} catch (e) {
			console.warn('[App] 预热请求失败:', e && e.message)
		}
	}

	/** 用 1px 隐藏 WebView 预热接口域名的 DNS/TCP/TLS，避免冷启动后首次请求等待过久 */
	function warmupApi() {
		clearWebViewCache()
		if (typeof plus === 'undefined' || !plus.webview) return
		const now = Date.now()
		if (now - lastWarmupAt < 5 * 60 * 1000) return
		lastWarmupAt = now
		warmupOne('https://strandiot.top/api/health', '__api_warmup_https__')
	}

	export default {
		onLaunch: function() {
			debugLog('[App] onLaunch')
			uni.removeStorageSync('_page_loaded')
		},
		onShow: function() {
			debugLog('[App] onShow')
			clearWebViewCache()
			// 每次进入前台换会话号，让 H5 端重新尝试 IP 直连
			uni.setStorageSync(API_SID_KEY, Date.now().toString(36) + Math.random().toString(36).slice(2, 6))
			// 稍等首个页面创建后，后台解析 IP 并挂隐藏预热窗口
			setTimeout(() => {
				refreshApiIp()
				warmupApi()
			}, 200)
			setTimeout(() => {
				const loaded = uni.getStorageSync('_page_loaded')
				debugLog('[App] 检查页面加载状态, _page_loaded =', loaded)
				if (!loaded) {
					debugLog('[App] 页面未加载成功，执行 reLaunch 强制重建')
					uni.reLaunch({ url: '/pages/index/index' })
				}
			}, 1000)
		},
		onHide: function() {
			debugLog('[App] onHide')
		},
		onError: function(err) {
			console.error('[App] 错误:', err)
		}
	}
</script>

<style>
	/*每个页面公共css */
	page {
		background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
		min-height: 100vh;
		font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Microsoft YaHei', sans-serif;
	}

	.container {
		padding: 20rpx;
	}

	.card {
		background: rgba(255, 255, 255, 0.08);
		backdrop-filter: blur(20px);
		border-radius: 24rpx;
		padding: 30rpx;
		border: 1px solid rgba(255, 255, 255, 0.1);
		transition: all 0.3s ease;
	}

	.btn-primary {
		background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
		color: white;
		border-radius: 16rpx;
		padding: 24rpx 48rpx;
		font-size: 32rpx;
		font-weight: 500;
		border: none;
	}

	.text-white {
		color: #ffffff;
	}

	.text-gray {
		color: rgba(255, 255, 255, 0.6);
	}

	.text-sm {
		font-size: 24rpx;
	}

	.text-md {
		font-size: 28rpx;
	}

	.text-lg {
		font-size: 32rpx;
	}

	.text-xl {
		font-size: 40rpx;
	}
</style>
