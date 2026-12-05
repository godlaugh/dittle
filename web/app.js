// Dittle · 骰子对决 frontend coordinator (Local Pass-and-Play, 3-Tier AI, and WebRTC/WS Online Multiplayer).
import { chooseAIMove } from "./engine/ai.js";
import {
  MSG_TYPES,
  computeStateHash,
  deserializeSnapshot,
  serializeSnapshot,
} from "./engine/protocol.js";
import {
  MODES,
  applyMove,
  applyPieSwap,
  canPieSwap,
  createInitialState,
  getLegalMoves,
  undoLastMove,
} from "./engine/rules.js";
import { createRoomClient } from "./net/roomClient.js";
import { createQrRoomTransport } from "./net/qrOffline.js";
import { createBoard3D } from "./ui/board3d.js";
import { renderQrSvg } from "./ui/qr.js";
import * as sfx from "./ui/sfx.js";
import { markTutorialSeen, mountTutorial, shouldAutoShowTutorial } from "./ui/tutorial.js";

const STATS_KEY = "dittle_stats_v1";
const ONLINE_SESSION_KEY = "dittle_online_session_v1";
const PREF_PREVIEW_KEY = "dittle_pref_preview_v1";
const PREF_PIE_KEY = "dittle_pref_pie_v1";
const PREF_AI_KEY = "dittle_pref_ai_v1";

function loadPref(key, fallback) {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

function savePref(key, value) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Ignore storage errors
  }
}

