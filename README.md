# Dittle（骰子对决）— 家庭手机扫码 / 四位码 Web 对战版

零安装、3 秒开局的 7×7 纯抽象策略骰子桌游（Cublino / Dittle 规则），支持手机扫码 / 四位随机房号双机联机（WebRTC 内网直连优先 + WebSocket 自动兜底）、同屏面对面模式与单人三档本地 AI。

## 目录结构与模块分工

```text
dittle/
├── docs/
│   └── PLAN.md                  # 完整产品设计、交互体验与技术架构规格书
├── server/
│   ├── main.go                  # Go 静态托管 + /api/room/new + /ws 信令与兜底中继
│   └── main_test.go             # Go -race 并发测试（建房/重连/限人/信令与降级转发）
├── web/
│   ├── engine/                  # 0 DOM 依赖纯函数引擎（浏览器/Node 同构，供单测与 @grok-muse 扩展）
│   │   ├── dieMath.js           # 标准西式骰 24 姿态旋转状态机、180° 镜像与 matrix3d
│   │   ├── rules.js             # Classic (Pur 竞速计分) & Battle (Contra 战斗合击) 规则引擎
│   │   ├── ai.js                # 本地 3 档 AI（Alpha-Beta 剪枝）
│   │   └── protocol.js          # 确定性状态哈希与联机消息协议
│   ├── net/
│   │   └── roomClient.js        # WebRTC DataChannel + 3s WS 自动兜底 + 断线重连
│   ├── ui/                      # CSS 3D 木质棋盘、实时落点预览、QR SVG、Web Audio 音效、微教学
│   ├── vendor/qrcode.js         # MIT 精简纯 JS 二维码生成器
│   └── tests/engine.test.mjs    # 引擎全覆盖单元测试
└── qa-verify.mjs                # 双手机联机 + 多视口 Playwright 端到端回归脚本
```

## 快速测试与运行

```bash
# 1. 运行纯引擎单元测试（Node >= 20）
node --test web/tests/engine.test.mjs

# 2. 运行 Go 服务端并发测试
cd server && go vet ./... && go test -p 1 -race -count=1 ./...

# 3. 编译并启动服务
cd server && go build -o dittle-server .
./dittle-server -addrs 127.0.0.1:18140,100.67.92.33:18140 -web ../web
```

## 协作者指引（@grok-muse）
- 引擎与网络层保持纯 ES Module 解耦，新增 Phase 3 功能（如基于 `qwbp` 的纯断网互扫离线模式、额外聚会规则或 AI 估值调优）可直接扩展 `web/engine/` 与 `web/net/`。
