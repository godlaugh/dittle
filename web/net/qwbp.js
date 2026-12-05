/**
 * QWBP (QR-WebRTC Bootstrap Protocol) zero-dependency binary SDP codec.
 *
 * Compresses WebRTC DataChannel SDP offers/answers into compact binary payloads
 * protected by CRC-16/CCITT-FALSE and encoded with Base45 (RFC 9285), using
 * only QR Alphanumeric characters (`0-9A-Z $%*+-./:`).
 *
 * Zero DOM, browser, or third-party dependencies.
 */

const BASE45_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const BASE45_LOOKUP = (() => {
  const map = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE45_ALPHABET.length; i++) {
    map[BASE45_ALPHABET.charCodeAt(i)] = i;
  }
  return map;
})();

const PREFIX_OFFER = 'DO1:';
const PREFIX_ANSWER = 'DA1:';
const PROTOCOL_VERSION = 1;

const FLAG_KIND_ANSWER = 0x10;
const FLAG_MID_IS_ZERO = 0x20;
const FLAG_SCTP_IS_5000 = 0x40;
const FLAG_RESERVED = 0x80;

const CAND_IPV4_HOST = 0;
const CAND_MDNS_HOST = 1;
const CAND_IPV6_HOST = 2;
const CAND_IPV4_SRFLX = 3;
const CAND_HOSTNAME_HOST = 4;

const MAX_CANDIDATES_LIMIT = 8;
const DEFAULT_MAX_CANDIDATES = 6;
const DEFAULT_MID = '0';
const DEFAULT_SCTP_PORT = 5000;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

class QwbpError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'QwbpError';
    this.code = code;
  }
}

/**
 * Encode arbitrary bytes into Base45 (RFC 9285).
 * @param {Uint8Array|ArrayLike<number>} input
 * @returns {string}
 */
export function base45Encode(input) {
  const bytes = input instanceof Uint8Array ? input : Uint8Array.from(input);
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const n = (bytes[i] << 8) | bytes[i + 1];
    const c = n % 45;
    const rem = (n - c) / 45;
    const d = rem % 45;
    const e = (rem - d) / 45;
    out += BASE45_ALPHABET[c] + BASE45_ALPHABET[d] + BASE45_ALPHABET[e];
  }
  if (bytes.length % 2 === 1) {
    const n = bytes[bytes.length - 1];
    const c = n % 45;
    const d = (n - c) / 45;
    out += BASE45_ALPHABET[c] + BASE45_ALPHABET[d];
  }
  return out;
}

/**
 * Decode a Base45 (RFC 9285) string into bytes.
 * @param {string} str
 * @returns {Uint8Array}
 */
export function base45Decode(str) {
  if (typeof str !== 'string') {
    throw new QwbpError('ERR_BASE45_TYPE', 'Base45 input must be a string');
  }
  if (str.length % 3 === 1) {
    throw new QwbpError('ERR_BASE45_LENGTH', 'Invalid Base45 length (mod 3 cannot be 1)');
  }
  const indices = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    const val = code < 128 ? BASE45_LOOKUP[code] : -1;
    if (val === -1) {
      throw new QwbpError('ERR_BASE45_CHAR', `Invalid Base45 character at index ${i}`);
    }
    indices[i] = val;
  }

  const pairCount = Math.floor(str.length / 3);
  const hasTail = str.length % 3 === 2;
  const out = new Uint8Array(pairCount * 2 + (hasTail ? 1 : 0));
  let outPos = 0;

  for (let i = 0; i < pairCount * 3; i += 3) {
    const val = indices[i] + indices[i + 1] * 45 + indices[i + 2] * 2025;
    if (val > 0xffff) {
      throw new QwbpError('ERR_BASE45_OVERFLOW', 'Base45 3-character group exceeds 65535');
    }
    out[outPos++] = val >> 8;
    out[outPos++] = val & 0xff;
  }
  if (hasTail) {
    const i = pairCount * 3;
    const val = indices[i] + indices[i + 1] * 45;
    if (val > 0xff) {
      throw new QwbpError('ERR_BASE45_OVERFLOW', 'Base45 2-character group exceeds 255');
    }
    out[outPos++] = val;
  }
  return out;
}

