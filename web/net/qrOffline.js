/**
 * Offline QR-code WebRTC DataChannel transport for Dittle (Phase 3).
 *
 * Implements the unified net transport contract:
 *   { send(msg), onMessage(cb), onStatus(cb), close(), getChannelType() }
 * plus offline 2-scan QR Tango handshake methods:
 *   Host:  createOfferToken() -> acceptAnswerToken(answerToken)
 *   Guest: acceptOfferAndCreateAnswerToken(offerToken) -> waitUntilConnected()
 *
 * Zero DOM, browser-only UI, or Go server dependencies.
 */

import { encodeSignal, decodeSignal, inspectToken } from './qwbp.js';

const CHANNEL_TYPE = 'webrtc-qr-offline';

export class QrOfflineError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'QrOfflineError';
    this.code = code;
  }
}

/**
 * Create an offline QR-paired WebRTC DataChannel transport.
 * @param {{
 *   peerConnectionFactory?: (config: RTCConfiguration) => RTCPeerConnection,
 *   iceServers?: RTCIceServer[],
 *   channelLabel?: string,
 *   gatherWaitAfterFirstCandidateMs?: number,
 *   maxGatherMs?: number,
 *   connectTimeoutMs?: number,
 *   maxCandidates?: number,
 *   parseJson?: boolean
 * }} [options={}]
 */
