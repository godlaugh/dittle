// Zero-asset Web Audio API synthesizer for wooden dice knocks, jumps, captures, and gentle haptics.

const STORAGE_KEY = "dittle_muted";
let audioCtx = null;
let noiseBuffer = null;
let userGestureUnlocked = false;
let muted = (() => {
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
})();

function ensureContext() {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    audioCtx = new Ctor();
  }
  if (audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
  if (!noiseBuffer && audioCtx) {
    const length = Math.floor(audioCtx.sampleRate * 0.08);
    noiseBuffer = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (length * 0.25));
    }
  }
  return audioCtx;
}

function vibrate(pattern) {
  if (muted || !userGestureUnlocked) return;
  try {
    if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    navigator.vibrate(pattern);
  } catch {
    // Ignore on unsupported browsers
  }
}

function playWoodKnock({ freq = 230, endFreq = 120, duration = 0.07, gainPeak = 0.22, noiseGain = 0.08, delay = 0 } = {}) {
  if (muted) return;
  const ctx = ensureContext();
  if (!ctx) return;

  const t0 = ctx.currentTime + delay;

  // Tonal wooden body
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(freq, t0);
  osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), t0 + duration);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.005);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.02);

  // Subtle wooden click transient
  if (noiseBuffer && noiseGain > 0) {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(freq * 4.2, t0);
    filter.Q.setValueAtTime(2.5, t0);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(noiseGain, t0);
    nGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.035);
    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(ctx.destination);
    src.start(t0);
  }
}

export function unlockAudio() {
  userGestureUnlocked = true;
  if (!muted) ensureContext();
}

export function isMuted() {
  return muted;
}

export function setMuted(next) {
  muted = Boolean(next);
  try {
    localStorage.setItem(STORAGE_KEY, muted ? "1" : "0");
  } catch {
    // Ignore storage errors
  }
  if (!muted) {
    ensureContext();
    playSelect();
  }
  return muted;
}

export function playSelect() {
  playWoodKnock({ freq: 520, endFreq: 310, duration: 0.038, gainPeak: 0.1, noiseGain: 0.03 });
  vibrate(8);
}

export function playRoll() {
  playWoodKnock({ freq: 245, endFreq: 130, duration: 0.065, gainPeak: 0.22, noiseGain: 0.09, delay: 0 });
  playWoodKnock({ freq: 195, endFreq: 105, duration: 0.055, gainPeak: 0.16, noiseGain: 0.05, delay: 0.065 });
  vibrate(14);
}

export function playJump(hops = 1) {
  const count = Math.min(3, Math.max(1, hops));
  for (let i = 0; i < count; i++) {
    playWoodKnock({
      freq: 310 + i * 45,
      endFreq: 165,
      duration: 0.06,
      gainPeak: 0.19,
      noiseGain: 0.06,
      delay: i * 0.075,
    });
  }
  vibrate([12, 30, 14]);
}

export function playCapture() {
  playWoodKnock({ freq: 160, endFreq: 72, duration: 0.12, gainPeak: 0.3, noiseGain: 0.14, delay: 0 });
  playWoodKnock({ freq: 340, endFreq: 190, duration: 0.08, gainPeak: 0.18, noiseGain: 0.06, delay: 0.035 });
  vibrate([20, 24, 24]);
}

export function playEmote() {
  playWoodKnock({ freq: 480, endFreq: 540, duration: 0.07, gainPeak: 0.12, noiseGain: 0.01 });
}

export function playWin() {
  if (muted) return;
  const ctx = ensureContext();
  if (!ctx) return;
  const notes = [392, 493.88, 587.33, 783.99];
  notes.forEach((freq, idx) => {
    const t0 = ctx.currentTime + idx * 0.085;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(0.14, t0 + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.36);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + 0.4);
  });
  vibrate([18, 40, 28]);
}