function newClientId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function saveOnlineSession() {
  try {
    if (!session.roomCode || !session.role || !session.clientId || session.isOfflineQr) return;
    const payload = {
      roomCode: session.roomCode,
      role: session.role,
      clientId: session.clientId,
      mode: session.gameState.mode,
      pieRule: session.gameState.pieRule,
    };
    if (session.role === "host") {
      payload.hostState = serializeSnapshot(session.gameState);
    }
    sessionStorage.setItem(ONLINE_SESSION_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage errors
  }
}

function loadOnlineSession() {
  try {
    return JSON.parse(sessionStorage.getItem(ONLINE_SESSION_KEY) || "null");
  } catch {
    return null;
  }
}

function clearOnlineSession() {
  try {
    sessionStorage.removeItem(ONLINE_SESSION_KEY);
  } catch {
    // Ignore
  }
}

const EMOTES = [
  {
    id: "spark",
    label: "妙啊",
    svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l2.4 6.6L21 11l-6.6 2.4L12 20l-2.4-6.6L3 11l6.6-2.4z"/></svg>`,
  },
  {
    id: "think",
    label: "我想想",
    svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 0 1 5 0c0 1.8-2.5 2-2.5 3.5"/><circle cx="12" cy="16.8" r=".7" fill="currentColor"/></svg>`,
  },
  {
    id: "oops",
    label: "失算了",
    svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M8 16s1.5-2 4-2 4 2 4 2"/><path d="M9 9h.01M15 9h.01"/></svg>`,
  },
  {
    id: "alert",
    label: "好险",
    svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>`,
  },
  {
    id: "bow",
    label: "承让",
    svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6L9 17l-5-5"/></svg>`,
  },
  {
    id: "again",
    label: "再来",
    svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`,
  },
];

function loadStats() {
  try {
    const raw = JSON.parse(localStorage.getItem(STATS_KEY) || "{}");
    return {
      wins: Number(raw.wins) || 0,
      losses: Number(raw.losses) || 0,
      draws: Number(raw.draws) || 0,
    };
  } catch {
    return { wins: 0, losses: 0, draws: 0 };
  }
}

function saveStats(stats) {
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage errors
  }
}

const el = {
  viewLobby: document.getElementById("view-lobby"),
  viewGame: document.getElementById("view-game"),
  modeClassic: document.getElementById("mode-classic"),
  modeBattle: document.getElementById("mode-battle"),
  battlePieTag: document.getElementById("battle-pie-tag"),
  lblRuleDesc: document.getElementById("lbl-rule-desc"),
  playTabs: Array.from(document.querySelectorAll("[data-play-tab]")),
  panelOnline: document.getElementById("panel-online"),
  panelAi: document.getElementById("panel-ai"),
  panelPass: document.getElementById("panel-pass"),
  btnCreateRoom: document.getElementById("btn-create-room"),
  inputRoomCode: document.getElementById("input-room-code"),
  btnJoinRoom: document.getElementById("btn-join-room"),
  lobbyStatusMsg: document.getElementById("lobby-status-msg"),
  btnPassPlay: document.getElementById("btn-pass-play"),
  btnStartAi: document.getElementById("btn-start-ai"),
  aiButtons: Array.from(document.querySelectorAll("[data-ai]")),
  btnLobbyHelp: document.getElementById("btn-lobby-help"),
  helpNewDot: document.getElementById("help-new-dot"),
  btnLobbySettings: document.getElementById("btn-lobby-settings"),
  btnGameHelp: document.getElementById("btn-game-help"),
  modalSettings: document.getElementById("modal-settings"),
  btnSettingsClose: document.getElementById("btn-settings-close"),
  chkPrefPreview: document.getElementById("chk-pref-preview"),
  chkPrefSound: document.getElementById("chk-pref-sound"),
  chkPie: document.getElementById("chk-pie-rule"),
  statsSummary: document.getElementById("stats-summary"),
  btnResetStats: document.getElementById("btn-reset-stats"),

  btnHome: document.getElementById("btn-home"),
  btnRoomPill: document.getElementById("btn-room-pill"),
  lblModeTag: document.getElementById("lbl-mode-tag"),
  lblRoomTag: document.getElementById("lbl-room-tag"),
  netPill: document.getElementById("net-pill"),
  lblNetText: document.getElementById("lbl-net-text"),
  btnTogglePreview: document.getElementById("btn-toggle-preview"),
  btnToggleSound: document.getElementById("btn-toggle-sound"),
  iconSoundOn: document.getElementById("icon-sound-on"),
  iconSoundOff: document.getElementById("icon-sound-off"),

  stripOpp: document.getElementById("strip-opponent"),
  dotOppSide: document.getElementById("dot-opp-side"),
  lblOppName: document.getElementById("lbl-opp-name"),
  turnBadgeOpp: document.getElementById("turn-badge-opp"),
  lblOppScore: document.getElementById("lbl-opp-score"),
  emoteOpp: document.getElementById("emote-opp"),

  boardMount: document.getElementById("board-mount"),

  stripSelf: document.getElementById("strip-self"),
  dotSelfSide: document.getElementById("dot-self-side"),
  lblSelfName: document.getElementById("lbl-self-name"),
  turnBadgeSelf: document.getElementById("turn-badge-self"),
  lblSelfScore: document.getElementById("lbl-self-score"),
  btnPieSwap: document.getElementById("btn-pie-swap"),
  emoteSelf: document.getElementById("emote-self"),

  btnUndo: document.getElementById("btn-undo"),
  btnEmoteOpen: document.getElementById("btn-emote-open"),
  emoteTray: document.getElementById("emote-tray"),
  btnRestart: document.getElementById("btn-restart"),

  modalQr: document.getElementById("modal-qr"),
  btnQrClose: document.getElementById("btn-qr-close"),
  btnQrGo: document.getElementById("btn-qr-go"),
  btnCopyLink: document.getElementById("btn-copy-link"),
  qrRoomCode: document.getElementById("qr-room-code"),
  qrSvgBox: document.getElementById("qr-svg-box"),
  qrPeerStatus: document.getElementById("qr-peer-status"),

  btnOfflineQr: document.getElementById("btn-offline-qr"),
  modalOfflineQr: document.getElementById("modal-offline-qr"),
  btnOfflineClose: document.getElementById("btn-offline-close"),
  offlineStepChoose: document.getElementById("offline-step-choose"),
  offlineStepHost: document.getElementById("offline-step-host"),
  offlineStepGuest: document.getElementById("offline-step-guest"),
  btnOfflineHost: document.getElementById("btn-offline-host"),
  btnOfflineGuest: document.getElementById("btn-offline-guest"),
  offlineHostQr: document.getElementById("offline-host-qr"),
  btnOfflineCopyOffer: document.getElementById("btn-offline-copy-offer"),
  offlineAnswerInput: document.getElementById("offline-answer-input"),
  btnOfflineScanAnswer: document.getElementById("btn-offline-scan-answer"),
  btnOfflineConfirmAnswer: document.getElementById("btn-offline-confirm-answer"),
  offlineHostStatus: document.getElementById("offline-host-status"),
  offlineOfferInput: document.getElementById("offline-offer-input"),
  btnOfflineScanOffer: document.getElementById("btn-offline-scan-offer"),
  btnOfflineGenAnswer: document.getElementById("btn-offline-gen-answer"),
  offlineGuestQr: document.getElementById("offline-guest-qr"),
  btnOfflineCopyAnswer: document.getElementById("btn-offline-copy-answer"),
  offlineGuestStatus: document.getElementById("offline-guest-status"),
  offlineScannerWrap: document.getElementById("offline-scanner-wrap"),
  offlineScannerVideo: document.getElementById("offline-scanner-video"),
  btnOfflineScannerStop: document.getElementById("btn-offline-scanner-stop"),

  modalPrompt: document.getElementById("modal-prompt"),
  promptTitle: document.getElementById("prompt-title"),
  promptBody: document.getElementById("prompt-body"),
  promptActions: document.getElementById("prompt-actions"),

  modalGameover: document.getElementById("modal-gameover"),
  gameoverTitle: document.getElementById("gameover-title"),
  gameoverDetail: document.getElementById("gameover-detail"),
  btnGameoverLobby: document.getElementById("btn-gameover-lobby"),
  btnGameoverRematch: document.getElementById("btn-gameover-rematch"),

  tutorialMount: document.getElementById("tutorial-mount"),
};

const session = {
  selectedMode: MODES.CLASSIC,
  pieRule: loadPref(PREF_PIE_KEY, "0") === "1",
  playType: "ai", // "ai" | "pass" | "online"
  aiDifficulty: loadPref(PREF_AI_KEY, "medium"),
  perspective: "W", // "W" | "B"
  mySide: "W", // in pass-and-play, always current turn; in AI, "W"; in online, role === "host" ? "W" : "B"
  roomCode: null,
  isOfflineQr: false,
  role: null,
  roomClient: null,
  peerConnected: false,
  gameState: createInitialState(MODES.CLASSIC),
  selectedCoord: null,
  legalMoves: [],
  showPreview: loadPref(PREF_PREVIEW_KEY, "1") !== "0",
  aiThinking: false,
  statsRecordedForSeq: -1,
};

let aiTimer = null;
let pendingOfflineTransport = null;
let offlineScanStream = null;
let offlineScanTimer = null;
const emoteTimers = { self: null, opp: null };

const board = createBoard3D(el.boardMount, {
  onCellTap: handleCellTap,
  onMoveTap: handleMoveTap,
});

function refreshHelpDot() {
  if (el.helpNewDot) {
    el.helpNewDot.classList.toggle("hidden", !shouldAutoShowTutorial());
  }
}

function refreshPreviewControls() {
  el.btnTogglePreview.classList.toggle("active", session.showPreview);
  el.btnTogglePreview.setAttribute("aria-pressed", String(session.showPreview));
  el.btnTogglePreview.textContent = session.showPreview ? "预览开" : "预览关";
  if (el.chkPrefPreview) {
    el.chkPrefPreview.checked = session.showPreview;
  }
}

function refreshSoundButton() {
  const m = sfx.isMuted();
  el.iconSoundOn.classList.toggle("hidden", m);
  el.iconSoundOff.classList.toggle("hidden", !m);
  if (el.chkPrefSound) {
    el.chkPrefSound.checked = !m;
  }
}

function refreshPieState() {
  if (el.chkPie) {
    el.chkPie.checked = session.pieRule;
  }
  if (el.battlePieTag) {
    el.battlePieTag.classList.toggle("hidden", !session.pieRule);
  }
}

function refreshStatsLabel() {
  const st = loadStats();
  el.statsSummary.textContent = `${st.wins} 胜 · ${st.losses} 负${
    st.draws ? ` · ${st.draws} 平` : ""
  }`;
}

function setLobbyHint(msg) {
  el.lobbyStatusMsg.textContent = msg || "";
}

function setSelectedMode(mode) {
  session.selectedMode = mode === MODES.BATTLE ? MODES.BATTLE : MODES.CLASSIC;
  const isBattle = session.selectedMode === MODES.BATTLE;
  el.modeClassic.classList.toggle("active", !isBattle);
  el.modeClassic.setAttribute("aria-checked", String(!isBattle));
  el.modeBattle.classList.toggle("active", isBattle);
  el.modeBattle.setAttribute("aria-checked", String(isBattle));
  if (el.lblRuleDesc) {
    el.lblRuleDesc.textContent = isBattle
      ? "禁跳 · 贴身碰撞与 2v1 夹击吃子"
      : "可借跳 · 抵达对方底线比总分";
  }
  refreshPieState();
}

function setActivePlayTab(tab) {
  const target = tab === "ai" || tab === "pass" ? tab : "online";
  for (const btn of el.playTabs) {
    const active = btn.dataset.playTab === target;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  }
  const panels = [
    [el.panelOnline, target === "online"],
    [el.panelAi, target === "ai"],
    [el.panelPass, target === "pass"],
  ];
  for (const [panel, active] of panels) {
    panel.classList.toggle("is-inactive", !active);
    panel.setAttribute("aria-hidden", String(!active));
    panel.inert = !active;
  }
  setLobbyHint("");
}

function setSelectedAiDifficulty(diff) {
  const next = diff === "easy" || diff === "hard" ? diff : "medium";
  session.aiDifficulty = next;
  savePref(PREF_AI_KEY, next);
  for (const btn of el.aiButtons) {
    const active = btn.dataset.ai === next;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", String(active));
  }
}

function showEmote(targetSide, emoteId) {
  const item = EMOTES.find((x) => x.id === emoteId) || EMOTES[0];
  const isSelf = targetSide === session.perspective;
  const box = isSelf ? el.emoteSelf : el.emoteOpp;
  const key = isSelf ? "self" : "opp";
  box.innerHTML = `${item.svg} <span>${item.label}</span>`;
  box.classList.remove("hidden");
  clearTimeout(emoteTimers[key]);
  emoteTimers[key] = setTimeout(() => box.classList.add("hidden"), 2300);
  sfx.playEmote();
}

function showPrompt(title, body, actions) {
  el.promptTitle.textContent = title;
  el.promptBody.textContent = body;
  el.promptActions.innerHTML = "";
  for (const act of actions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = act.primary ? "primary-btn" : "secondary-btn";
    btn.textContent = act.label;
    btn.addEventListener("click", () => {
      el.modalPrompt.classList.add("hidden");
      act.onClick?.();
    });
    el.promptActions.appendChild(btn);
  }
  el.modalPrompt.classList.remove("hidden");
}

function clearSelection() {
  session.selectedCoord = null;
  session.legalMoves = [];
}

function canLocalAct() {
  const st = session.gameState;
  if (st.winner || session.aiThinking) return false;
  if (session.playType === "pass") return true;
  if (session.playType === "ai") return st.turn === "W";
  if (session.playType === "online") return st.turn === session.mySide;
  return false;
}

function handleCellTap(r, c) {
  sfx.unlockAudio();
  if (!canLocalAct()) return;
  const st = session.gameState;
  const cell = st.board[r][c];
  if (!cell || cell.owner !== st.turn) {
    if (session.selectedCoord) {
      clearSelection();
      renderGame();
    }
    return;
  }
  if (
    session.selectedCoord &&
    session.selectedCoord[0] === r &&
    session.selectedCoord[1] === c
  ) {
    clearSelection();
    renderGame();
    return;
  }
  session.selectedCoord = [r, c];
  session.legalMoves = getLegalMoves(st, r, c);
  sfx.playSelect();
  renderGame();
}

function dispatchMoveChoice(chosenMove) {
  clearSelection();

  if (session.playType === "online" && session.role === "guest") {
    session.roomClient?.send({
      type: "MOVE_INTENT",
      seq: session.gameState.seq,
      from: chosenMove.from,
      to: chosenMove.to,
      steps: chosenMove.steps,
    });
    return;
  }

  commitLocalMove(chosenMove);
}

function handleMoveTap(move, variants = []) {
  sfx.unlockAudio();
  if (!canLocalAct()) return;

  const byTop = new Map();
  for (const v of variants && variants.length ? variants : [move]) {
    const existing = byTop.get(v.topValue);
    if (!existing || v.steps.length < existing.steps.length) {
      byTop.set(v.topValue, v);
    }
  }
  const distinct = Array.from(byTop.values()).sort((a, b) => b.topValue - a.topValue);
  if (distinct.length >= 2) {
    showPrompt(
      "选择落点朝上点数",
      "该格可通过不同翻滚借跳路径抵达，请选择希望朝上的点数：",
      distinct.map((variant, idx) => ({
        label: `落点 ${variant.topValue} 点 (${variant.steps.length}步)`,
        primary: idx === 0,
        onClick: () => dispatchMoveChoice(variant),
      }))
    );
    return;
  }

  dispatchMoveChoice(distinct[0] || move);
}

function playSoundForState(st) {
  if (st.winner) {
    sfx.playWin();
    return;
  }
  const lm = st.lastMove;
  if (!lm) return;
  if (lm.combat && (lm.combat.captures.length || lm.combat.selfLost)) {
    sfx.playCapture();
  } else if (lm.kind === "jump" || lm.kind === "tilt-jump") {
    const jumps = (lm.steps || []).filter((s) => s.type === "jump").length;
    sfx.playJump(jumps);
  } else {
    sfx.playRoll();
  }
}

function recordOutcomeIfNeeded(st) {
  if (!st.winner || session.statsRecordedForSeq === st.seq) return;
  session.statsRecordedForSeq = st.seq;
  if (session.playType === "pass") return;
  const stats = loadStats();
  if (st.winner === "DRAW") stats.draws++;
  else if (st.winner === session.mySide) stats.wins++;
  else stats.losses++;
  saveStats(stats);
  refreshStatsLabel();
}

function commitLocalMove(move) {
  const next = applyMove(session.gameState, move);
  session.gameState = next;
  playSoundForState(next);
  renderGame();

  if (session.playType === "online" && session.role === "host") {
    // Will broadcast MOVE_COMMIT via roomClient in Milestone 4
    session.onHostStateAdvance?.(next);
  }

  if (next.winner) {
    recordOutcomeIfNeeded(next);
    showGameOverModal(next);
    return;
  }

  maybeTriggerAI();
}

function maybeTriggerAI() {
  if (session.playType !== "ai") return;
  const st = session.gameState;
  if (st.winner || st.turn !== "B") return;
  session.aiThinking = true;
  renderGame();
  clearTimeout(aiTimer);
  aiTimer = setTimeout(() => {
    session.aiThinking = false;
    if (session.playType !== "ai" || session.gameState.winner || session.gameState.turn !== "B") {
      renderGame();
      return;
    }
    const aiMove = chooseAIMove(session.gameState, session.aiDifficulty);
    if (aiMove) {
      commitLocalMove(aiMove);
    } else {
      renderGame();
    }
  }, 240);
}

function scoreLabel(st, side) {
  if (st.mode === MODES.CLASSIC) {
    return `过线 ${st.scores[side]} 分`;
  }
  return `余 ${st.counts[side]} 骰`;
}

function renderGame() {
  const st = session.gameState;
  const bottomSide = session.perspective;
  const topSide = bottomSide === "W" ? "B" : "W";

  el.lblModeTag.textContent = st.mode === MODES.BATTLE ? "战斗" : "经典";
  if (session.roomCode) {
    el.lblRoomTag.textContent = `房 #${session.roomCode}`;
    el.lblRoomTag.classList.remove("hidden");
  } else if (session.isOfflineQr) {
    el.lblRoomTag.textContent = "离线互扫";
    el.lblRoomTag.classList.remove("hidden");
  } else {
    el.lblRoomTag.classList.add("hidden");
  }

  // Player strip labels & colors
  el.dotSelfSide.className = `side-chip ${bottomSide === "W" ? "white" : "black"}`;
  el.dotOppSide.className = `side-chip ${topSide === "W" ? "white" : "black"}`;

  if (session.playType === "pass") {
    el.lblSelfName.textContent = "白方";
    el.lblOppName.textContent = "黑方";
    el.stripOpp.classList.add("rotated-180");
  } else if (session.playType === "ai") {
    const diffNames = { easy: "入门 AI", medium: "进阶 AI", hard: "大师 AI" };
    el.lblSelfName.textContent = "我方（白）";
    el.lblOppName.textContent = diffNames[session.aiDifficulty] || "AI";
    el.stripOpp.classList.remove("rotated-180");
  } else {
    el.lblSelfName.textContent = bottomSide === "W" ? "房主（白）" : "客机（黑）";
    el.lblOppName.textContent = topSide === "W" ? "对手（白）" : "对手（黑）";
    el.stripOpp.classList.remove("rotated-180");
  }

  el.lblSelfScore.textContent = scoreLabel(st, bottomSide);
  el.lblOppScore.textContent = scoreLabel(st, topSide);

  const selfTurn = !st.winner && st.turn === bottomSide;
  const oppTurn = !st.winner && st.turn === topSide;
  el.turnBadgeSelf.classList.toggle("hidden", !selfTurn);
  el.turnBadgeSelf.textContent = session.playType === "pass" ? "白方回合" : "你的回合";
  el.turnBadgeOpp.classList.toggle("hidden", !oppTurn);
  el.turnBadgeOpp.textContent =
    session.playType === "pass"
      ? "黑方回合"
      : session.aiThinking
      ? "思考中…"
      : "对手回合";

  const allowPie = canPieSwap(st) && (session.playType === "pass" || st.turn === session.mySide);
  el.btnPieSwap.classList.toggle("hidden", !allowPie);

  el.btnUndo.disabled =
    session.aiThinking ||
    (session.playType === "online" ? st.seq === 0 : !st.history || st.history.length === 0);

  board.render({
    state: st,
    perspective: session.perspective,
    selectedCoord: session.selectedCoord,
    legalMoves: session.legalMoves,
    showPreview: session.showPreview,
  });
}

function showGameOverModal(st) {
  let title = "平局";
  if (st.winner === "W") title = "白方获胜";
  else if (st.winner === "B") title = "黑方获胜";

  let detail = "";
  if (st.mode === MODES.CLASSIC) {
    detail = `终局过线总分：白方 ${st.scores.W} 分 vs 黑方 ${st.scores.B} 分`;
  } else {
    const reasonMap = {
      breakthrough: "率先攻入对方底线！",
      elimination: "全歼对方所有骰子！",
      "mutual-elimination": "双方同归于尽，平分秋色。",
      stalemate: "对手无合法步可走！",
    };
    detail = reasonMap[st.winReason] || "对局结束";
  }

  el.gameoverTitle.textContent = title;
  el.gameoverDetail.textContent = detail;
  el.modalGameover.classList.remove("hidden");
}

function enterGameView() {
  el.modalGameover.classList.add("hidden");
  el.viewLobby.classList.add("hidden");
  el.viewGame.classList.remove("hidden");
  renderGame();
}

function leaveToLobby() {
  clearTimeout(aiTimer);
  session.aiThinking = false;
  closePendingOffline();
  if (session.roomClient) {
    session.roomClient.close();
    session.roomClient = null;
  }
  session.roomCode = null;
  session.isOfflineQr = false;
  session.role = null;
  session.clientId = null;
  session.peerConnected = false;
  clearOnlineSession();
  if (location.search.includes("room=")) {
    history.replaceState(null, "", location.pathname);
  }
  el.modalQr.classList.add("hidden");
  el.modalOfflineQr.classList.add("hidden");
  el.modalSettings.classList.add("hidden");
  el.modalPrompt.classList.add("hidden");
  el.modalGameover.classList.add("hidden");
  el.viewGame.classList.add("hidden");
  el.viewLobby.classList.remove("hidden");
  el.netPill.className = "net-pill local";
  el.lblNetText.textContent = "本地";
  refreshStatsLabel();
  refreshHelpDot();
}

function startLocalGame(playType, aiDiff = "medium") {
  clearTimeout(aiTimer);
  closePendingOffline();
  session.playType = playType;
  session.aiDifficulty = aiDiff;
  session.perspective = "W";
  session.mySide = "W";
  session.roomCode = null;
  session.isOfflineQr = false;
  session.role = null;
  session.statsRecordedForSeq = -1;
  session.gameState = createInitialState(session.selectedMode, {
    pieRule: session.selectedMode === MODES.BATTLE && session.pieRule,
  });
  clearSelection();
  el.netPill.className = "net-pill local";
  el.lblNetText.textContent = playType === "pass" ? "同屏" : "本地 AI";
  enterGameView();
}

function performLocalRestart() {
  clearTimeout(aiTimer);
  session.aiThinking = false;
  session.statsRecordedForSeq = -1;
  session.gameState = createInitialState(session.selectedMode, {
    pieRule: session.selectedMode === MODES.BATTLE && session.pieRule,
  });
  clearSelection();
  el.modalGameover.classList.add("hidden");
  renderGame();
}

function openRoomQrModal(code) {
  const inviteUrl = `${location.origin}${location.pathname}?room=${code}`;
  el.qrRoomCode.textContent = code;
  el.qrSvgBox.innerHTML = renderQrSvg(inviteUrl);
  el.qrPeerStatus.textContent = session.peerConnected
    ? "对手已进房，可随时开战！"
    : "让家人扫此码，或输入四位数字加入";
  el.modalQr.classList.remove("hidden");
}

function bindEvents() {
  el.modeClassic.addEventListener("click", () => setSelectedMode(MODES.CLASSIC));
  el.modeBattle.addEventListener("click", () => setSelectedMode(MODES.BATTLE));

  for (const tabBtn of el.playTabs) {
    tabBtn.addEventListener("click", () => {
      setActivePlayTab(tabBtn.dataset.playTab);
    });
  }

  for (const btn of el.aiButtons) {
    btn.addEventListener("click", () => {
      setSelectedAiDifficulty(btn.dataset.ai || "medium");
    });
  }

  el.btnStartAi.addEventListener("click", () => {
    sfx.unlockAudio();
    startLocalGame("ai", session.aiDifficulty);
  });

  el.btnPassPlay.addEventListener("click", () => {
    sfx.unlockAudio();
    startLocalGame("pass");
  });

  const openTut = () => {
    markTutorialSeen();
    refreshHelpDot();
    mountTutorial(el.tutorialMount, { onClose: refreshHelpDot });
  };
  el.btnLobbyHelp.addEventListener("click", openTut);
  el.btnGameHelp.addEventListener("click", openTut);

  el.btnLobbySettings.addEventListener("click", () => {
    refreshStatsLabel();
    refreshPreviewControls();
    refreshSoundButton();
    refreshPieState();
    el.modalSettings.classList.remove("hidden");
  });

  el.btnSettingsClose.addEventListener("click", () => {
    el.modalSettings.classList.add("hidden");
  });

  el.modalSettings.addEventListener("click", (e) => {
    if (e.target === el.modalSettings) {
      el.modalSettings.classList.add("hidden");
    }
  });

  el.chkPrefPreview.addEventListener("change", () => {
    session.showPreview = el.chkPrefPreview.checked;
    savePref(PREF_PREVIEW_KEY, session.showPreview ? "1" : "0");
    refreshPreviewControls();
  });

  el.chkPrefSound.addEventListener("change", () => {
    sfx.setMuted(!el.chkPrefSound.checked);
    refreshSoundButton();
  });

  el.chkPie.addEventListener("change", () => {
    session.pieRule = el.chkPie.checked;
    savePref(PREF_PIE_KEY, session.pieRule ? "1" : "0");
    refreshPieState();
  });

  el.btnResetStats.addEventListener("click", () => {
    saveStats({ wins: 0, losses: 0, draws: 0 });
    refreshStatsLabel();
  });

  el.btnHome.addEventListener("click", leaveToLobby);

  el.btnTogglePreview.addEventListener("click", () => {
    session.showPreview = !session.showPreview;
    savePref(PREF_PREVIEW_KEY, session.showPreview ? "1" : "0");
    refreshPreviewControls();
    renderGame();
  });

  el.btnToggleSound.addEventListener("click", () => {
    sfx.setMuted(!sfx.isMuted());
    refreshSoundButton();
  });

  el.btnPieSwap.addEventListener("click", () => {
    if (!canPieSwap(session.gameState)) return;
    if (session.playType === "online" && session.role === "guest") {
      session.roomClient?.send({ type: "PIE_SWAP", seq: session.gameState.seq });
      return;
    }
    session.gameState = applyPieSwap(session.gameState);
    clearSelection();
    sfx.playSelect();
    renderGame();
    if (session.playType === "online" && session.role === "host") {
      session.onHostStateAdvance?.(session.gameState);
    }
    maybeTriggerAI();
  });

  el.btnUndo.addEventListener("click", () => {
    if (session.playType === "online") {
      session.requestOnlineUndo?.();
      return;
    }
    const steps = session.playType === "ai" && session.gameState.turn === "W" ? 2 : 1;
    const prev = undoLastMove(session.gameState, steps);
    if (prev) {
      session.gameState = prev;
      clearSelection();
      sfx.playSelect();
      renderGame();
    }
  });

  el.btnRestart.addEventListener("click", () => {
    if (session.playType === "online") {
      session.requestOnlineRematch?.();
      return;
    }
    performLocalRestart();
  });

  el.btnGameoverLobby.addEventListener("click", leaveToLobby);
  el.btnGameoverRematch.addEventListener("click", () => {
    if (session.playType === "online") {
      session.requestOnlineRematch?.();
      return;
    }
    performLocalRestart();
  });

  // Emotes
  el.emoteTray.innerHTML = EMOTES.map(
    (item) =>
      `<button type="button" class="emote-item" data-emote="${item.id}">${item.svg}<span>${item.label}</span></button>`
  ).join("");

  el.btnEmoteOpen.addEventListener("click", (e) => {
    e.stopPropagation();
    el.emoteTray.classList.toggle("hidden");
  });

  el.emoteTray.addEventListener("click", (e) => {
    const itemBtn = e.target.closest("[data-emote]");
    if (!itemBtn) return;
    const emoteId = itemBtn.dataset.emote;
    el.emoteTray.classList.add("hidden");
    showEmote(session.perspective, emoteId);
    if (session.playType === "online") {
      session.roomClient?.send({ type: "EMOTE", emoteId, side: session.mySide });
    }
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".emote-wrapper")) {
      el.emoteTray.classList.add("hidden");
    }
  });

  // QR Modal
  el.btnQrClose.addEventListener("click", () => el.modalQr.classList.add("hidden"));
  el.btnQrGo.addEventListener("click", () => el.modalQr.classList.add("hidden"));
  el.btnRoomPill.addEventListener("click", () => {
    if (session.roomCode) openRoomQrModal(session.roomCode);
  });
  el.btnCopyLink.addEventListener("click", async () => {
    if (!session.roomCode) return;
    const url = `${location.origin}${location.pathname}?room=${session.roomCode}`;
    try {
      await navigator.clipboard.writeText(url);
      el.qrPeerStatus.textContent = "已复制房间邀请链接！发给家人点开即可";
    } catch {
      el.qrPeerStatus.textContent = `请手动复制：${url}`;
    }
  });

  // Online stubs (activated fully once net/roomClient.js is wired in Step 4)
  el.btnCreateRoom.addEventListener("click", () => {
    if (typeof session.startOnlineHost === "function") {
      session.startOnlineHost();
    } else {
      setLobbyHint("联机服务正在启动中，请稍候或先玩同屏 / AI 模式");
    }
  });

  el.btnJoinRoom.addEventListener("click", () => {
    const code = el.inputRoomCode.value.trim();
    if (!/^\d{4}$/.test(code)) {
      setLobbyHint("请输入正确的 4 位数字房间号");
      return;
    }
    if (typeof session.startOnlineGuest === "function") {
      session.startOnlineGuest(code);
    } else {
      setLobbyHint("联机服务正在启动中，请稍候或先玩同屏 / AI 模式");
    }
  });

  bindOfflineQrEvents();
}

