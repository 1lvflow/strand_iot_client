# IoT 遥控器

基于 uni-app 的物联网设备控制客户端，通过加载外部 HTML 文件，实现对各类 IoT 设备的可视化控制。

![uni-app](https://img.shields.io/badge/uni--app-Vue%203-42b883?logo=vue.js&logoColor=white)
![Platform](https://img.shields.io/badge/Android-iOS%20%7C%20H5-3ddc84?logo=android&logoColor=white)
![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)

## 页面展示

| 主页界面 | 添加卡片界面 |
| :---: | :---: |
| <img src="static/toppage.png" width="320" alt="主页界面"> | <img src="static/setting.png" width="320" alt="添加卡片界面"> |

## 下载安装

- **GitHub Release（推荐）**：[strandiot.apk](https://github.com/1lvflow/strand_iot_client/releases/latest/download/strandiot.apk)
- **仓库内文件**：[static/strandiot.apk](static/strandiot.apk)

## 核心功能

### 加载外部 HTML 控制界面

点击卡片后，应用通过 WebView 直接打开对应的 HTML 文件。支持两种 HTML 来源：

- **本地文件**：通过 `file://` 协议加载设备存储中的 HTML 文件
- **在线 URL**：通过 `http/https` 加载远程 HTML 页面

HTML 路径在 `pages/webview/webview.vue` 中统一解析，兼容 5+ App 和浏览器环境。

### 卡片管理

- 添加、编辑、删除控制卡片
- 每张卡片绑定一个外部 HTML 控制界面和图标（Emoji 或图片）
- 长按卡片触发编辑或删除操作
- 卡片数据持久化到本地存储

### 分类管理

- 支持自定义分类分组
- 卡片可归属到指定分类
- 分类横向滚动切换
- 删除分类时，其下卡片自动移至默认分类

## 项目结构

```
strand-iot-client/
├── pages/
│   ├── index/index.vue        # 主页：卡片管理 + 分类管理
│   └── webview/webview.vue    # WebView 页面：加载 HTML 控制界面
├── static/
│   ├── static_htmls/          # 空目录（外部文件存储位置）
│   ├── toppage.png            # 主页界面截图
│   ├── setting.png            # 添加卡片界面截图
│   └── strandiot.apk          # Android 安装包
├── utils/
│   └── android-media-permission.js  # Android WebView 麦克风/摄像头权限适配
├── App.vue                    # 应用根组件
├── main.js                    # 入口文件
├── pages.json                 # 页面路由配置
├── manifest.json              # 应用配置
└── uni.scss                   # 全局样式变量
```

## 技术栈

- uni-app（Vue 3）
- SCSS
- 支持 Android / iOS / H5 / 微信小程序

## License

[Apache License 2.0](LICENSE)