export function createQrOfflineTransport(options = {}) {
  const {
    peerConnectionFactory = (cfg) => {
      if (typeof globalThis.RTCPeerConnection !== 'function') {
        throw new QrOfflineError(
          'ERR_WEBRTC_UNAVAILABLE',
          'RTCPeerConnection is not available in this environment'
        );
      }
      return new globalThis.RTCPeerConnection(cfg);
    },
    iceServers = [],
    channelLabel = 'dittle',
    gatherWaitAfterFirstCandidateMs = 350,
    maxGatherMs = 2500,
    connectTimeoutMs = 15000,
    maxCandidates = 6,
    parseJson = true
  } = options;

  let status = 'idle';
  let role = null;
  let pc = null;
  let dc = null;
  let connectTimer = null;
  let connectSettled = false;
  let resolveConnect = null;
  let rejectConnect = null;
  let connectPromise = null;

  const messageListeners = new Set();
  const statusListeners = new Set();

  function setStatus(nextStatus, detail = undefined) {
    if (status === nextStatus) return;
    status = nextStatus;
    for (const cb of [...statusListeners]) {
      try {
        cb(status, detail);
      } catch {
        // Ignore listener errors so transport lifecycle continues
      }
    }
  }

  function clearConnectTimer() {
    if (connectTimer !== null) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
  }

  function initConnectPromise() {
    if (connectPromise) return connectPromise;
    connectSettled = false;
    connectPromise = new Promise((resolve, reject) => {
      resolveConnect = resolve;
      rejectConnect = reject;
    });
    // Prevent unhandled rejection crashes when callers rely solely on onStatus()
    connectPromise.catch(() => {});
    return connectPromise;
  }

  function settleConnectSuccess() {
    clearConnectTimer();
    if (!connectSettled) {
      connectSettled = true;
      if (resolveConnect) resolveConnect();
    }
  }

  function settleConnectFailure(err) {
    clearConnectTimer();
    if (!connectSettled) {
      connectSettled = true;
      if (rejectConnect) rejectConnect(err);
    }
  }

  function startConnectGuard() {
    const promise = initConnectPromise();
    if (dc && dc.readyState === 'open') {
      setStatus('connected');
      settleConnectSuccess();
      return promise;
    }
    clearConnectTimer();
    if (connectTimeoutMs > 0 && Number.isFinite(connectTimeoutMs)) {
      connectTimer = setTimeout(() => {
        if (status === 'closed' || status === 'connected') return;
        const err = new QrOfflineError(
          'ERR_CONNECT_TIMEOUT',
          `Offline WebRTC connection timed out after ${connectTimeoutMs}ms`
        );
        setStatus('error', { code: err.code, error: err.message });
        settleConnectFailure(err);
      }, connectTimeoutMs);
    }
    return promise;
  }

  function handleIncomingPayload(rawData) {
    let payload = rawData;
    if (parseJson && typeof rawData === 'string') {
      try {
        payload = JSON.parse(rawData);
      } catch {
        payload = rawData;
      }
    }
    for (const cb of [...messageListeners]) {
      try {
        cb(payload);
      } catch {
        // Ignore listener exceptions
      }
    }
  }

  function attachDataChannel(channel) {
    dc = channel;
    dc.onopen = () => {
      if (status === 'closed') return;
      setStatus('connected');
      settleConnectSuccess();
    };
    dc.onmessage = (event) => {
      if (status === 'closed') return;
      const data = event && Object.prototype.hasOwnProperty.call(event, 'data') ? event.data : event;
      handleIncomingPayload(data);
    };
    dc.onclose = () => {
      if (status === 'closed') return;
      setStatus('disconnected');
      settleConnectFailure(
        new QrOfflineError('ERR_CHANNEL_CLOSED', 'WebRTC DataChannel closed before completing')
      );
    };
    dc.onerror = (ev) => {
      if (status === 'closed') return;
      const msg = ev && ev.message ? ev.message : 'WebRTC DataChannel error';
      const err = new QrOfflineError('ERR_CHANNEL_ERROR', msg);
      setStatus('error', { code: err.code, error: err.message });
      settleConnectFailure(err);
    };

    if (dc.readyState === 'open') {
      setStatus('connected');
      settleConnectSuccess();
    }
  }

  function cleanupPeer() {
    clearConnectTimer();
    if (dc) {
      try {
        dc.onopen = null;
        dc.onmessage = null;
        dc.onclose = null;
        dc.onerror = null;
        dc.close();
      } catch {
        // ignore
      }
      dc = null;
    }
    if (pc) {
      try {
        pc.onicecandidate = null;
        pc.onicegatheringstatechange = null;
        pc.ondatachannel = null;
        pc.onconnectionstatechange = null;
        pc.oniceconnectionstatechange = null;
        pc.close();
      } catch {
        // ignore
      }
      pc = null;
    }
  }

  function createConfiguredPeer() {
    const peer = peerConnectionFactory({ iceServers });
    peer.onconnectionstatechange = () => {
      if (status === 'closed') return;
      const cs = peer.connectionState;
      if (cs === 'disconnected' || cs === 'failed' || cs === 'closed') {
        setStatus('disconnected', { connectionState: cs });
        settleConnectFailure(
          new QrOfflineError('ERR_CONNECT_FAILED', `Peer connection entered ${cs} state`)
        );
      }
    };
    peer.oniceconnectionstatechange = () => {
      if (status === 'closed') return;
      const ics = peer.iceConnectionState;
      if (ics === 'disconnected' || ics === 'failed' || ics === 'closed') {
        setStatus('disconnected', { iceConnectionState: ics });
        settleConnectFailure(
          new QrOfflineError('ERR_CONNECT_FAILED', `ICE connection entered ${ics} state`)
        );
      }
    };
    return peer;
  }

  async function gatherLocalCandidates(peer, applyLocalSdp) {
    const collected = [];
    let resolved = false;
    let firstTimer = null;
    let maxTimer = null;

    const doneGathering = (finish) => {
      if (resolved) return;
      resolved = true;
      if (firstTimer !== null) clearTimeout(firstTimer);
      if (maxTimer !== null) clearTimeout(maxTimer);
      peer.onicecandidate = null;
      peer.onicegatheringstatechange = null;
      finish();
    };

    let resolveWait = () => {};
    const waitPromise = new Promise((resolve) => {
      resolveWait = resolve;

      peer.onicecandidate = (event) => {
        if (resolved || status === 'closed') {
          doneGathering(resolve);
          return;
        }
        const cand = event ? event.candidate : null;
        if (cand === null) {
          doneGathering(resolve);
          return;
        }
        const candStr = typeof cand === 'string' ? cand : cand.candidate;
        if (typeof candStr === 'string' && candStr.trim().length > 0) {
          collected.push(candStr);
          if (firstTimer === null && gatherWaitAfterFirstCandidateMs >= 0) {
            firstTimer = setTimeout(() => doneGathering(resolve), gatherWaitAfterFirstCandidateMs);
          }
        }
      };

      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === 'complete' || status === 'closed') {
          doneGathering(resolve);
        }
      };

      if (maxGatherMs > 0 && Number.isFinite(maxGatherMs)) {
        maxTimer = setTimeout(() => doneGathering(resolve), maxGatherMs);
      }
    });

    try {
      await applyLocalSdp();
    } catch (err) {
      doneGathering(resolveWait);
      throw err;
    }

    if (peer.iceGatheringState === 'complete' || status === 'closed') {
      doneGathering(resolveWait);
    } else {
      await waitPromise;
    }

    if (status === 'closed') {
      throw new QrOfflineError('ERR_TRANSPORT_CLOSED', 'Transport was closed during ICE gathering');
    }

    return collected;
  }

  /**
   * Host step 1: Create compressed Offer QR token.
   */
  async function createOfferToken() {
    if (status !== 'idle') {
      throw new QrOfflineError('ERR_INVALID_STATE', `Cannot create offer in state "${status}"`);
    }

    role = 'host';
    setStatus('gathering');

    try {
      pc = createConfiguredPeer();
      const channel = pc.createDataChannel(channelLabel, { ordered: true });
      attachDataChannel(channel);

      const collected = await gatherLocalCandidates(pc, async () => {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
      });

      const localSdp = pc.localDescription && pc.localDescription.sdp;
      const encoded = encodeSignal({
        kind: 'offer',
        sdp: localSdp,
        candidates: collected,
        maxCandidates
      });

      setStatus('waiting_answer');
      return {
        ...encoded,
        role: 'host'
      };
    } catch (err) {
      if (status !== 'closed') {
        const wrapped =
          err instanceof QrOfflineError
            ? err
            : new QrOfflineError(err && err.code ? err.code : 'ERR_OFFER_FAILED', err.message || String(err));
        setStatus('error', { code: wrapped.code, error: wrapped.message });
        cleanupPeer();
        throw wrapped;
      }
      throw err;
    }
  }

  /**
   * Host step 2: Scan Guest's Answer QR token and wait until DataChannel opens.
   * Invalid or wrong-role tokens reject without leaving `'waiting_answer'` so the Host can rescan.
   * @param {string} answerToken
   */
  async function acceptAnswerToken(answerToken) {
    if (role !== 'host' || status !== 'waiting_answer' || !pc) {
      throw new QrOfflineError(
        'ERR_INVALID_STATE',
        `Cannot accept answer token in role="${role}", status="${status}"`
      );
    }

    let decoded;
    try {
      decoded = decodeSignal(answerToken);
    } catch (err) {
      throw err instanceof QrOfflineError
        ? err
        : new QrOfflineError(err && err.code ? err.code : 'ERR_INVALID_TOKEN', err.message || String(err));
    }

    if (decoded.kind !== 'answer') {
      throw new QrOfflineError(
        'ERR_WRONG_TOKEN_ROLE',
        'Expected an Answer QR token (DA1:), but received an Offer QR token (DO1:)'
      );
    }

    setStatus('connecting');
    const waitPromise = startConnectGuard();

    try {
      await pc.setRemoteDescription({ type: 'answer', sdp: decoded.sdp });
    } catch (err) {
      if (status !== 'closed') {
        const wrapped = new QrOfflineError(
          'ERR_REMOTE_SDP_FAILED',
          err && err.message ? err.message : String(err)
        );
        setStatus('error', { code: wrapped.code, error: wrapped.message });
        settleConnectFailure(wrapped);
      }
    }

    return waitPromise;
  }

  /**
   * Guest step: Scan Host's Offer QR token and return compressed Answer QR token.
   * Invalid or wrong-role tokens reject cleanly in `'idle'` so the Guest can rescan.
   * @param {string} offerToken
   */
  async function acceptOfferAndCreateAnswerToken(offerToken) {
    if (status !== 'idle') {
      throw new QrOfflineError('ERR_INVALID_STATE', `Cannot accept offer in state "${status}"`);
    }

    let decoded;
    try {
      decoded = decodeSignal(offerToken);
    } catch (err) {
      throw err instanceof QrOfflineError
        ? err
        : new QrOfflineError(err && err.code ? err.code : 'ERR_INVALID_TOKEN', err.message || String(err));
    }

    if (decoded.kind !== 'offer') {
      throw new QrOfflineError(
        'ERR_WRONG_TOKEN_ROLE',
        'Expected an Offer QR token (DO1:), but received an Answer QR token (DA1:)'
      );
    }

    role = 'guest';
    setStatus('gathering');

    try {
      pc = createConfiguredPeer();
      pc.ondatachannel = (event) => {
        if (status === 'closed') return;
        const channel = event && event.channel ? event.channel : event;
        if (channel) attachDataChannel(channel);
      };

      await pc.setRemoteDescription({ type: 'offer', sdp: decoded.sdp });

      const collected = await gatherLocalCandidates(pc, async () => {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
      });

      const localSdp = pc.localDescription && pc.localDescription.sdp;
      const encoded = encodeSignal({
        kind: 'answer',
        sdp: localSdp,
        candidates: collected,
        maxCandidates
      });

      setStatus('connecting');
      const waitPromise = startConnectGuard();

      return {
        ...encoded,
        role: 'guest',
        waitUntilConnected: () => waitPromise
      };
    } catch (err) {
      if (status !== 'closed') {
        const wrapped =
          err instanceof QrOfflineError
            ? err
            : new QrOfflineError(err && err.code ? err.code : 'ERR_ANSWER_FAILED', err.message || String(err));
        setStatus('error', { code: wrapped.code, error: wrapped.message });
        cleanupPeer();
        throw wrapped;
      }
      throw err;
    }
  }

  /**
   * Send a game message over the open DataChannel.
   * @param {unknown} msg
   * @returns {boolean}
   */
  function send(msg) {
    if (status === 'closed' || !dc || dc.readyState !== 'open') {
      return false;
    }
    try {
      const payload = typeof msg === 'string' ? msg : JSON.stringify(msg);
      dc.send(payload);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Subscribe to incoming game messages.
   * @param {(msg: unknown) => void} cb
   * @returns {() => void}
   */
  function onMessage(cb) {
    if (typeof cb !== 'function') {
      throw new TypeError('onMessage callback must be a function');
    }
    messageListeners.add(cb);
    return () => {
      messageListeners.delete(cb);
    };
  }

  /**
   * Subscribe to connection lifecycle status transitions.
   * @param {(status: string, detail?: unknown) => void} cb
   * @returns {() => void}
   */
  function onStatus(cb) {
    if (typeof cb !== 'function') {
      throw new TypeError('onStatus callback must be a function');
    }
    statusListeners.add(cb);
    return () => {
      statusListeners.delete(cb);
    };
  }

  /**
   * Idempotently close the transport and release WebRTC resources.
   */
  function close() {
    if (status === 'closed') return;
    setStatus('closed');
    settleConnectFailure(new QrOfflineError('ERR_TRANSPORT_CLOSED', 'Transport closed'));
    cleanupPeer();
  }

  function getChannelType() {
    return CHANNEL_TYPE;
  }

  function getState() {
    return {
      status,
      role,
      channelType: CHANNEL_TYPE,
      ready: status === 'connected' && Boolean(dc && dc.readyState === 'open')
    };
  }

  return {
    send,
    onMessage,
    onStatus,
    close,
    getChannelType,
    getState,
    createOfferToken,
    acceptAnswerToken,
    acceptOfferAndCreateAnswerToken
  };
}

/**
 * Map a low-level offline WebRTC lifecycle state to the RoomTransport status
 * snapshot shape consumed by `web/net/roomClient.js` and `web/app.js`.
 * @param {string} offlineStatus
 * @param {{ code?: string, error?: string } | undefined} detail
 * @param {{ mode?: string, pieRule?: boolean, peerName?: string }} [ctx={}]
 */
export function toRoomStatusSnapshot(offlineStatus, detail, ctx = {}) {
  const channelType =
    offlineStatus === 'connected'
      ? CHANNEL_TYPE
      : offlineStatus === 'closed'
        ? 'closed'
        : 'connecting';

  return {
    wsConnected: false,
    peerOnline: offlineStatus === 'connected',
    channelType,
    roomMode: ctx.mode || 'classic',
    pieRule: Boolean(ctx.pieRule),
    peerName: ctx.peerName || '',
    error:
      offlineStatus === 'error'
        ? (detail && (detail.code || detail.error)) || 'ERR_OFFLINE_WEBRTC'
        : null,
    offlineStatus
  };
}

/**
 * RoomTransport-compatible adapter around `createQrOfflineTransport` for
 * `web/app.js` and `web/net/roomClient.js` consumers.
 * @param {{
 *   role?: 'host' | 'guest',
 *   mode?: string,
 *   pieRule?: boolean,
 *   peerName?: string,
 *   onGameMessage?: ((msg: unknown) => void) | null,
 *   onStatus?: ((snapshot: ReturnType<typeof toRoomStatusSnapshot>) => void) | null
 * } & Record<string, unknown>} [options={}]
 */
export function createQrRoomTransport(options = {}) {
  const {
    role = 'host',
    mode = 'classic',
    pieRule = false,
    peerName = '',
    onGameMessage = null,
    onStatus = null,
    ...transportOptions
  } = options;

  const transport = createQrOfflineTransport(transportOptions);
  const msgListeners = new Set();
  const statusListeners = new Set();
  if (typeof onGameMessage === 'function') msgListeners.add(onGameMessage);
  if (typeof onStatus === 'function') statusListeners.add(onStatus);

  const ctx = { mode, pieRule: Boolean(pieRule), peerName };
  const peerRole = role === 'host' ? 'guest' : 'host';
  let prevOfflineStatus = transport.getState().status;
  let currentSnapshot = toRoomStatusSnapshot(prevOfflineStatus, undefined, ctx);

  function notifyListeners(listeners, payload) {
    for (const cb of [...listeners]) {
      try {
        cb(payload);
      } catch {
        // Ignore listener exceptions so transport lifecycle continues
      }
    }
  }

  transport.onMessage((msg) => {
    notifyListeners(msgListeners, msg);
  });

  transport.onStatus((nextStatus, detail) => {
    const wasConnected = prevOfflineStatus === 'connected';
    prevOfflineStatus = nextStatus;
    currentSnapshot = toRoomStatusSnapshot(nextStatus, detail, ctx);
    notifyListeners(statusListeners, { ...currentSnapshot });

    if (!wasConnected && nextStatus === 'connected') {
      notifyListeners(msgListeners, {
        type: '__PEER_JOINED__',
        role: peerRole,
        name: ctx.peerName
      });
    } else if (wasConnected && nextStatus === 'disconnected') {
      notifyListeners(msgListeners, {
        type: '__PEER_LEFT__',
        role: peerRole
      });
    }
  });

  function onMessageListener(cb) {
    if (typeof cb !== 'function') {
      throw new TypeError('onMessage callback must be a function');
    }
    msgListeners.add(cb);
    return () => {
      msgListeners.delete(cb);
    };
  }

  function onStatusListener(cb) {
    if (typeof cb !== 'function') {
      throw new TypeError('onStatus callback must be a function');
    }
    statusListeners.add(cb);
    return () => {
      statusListeners.delete(cb);
    };
  }

  function getChannelType() {
    return currentSnapshot.channelType;
  }

  function reconnectNow() {
    // Offline QR pairing requires scanning fresh Offer/Answer QR codes.
    return false;
  }

  function getState() {
    return {
      ...transport.getState(),
      roomSnapshot: { ...currentSnapshot }
    };
  }

  return {
    send: transport.send,
    onMessage: onMessageListener,
    onStatus: onStatusListener,
    close: transport.close,
    getChannelType,
    reconnectNow,
    getState,
    createOfferToken: transport.createOfferToken,
    acceptAnswerToken: transport.acceptAnswerToken,
    acceptOfferAndCreateAnswerToken: transport.acceptOfferAndCreateAnswerToken
  };
}

export { inspectToken, encodeSignal, decodeSignal };