// Register Service Worker quietly
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

refreshSoundButton();
refreshStatsLabel();
refreshHelpDot();
refreshPreviewControls();
refreshPieState();
setSelectedAiDifficulty(session.aiDifficulty);
setSelectedMode(session.selectedMode);
setActivePlayTab("online");
bindEvents();

function performHostUndo() {
  const prev = undoLastMove(session.gameState, 1);
  if (!prev) return;
  session.gameState = prev;
  clearSelection();
  el.modalGameover.classList.add("hidden");
  sfx.playSelect();
  saveOnlineSession();
  renderGame();
  session.roomClient?.send({
    type: MSG_TYPES.SYNC_SNAPSHOT,
    reason: "undo",
    ...serializeSnapshot(session.gameState),
  });
}

function performHostRematch() {
  session.statsRecordedForSeq = -1;
  session.gameState = createInitialState(session.gameState.mode, {
    pieRule: session.gameState.pieRule,
  });
  clearSelection();
  el.modalGameover.classList.add("hidden");
  saveOnlineSession();
  renderGame();
  session.roomClient?.send({
    type: MSG_TYPES.SYNC_SNAPSHOT,
    reason: "rematch",
    ...serializeSnapshot(session.gameState),
  });
}

function stopOfflineScanner() {
  if (offlineScanTimer) {
    clearTimeout(offlineScanTimer);
    offlineScanTimer = null;
  }
  if (offlineScanStream) {
    for (const tr of offlineScanStream.getTracks()) {
      try {
        tr.stop();
      } catch {
        // Ignore stop errors
      }
    }
    offlineScanStream = null;
  }
  el.offlineScannerVideo.srcObject = null;
  el.offlineScannerWrap.classList.add("hidden");
}