/**
 * Compute CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF, no xorout).
 * @param {Uint8Array} bytes
 * @returns {number}
 */
export function crc16(bytes) {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/**
 * Parse dotted IPv4 address into 4 bytes, or null if invalid.
 * @param {string} host
 * @returns {Uint8Array|null}
 */
export function parseIpv4(host) {
  if (typeof host !== 'string') return null;
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    if (!/^(0|[1-9]\d{0,2})$/.test(parts[i])) return null;
    const n = Number(parts[i]);
    if (n > 255) return null;
    out[i] = n;
  }
  return out;
}

/**
 * Format 4 bytes into dotted IPv4 string.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function formatIpv4(bytes) {
  return `${bytes[0]}.${bytes[1]}.${bytes[2]}.${bytes[3]}`;
}

/**
 * Parse an IPv6 string (supporting RFC 4291 `::` compression and optional embedded IPv4 tail)
 * into 16 bytes, or null if invalid.
 * @param {string} rawHost
 * @returns {Uint8Array|null}
 */
export function parseIpv6(rawHost) {
  if (typeof rawHost !== 'string' || !rawHost.includes(':')) return null;
  // Strip optional brackets or zone index if present
  let host = rawHost;
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf('%');
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  if (!host) return null;

  const doubleColonParts = host.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseGroups = (partStr) => {
    if (partStr === '') return [];
    const tokens = partStr.split(':');
    const groups = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok === '') return null;
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4(tok);
        if (!v4) return null;
        groups.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null;
        groups.push(parseInt(tok, 16));
      }
    }
    return groups;
  };

  let allGroups;
  if (doubleColonParts.length === 2) {
    const left = parseGroups(doubleColonParts[0]);
    const right = parseGroups(doubleColonParts[1]);
    if (!left || !right) return null;
    if (doubleColonParts[1].includes('.') && right.length === 0) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    allGroups = [...left, ...new Array(missing).fill(0), ...right];
  } else {
    const groups = parseGroups(host);
    if (!groups || groups.length !== 8) return null;
    allGroups = groups;
  }

  const out = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    out[i * 2] = (allGroups[i] >> 8) & 0xff;
    out[i * 2 + 1] = allGroups[i] & 0xff;
  }
  return out;
}

/**
 * Format 16 bytes into canonical RFC 5952 IPv6 string.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function formatIpv6(bytes) {
  const groups = new Array(8);
  for (let i = 0; i < 8; i++) {
    groups[i] = (bytes[i * 2] << 8) | bytes[i * 2 + 1];
  }

  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;

  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (curStart === -1) curStart = i;
      curLen++;
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  if (bestLen < 2) {
    bestStart = -1;
    bestLen = 0;
  }

  const parts = [];
  for (let i = 0; i < 8; i++) {
    if (i === bestStart) {
      if (i === 0) parts.push('');
      parts.push('');
      i += bestLen - 1;
      if (i === 7) parts.push('');
    } else {
      parts.push(groups[i].toString(16));
    }
  }
  return parts.join(':');
}

const MDNS_UUID_RE = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\.local$/i;

/**
 * Parse a WebRTC mDNS `.local` UUID hostname into 16 raw bytes, or null if not UUID format.
 * @param {string} host
 * @returns {Uint8Array|null}
 */
