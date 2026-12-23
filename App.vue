<script>
	// 上次预热时间戳，用于 5 分钟节流
	let lastWarmupAt = 0
	// 每个进程只清一次 WebView HTTP 缓存
	let cacheCleared = false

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
			console.log('[App] WebView 缓存已清理')
		} catch (e) {
			console.warn('[App] 清理 WebView 缓存失败:', e && e.message)
		}
	}

	/** 打开 1px 隐藏 WebView 预热单个地址，loaded/error 后关闭，8s 超时兜底 */
	function warmupOne(url, id) {
		try {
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
			setTimeout(close, 8000)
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
		// 用 /api/health（15B，会被 nginx 记录）便于确认预热是否真的发出
		// https 对应 16x16 等页面；http:8080 对应 LightController（api.strandiot.top:8080）
		warmupOne('https://strandiot.top/api/health', '__api_warmup_https__')
		warmupOne('http://api.strandiot.top:8080/api/health', '__api_warmup_http__')
	}

	export default {
		onLaunch: function() {
			console.log('[App] onLaunch')
			uni.removeStorageSync('_page_loaded')
		},
		onShow: function() {
			console.log('[App] onShow')
			clearWebViewCache()
			// 稍等首个页面创建后再挂隐藏预热窗口
			setTimeout(warmupApi, 200)
			setTimeout(() => {
				const loaded = uni.getStorageSync('_page_loaded')
				console.log('[App] 检查页面加载状态, _page_loaded =', loaded)
				if (!loaded) {
					console.log('[App] 页面未加载成功，执行 reLaunch 强制重建')
					uni.reLaunch({ url: '/pages/index/index' })
				}
			}, 1000)
		},
		onHide: function() {
			console.log('[App] onHide')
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