function closePendingOffline() {
  stopOfflineScanner();
  if (pendingOfflineTransport) {
    pendingOfflineTransport.close();
    pendingOfflineTransport = null;
  }
}

function formatOfflineError(errOrCode) {
  const code = typeof errOrCode === "string" ? errOrCode : errOrCode?.code;
  const msg = typeof errOrCode === "string" ? errOrCode : errOrCode?.message || "";
  if (code === "ERR_WRONG_TOKEN_ROLE") {
    return msg.includes("received an Offer")
      ? "这是邀请码 (DO1:)，请填入家人的应答码 (DA1:)"
      : "这是应答码 (DA1:)，请填入房主的邀请码 (DO1:)";
  }
  if (code === "ERR_CRC_MISMATCH" || (code && code.startsWith("ERR_BASE45")) || (code && code.startsWith("ERR_TOKEN"))) {
    return "口令格式或校验有误，请确认完整复制后再试";
  }
  if (code === "ERR_NO_CANDIDATES") {
    return "未采集到局域网直连地址，请确认连接 Wi-Fi 或个人热点后重试";
  }
  if (code === "ERR_CONNECT_TIMEOUT" || code === "ERR_CONNECT_FAILED") {
    return "直连建立超时：若当前 Wi-Fi 开启客户端隔离，可切手机热点互扫或改用 4 位房号模式";
  }
  if (code === "ERR_WEBRTC_UNAVAILABLE") {
    return "当前浏览器不支持 WebRTC 直连";
  }
  return msg || "离线配对失败，请重试";
}