export function parseMdnsUuid(host) {
  if (typeof host !== 'string') return null;
  const m = MDNS_UUID_RE.exec(host);
  if (!m) return null;
  const hex = m[1] + m[2] + m[3] + m[4] + m[5];
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Format 16 bytes into lowercase `<uuid>.local` mDNS hostname.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function formatMdnsUuid(bytes) {
  let hex = '';
  for (let i = 0; i < 16; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}.local`;
}

function isPrivateIpv4(bytes) {
  const a = bytes[0];
  const b = bytes[1];
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isLoopbackOrUnspecifiedHost(host, ipv4, ipv6) {
  if (ipv4) {
    return ipv4[0] === 127 || (ipv4[0] === 0 && ipv4[1] === 0 && ipv4[2] === 0 && ipv4[3] === 0);
  }
  if (ipv6) {
    const isZero = ipv6.every((b) => b === 0);
    const isLoopback = ipv6.slice(0, 15).every((b) => b === 0) && ipv6[15] === 1;
    const isMappedLoopback =
      ipv6.slice(0, 10).every((b) => b === 0) &&
      ipv6[10] === 0xff &&
      ipv6[11] === 0xff &&
      ipv6[12] === 127;
    return isZero || isLoopback || isMappedLoopback;
  }
  return host.toLowerCase() === 'localhost';
}

function parseCandidateEntry(raw) {
  const line = typeof raw === 'string' ? raw : raw && typeof raw.candidate === 'string' ? raw.candidate : null;
  if (!line) return null;

  let body = line.trim();
  if (!body) return null;
  if (body.startsWith('a=candidate:')) {
    body = body.slice('a=candidate:'.length);
  } else if (body.startsWith('candidate:')) {
    body = body.slice('candidate:'.length);
  }

  const tokens = body.trim().split(/\s+/);
  // foundation component protocol priority address port typ <type>
  if (tokens.length < 8) return null;
  const protocol = tokens[2].toLowerCase();
  if (protocol !== 'udp') return null;

  const host = tokens[4];
  const port = Number(tokens[5]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (tokens[6].toLowerCase() !== 'typ') return null;
  const type = tokens[7].toLowerCase();
  if (type !== 'host' && type !== 'srflx') return null;

  const ipv4 = parseIpv4(host);
  if (type === 'srflx') {
    if (!ipv4) return null;
    return {
      kindCode: CAND_IPV4_SRFLX,
      type: 'srflx',
      host: formatIpv4(ipv4),
      port,
      rawBytes: ipv4,
      loopback: isLoopbackOrUnspecifiedHost(host, ipv4, null),
      priorityTier: 4
    };
  }

  if (ipv4) {
    const loopback = isLoopbackOrUnspecifiedHost(host, ipv4, null);
    return {
      kindCode: CAND_IPV4_HOST,
      type: 'host',
      host: formatIpv4(ipv4),
      port,
      rawBytes: ipv4,
      loopback,
      priorityTier: isPrivateIpv4(ipv4) ? 0 : 1
    };
  }

  const mdnsUuid = parseMdnsUuid(host);
  if (mdnsUuid) {
    return {
      kindCode: CAND_MDNS_HOST,
      type: 'host',
      host: formatMdnsUuid(mdnsUuid),
      port,
      rawBytes: mdnsUuid,
      loopback: false,
      priorityTier: 2
    };
  }

  const ipv6 = parseIpv6(host);
  if (ipv6) {
    return {
      kindCode: CAND_IPV6_HOST,
      type: 'host',
      host: formatIpv6(ipv6),
      port,
      rawBytes: ipv6,
      loopback: isLoopbackOrUnspecifiedHost(host, null, ipv6),
      priorityTier: 3
    };
  }

  // Generic hostname (e.g. non-UUID .local host)
  const hostLower = host.toLowerCase();
  const hostBytes = textEncoder.encode(hostLower);
  if (hostBytes.length === 0 || hostBytes.length > 255) return null;
  return {
    kindCode: CAND_HOSTNAME_HOST,
    type: 'host',
    host: hostLower,
    port,
    rawBytes: hostBytes,
    loopback: isLoopbackOrUnspecifiedHost(hostLower, null, null),
    priorityTier: 2
  };
}

function parseFingerprint(value) {
  const tokens = value.trim().split(/\s+/);
  if (tokens.length < 2 || tokens[0].toLowerCase() !== 'sha-256') {
    throw new QwbpError('ERR_UNSUPPORTED_FINGERPRINT', 'Only sha-256 DTLS fingerprints are supported');
  }
  const hex = tokens[1].replace(/:/g, '');
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new QwbpError('ERR_INVALID_FINGERPRINT', 'Invalid sha-256 fingerprint hex length or format');
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function formatFingerprintHex(bytes) {
  const pairs = new Array(32);
  for (let i = 0; i < 32; i++) {
    pairs[i] = bytes[i].toString(16).padStart(2, '0').toUpperCase();
  }
  return pairs.join(':');
}

/**
 * Parse a browser-generated WebRTC DataChannel SDP string and optional trickle ICE candidates.
 * @param {string} sdp
 * @param {Array<string|{candidate?:string}>} [extraCandidates=[]]
 * @param {number} [maxCandidates=6]
 */
export function parseSdp(sdp, extraCandidates = [], maxCandidates = DEFAULT_MAX_CANDIDATES) {
  if (typeof sdp !== 'string' || sdp.trim().length === 0) {
    throw new QwbpError('ERR_INVALID_SDP', 'SDP must be a non-empty string');
  }
  const cap = Math.max(1, Math.min(MAX_CANDIDATES_LIMIT, Number(maxCandidates) || DEFAULT_MAX_CANDIDATES));

  let ufrag = null;
  let pwd = null;
  let fingerprint = null;
  let mid = DEFAULT_MID;
  let sctpPort = DEFAULT_SCTP_PORT;
  const rawCandidates = [];

  const lines = sdp.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('a=ice-ufrag:')) {
      ufrag = line.slice('a=ice-ufrag:'.length).trim();
    } else if (line.startsWith('a=ice-pwd:')) {
      pwd = line.slice('a=ice-pwd:'.length).trim();
    } else if (line.startsWith('a=fingerprint:')) {
      fingerprint = parseFingerprint(line.slice('a=fingerprint:'.length));
    } else if (line.startsWith('a=mid:')) {
      mid = line.slice('a=mid:'.length).trim() || DEFAULT_MID;
    } else if (line.startsWith('a=sctp-port:')) {
      const p = Number(line.slice('a=sctp-port:'.length).trim());
      if (Number.isInteger(p) && p >= 1 && p <= 65535) sctpPort = p;
    } else if (line.startsWith('a=sctpmap:')) {
      const p = Number(line.slice('a=sctpmap:'.length).trim().split(/\s+/)[0]);
      if (Number.isInteger(p) && p >= 1 && p <= 65535) sctpPort = p;
    } else if (line.startsWith('a=candidate:')) {
      rawCandidates.push(line);
    }
  }

  if (Array.isArray(extraCandidates)) {
    for (const c of extraCandidates) {
      if (c != null) rawCandidates.push(c);
    }
  }

  if (!ufrag || ufrag.length < 4 || ufrag.length > 256) {
    throw new QwbpError('ERR_INVALID_UFRAG', 'Missing or invalid a=ice-ufrag in SDP');
  }
  if (!pwd || pwd.length < 22 || pwd.length > 256) {
    throw new QwbpError('ERR_INVALID_PWD', 'Missing or invalid a=ice-pwd in SDP');
  }
  if (!fingerprint) {
    throw new QwbpError('ERR_MISSING_FINGERPRINT', 'Missing a=fingerprint:sha-256 in SDP');
  }

  const parsedAll = [];
  const seen = new Set();
  for (let i = 0; i < rawCandidates.length; i++) {
    const parsed = parseCandidateEntry(rawCandidates[i]);
    if (!parsed) continue;
    const dedupeKey = `${parsed.type}|${parsed.host}|${parsed.port}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    parsedAll.push({ ...parsed, order: i });
  }

  const nonLoopback = parsedAll.filter((c) => !c.loopback);
  const candidatesPool = nonLoopback.length > 0 ? nonLoopback : parsedAll;
  if (candidatesPool.length === 0) {
    throw new QwbpError('ERR_NO_CANDIDATES', 'No usable UDP ICE candidates found in SDP');
  }

  candidatesPool.sort((a, b) => a.priorityTier - b.priorityTier || a.order - b.order);
  const selected = candidatesPool.slice(0, cap).map(({ order, loopback, priorityTier, ...rest }) => rest);

  return {
    ufrag,
    pwd,
    fingerprint,
    fingerprintHex: formatFingerprintHex(fingerprint),
    mid,
    sctpPort,
    candidates: selected
  };
}

