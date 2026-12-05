// Dual-channel multiplayer client: WebRTC DataChannel LAN direct priority + 3s automatic WebSocket relay fallback.
// Implements the shared RoomTransport contract: { send(msg), onMessage(cb), onStatus(cb), close(), getChannelType(), reconnectNow() }.

const ICE_SERVERS = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun.miwifi.com:3478"] },
];
const RTC_FALLBACK_MS = 3000;

export function createRoomClient({
  roomCode,
  role,
  clientId,
  playerName = "",
  mode = "classic",
  pieRule = false,
  onGameMessage = null,
  onStatus = null,
}) {
  const msgListeners = new Set();
  const statusListeners = new Set();
  if (typeof onGameMessage === "function") msgListeners.add(onGameMessage);
  if (typeof onStatus === "function") statusListeners.add(onStatus);

  let ws = null;
  let pc = null;
  let dc = null;
  let rtcTimer = null;
  let reconnectTimer = null;
  let closedByUser = false;
  let fatalError = null;
  let backoffMs = 500;
  let pendingIce = [];
  let pendingOutbox = [];

  const status = {
    wsConnected: false,
    peerOnline: false,
    channelType: "connecting", // "connecting" | "ws" | "p2p" | "reconnecting" | "closed"
    roomMode: mode,
    pieRule: Boolean(pieRule),
    peerName: "",
    error: null,
  };

  function emitStatus(patch = {}) {
    Object.assign(status, patch);
    const snap = { ...status };
    for (const cb of statusListeners) {
      try {
        cb(snap);
      } catch {
        // Ignore listener errors
      }
    }
  }

  function emitGameMessage(msg) {
    for (const cb of msgListeners) {
      try {
        cb(msg);
      } catch {
        // Ignore listener errors
      }
    }
  }

  function wsSendRaw(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  function flushOutbox() {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    while (pendingOutbox.length > 0) {
      const msg = pendingOutbox.shift();
      ws.send(JSON.stringify({ type: "GAME_MSG", data: msg }));
    }
  }

  function teardownRtc() {
    clearTimeout(rtcTimer);
    rtcTimer = null;
    pendingIce = [];
    if (dc) {
      try {
        dc.onopen = null;
        dc.onmessage = null;
        dc.onclose = null;
        dc.close();
      } catch {
        // Ignore cleanup errors
      }
      dc = null;
    }
    if (pc) {
      try {
        pc.onicecandidate = null;
        pc.ondatachannel = null;
        pc.onconnectionstatechange = null;
        pc.close();
      } catch {
        // Ignore cleanup errors
      }
      pc = null;
    }
    if (status.channelType === "p2p") {
      emitStatus({ channelType: status.wsConnected ? "ws" : "reconnecting" });
    }
  }

  function attachDataChannel(channel) {
    dc = channel;
    dc.onopen = () => {
      clearTimeout(rtcTimer);
      rtcTimer = null;
      emitStatus({ channelType: "p2p" });
    };
    dc.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data);
        emitGameMessage(parsed);
      } catch {
        // Ignore malformed packets
      }
    };
    dc.onclose = () => {
      if (!closedByUser && status.channelType === "p2p") {
        emitStatus({ channelType: status.wsConnected ? "ws" : "reconnecting" });
      }
    };
  }

  function ensurePeerConnection() {
    if (typeof RTCPeerConnection === "undefined") return null;
    teardownRtc();
    try {
      pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    } catch {
      return null;
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        wsSendRaw({ type: "RTC_ICE", candidate: ev.candidate });
      }
    };
    pc.ondatachannel = (ev) => {
      if (ev.channel) attachDataChannel(ev.channel);
    };
    pc.onconnectionstatechange = () => {
      if (!pc) return;
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        if (status.channelType === "p2p") {
          emitStatus({ channelType: status.wsConnected ? "ws" : "reconnecting" });
        }
      }
    };

    rtcTimer = setTimeout(() => {
      rtcTimer = null;
      if (!dc || dc.readyState !== "open") {
        emitStatus({ channelType: status.wsConnected ? "ws" : "reconnecting" });
      }
    }, RTC_FALLBACK_MS);

    return pc;
  }

  async function initiateRtcOffer() {
    if (role !== "host" || !status.peerOnline) return;
    const conn = ensurePeerConnection();
    if (!conn) return;
    try {
      const channel = conn.createDataChannel("dittle", { ordered: true });
      attachDataChannel(channel);
      const offer = await conn.createOffer();
      await conn.setLocalDescription(offer);
      wsSendRaw({ type: "RTC_OFFER", sdp: conn.localDescription });
    } catch {
      // Fallback remains WS
    }
  }

  async function handleRtcOffer(sdp) {
    const conn = ensurePeerConnection();
    if (!conn) return;
    try {
      await conn.setRemoteDescription(new RTCSessionDescription(sdp));
      for (const cand of pendingIce.splice(0)) {
        await conn.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      }
      const answer = await conn.createAnswer();
      await conn.setLocalDescription(answer);
      wsSendRaw({ type: "RTC_ANSWER", sdp: conn.localDescription });
    } catch {
      // Fallback remains WS
    }
  }

  async function handleRtcAnswer(sdp) {
    if (!pc) return;
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      for (const cand of pendingIce.splice(0)) {
        await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      }
    } catch {
      // Ignore
    }
  }

  async function handleRtcIce(candidate) {
    if (!pc || !pc.remoteDescription) {
      pendingIce.push(candidate);
      return;
    }
    try {
      await pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // Ignore invalid ICE candidate
    }
  }

  function connect() {
    if (closedByUser || fatalError) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;

    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const params = new URLSearchParams({
      room: roomCode,
      role,
      cid: clientId,
      name: playerName,
      mode,
      pie: pieRule ? "1" : "0",
    });
    const url = `${proto}//${location.host}/ws?${params.toString()}`;

    try {
      ws = new WebSocket(url);
    } catch {
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      backoffMs = 500;
    };

    ws.onmessage = (ev) => {
      let frame;
      try {
        frame = JSON.parse(ev.data);
      } catch {
        return;
      }

      switch (frame.type) {
        case "ROOM_STATE":
          emitStatus({
            wsConnected: true,
            peerOnline: Boolean(frame.peerOnline),
            channelType: status.channelType === "p2p" ? "p2p" : "ws",
            roomMode: frame.mode || status.roomMode,
            pieRule: Boolean(frame.pieRule),
            peerName: frame.peerName || "",
            error: null,
          });
          flushOutbox();
          if (frame.peerOnline && role === "host") {
            initiateRtcOffer();
          }
          break;

        case "PEER_JOINED":
          emitStatus({
            peerOnline: true,
            peerName: frame.name || status.peerName,
          });
          emitGameMessage({ type: "__PEER_JOINED__", role: frame.role, name: frame.name });
          if (role === "host") {
            initiateRtcOffer();
          }
          break;

        case "PEER_LEFT":
          teardownRtc();
          emitStatus({ peerOnline: false });
          emitGameMessage({ type: "__PEER_LEFT__", role: frame.role });
          break;

        case "ROOM_NOT_FOUND":
        case "ROOM_FULL":
          fatalError = frame.type;
          teardownRtc();
          emitStatus({
            wsConnected: false,
            peerOnline: false,
            channelType: "closed",
            error: frame.type,
          });
          break;

        case "RTC_OFFER":
          if (frame.sdp) handleRtcOffer(frame.sdp);
          break;

        case "RTC_ANSWER":
          if (frame.sdp) handleRtcAnswer(frame.sdp);
          break;

        case "RTC_ICE":
          if (frame.candidate) handleRtcIce(frame.candidate);
          break;

        case "GAME_MSG":
          if (frame.data) emitGameMessage(frame.data);
          break;

        default:
          // Forward unknown payloads directly if structured like game message
          if (frame.type) emitGameMessage(frame);
          break;
      }
    };

    ws.onclose = () => {
      if (closedByUser || fatalError) return;
      emitStatus({
        wsConnected: false,
        channelType: dc && dc.readyState === "open" ? "p2p" : "reconnecting",
      });
      scheduleReconnect();
    };
  }

  function scheduleReconnect() {
    if (closedByUser || fatalError || reconnectTimer) return;
    emitStatus({ channelType: "reconnecting" });
    const delay = backoffMs;
    backoffMs = Math.min(4000, backoffMs * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  function onVisibilityChange() {
    if (closedByUser || fatalError) return;
    if (document.visibilityState === "visible") {
      if (!ws || (ws.readyState !== WebSocket.OPEN && ws.readyState !== WebSocket.CONNECTING)) {
        reconnectNow();
      } else {
        emitGameMessage({ type: "__VISIBILITY_RESUME__" });
      }
    }
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  function send(msg) {
    if (closedByUser || fatalError) return false;
    if (dc && dc.readyState === "open") {
      try {
        dc.send(JSON.stringify(msg));
        return true;
      } catch {
        // Fall through to WS
      }
    }
    if (wsSendRaw({ type: "GAME_MSG", data: msg })) {
      return true;
    }
    if (pendingOutbox.length < 16) {
      pendingOutbox.push(msg);
    }
    return false;
  }

  function reconnectNow() {
    if (closedByUser || fatalError) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (ws) {
      try {
        ws.onclose = null;
        ws.close();
      } catch {
        // Ignore
      }
      ws = null;
    }
    backoffMs = 500;
    connect();
  }

  function close() {
    closedByUser = true;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    teardownRtc();
    if (ws) {
      try {
        ws.onclose = null;
        ws.close();
      } catch {
        // Ignore
      }
      ws = null;
    }
    emitStatus({ wsConnected: false, peerOnline: false, channelType: "closed" });
  }

  connect();

  return {
    send,
    onMessage(cb) {
      if (typeof cb === "function") msgListeners.add(cb);
      return () => msgListeners.delete(cb);
    },
    onStatus(cb) {
      if (typeof cb === "function") statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
    close,
    getChannelType() {
      return status.channelType;
    },
    reconnectNow,
  };
}