function configureSessionCallbacks() {
  const sendSnapshot = (reason = "sync") => {
    session.roomClient?.send({
      type: MSG_TYPES.SYNC_SNAPSHOT,
      reason,
      ...serializeSnapshot(session.gameState),
    });
  };

  session.onHostStateAdvance = (next) => {
    saveOnlineSession();
    session.roomClient?.send({
      type: MSG_TYPES.MOVE_COMMIT,
      seq: next.seq,
      move: next.lastMove,
      ...serializeSnapshot(next),
    });
  };

  session.requestOnlineUndo = () => {
    if (!session.peerConnected) {
      showPrompt("无法悔棋", "需等对手在线并同意后才可悔棋。", [{ label: "知道了", primary: true }]);
      return;
    }
    session.roomClient?.send({
      type: MSG_TYPES.UNDO_REQUEST,
      seq: session.gameState.seq,
      fromRole: session.role,
    });
    showPrompt("已发送悔棋请求", "正在等待对手确认……", [{ label: "好的" }]);
  };

  session.requestOnlineRematch = () => {
    if (!session.peerConnected) {
      if (session.role === "host") performHostRematch();
      return;
    }
    session.roomClient?.send({
      type: MSG_TYPES.REMATCH_REQUEST,
      fromRole: session.role,
    });
    showPrompt("已发起重开", "正在等待对手确认再来一局……", [{ label: "好的" }]);
  };

  return { sendSnapshot };
}