/**
 * Reconstruct a minimal cross-browser WebRTC DataChannel SDP string.
 * Always emits CRLF (`\r\n`) line endings and a trailing CRLF.
 *
 * @param {{
 *   kind: 'offer'|'answer',
 *   ufrag: string,
 *   pwd: string,
 *   fingerprint: Uint8Array,
 *   mid?: string,
 *   sctpPort?: number,
 *   candidates: Array<{ type: string, host: string, port: number }>
 * }} params
 * @returns {string}
 */
export function buildSdp({
  kind,
  ufrag,
  pwd,
  fingerprint,
  mid = DEFAULT_MID,
  sctpPort = DEFAULT_SCTP_PORT,
  candidates
}) {
  if (kind !== 'offer' && kind !== 'answer') {
    throw new QwbpError('ERR_INVALID_KIND', 'kind must be "offer" or "answer"');
  }
  if (!(fingerprint instanceof Uint8Array) || fingerprint.length !== 32) {
    throw new QwbpError('ERR_INVALID_FINGERPRINT', 'fingerprint must be a 32-byte Uint8Array');
  }

  // Deterministic positive 63-bit session ID derived from first 8 bytes of fingerprint
  let sessionId = 0n;
  for (let i = 0; i < 8; i++) {
    sessionId = (sessionId << 8n) | BigInt(fingerprint[i]);
  }
  sessionId &= 0x7fffffffffffffffn;
  if (sessionId === 0n) sessionId = 1n;

  const setupRole = kind === 'offer' ? 'actpass' : 'active';
  const fingerprintHex = formatFingerprintHex(fingerprint);

  const lines = [
    'v=0',
    `o=- ${sessionId.toString()} 2 IN IP4 127.0.0.1`,
    's=-',
    't=0 0',
    `a=group:BUNDLE ${mid}`,
    'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    `a=ice-ufrag:${ufrag}`,
    `a=ice-pwd:${pwd}`,
    'a=ice-options:trickle',
    `a=fingerprint:sha-256 ${fingerprintHex}`,
    `a=setup:${setupRole}`,
    `a=mid:${mid}`,
    `a=sctp-port:${sctpPort}`,
    'a=max-message-size:262144'
  ];

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const foundation = i + 1;
    const basePriority = c.type === 'srflx' ? 1686052607 : 2122260223;
    const priority = Math.max(1, basePriority - i * 100);
    let candLine = `a=candidate:${foundation} 1 udp ${priority} ${c.host} ${c.port} typ ${c.type}`;
    if (c.type === 'srflx') {
      candLine += ' raddr 0.0.0.0 rport 0';
    }
    lines.push(candLine);
  }
  lines.push('a=end-of-candidates');

  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Compress an SDP offer/answer into a compact Base45 + CRC-16 QR token.
 * @param {{
 *   kind: 'offer'|'answer',
 *   sdp: string,
 *   candidates?: Array<string|{candidate?:string}>,
 *   maxCandidates?: number
 * }} options
 */
