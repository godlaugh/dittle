# Dittle Phase 3：纯断网二维码直连模块（QWBP + `qrOffline.js`）

零 DOM、零 Go 后端、零第三方依赖的浏览器离线 P2P 传输层。在没有外网和中心信令服务器的情况下（只要两部手机处于同一本地路由器 Wi-Fi 或同一台手机个人热点下），通过 **双向互扫二维码** 完成 WebRTC DataChannel 握手并直接传输游戏消息。

## 一、统一传输接口契约

`createQrOfflineTransport(options)` 与在线 WebRTC/WebSocket 传输层保持完全一致的收发接口：

```js
const net = createQrOfflineTransport();

net.getChannelType(); // 'webrtc-qr-offline'
net.onStatus((status, detail) => {
  // 'idle' | 'gathering' | 'waiting_answer' | 'connecting' | 'connected' | 'disconnected' | 'closed' | 'error'
});
const unsubMsg = net.onMessage((msg) => {
  // 自动 JSON.parse 后的游戏报文（若原样发非 JSON 字符串则透传 string）
});

net.send({ type: 'move', seq: 1, from: [6, 2], to: [5, 2] }); // 成功返回 true，未建连返回 false
net.close(); // 幂等释放 DataChannel / RTCPeerConnection 与计时器
```

## 二、3 步“QR Tango”离线配对流程

1. **房主生成邀请码（QR1）**
   ```js
   const offer = await hostNet.createOfferToken();
   // 把 offer.token（如 "DO1:..."，~114–142 字符纯大写字母数字）渲染成二维码
   ```
2. **客机扫码并回传应答码（QR2）**
   ```js
   // 可先用 inspectToken(scanned) 做实时预检，防止扫错码或破损码
   const check = inspectToken(scanned);
   if (!check.valid || check.kind !== 'offer') { /* 提示重扫 */ }

   const answer = await guestNet.acceptOfferAndCreateAnswerToken(scanned);
   // 把 answer.token（如 "DA1:..."）渲染成二维码给房主扫
   await answer.waitUntilConnected();
   ```
3. **房主回扫应答码，双端直连**
   ```js
   await hostNet.acceptAnswerToken(scannedAnswer);
   // 双端 status 同时进入 'connected'，之后走本地 Wi-Fi / 热点内网直连
   ```

> 若房主或客机误扫了己方码或残缺码，模块会在不破坏当前会话状态的前提下抛出 `ERR_WRONG_TOKEN_ROLE` / `ERR_CHECKSUM_MISMATCH`，UI 只需提示用户重扫即可。

## 三、QWBP 二进制载荷与二维码尺寸

原始浏览器 SDP 通常有 1,200–2,500+ 字节，直接生成二维码密度极高、手机极难识别。`web/net/qwbp.js` 按以下结构压缩，并用 **Base45（RFC 9285）** 编码为 QR Alphanumeric 模式字符：

| 字段 | 长度 | 说明 |
| --- | --- | --- |
| Token 前缀 | 4 字符 | `DO1:`（Offer）或 `DA1:`（Answer） |
| `flags` | 1 B | 版本 `1`、Offer/Answer 位、`mid === '0'` 标志、`sctpPort === 5000` 标志 |
| 可选 `mid` / `sctpPort` | 0–N B | 默认 `0` 和 `5000` 时完全省略 |
| DTLS `sha-256` 指纹 | 32 B | 原始二进制摘要 |
| `ice-ufrag` + `ice-pwd` | 变长 | `1B len + ASCII` |
| `candidates` | 1 B + N×(7B/19B) | 按私网 IPv4 → 公网 IPv4 → mDNS UUID → IPv6 → srflx 优先排序并去重 |
| `CRC-16/CCITT-FALSE` | 2 B | 校验整包完整性 |

- **纯 IPv4 候选**：约 **73 字节**二进制 → **~114 字符** Base45（QR Version 5–6 即可轻松容纳）。
- **IPv4 + mDNS UUID 候选**：约 **92 字节**二进制 → **~142 字符** Base45（较原始 SDP 压缩率超过 90%）。

## 四、与 `web/net/roomClient.js` / `web/app.js` 的 `RoomTransport` 对齐适配器

除底层状态机 `createQrOfflineTransport()` 外，模块同时导出 `createQrRoomTransport(options)` 与 `toRoomStatusSnapshot(offlineStatus, detail, ctx)`，使纯断网传输层可直接接入 `web/app.js` 的联机状态机与消息派发逻辑：

- 支持构造参数 `{ role, mode, pieRule, peerName, onGameMessage, onStatus }`（以及 `onMessage(cb)` / `onStatus(cb)` 订阅）。
- 将底层离线状态映射为与 `roomClient.js` 一致的快照对象：`{ wsConnected: false, peerOnline, channelType, roomMode, pieRule, peerName, error, offlineStatus }`（`channelType` 为 `'connecting' | 'webrtc-qr-offline' | 'closed'`）。
- 在建连成功 / 对端断开时自动派发 `__PEER_JOINED__` 与 `__PEER_LEFT__` 生命周期事件，并提供安全空实现 `reconnectNow()`（返回 `false`，提示需重新扫码配对）。

## 五、移动端浏览器实测注意事项

- **mDNS 隐私保护与摄像头解锁**：现代 Chrome/iOS Safari 在未授予摄像头/麦克风权限前，可能用 `<uuid>.local` mDNS 地址替代内网 IPv4；而扫码配对天然需要请求摄像头权限，多数手机浏览器在用户授权摄像头后会放出真实内网 IPv4 `host` 候选，大幅提升热点和限制组播路由器的建连成功率。
- **AP 隔离提示**：部分公共/酒店 Wi-Fi 开启了“客户端隔离（AP Isolation）”，会禁止同 Wi-Fi 设备互访，此时最稳妥的替代方案是在其中一部手机开启个人热点让另一部连入。