function createMultiplayerHandlers({
  role,
  roomCode = null,
  isOffline = false,
  restoredState = null,
  onOfflineReady = null,
  onOfflineStatusText = null,
}) {
  const { sendSnapshot } = configureSessionCallbacks();
  let enteredOffline = false;

  return {
    onStatus(st) {
      if (isOffline) {
        if (st.channelType === "webrtc-qr-offline") {
          if (!enteredOffline) {
            enteredOffline = true;
            onOfflineReady?.(st);
          }
          session.peerConnected = st.peerOnline;
          el.netPill.className = "net-pill p2p";
          el.lblNetText.textContent = "离线直连";
        } else if (st.error || st.channelType === "closed") {
          if (!enteredOffline) {
            onOfflineStatusText?.(formatOfflineError(st.error || "ERR_CONNECT_FAILED"));
          } else {
            session.peerConnected = false;
            el.netPill.className = "net-pill reconnecting";
            el.lblNetText.textContent = "离线断开";
          }
        } else if (st.channelType === "connecting") {
          if (enteredOffline) {
            session.peerConnected = false;
            el.netPill.className = "net-pill reconnecting";
            el.lblNetText.textContent = "离线断开";
          } else if (st.offlineStatus === "connecting") {
            onOfflineStatusText?.("正在握手建立 WebRTC 离线直连…");
          }
        }
        return;
      }

      if (st.error === "ROOM_NOT_FOUND") {
        leaveToLobby();
        setLobbyHint(`未找到房间 ${roomCode}，请核对 4 位房号或请房主重新建房`);
        return;
      }
      if (st.error === "ROOM_FULL") {
        leaveToLobby();
        setLobbyHint(`房间 ${roomCode} 已有两位玩家正在对局`);
        return;
      }

      session.peerConnected = st.peerOnline;
      if (
        role === "guest" &&
        st.wsConnected &&
        session.gameState.seq === 0 &&
        st.roomMode &&
        (st.roomMode !== session.gameState.mode || st.pieRule !== session.gameState.pieRule)
      ) {
        session.gameState = createInitialState(st.roomMode, { pieRule: st.pieRule });
        renderGame();
      }

      if (st.channelType === "p2p") {
        el.netPill.className = "net-pill p2p";
        el.lblNetText.textContent = "内网直连";
      } else if (st.channelType === "ws") {
        el.netPill.className = "net-pill ws";
        el.lblNetText.textContent = st.peerOnline ? "稳定中继" : "等待加入";
      } else {
        el.netPill.className = "net-pill reconnecting";
        el.lblNetText.textContent = "重连中…";
      }

      el.qrPeerStatus.textContent = st.peerOnline
        ? "对手已进房，点击「查看棋盘」即可对局！"
        : "让家人扫此码，或输入四位数字加入";

      if (role === "guest" && st.wsConnected && st.peerOnline && !restoredState) {
        session.roomClient?.send({ type: MSG_TYPES.HELLO_SYNC, seq: session.gameState.seq });
      }
    },
    onGameMessage(msg) {
      if (!msg || !msg.type) return;

      if (msg.type === "__PEER_JOINED__") {
        if (role === "host") sendSnapshot("peer-joined");
        else session.roomClient?.send({ type: MSG_TYPES.HELLO_SYNC, seq: session.gameState.seq });
        return;
      }

      if (msg.type === "__VISIBILITY_RESUME__") {
        if (role === "guest") {
          session.roomClient?.send({ type: MSG_TYPES.HELLO_SYNC, seq: session.gameState.seq });
        }
        return;
      }

      if (msg.type === MSG_TYPES.HELLO_SYNC) {
        if (role === "host") sendSnapshot("hello-sync");
        return;
      }

      if (msg.type === MSG_TYPES.SYNC_SNAPSHOT) {
        try {
          const prevSeq = session.gameState.seq;
          const snapState = deserializeSnapshot(msg);
          session.gameState = snapState;
          clearSelection();
          el.modalPrompt.classList.add("hidden");
          if (!snapState.winner) {
            el.modalGameover.classList.add("hidden");
            session.statsRecordedForSeq = -1;
          }
          if (msg.reason === "undo") sfx.playSelect();
          else if (snapState.seq > 0 && snapState.seq !== prevSeq) playSoundForState(snapState);
          saveOnlineSession();
          renderGame();
          if (snapState.winner) {
            recordOutcomeIfNeeded(snapState);
            showGameOverModal(snapState);
          }
        } catch {
          // Ignore malformed snapshot
        }
        return;
      }

      if (msg.type === MSG_TYPES.MOVE_INTENT && role === "host") {
        if (msg.seq !== session.gameState.seq || session.gameState.turn !== "B") {
          sendSnapshot("resync");
          return;
        }
        try {
          commitLocalMove({ from: msg.from, to: msg.to, steps: msg.steps });
        } catch {
          sendSnapshot("illegal");
        }
        return;
      }

      if (msg.type === MSG_TYPES.PIE_SWAP && role === "host") {
        if (canPieSwap(session.gameState) && session.gameState.turn === "B") {
          session.gameState = applyPieSwap(session.gameState);
          clearSelection();
          sfx.playSelect();
          saveOnlineSession();
          renderGame();
          sendSnapshot("pie-swap");
        } else {
          sendSnapshot("resync");
        }
        return;
      }

      if (msg.type === MSG_TYPES.MOVE_COMMIT && role === "guest") {
        let applied = false;
        if (msg.seq === session.gameState.seq + 1 && msg.move) {
          try {
            const next = applyMove(session.gameState, msg.move);
            if (!msg.stateHash || computeStateHash(next) === msg.stateHash) {
              session.gameState = next;
              applied = true;
            }
          } catch {
            applied = false;
          }
        }
        if (!applied && msg.snapshot) {
          try {
            session.gameState = deserializeSnapshot(msg);
            applied = true;
          } catch {
            applied = false;
          }
        }
        if (applied) {
          clearSelection();
          playSoundForState(session.gameState);
          saveOnlineSession();
          renderGame();
          if (session.gameState.winner) {
            recordOutcomeIfNeeded(session.gameState);
            showGameOverModal(session.gameState);
          }
        } else {
          session.roomClient?.send({ type: MSG_TYPES.HELLO_SYNC, seq: session.gameState.seq });
        }
        return;
      }

      if (msg.type === MSG_TYPES.UNDO_REQUEST) {
        showPrompt("悔棋请求", "对手请求悔棋一步，是否同意？", [
          {
            label: "拒绝",
            onClick: () => session.roomClient?.send({ type: MSG_TYPES.UNDO_RESPONSE, accepted: false }),
          },
          {
            label: "同意",
            primary: true,
            onClick: () => {
              session.roomClient?.send({ type: MSG_TYPES.UNDO_RESPONSE, accepted: true });
              if (session.role === "host") performHostUndo();
            },
          },
        ]);
        return;
      }

      if (msg.type === MSG_TYPES.UNDO_RESPONSE) {
        el.modalPrompt.classList.add("hidden");
        if (msg.accepted) {
          if (session.role === "host") performHostUndo();
        } else {
          showPrompt("悔棋被婉拒", "对手希望继续当前棋局。", [{ label: "好的", primary: true }]);
        }
        return;
      }

      if (msg.type === MSG_TYPES.EMOTE) {
        const senderSide = msg.side || (session.mySide === "W" ? "B" : "W");
        showEmote(senderSide, msg.emoteId);
        return;
      }

      if (msg.type === MSG_TYPES.REMATCH_REQUEST) {
        showPrompt("再来一局", "对手邀请立即重新开局，是否接受？", [
          {
            label: "稍后",
            onClick: () => session.roomClient?.send({ type: MSG_TYPES.REMATCH_ACCEPT, accepted: false }),
          },
          {
            label: "接受重开",
            primary: true,
            onClick: () => {
              session.roomClient?.send({ type: MSG_TYPES.REMATCH_ACCEPT, accepted: true });
              if (session.role === "host") performHostRematch();
            },
          },
        ]);
        return;
      }

      if (msg.type === MSG_TYPES.REMATCH_ACCEPT) {
        el.modalPrompt.classList.add("hidden");
        if (msg.accepted && session.role === "host") {
          performHostRematch();
        }
      }
    },
  };
}