export function encodeSignal({ kind, sdp, candidates = [], maxCandidates = DEFAULT_MAX_CANDIDATES }) {
  if (kind !== 'offer' && kind !== 'answer') {
    throw new QwbpError('ERR_INVALID_KIND', 'Signal kind must be "offer" or "answer"');
  }
  const parsed = parseSdp(sdp, candidates, maxCandidates);
  const midBytes = textEncoder.encode(parsed.mid);
  const ufragBytes = textEncoder.encode(parsed.ufrag);
  const pwdBytes = textEncoder.encode(parsed.pwd);

  if (midBytes.length === 0 || midBytes.length > 64) {
    throw new QwbpError('ERR_INVALID_MID', 'SDP mid length must be between 1 and 64 bytes');
  }
  if (ufragBytes.length < 4 || ufragBytes.length > 255) {
    throw new QwbpError('ERR_INVALID_UFRAG', 'SDP ice-ufrag must be between 4 and 255 bytes');
  }
  if (pwdBytes.length < 22 || pwdBytes.length > 255) {
    throw new QwbpError('ERR_INVALID_PWD', 'SDP ice-pwd must be between 22 and 255 bytes');
  }

  const midIsZero = parsed.mid === DEFAULT_MID;
  const sctpPortIs5000 = parsed.sctpPort === DEFAULT_SCTP_PORT;

  let totalBytes = 1; // flags
  if (!midIsZero) totalBytes += 1 + midBytes.length;
  if (!sctpPortIs5000) totalBytes += 2;
  totalBytes += 32; // sha-256 fingerprint
  totalBytes += 1 + ufragBytes.length;
  totalBytes += 1 + pwdBytes.length;
  totalBytes += 1; // candidateCount

  for (const c of parsed.candidates) {
    if (c.kindCode === CAND_IPV4_HOST || c.kindCode === CAND_IPV4_SRFLX) {
      totalBytes += 1 + 4 + 2;
    } else if (c.kindCode === CAND_MDNS_HOST || c.kindCode === CAND_IPV6_HOST) {
      totalBytes += 1 + 16 + 2;
    } else {
      totalBytes += 1 + 1 + c.rawBytes.length + 2;
    }
  }
  totalBytes += 2; // CRC-16

  const buf = new Uint8Array(totalBytes);
  const view = new DataView(buf.buffer);
  let offset = 0;

  let flags = PROTOCOL_VERSION & 0x0f;
  if (kind === 'answer') flags |= FLAG_KIND_ANSWER;
  if (midIsZero) flags |= FLAG_MID_IS_ZERO;
  if (sctpPortIs5000) flags |= FLAG_SCTP_IS_5000;
  buf[offset++] = flags;

  if (!midIsZero) {
    buf[offset++] = midBytes.length;
    buf.set(midBytes, offset);
    offset += midBytes.length;
  }
  if (!sctpPortIs5000) {
    view.setUint16(offset, parsed.sctpPort, false);
    offset += 2;
  }

  buf.set(parsed.fingerprint, offset);
  offset += 32;

  buf[offset++] = ufragBytes.length;
  buf.set(ufragBytes, offset);
  offset += ufragBytes.length;

  buf[offset++] = pwdBytes.length;
  buf.set(pwdBytes, offset);
  offset += pwdBytes.length;

  buf[offset++] = parsed.candidates.length;
  for (const c of parsed.candidates) {
    buf[offset++] = c.kindCode;
    if (c.kindCode === CAND_HOSTNAME_HOST) {
      buf[offset++] = c.rawBytes.length;
    }
    buf.set(c.rawBytes, offset);
    offset += c.rawBytes.length;
    view.setUint16(offset, c.port, false);
    offset += 2;
  }

  const checksum = crc16(buf.subarray(0, offset));
  view.setUint16(offset, checksum, false);
  offset += 2;

  const prefix = kind === 'offer' ? PREFIX_OFFER : PREFIX_ANSWER;
  const token = prefix + base45Encode(buf);
  const rawSdpLength = textEncoder.encode(sdp).length;

  return {
    token,
    kind,
    byteLength: buf.length,
    tokenLength: token.length,
    candidateCount: parsed.candidates.length,
    candidates: parsed.candidates.map(({ rawBytes, ...info }) => info),
    compressionRatio: rawSdpLength > 0 ? Number((1 - token.length / rawSdpLength).toFixed(4)) : 0
  };
}

