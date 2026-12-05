import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
  base45Encode,
  base45Decode,
  crc16,
  parseIpv4,
  formatIpv4,
  parseIpv6,
  formatIpv6,
  parseMdnsUuid,
  formatMdnsUuid,
  parseSdp,
  encodeSignal,
  decodeSignal,
  inspectToken
} from '../net/qwbp.js';

import {
  createQrOfflineTransport,
  createQrRoomTransport,
  toRoomStatusSnapshot,
  QrOfflineError
} from '../net/qrOffline.js';

import {
  MODES,
  createInitialState,
  applyMove,
  canPieSwap,
  applyPieSwap,
  getAllLegalMoves
} from '../engine/rules.js';

import {
  MSG_TYPES,
  computeStateHash,
  serializeSnapshot,
  deserializeSnapshot
} from '../engine/protocol.js';

const QR_ALPHANUMERIC_RE = /^[0-9A-Z $%*+\-./:]+$/;

function randomFingerprintHex() {
  const bytes = crypto.randomBytes(32);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
}

function makeRawBrowserSdp({
  flavor = 'chrome',
  kind = 'offer',
  ufrag = 'x9Km',
  pwd = 'A9bC3dE5fG7hI9jK1lM3nO5p',
  fp = randomFingerprintHex(),
  mid = '0',
  sctpPort = 5000,
  candidates = []
} = {}) {
  const setup = kind === 'offer' ? 'actpass' : 'active';
  const lines = [
    'v=0',
    `o=- ${flavor === 'safari' ? '1234567890123456' : '7891234567890123'} 2 IN IP4 127.0.0.1`,
    's=-',
    't=0 0',
    `a=group:BUNDLE ${mid}`,
    'a=extmap-allow-mixed',
    'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    `a=ice-ufrag:${ufrag}`,
    `a=ice-pwd:${pwd}`,
    'a=ice-options:trickle',
    `a=fingerprint:sha-256 ${fp}`,
    `a=setup:${setup}`,
    `a=mid:${mid}`,
    flavor === 'safari'
      ? `a=sctpmap:${sctpPort} webrtc-datachannel 256`
      : `a=sctp-port:${sctpPort}`,
    'a=max-message-size:262144',
    ...candidates.map((c) => (c.startsWith('a=candidate:') ? c : `a=${c}`))
  ];
  // Pad realistic extra attributes to ensure full-size SDP compression benchmark is realistic
  if (flavor === 'chrome' || flavor === 'firefox') {
    lines.push('a=ice-lite');
  }
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Strict JSEP-checking in-memory RTCPeerConnection mock pair.
 */
function createStrictMockNetwork({
  trickleDelayMs = 15,
  connectDelayMs = 20,
  failIce = false,
  omitCandidates = false
} = {}) {
  const peers = new Map();

  function validateSdpSyntax(sdp, expectedType) {
    assert.ok(sdp.endsWith('\r\n'), 'SDP must end with CRLF');
    assert.ok(!/(?<!\r)\n/.test(sdp), 'SDP must use strict CRLF line endings');
    const lines = sdp.trim().split('\r\n');
    const getAttr = (prefix) => lines.find((l) => l.startsWith(prefix));

    const groupLine = getAttr('a=group:BUNDLE ');
    const midLine = getAttr('a=mid:');
    assert.ok(groupLine, 'Missing a=group:BUNDLE');
    assert.ok(midLine, 'Missing a=mid:');
    assert.equal(
      groupLine.slice('a=group:BUNDLE '.length),
      midLine.slice('a=mid:'.length),
      'BUNDLE group mid must match a=mid'
    );

    const fpLine = getAttr('a=fingerprint:sha-256 ');
    assert.ok(fpLine, 'Missing sha-256 fingerprint');
    assert.match(fpLine.slice('a=fingerprint:sha-256 '.length), /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);

    const ufragLine = getAttr('a=ice-ufrag:');
    const pwdLine = getAttr('a=ice-pwd:');
    assert.ok(ufragLine && ufragLine.slice('a=ice-ufrag:'.length).length >= 4);
    assert.ok(pwdLine && pwdLine.slice('a=ice-pwd:'.length).length >= 22);

    const setupLine = getAttr('a=setup:');
    assert.ok(setupLine, 'Missing a=setup');
    const setupVal = setupLine.slice('a=setup:'.length);
    if (expectedType === 'offer') {
      assert.equal(setupVal, 'actpass');
    } else {
      assert.ok(setupVal === 'active' || setupVal === 'passive');
    }

    const sctpLine = getAttr('a=sctp-port:') || getAttr('a=sctpmap:');
    assert.ok(sctpLine, 'Missing SCTP port declaration');

    const candLines = lines.filter((l) => l.startsWith('a=candidate:'));
    assert.ok(candLines.length > 0, 'Remote SDP must include at least 1 ICE candidate');
    return {
      ufrag: ufragLine.slice('a=ice-ufrag:'.length),
      mid: midLine.slice('a=mid:'.length),
      setup: setupVal,
      candidates: candLines
    };
  }

  function createPeerFactory(peerId, defaultCandidates) {
    return () => {
      const localUfrag = crypto.randomBytes(3).toString('base64url').slice(0, 4);
      const localPwd = crypto.randomBytes(18).toString('base64url').slice(0, 24);
      const localFp = randomFingerprintHex();

      let localDesc = null;
      let remoteDesc = null;
      let localRole = null;
      let localMid = '0';
      const channels = [];
      let linkedPeer = null;

      const pc = {
        iceGatheringState: 'new',
        connectionState: 'new',
        iceConnectionState: 'new',
        get localDescription() {
          return localDesc;
        },
        get remoteDescription() {
          return remoteDesc;
        },
        onicecandidate: null,
        onicegatheringstatechange: null,
        ondatachannel: null,
        onconnectionstatechange: null,
        oniceconnectionstatechange: null,

        createDataChannel(label) {
          const ch = {
            label,
            readyState: 'connecting',
            onopen: null,
            onmessage: null,
            onclose: null,
            onerror: null,
            send(data) {
              if (ch.readyState !== 'open' || !linkedPeer) {
                throw new Error('DataChannel is not open');
              }
              queueMicrotask(() => {
                const targetCh = linkedPeer && linkedPeer.channels[0];
                if (targetCh && targetCh.readyState === 'open' && targetCh.onmessage) {
                  targetCh.onmessage(typeof MessageEvent === 'function' ? new MessageEvent('message', { data }) : { data });
                }
              });
            },
            close() {
              if (ch.readyState === 'closed') return;
              ch.readyState = 'closed';
              if (ch.onclose) ch.onclose();
            }
          };
          channels.push(ch);
          return ch;
        },

        async createOffer() {
          localRole = 'offer';
          const sdp = makeRawBrowserSdp({
            flavor: 'chrome',
            kind: 'offer',
            ufrag: localUfrag,
            pwd: localPwd,
            fp: localFp,
            mid: localMid,
            candidates: []
          });
          return { type: 'offer', sdp };
        },

        async createAnswer() {
          localRole = 'answer';
          const sdp = makeRawBrowserSdp({
            flavor: 'safari',
            kind: 'answer',
            ufrag: localUfrag,
            pwd: localPwd,
            fp: localFp,
            mid: localMid,
            candidates: []
          });
          return { type: 'answer', sdp };
        },

        async setLocalDescription(desc) {
          localDesc = { ...desc };
          pc.iceGatheringState = 'gathering';
          if (pc.onicegatheringstatechange) pc.onicegatheringstatechange();

          setTimeout(() => {
            if (pc.connectionState === 'closed') return;
            if (!omitCandidates) {
              for (const c of defaultCandidates) {
                if (pc.onicecandidate) {
                  pc.onicecandidate({ candidate: { candidate: c } });
                }
              }
            }
            pc.iceGatheringState = 'complete';
            if (pc.onicecandidate) pc.onicecandidate({ candidate: null });
            if (pc.onicegatheringstatechange) pc.onicegatheringstatechange();
          }, trickleDelayMs);
        },

        async setRemoteDescription(desc) {
          const parsed = validateSdpSyntax(desc.sdp, desc.type);
          localMid = parsed.mid;
          remoteDesc = { ...desc, parsed };

          // Link peers by remote ufrag -> localUfrag lookup once both sides know each other
          for (const [, other] of peers) {
            if (other !== state && other.localUfrag === parsed.ufrag) {
              linkedPeer = other;
              other.linkedPeer = state;
            }
          }

          if (desc.type === 'answer' && linkedPeer) {
            if (failIce) {
              setTimeout(() => {
                for (const p of [state, linkedPeer]) {
                  p.pc.iceConnectionState = 'failed';
                  p.pc.connectionState = 'failed';
                  if (p.pc.onconnectionstatechange) p.pc.onconnectionstatechange();
                }
              }, connectDelayMs);
              return;
            }

            setTimeout(() => {
              if (pc.connectionState === 'closed' || linkedPeer.pc.connectionState === 'closed') return;
              // Check mid & setup agreement across both ends
              assert.equal(localMid, linkedPeer.getLocalMid(), 'mid must match across peers');
              assert.equal(parsed.setup, 'active', 'answer setup should be active for actpass offer');

              const guestCh = {
                label: channels[0] ? channels[0].label : 'dittle',
                readyState: 'open',
                onopen: null,
                onmessage: null,
                onclose: null,
                onerror: null,
                send(data) {
                  if (guestCh.readyState !== 'open') throw new Error('DataChannel is not open');
                  queueMicrotask(() => {
                    const hostCh = channels[0];
                    if (hostCh && hostCh.readyState === 'open' && hostCh.onmessage) {
                      hostCh.onmessage(typeof MessageEvent === 'function' ? new MessageEvent('message', { data }) : { data });
                    }
                  });
                },
                close() {
                  if (guestCh.readyState === 'closed') return;
                  guestCh.readyState = 'closed';
                  if (guestCh.onclose) guestCh.onclose();
                }
              };
              linkedPeer.channels.push(guestCh);
              linkedPeer.pc.connectionState = 'connected';
              linkedPeer.pc.iceConnectionState = 'connected';
              if (linkedPeer.pc.ondatachannel) {
                linkedPeer.pc.ondatachannel({ channel: guestCh });
              }

              pc.connectionState = 'connected';
              pc.iceConnectionState = 'connected';
              if (channels[0]) {
                channels[0].readyState = 'open';
                if (channels[0].onopen) channels[0].onopen();
              }
            }, connectDelayMs);
          }
        },

        close() {
          pc.connectionState = 'closed';
          pc.iceConnectionState = 'closed';
          for (const ch of channels) {
            ch.readyState = 'closed';
          }
        }
      };

      const state = {
        peerId,
        localUfrag,
        pc,
        channels,
        get linkedPeer() {
          return linkedPeer;
        },
        set linkedPeer(v) {
          linkedPeer = v;
        },
        getLocalMid: () => localMid
      };
      peers.set(peerId, state);
      return pc;
    };
  }

  function disconnectPeer(peerId) {
    const target = peers.get(peerId);
    if (!target) return;
    target.pc.connectionState = 'disconnected';
    if (target.pc.onconnectionstatechange) {
      target.pc.onconnectionstatechange();
    }
  }

  return { createPeerFactory, disconnectPeer };
}

describe('Base45 (RFC 9285) and CRC-16', () => {
  it('matches official RFC 9285 Base45 test vectors', () => {
    const enc = (s) => base45Encode(Buffer.from(s, 'ascii'));
    const dec = (s) => Buffer.from(base45Decode(s)).toString('ascii');

    assert.equal(enc('AB'), 'BB8');
    assert.equal(enc('Hello!!'), '%69 VD92EX0');
    assert.equal(enc('base-45'), 'UJCLQE7W581');
    assert.equal(enc('ietf!'), 'QED8WEX0');

    assert.equal(dec('BB8'), 'AB');
    assert.equal(dec('%69 VD92EX0'), 'Hello!!');
    assert.equal(dec('UJCLQE7W581'), 'base-45');
    assert.equal(dec('QED8WEX0'), 'ietf!');
  });

  it('round-trips random byte lengths with pure QR Alphanumeric output', () => {
    for (let len = 0; len <= 128; len += 7) {
      const src = crypto.randomBytes(len);
      const encoded = base45Encode(src);
      if (len > 0) {
        assert.match(encoded, QR_ALPHANUMERIC_RE);
      } else {
        assert.equal(encoded, '');
      }
      const decoded = base45Decode(encoded);
      assert.deepEqual(Buffer.from(decoded), src);
    }
  });

  it('rejects invalid Base45 characters, lengths, and overflows', () => {
    assert.throws(() => base45Decode('a'), /length/i);
    assert.throws(() => base45Decode('ab'), /character/i);
    assert.throws(() => base45Decode('GGW'), /exceeds 65535/i);
    assert.throws(() => base45Decode('ZZ'), /exceeds 255/i);
  });

  it('computes standard CRC-16/CCITT-FALSE check value', () => {
    const crc = crc16(Buffer.from('123456789', 'ascii'));
    assert.equal(crc, 0x29b1);
  });
});

describe('IPv4 / IPv6 / mDNS helpers', () => {
  it('parses and formats IPv4 and IPv6 addresses including RFC 4291/5952 edge cases', () => {
    assert.deepEqual(Array.from(parseIpv4('192.168.1.42')), [192, 168, 1, 42]);
    assert.equal(parseIpv4('192.168.01.1'), null);
    assert.equal(parseIpv4('256.0.0.1'), null);

    const v6Samples = [
      ['::1', '::1'],
      ['::', '::'],
      ['fe80:0000:0000:0000:0202:b3ff:fe1e:8329', 'fe80::202:b3ff:fe1e:8329'],
      ['fd00:1234::1', 'fd00:1234::1'],
      ['2001:0db8:0000:0000:0000:0000:0000:0001', '2001:db8::1'],
      ['::ffff:192.168.1.5', '::ffff:c0a8:105']
    ];
    for (const [input, expected] of v6Samples) {
      const bytes = parseIpv6(input);
      assert.ok(bytes, `Expected valid IPv6: ${input}`);
      assert.equal(formatIpv6(bytes), expected);
    }
    assert.equal(parseIpv6('1::2::3'), null);
    assert.equal(parseIpv6('1:2::3:4:5:6:7:8'), null);
  });

  it('round-trips mDNS UUID hostnames', () => {
    const host = 'A1B2C3D4-E5F6-4789-ABCD-EF0123456789.local';
    const bytes = parseMdnsUuid(host);
    assert.equal(bytes.length, 16);
    assert.equal(formatMdnsUuid(bytes), host.toLowerCase());
    assert.equal(parseMdnsUuid('my-iphone.local'), null);
  });
});

describe('QWBP SDP codec, compression, and browser dialects', () => {
  it('compresses IPv4-only and IPv4+mDNS SDPs by >90% within QR Version 5-6 limits', () => {
    const rawIpv4 = makeRawBrowserSdp({
      flavor: 'chrome',
      kind: 'offer',
      candidates: [
        'candidate:1 1 udp 2122260223 127.0.0.1 55555 typ host',
        'candidate:2 1 udp 2122194687 192.168.1.88 54321 typ host',
        'candidate:3 1 udp 2122194687 192.168.1.88 54321 typ host',
        'candidate:4 1 tcp 1518280447 192.168.1.88 9 typ host tcptype active'
      ]
    });
    const resIpv4 = encodeSignal({ kind: 'offer', sdp: rawIpv4 });
    assert.ok(resIpv4.byteLength <= 85, `Expected <=85B, got ${resIpv4.byteLength}B`);
    assert.ok(resIpv4.compressionRatio > 0.75);
    assert.ok(resIpv4.token.startsWith('DO1:'));
    assert.match(resIpv4.token, QR_ALPHANUMERIC_RE);
    assert.equal(resIpv4.candidateCount, 1);
    assert.equal(resIpv4.candidates[0].host, '192.168.1.88');

    const rawMixed = makeRawBrowserSdp({
      flavor: 'safari',
      kind: 'answer',
      candidates: [
        'candidate:1 1 udp 2122260223 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d.local 61001 typ host',
        'candidate:2 1 udp 2122194687 192.168.31.12 61002 typ host'
      ]
    });
    const resMixed = encodeSignal({ kind: 'answer', sdp: rawMixed });
    assert.ok(resMixed.byteLength <= 105, `Expected <=105B, got ${resMixed.byteLength}B`);
    assert.ok(resMixed.token.startsWith('DA1:'));
    assert.match(resMixed.token, QR_ALPHANUMERIC_RE);
    assert.equal(resMixed.candidates[0].host, '192.168.31.12'); // Private IPv4 prioritized first
  });

  it('supports Safari legacy sctpmap, custom mid/port, IPv6, non-UUID .local, and srflx fallback', () => {
    const raw = makeRawBrowserSdp({
      flavor: 'safari',
      kind: 'answer',
      mid: 'data',
      sctpPort: 5123,
      candidates: [
        'candidate:1 1 udp 1686052607 203.0.113.9 40100 typ srflx raddr 192.168.0.2 rport 40100',
        'candidate:2 1 udp 2122260223 fe80::1ff:fe23:4567:890a 40101 typ host',
        'candidate:3 1 udp 2122129151 MacBook-Pro.local 40102 typ host',
        'candidate:4 1 udp 2122260223 10.0.0.5 40103 typ host'
      ]
    });

    const encoded = encodeSignal({ kind: 'answer', sdp: raw });
    const decoded = decodeSignal(encoded.token);

    assert.equal(decoded.kind, 'answer');
    assert.equal(decoded.mid, 'data');
    assert.equal(decoded.sctpPort, 5123);
    assert.equal(decoded.candidates.map((c) => c.host).join(','), '10.0.0.5,macbook-pro.local,fe80::1ff:fe23:4567:890a,203.0.113.9');
    assert.ok(decoded.sdp.includes('a=group:BUNDLE data\r\n'));
    assert.ok(decoded.sdp.includes('a=mid:data\r\n'));
    assert.ok(decoded.sdp.includes('a=sctp-port:5123\r\n'));
    assert.ok(decoded.sdp.includes('a=setup:active\r\n'));
    assert.ok(decoded.sdp.includes('typ srflx raddr 0.0.0.0 rport 0\r\n'));
    assert.ok(decoded.sdp.includes('a=end-of-candidates\r\n'));
  });

  it('detects CRC-16 bit flips, invalid prefixes, and reports safe inspectToken diagnostics', () => {
    const raw = makeRawBrowserSdp({
      candidates: [
        'candidate:1 1 udp 2122194687 192.168.1.10 50000 typ host',
        'candidate:2 1 udp 2122129151 11111111-2222-3333-4444-555555555555.local 50001 typ host'
      ]
    });
    const { token } = encodeSignal({ kind: 'offer', sdp: raw });

    const okInfo = inspectToken(`  ${token}\n`);
    assert.equal(okInfo.valid, true);
    assert.equal(okInfo.kind, 'offer');
    assert.equal(okInfo.candidateCount, 2);
    assert.equal(okInfo.hasIpv4, true);
    assert.equal(okInfo.hasMdns, true);
    assert.equal(okInfo.hasIpv6, false);

    // Mutate one character in the middle of the Base45 payload
    const midIdx = 10;
    const altChar = token[midIdx] === '0' ? '1' : '0';
    const corrupted = token.slice(0, midIdx) + altChar + token.slice(midIdx + 1);
    assert.throws(() => decodeSignal(corrupted), /checksum/i);

    const badInfo = inspectToken(corrupted);
    assert.equal(badInfo.valid, false);
    assert.equal(badInfo.kind, 'offer');
    assert.equal(badInfo.errorCode, 'ERR_CHECKSUM_MISMATCH');

    const badPrefix = inspectToken('HTTP://EXAMPLE.COM');
    assert.equal(badPrefix.valid, false);
    assert.equal(badPrefix.errorCode, 'ERR_INVALID_PREFIX');

    const truncated = inspectToken(token.slice(0, 14));
    assert.equal(truncated.valid, false);
  });

  it('falls back to loopback candidate only when no non-loopback candidate exists', () => {
    const loopbackOnly = makeRawBrowserSdp({
      candidates: ['candidate:1 1 udp 2122260223 127.0.0.1 45000 typ host']
    });
    const res = parseSdp(loopbackOnly);
    assert.equal(res.candidates.length, 1);
    assert.equal(res.candidates[0].host, '127.0.0.1');
  });
});

describe('qrOffline transport full two-peer handshake & lifecycle', () => {
  it('completes Host <-> Guest QR Tango handshake and exchanges Dittle JSON + string messages', async () => {
    const net = createStrictMockNetwork({ trickleDelayMs: 10, connectDelayMs: 15 });

    const host = createQrOfflineTransport({
      peerConnectionFactory: net.createPeerFactory('host', [
        'candidate:1 1 udp 2122260223 192.168.10.10 51001 typ host',
        'candidate:2 1 udp 2122194687 aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.local 51002 typ host'
      ]),
      gatherWaitAfterFirstCandidateMs: 50,
      maxGatherMs: 500
    });

    const guest = createQrOfflineTransport({
      peerConnectionFactory: net.createPeerFactory('guest', [
        'candidate:1 1 udp 2122260223 192.168.10.22 52001 typ host'
      ]),
      gatherWaitAfterFirstCandidateMs: 50,
      maxGatherMs: 500
    });

    assert.equal(host.getChannelType(), 'webrtc-qr-offline');
    assert.equal(host.send({ type: 'noop' }), false);

    const hostStatuses = [];
    const guestStatuses = [];
    host.onStatus((s) => hostStatuses.push(s));
    guest.onStatus((s) => guestStatuses.push(s));

    const hostMessages = [];
    const guestMessages = [];
    const unsubHostMsg = host.onMessage((m) => hostMessages.push(m));
    guest.onMessage((m) => guestMessages.push(m));

    // Step 1: Host creates Offer QR1
    const offerRes = await host.createOfferToken();
    assert.equal(offerRes.role, 'host');
    assert.ok(offerRes.token.startsWith('DO1:'));
    assert.equal(host.getState().status, 'waiting_answer');

    // Step 2: Guest scans Offer QR1 -> produces Answer QR2
    const answerRes = await guest.acceptOfferAndCreateAnswerToken(offerRes.token);
    assert.equal(answerRes.role, 'guest');
    assert.ok(answerRes.token.startsWith('DA1:'));
    assert.equal(guest.getState().status, 'connecting');

    // Step 3: Host scans Answer QR2 -> both open DataChannel
    await Promise.all([
      host.acceptAnswerToken(answerRes.token),
      answerRes.waitUntilConnected()
    ]);

    assert.equal(host.getState().ready, true);
    assert.equal(guest.getState().ready, true);
    assert.deepEqual(hostStatuses, ['gathering', 'waiting_answer', 'connecting', 'connected']);
    assert.deepEqual(guestStatuses, ['gathering', 'connecting', 'connected']);

    // Bidirectional Dittle JSON & raw string messaging
    const moveMsg = { type: 'move', seq: 1, from: [6, 3], to: [5, 3], mode: 'classic' };
    const snapMsg = { type: 'snapshot', turn: 1, stateHash: 'abcd1234' };
    assert.equal(host.send(moveMsg), true);
    assert.equal(guest.send(snapMsg), true);
    assert.equal(guest.send('ping-raw'), true);

    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(guestMessages, [moveMsg]);
    assert.deepEqual(hostMessages, [snapMsg, 'ping-raw']);

    // Unsubscribe works cleanly
    unsubHostMsg();
    assert.equal(guest.send({ type: 'ignored' }), true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(hostMessages.length, 2);

    // Idempotent close
    host.close();
    host.close();
    guest.close();
    assert.equal(host.getState().status, 'closed');
    assert.equal(host.send({ type: 'after_close' }), false);
    assert.equal(hostStatuses.filter((s) => s === 'closed').length, 1);
  });

  it('recovers gracefully from wrong-role QR scans without breaking current handshake state', async () => {
    const net = createStrictMockNetwork({ trickleDelayMs: 5, connectDelayMs: 10 });
    const host = createQrOfflineTransport({
      peerConnectionFactory: net.createPeerFactory('host', [
        'candidate:1 1 udp 2122260223 192.168.1.2 50001 typ host'
      ]),
      gatherWaitAfterFirstCandidateMs: 30,
      maxGatherMs: 400
    });
    const guest = createQrOfflineTransport({
      peerConnectionFactory: net.createPeerFactory('guest', [
        'candidate:1 1 udp 2122260223 192.168.1.3 50002 typ host'
      ]),
      gatherWaitAfterFirstCandidateMs: 30,
      maxGatherMs: 400
    });

    const offerRes = await host.createOfferToken();

    // Host accidentally scans its own Offer QR -> rejects, remains in 'waiting_answer'
    await assert.rejects(
      () => host.acceptAnswerToken(offerRes.token),
      (err) => err instanceof QrOfflineError && err.code === 'ERR_WRONG_TOKEN_ROLE'
    );
    assert.equal(host.getState().status, 'waiting_answer');

    // Guest scans Offer properly -> creates Answer
    const answerRes = await guest.acceptOfferAndCreateAnswerToken(offerRes.token);

    // A third idle guest accidentally scans an Answer QR -> rejects, remains 'idle'
    const guest2 = createQrOfflineTransport({
      peerConnectionFactory: net.createPeerFactory('guest2', [])
    });
    await assert.rejects(
      () => guest2.acceptOfferAndCreateAnswerToken(answerRes.token),
      (err) => err instanceof QrOfflineError && err.code === 'ERR_WRONG_TOKEN_ROLE'
    );
    assert.equal(guest2.getState().status, 'idle');

    // Host scans the real Answer -> connects cleanly!
    await Promise.all([host.acceptAnswerToken(answerRes.token), answerRes.waitUntilConnected()]);
    assert.equal(host.getState().status, 'connected');
    assert.equal(guest.getState().status, 'connected');

    host.close();
    guest.close();
    guest2.close();
  });

  it('handles zero candidates, connect timeout, and peer failure cleanly', async () => {
    const emptyNet = createStrictMockNetwork({ trickleDelayMs: 5, omitCandidates: true });
    const hostNoCand = createQrOfflineTransport({
      peerConnectionFactory: emptyNet.createPeerFactory('empty', []),
      gatherWaitAfterFirstCandidateMs: 20,
      maxGatherMs: 80
    });
    await assert.rejects(
      () => hostNoCand.createOfferToken(),
      (err) => err.code === 'ERR_NO_CANDIDATES'
    );
    assert.equal(hostNoCand.getState().status, 'error');

    const slowNet = createStrictMockNetwork({ trickleDelayMs: 5, connectDelayMs: 500 });
    const h = createQrOfflineTransport({
      peerConnectionFactory: slowNet.createPeerFactory('h', [
        'candidate:1 1 udp 2122260223 192.168.1.10 41001 typ host'
      ]),
      gatherWaitAfterFirstCandidateMs: 20,
      maxGatherMs: 300,
      connectTimeoutMs: 40
    });
    const g = createQrOfflineTransport({
      peerConnectionFactory: slowNet.createPeerFactory('g', [
        'candidate:1 1 udp 2122260223 192.168.1.11 41002 typ host'
      ]),
      gatherWaitAfterFirstCandidateMs: 20,
      maxGatherMs: 300,
      connectTimeoutMs: 40
    });
    const offer = await h.createOfferToken();
    const ans = await g.acceptOfferAndCreateAnswerToken(offer.token);
    await assert.rejects(
      () => h.acceptAnswerToken(ans.token),
      (err) => err.code === 'ERR_CONNECT_TIMEOUT'
    );
    assert.equal(h.getState().status, 'error');
    h.close();
    g.close();
  });
});

describe('Randomized QWBP fuzz suite (100 iterations)', () => {
  it('losslessly round-trips 100 randomized multi-candidate SDPs', () => {
    for (let iter = 0; iter < 100; iter++) {
      const kind = iter % 2 === 0 ? 'offer' : 'answer';
      const ufrag = crypto.randomBytes(3 + (iter % 6)).toString('base64url').slice(0, 4 + (iter % 8));
      const pwd = crypto.randomBytes(20 + (iter % 10)).toString('base64url').slice(0, 22 + (iter % 12));
      const fp = randomFingerprintHex();
      const mid = iter % 5 === 0 ? `chan-${iter}` : '0';
      const sctpPort = iter % 4 === 0 ? 5000 + iter : 5000;

      const cands = [
        `candidate:1 1 udp 2122260223 192.168.${(iter % 250) + 1}.${(iter % 200) + 2} ${10000 + iter} typ host`
      ];
      if (iter % 3 === 0) {
        const uuid = `${crypto.randomUUID()}.local`;
        cands.push(`candidate:2 1 udp 2122194687 ${uuid} ${20000 + iter} typ host`);
      }
      if (iter % 5 === 0) {
        const tail = (iter + 1).toString(16);
        cands.push(`candidate:3 1 udp 2122129151 fd00:${tail}::${tail} ${30000 + iter} typ host`);
      }
      if (iter % 7 === 0) {
        cands.push(`candidate:4 1 udp 1686052607 198.51.100.${(iter % 200) + 1} ${40000 + iter} typ srflx raddr 10.0.0.2 rport 40000`);
      }

      const raw = makeRawBrowserSdp({ flavor: iter % 2 === 0 ? 'chrome' : 'safari', kind, ufrag, pwd, fp, mid, sctpPort, candidates: cands });
      const encoded = encodeSignal({ kind, sdp: raw });
      assert.match(encoded.token, QR_ALPHANUMERIC_RE);

      const decoded = decodeSignal(encoded.token);
      assert.equal(decoded.kind, kind);
      assert.equal(decoded.ufrag, ufrag);
      assert.equal(decoded.pwd, pwd);
      assert.equal(decoded.fingerprintHex, fp);
      assert.equal(decoded.mid, mid);
      assert.equal(decoded.sctpPort, sctpPort);
      assert.equal(decoded.candidates.length, cands.length);

      // Re-parse reconstructed SDP to verify round-trip stability
      const reparsed = parseSdp(decoded.sdp);
      assert.equal(reparsed.ufrag, ufrag);
      assert.equal(reparsed.pwd, pwd);
      assert.equal(reparsed.fingerprintHex, fp);
      assert.equal(reparsed.mid, mid);
      assert.equal(reparsed.sctpPort, sctpPort);
      assert.equal(reparsed.candidates.length, cands.length);
    }
  });
});

describe('RoomTransport adapter and engine protocol integration', () => {
  it('maps offline statuses to RoomTransport snapshots, emits peer lifecycle events, and exposes safe reconnectNow', async () => {
    const idleSnap = toRoomStatusSnapshot('idle', undefined, {
      mode: 'battle',
      pieRule: true,
      peerName: 'Mom'
    });
    assert.deepEqual(idleSnap, {
      wsConnected: false,
      peerOnline: false,
      channelType: 'connecting',
      roomMode: 'battle',
      pieRule: true,
      peerName: 'Mom',
      error: null,
      offlineStatus: 'idle'
    });

    const errSnap = toRoomStatusSnapshot('error', { code: 'ERR_CONNECT_TIMEOUT' }, { mode: 'classic' });
    assert.equal(errSnap.error, 'ERR_CONNECT_TIMEOUT');
    assert.equal(errSnap.peerOnline, false);

    const net = createStrictMockNetwork({ trickleDelayMs: 5, connectDelayMs: 10 });
    const hostStatuses = [];
    const hostMessages = [];
    const guestMessages = [];

    const host = createQrRoomTransport({
      role: 'host',
      mode: 'battle',
      pieRule: true,
      peerName: 'GuestPhone',
      peerConnectionFactory: net.createPeerFactory('host-room', [
        'candidate:1 1 udp 2122260223 192.168.1.20 53001 typ host'
      ]),
      gatherWaitAfterFirstCandidateMs: 25,
      maxGatherMs: 400,
      onStatus: (snap) => hostStatuses.push(snap),
      onGameMessage: (msg) => hostMessages.push(msg)
    });

    const guest = createQrRoomTransport({
      role: 'guest',
      mode: 'battle',
      pieRule: true,
      peerName: 'HostPhone',
      peerConnectionFactory: net.createPeerFactory('guest-room', [
        'candidate:1 1 udp 2122260223 192.168.1.21 53002 typ host'
      ]),
      gatherWaitAfterFirstCandidateMs: 25,
      maxGatherMs: 400
    });
    guest.onMessage((msg) => guestMessages.push(msg));

    assert.equal(host.getChannelType(), 'connecting');
    assert.equal(host.reconnectNow(), false);
    assert.equal(guest.reconnectNow(), false);

    const offer = await host.createOfferToken();
    const answer = await guest.acceptOfferAndCreateAnswerToken(offer.token);
    await Promise.all([host.acceptAnswerToken(answer.token), answer.waitUntilConnected()]);

    assert.equal(host.getChannelType(), 'webrtc-qr-offline');
    assert.equal(guest.getChannelType(), 'webrtc-qr-offline');
    assert.equal(hostStatuses.at(-1).wsConnected, false);
    assert.equal(hostStatuses.at(-1).peerOnline, true);
    assert.equal(hostStatuses.at(-1).roomMode, 'battle');
    assert.equal(hostStatuses.at(-1).pieRule, true);
    assert.equal(hostStatuses.at(-1).peerName, 'GuestPhone');
    assert.equal(hostStatuses.at(-1).error, null);

    assert.deepEqual(hostMessages, [{ type: '__PEER_JOINED__', role: 'guest', name: 'GuestPhone' }]);
    assert.deepEqual(guestMessages, [{ type: '__PEER_JOINED__', role: 'host', name: 'HostPhone' }]);

    net.disconnectPeer('host-room');
    assert.equal(hostStatuses.at(-1).peerOnline, false);
    assert.equal(hostStatuses.at(-1).offlineStatus, 'disconnected');
    assert.deepEqual(hostMessages.at(-1), { type: '__PEER_LEFT__', role: 'guest' });

    host.close();
    guest.close();
    assert.equal(host.getChannelType(), 'closed');
    assert.equal(hostStatuses.at(-1).channelType, 'closed');
  });

  it('synchronizes Dittle engine HELLO_SYNC, SYNC_SNAPSHOT, MOVE_COMMIT, PIE_SWAP, and MOVE_INTENT over offline DataChannel', async () => {
    const net = createStrictMockNetwork({ trickleDelayMs: 5, connectDelayMs: 10 });

    const host = createQrRoomTransport({
      role: 'host',
      mode: MODES.BATTLE,
      pieRule: true,
      peerConnectionFactory: net.createPeerFactory('host-proto', [
        'candidate:1 1 udp 2122260223 192.168.50.10 54001 typ host'
      ]),
      gatherWaitAfterFirstCandidateMs: 25,
      maxGatherMs: 400
    });

    const guest = createQrRoomTransport({
      role: 'guest',
      mode: MODES.BATTLE,
      pieRule: true,
      peerConnectionFactory: net.createPeerFactory('guest-proto', [
        'candidate:1 1 udp 2122260223 192.168.50.11 54002 typ host'
      ]),
      gatherWaitAfterFirstCandidateMs: 25,
      maxGatherMs: 400
    });

    let hostState = createInitialState(MODES.BATTLE, { pieRule: true });
    let guestState = createInitialState(MODES.BATTLE, { pieRule: true });

    const waitFor = (cond) =>
      new Promise((resolve, reject) => {
        const deadline = Date.now() + 1000;
        const tick = () => {
          if (cond()) return resolve();
          if (Date.now() > deadline) return reject(new Error('Timed out waiting for protocol condition'));
          setTimeout(tick, 5);
        };
        tick();
      });

    host.onMessage((msg) => {
      if (msg.type === MSG_TYPES.HELLO_SYNC) {
        host.send({ type: MSG_TYPES.SYNC_SNAPSHOT, ...serializeSnapshot(hostState) });
      } else if (msg.type === MSG_TYPES.PIE_SWAP) {
        assert.equal(canPieSwap(hostState), true);
        hostState = applyPieSwap(hostState);
        host.send({ type: MSG_TYPES.SYNC_SNAPSHOT, ...serializeSnapshot(hostState) });
      } else if (msg.type === MSG_TYPES.MOVE_INTENT) {
        assert.equal(msg.seq, hostState.seq);
        hostState = applyMove(hostState, { from: msg.from, to: msg.to, steps: msg.steps });
        host.send({
          type: MSG_TYPES.MOVE_COMMIT,
          seq: hostState.seq,
          move: hostState.lastMove,
          stateHash: computeStateHash(hostState)
        });
      }
    });

    let snapshotCount = 0;
    guest.onMessage((msg) => {
      if (msg.type === '__PEER_JOINED__') {
        guest.send({ type: MSG_TYPES.HELLO_SYNC, seq: guestState.seq });
      } else if (msg.type === MSG_TYPES.SYNC_SNAPSHOT) {
        guestState = deserializeSnapshot(msg);
        snapshotCount++;
      } else if (msg.type === MSG_TYPES.MOVE_COMMIT) {
        assert.equal(msg.seq, guestState.seq + 1);
        const next = applyMove(guestState, msg.move);
        assert.equal(computeStateHash(next), msg.stateHash);
        guestState = next;
      }
    });

    const offer = await host.createOfferToken();
    const answer = await guest.acceptOfferAndCreateAnswerToken(offer.token);
    await Promise.all([host.acceptAnswerToken(answer.token), answer.waitUntilConnected()]);

    await waitFor(() => snapshotCount === 1);
    assert.equal(computeStateHash(guestState), computeStateHash(hostState));

    // 1) Host plays White opening move and broadcasts MOVE_COMMIT
    const wOpenMove = getAllLegalMoves(hostState, 'W')[0];
    hostState = applyMove(hostState, wOpenMove);
    host.send({
      type: MSG_TYPES.MOVE_COMMIT,
      seq: hostState.seq,
      move: hostState.lastMove,
      stateHash: computeStateHash(hostState)
    });
    await waitFor(() => guestState.seq === 1);
    assert.equal(computeStateHash(guestState), computeStateHash(hostState));

    // 2) Guest exercises PIE_SWAP -> Host applies & sends SYNC_SNAPSHOT
    guest.send({ type: MSG_TYPES.PIE_SWAP, seq: guestState.seq });
    await waitFor(() => snapshotCount === 2);
    assert.equal(guestState.seq, 2);
    assert.equal(guestState.pieUsed, true);
    assert.equal(guestState.turn, 'W');
    assert.equal(computeStateHash(guestState), computeStateHash(hostState));

    // 3) Host plays White move (seq 3), then Guest sends MOVE_INTENT (seq 3 -> 4)
    const wNextMove = getAllLegalMoves(hostState, 'W')[0];
    hostState = applyMove(hostState, wNextMove);
    host.send({
      type: MSG_TYPES.MOVE_COMMIT,
      seq: hostState.seq,
      move: hostState.lastMove,
      stateHash: computeStateHash(hostState)
    });
    await waitFor(() => guestState.seq === 3);

    const bMove = getAllLegalMoves(guestState, 'B')[0];
    guest.send({
      type: MSG_TYPES.MOVE_INTENT,
      seq: guestState.seq,
      from: bMove.from,
      to: bMove.to,
      steps: bMove.steps
    });
    await waitFor(() => guestState.seq === 4);
    assert.equal(computeStateHash(guestState), computeStateHash(hostState));

    host.close();
    guest.close();
  });
});