function connectOnlineSession({
  roomCode,
  role,
  clientId,
  mode = MODES.CLASSIC,
  pieRule = false,
  restoredState = null,
  openQr = false,
}) {
  clearTimeout(aiTimer);
  session.aiThinking = false;
  closePendingOffline();
  if (session.roomClient) {
    session.roomClient.close();
    session.roomClient = null;
  }

  session.playType = "online";
  session.isOfflineQr = false;
  session.roomCode = roomCode;
  session.role = role;
  session.clientId = clientId;
  session.mySide = role === "host" ? "W" : "B";
  session.perspective = session.mySide;
  session.peerConnected = false;
  session.statsRecordedForSeq = -1;
  session.gameState =
    restoredState || createInitialState(mode, { pieRule: mode === MODES.BATTLE && pieRule });
  clearSelection();

  saveOnlineSession();
  if (new URLSearchParams(location.search).get("room") !== roomCode) {
    history.replaceState(null, "", `${location.pathname}?room=${roomCode}`);
  }

  const handlers = createMultiplayerHandlers({
    role,
    roomCode,
    isOffline: false,
    restoredState,
  });

  el.netPill.className = "net-pill reconnecting";
  el.lblNetText.textContent = "连接中…";
  enterGameView();
  if (openQr) openRoomQrModal(roomCode);

  session.roomClient = createRoomClient({
    roomCode,
    role,
    clientId,
    playerName: role === "host" ? "房主" : "家人",
    mode: session.gameState.mode,
    pieRule: session.gameState.pieRule,
    onStatus: handlers.onStatus,
    onGameMessage: handlers.onGameMessage,
  });
}

async function copyTokenToClipboard(token, statusEl, fallbackPrefix) {
  if (!token) return;
  try {
    await navigator.clipboard.writeText(token);
    statusEl.textContent = "已复制口令！可发给家人或粘贴使用";
  } catch {
    statusEl.textContent = `${fallbackPrefix}：${token.slice(0, 24)}…`;
  }
}

async function startOfflineCameraScan(targetInput, statusEl, onDetected) {
  stopOfflineScanner();
  if (!("BarcodeDetector" in window) || !navigator.mediaDevices?.getUserMedia) {
    statusEl.textContent = "当前浏览器不支持相机直扫，请直接复制/粘贴口令";
    return;
  }
  try {
    const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
    offlineScanStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
    });
    el.offlineScannerVideo.srcObject = offlineScanStream;
    await el.offlineScannerVideo.play();
    el.offlineScannerWrap.classList.remove("hidden");

    const tick = async () => {
      if (!offlineScanStream) return;
      try {
        const codes = await detector.detect(el.offlineScannerVideo);
        if (codes && codes.length > 0 && codes[0].rawValue) {
          targetInput.value = codes[0].rawValue.trim();
          stopOfflineScanner();
          onDetected?.();
          return;
        }
      } catch {
        // Continue scanning frames
      }
      offlineScanTimer = setTimeout(tick, 220);
    };
    offlineScanTimer = setTimeout(tick, 180);
  } catch {
    stopOfflineScanner();
    statusEl.textContent = "未授予相机权限，请直接粘贴对方口令";
  }
}