/**
 * Decode a QWBP QR token back into a valid minimal WebRTC DataChannel SDP.
 * @param {string} rawToken
 */
export function decodeSignal(rawToken) {
  if (typeof rawToken !== 'string') {
    throw new QwbpError('ERR_EMPTY_TOKEN', 'Token must be a string');
  }
  const token = rawToken.trim();
  if (!token) {
    throw new QwbpError('ERR_EMPTY_TOKEN', 'Token is empty');
  }

  let prefixKind;
  let encodedBody;
  if (token.startsWith(PREFIX_OFFER)) {
    prefixKind = 'offer';
    encodedBody = token.slice(PREFIX_OFFER.length);
  } else if (token.startsWith(PREFIX_ANSWER)) {
    prefixKind = 'answer';
    encodedBody = token.slice(PREFIX_ANSWER.length);
  } else {
    throw new QwbpError('ERR_INVALID_PREFIX', 'Token must start with DO1: or DA1:');
  }

  const buf = base45Decode(encodedBody);
  if (buf.length < 40) {
    throw new QwbpError('ERR_TRUNCATED', 'Decoded QWBP payload is too short');
  }

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const payloadLen = buf.length - 2;
  const expectedCrc = view.getUint16(payloadLen, false);
  const actualCrc = crc16(buf.subarray(0, payloadLen));
  if (expectedCrc !== actualCrc) {
    throw new QwbpError('ERR_CHECKSUM_MISMATCH', 'QWBP CRC-16 checksum verification failed');
  }

  let offset = 0;
  const ensureBytes = (need) => {
    if (offset + need > payloadLen) {
      throw new QwbpError('ERR_TRUNCATED', 'Unexpected end of QWBP payload');
    }
  };

  ensureBytes(1);
  const flags = buf[offset++];
  const version = flags & 0x0f;
  if (version !== PROTOCOL_VERSION) {
    throw new QwbpError('ERR_UNSUPPORTED_VERSION', `Unsupported QWBP version: ${version}`);
  }
  if ((flags & FLAG_RESERVED) !== 0) {
    throw new QwbpError('ERR_INVALID_FLAGS', 'Reserved flag bit is non-zero');
  }

  const kind = (flags & FLAG_KIND_ANSWER) !== 0 ? 'answer' : 'offer';
  if (kind !== prefixKind) {
    throw new QwbpError('ERR_KIND_MISMATCH', 'Token prefix does not match payload kind flag');
  }

  let mid = DEFAULT_MID;
  if ((flags & FLAG_MID_IS_ZERO) === 0) {
    ensureBytes(1);
    const midLen = buf[offset++];
    if (midLen === 0 || midLen > 64) {
      throw new QwbpError('ERR_INVALID_MID', 'Invalid mid length in QWBP payload');
    }
    ensureBytes(midLen);
    try {
      mid = textDecoder.decode(buf.subarray(offset, offset + midLen));
    } catch {
      throw new QwbpError('ERR_INVALID_MID', 'Invalid UTF-8 mid in QWBP payload');
    }
    offset += midLen;
  }

  let sctpPort = DEFAULT_SCTP_PORT;
  if ((flags & FLAG_SCTP_IS_5000) === 0) {
    ensureBytes(2);
    sctpPort = view.getUint16(offset, false);
    offset += 2;
    if (sctpPort < 1) {
      throw new QwbpError('ERR_INVALID_SCTP_PORT', 'Invalid SCTP port 0 in QWBP payload');
    }
  }

  ensureBytes(32);
  const fingerprint = buf.slice(offset, offset + 32);
  offset += 32;

  ensureBytes(1);
  const ufragLen = buf[offset++];
  if (ufragLen < 4) {
    throw new QwbpError('ERR_INVALID_UFRAG', 'Invalid ufrag length in QWBP payload');
  }
  ensureBytes(ufragLen);
  const ufrag = textDecoder.decode(buf.subarray(offset, offset + ufragLen));
  offset += ufragLen;

  ensureBytes(1);
  const pwdLen = buf[offset++];
  if (pwdLen < 22) {
    throw new QwbpError('ERR_INVALID_PWD', 'Invalid pwd length in QWBP payload');
  }
  ensureBytes(pwdLen);
  const pwd = textDecoder.decode(buf.subarray(offset, offset + pwdLen));
  offset += pwdLen;

  ensureBytes(1);
  const candidateCount = buf[offset++];
  if (candidateCount < 1 || candidateCount > MAX_CANDIDATES_LIMIT) {
    throw new QwbpError('ERR_INVALID_CANDIDATE_COUNT', `Invalid candidate count: ${candidateCount}`);
  }

  const candidates = [];
  for (let i = 0; i < candidateCount; i++) {
    ensureBytes(1);
    const kindCode = buf[offset++];
    let type;
    let host;

    if (kindCode === CAND_IPV4_HOST || kindCode === CAND_IPV4_SRFLX) {
      ensureBytes(6);
      host = formatIpv4(buf.subarray(offset, offset + 4));
      offset += 4;
      type = kindCode === CAND_IPV4_SRFLX ? 'srflx' : 'host';
    } else if (kindCode === CAND_MDNS_HOST) {
      ensureBytes(18);
      host = formatMdnsUuid(buf.subarray(offset, offset + 16));
      offset += 16;
      type = 'host';
    } else if (kindCode === CAND_IPV6_HOST) {
      ensureBytes(18);
      host = formatIpv6(buf.subarray(offset, offset + 16));
      offset += 16;
      type = 'host';
    } else if (kindCode === CAND_HOSTNAME_HOST) {
      ensureBytes(1);
      const hostLen = buf[offset++];
      if (hostLen === 0) {
        throw new QwbpError('ERR_INVALID_CANDIDATE', 'Empty hostname candidate in QWBP payload');
      }
      ensureBytes(hostLen + 2);
      host = textDecoder.decode(buf.subarray(offset, offset + hostLen));
      offset += hostLen;
      type = 'host';
    } else {
      throw new QwbpError('ERR_INVALID_CANDIDATE', `Unknown candidate kindCode: ${kindCode}`);
    }

    const port = view.getUint16(offset, false);
    offset += 2;
    if (port < 1) {
      throw new QwbpError('ERR_INVALID_CANDIDATE', 'Invalid candidate port 0 in QWBP payload');
    }

    candidates.push({ kindCode, type, host, port });
  }

  if (offset !== payloadLen) {
    throw new QwbpError('ERR_TRAILING_BYTES', 'Unexpected trailing bytes in QWBP payload');
  }

  const sdp = buildSdp({
    kind,
    ufrag,
    pwd,
    fingerprint,
    mid,
    sctpPort,
    candidates
  });

  return {
    kind,
    sdp,
    mid,
    sctpPort,
    ufrag,
    pwd,
    fingerprintHex: formatFingerprintHex(fingerprint),
    candidates,
    byteLength: buf.length
  };
}

/**
 * Safe non-throwing inspector for UI scan validation & diagnostics.
 * @param {string} rawToken
 */
export function inspectToken(rawToken) {
  if (typeof rawToken !== 'string' || rawToken.trim().length === 0) {
    return {
      valid: false,
      kind: null,
      byteLength: 0,
      tokenLength: 0,
      candidateCount: 0,
      hasIpv4: false,
      hasMdns: false,
      hasIpv6: false,
      errorCode: 'ERR_EMPTY_TOKEN',
      error: 'Token must be a non-empty string'
    };
  }

  const trimmed = rawToken.trim();
  const guessedKind = trimmed.startsWith(PREFIX_OFFER)
    ? 'offer'
    : trimmed.startsWith(PREFIX_ANSWER)
      ? 'answer'
      : null;

  try {
    const decoded = decodeSignal(trimmed);
    const hasIpv4 = decoded.candidates.some(
      (c) => c.kindCode === CAND_IPV4_HOST || c.kindCode === CAND_IPV4_SRFLX
    );
    const hasMdns = decoded.candidates.some(
      (c) => c.kindCode === CAND_MDNS_HOST || (c.kindCode === CAND_HOSTNAME_HOST && c.host.endsWith('.local'))
    );
    const hasIpv6 = decoded.candidates.some((c) => c.kindCode === CAND_IPV6_HOST);

    return {
      valid: true,
      kind: decoded.kind,
      byteLength: decoded.byteLength,
      tokenLength: trimmed.length,
      candidateCount: decoded.candidates.length,
      hasIpv4,
      hasMdns,
      hasIpv6,
      errorCode: null,
      error: null
    };
  } catch (err) {
    return {
      valid: false,
      kind: guessedKind,
      byteLength: 0,
      tokenLength: trimmed.length,
      candidateCount: 0,
      hasIpv4: false,
      hasMdns: false,
      hasIpv6: false,
      errorCode: err && err.code ? err.code : 'ERR_INVALID_TOKEN',
      error: err && err.message ? err.message : String(err)
    };
  }
}

export { QwbpError, BASE45_ALPHABET, PREFIX_OFFER, PREFIX_ANSWER };