function bindOfflineQrEvents() {
  const canScan =
    typeof window !== "undefined" &&
    "BarcodeDetector" in window &&
    Boolean(navigator.mediaDevices?.getUserMedia);
  el.btnOfflineScanAnswer.classList.toggle("hidden", !canScan);
  el.btnOfflineScanOffer.classList.toggle("hidden", !canScan);

  function enterOfflineGame({ transport, role, mode, pieRule }) {
    clearTimeout(aiTimer);
    session.aiThinking = false;
    stopOfflineScanner();
    if (session.roomClient && session.roomClient !== transport) {
      session.roomClient.close();
    }
    pendingOfflineTransport = null;
    session.playType = "online";
    session.isOfflineQr = true;
    session.roomCode = null;
    session.role = role;
    session.clientId = null;
    session.mySide = role === "host" ? "W" : "B";
    session.perspective = session.mySide;
    session.roomClient = transport;
    session.peerConnected = true;
    session.statsRecordedForSeq = -1;
    session.gameState = createInitialState(mode, {
      pieRule: mode === MODES.BATTLE && Boolean(pieRule),
    });
    clearSelection();
    el.modalOfflineQr.classList.add("hidden");
    el.netPill.className = "net-pill p2p";
    el.lblNetText.textContent = "离线直连";
    enterGameView();
  }

  el.btnOfflineQr.addEventListener("click", () => {
    sfx.unlockAudio();
    closePendingOffline();
    el.offlineStepChoose.classList.remove("hidden");
    el.offlineStepHost.classList.add("hidden");
    el.offlineStepGuest.classList.add("hidden");
    el.offlineHostQr.innerHTML = "";
    delete el.offlineHostQr.dataset.token;
    el.offlineAnswerInput.value = "";
    el.offlineHostStatus.textContent = "";
    el.offlineOfferInput.value = "";
    el.offlineGuestQr.innerHTML = "";
    delete el.offlineGuestQr.dataset.token;
    el.offlineGuestQr.classList.add("hidden");
    el.btnOfflineCopyAnswer.classList.add("hidden");
    el.offlineGuestStatus.textContent = "";
    el.modalOfflineQr.classList.remove("hidden");
  });

  el.btnOfflineClose.addEventListener("click", () => {
    closePendingOffline();
    el.modalOfflineQr.classList.add("hidden");
  });

  el.btnOfflineScannerStop.addEventListener("click", stopOfflineScanner);

  el.btnOfflineHost.addEventListener("click", async () => {
    closePendingOffline();
    el.offlineStepChoose.classList.add("hidden");
    el.offlineStepHost.classList.remove("hidden");
    el.offlineHostQr.innerHTML = "";
    delete el.offlineHostQr.dataset.token;
    el.offlineAnswerInput.value = "";
    el.btnOfflineConfirmAnswer.disabled = true;
    el.offlineHostStatus.textContent = "正在采集本机直连地址…";

    const chosenMode = session.selectedMode;
    const chosenPie = chosenMode === MODES.BATTLE && session.pieRule;
    const transport = createQrRoomTransport({
      role: "host",
      mode: chosenMode,
      pieRule: chosenPie,
      peerName: "家人",
      connectTimeoutMs: 25000,
    });
    pendingOfflineTransport = transport;

    const handlers = createMultiplayerHandlers({
      role: "host",
      isOffline: true,
      onOfflineReady: () =>
        enterOfflineGame({
          transport,
          role: "host",
          mode: chosenMode,
          pieRule: chosenPie,
        }),
      onOfflineStatusText: (txt) => {
        el.offlineHostStatus.textContent = txt;
      },
    });
    transport.onStatus(handlers.onStatus);
    transport.onMessage(handlers.onGameMessage);

    try {
      const offer = await transport.createOfferToken();
      if (pendingOfflineTransport !== transport) return;
      el.offlineHostQr.dataset.token = offer.token;
      el.offlineHostQr.innerHTML = renderQrSvg(offer.token, { ecc: "L" });
      el.btnOfflineConfirmAnswer.disabled = false;
      el.offlineHostStatus.textContent = `邀请码已生成（${offer.token.length} 字符），请让家人扫码或复制口令`;
    } catch (err) {
      if (pendingOfflineTransport !== transport) return;
      el.offlineHostStatus.textContent = formatOfflineError(err);
    }
  });

  el.btnOfflineCopyOffer.addEventListener("click", () =>
    copyTokenToClipboard(el.offlineHostQr.dataset.token, el.offlineHostStatus, "请手动复制邀请码")
  );

  async function submitHostAnswer() {
    if (!pendingOfflineTransport) return;
    const token = el.offlineAnswerInput.value.trim();
    if (!token) {
      el.offlineHostStatus.textContent = "请先粘贴或扫码填入家人的应答口令 (DA1:...)";
      return;
    }
    el.offlineHostStatus.textContent = "正在校验应答码并建立离线直连…";
    try {
      await pendingOfflineTransport.acceptAnswerToken(token);
    } catch (err) {
      el.offlineHostStatus.textContent = formatOfflineError(err);
    }
  }

  el.btnOfflineConfirmAnswer.addEventListener("click", submitHostAnswer);
  el.btnOfflineScanAnswer.addEventListener("click", () =>
    startOfflineCameraScan(el.offlineAnswerInput, el.offlineHostStatus, submitHostAnswer)
  );

  el.btnOfflineGuest.addEventListener("click", () => {
    closePendingOffline();
    el.offlineStepChoose.classList.add("hidden");
    el.offlineStepGuest.classList.remove("hidden");
    el.offlineOfferInput.value = "";
    el.offlineGuestQr.innerHTML = "";
    delete el.offlineGuestQr.dataset.token;
    el.offlineGuestQr.classList.add("hidden");
    el.btnOfflineCopyAnswer.classList.add("hidden");
    el.btnOfflineGenAnswer.disabled = false;
    el.offlineGuestStatus.textContent = "请扫描或粘贴房主的邀请口令 (DO1:...)";

    const transport = createQrRoomTransport({
      role: "guest",
      peerName: "房主",
      connectTimeoutMs: 25000,
    });
    pendingOfflineTransport = transport;

    const handlers = createMultiplayerHandlers({
      role: "guest",
      isOffline: true,
      onOfflineReady: (st) =>
        enterOfflineGame({
          transport,
          role: "guest",
          mode: st.roomMode || MODES.CLASSIC,
          pieRule: st.pieRule,
        }),
      onOfflineStatusText: (txt) => {
        el.offlineGuestStatus.textContent = txt;
      },
    });
    transport.onStatus(handlers.onStatus);
    transport.onMessage(handlers.onGameMessage);
  });

  async function submitGuestOffer() {
    if (!pendingOfflineTransport) return;
    const token = el.offlineOfferInput.value.trim();
    if (!token) {
      el.offlineGuestStatus.textContent = "请先粘贴或扫码填入房主的邀请口令 (DO1:...)";
      return;
    }
    el.btnOfflineGenAnswer.disabled = true;
    el.offlineGuestStatus.textContent = "正在生成应答码并采集地址…";
    try {
      const ans = await pendingOfflineTransport.acceptOfferAndCreateAnswerToken(token);
      el.offlineGuestQr.dataset.token = ans.token;
      el.offlineGuestQr.innerHTML = renderQrSvg(ans.token, { ecc: "L" });
      el.offlineGuestQr.classList.remove("hidden");
      el.btnOfflineCopyAnswer.classList.remove("hidden");
      el.offlineGuestStatus.textContent = `应答码已生成（${ans.token.length} 字符），让房主扫此码或复制后即可自动开战！`;
      ans.waitUntilConnected().catch((err) => {
        if (pendingOfflineTransport) {
          el.offlineGuestStatus.textContent = formatOfflineError(err);
        }
      });
    } catch (err) {
      el.btnOfflineGenAnswer.disabled = false;
      el.offlineGuestStatus.textContent = formatOfflineError(err);
    }
  }

  el.btnOfflineGenAnswer.addEventListener("click", submitGuestOffer);
  el.btnOfflineScanOffer.addEventListener("click", () =>
    startOfflineCameraScan(el.offlineOfferInput, el.offlineGuestStatus, submitGuestOffer)
  );
  el.btnOfflineCopyAnswer.addEventListener("click", () =>
    copyTokenToClipboard(el.offlineGuestQr.dataset.token, el.offlineGuestStatus, "请手动复制应答码")
  );
}

session.startOnlineHost = async function startOnlineHost() {
  sfx.unlockAudio();
  setLobbyHint("正在创建房间…");
  try {
    const resp = await fetch("/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: session.selectedMode,
        pieRule: session.selectedMode === MODES.BATTLE && session.pieRule,
      }),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    setLobbyHint("");
    connectOnlineSession({
      roomCode: data.room,
      role: "host",
      clientId: newClientId(),
      mode: data.mode || session.selectedMode,
      pieRule: Boolean(data.pieRule),
      openQr: true,
    });
  } catch {
    setLobbyHint("创建房间失败，请检查网络连接后重试");
  }
};

session.startOnlineGuest = function startOnlineGuest(code) {
  sfx.unlockAudio();
  setLobbyHint("");
  connectOnlineSession({
    roomCode: code,
    role: "guest",
    clientId: newClientId(),
  });
};

// Auto-join or restore online room if ?room=XXXX is present
(() => {
  const urlRoom = new URLSearchParams(location.search).get("room");
  if (!urlRoom || !/^\d{4}$/.test(urlRoom)) return;
  const saved = loadOnlineSession();
  if (saved && saved.roomCode === urlRoom) {
    let restoredState = null;
    if (saved.role === "host" && saved.hostState) {
      try {
        restoredState = deserializeSnapshot(saved.hostState);
      } catch {
        restoredState = null;
      }
    }
    connectOnlineSession({
      roomCode: saved.roomCode,
      role: saved.role,
      clientId: saved.clientId || newClientId(),
      mode: saved.mode || MODES.CLASSIC,
      pieRule: Boolean(saved.pieRule),
      restoredState,
    });
  } else {
    session.startOnlineGuest(urlRoom);
  }
})();

export { session, el, renderGame, showEmote, showPrompt, showGameOverModal, enterGameView, openRoomQrModal, clearSelection, commitLocalMove, playSoundForState, recordOutcomeIfNeeded, setLobbyHint, setSelectedMode };
