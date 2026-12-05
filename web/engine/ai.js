// Local heuristic + Alpha-Beta AI for Classic (Pur) and Battle (Contra) modes.
import {
  BOARD_SIZE,
  MODES,
  applyMove,
  getAllLegalMoves,
} from "./rules.js";

function evaluateState(state, aiOwner) {
  const opp = aiOwner === "W" ? "B" : "W";
  if (state.winner === aiOwner) return 100000 - state.seq;
  if (state.winner === opp) return -100000 + state.seq;
  if (state.winner === "DRAW") return 0;

  let score = 0;
  if (state.mode === MODES.CLASSIC) {
    score += (state.scores[aiOwner] - state.scores[opp]) * 28;
    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        const cell = state.board[r][c];
        if (!cell) continue;
        const distFromHome = cell.owner === "W" ? 6 - r : r;
        const onGoal = distFromHome === 6;
        let val = distFromHome * 6;
        if (onGoal) {
          val += cell.die.top * 24;
        } else {
          // Value dies that have high top faces near the finish or good parity
          const rem = 6 - distFromHome;
          val += cell.die.top * (rem <= 2 ? 3.5 : 1.5);
          // Slight center bonus for jump bridge utility
          val += (3 - Math.abs(3 - c)) * 0.8;
        }
        score += cell.owner === aiOwner ? val : -val;
      }
    }
  } else {
    // Battle mode evaluation
    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        const cell = state.board[r][c];
        if (!cell) continue;
        const dist = cell.owner === "W" ? 6 - r : r;
        let val = 30 + cell.die.top * 4.5 + dist * 11;
        if (dist >= 4) val += cell.die.top * 3;
        if (cell.die.top === 1 && dist >= 1) val -= 8; // fragile face
        val += (3 - Math.abs(3 - c)) * 1.6;
        score += cell.owner === aiOwner ? val : -val;
      }
    }
  }
  return score;
}

function orderMoves(state, moves) {
  const mover = state.turn;
  return moves
    .map((m) => {
      let priority = 0;
      const goalRow = mover === "W" ? 0 : 6;
      const distGain = mover === "W" ? m.from[0] - m.to[0] : m.to[0] - m.from[0];
      priority += distGain * 10 + m.topValue * 2;
      if (m.to[0] === goalRow) priority += 80 + m.topValue * 10;
      if (m.kind === "jump" || m.kind === "tilt-jump") priority += 18;
      if (m.combat) {
        if (m.combat.outcome === "win") priority += 90;
        else if (m.combat.outcome === "tie") priority += 5;
        else if (m.combat.outcome === "lose") priority -= 120;
      }
      return { m, priority };
    })
    .sort((a, b) => b.priority - a.priority)
    .map((x) => x.m);
}

export function chooseAIMove(state, difficulty = "medium") {
  const aiOwner = state.turn;
  const moves = getAllLegalMoves(state, aiOwner);
  if (moves.length === 0) return null;
  if (moves.length === 1) return moves[0];

  const ordered = orderMoves(state, moves);

  if (difficulty === "easy") {
    // Pick among top 4 heuristic moves with small randomness
    const pool = ordered.slice(0, Math.min(4, ordered.length));
    return pool[Math.floor(Math.random() * pool.length)];
  }

  const maxDepth = difficulty === "hard" ? 3 : 2;
  const maxWidth = difficulty === "hard" ? 14 : 12;
  const startTime = Date.now();
  const budgetMs = 110;
  let nodes = 0;

  function alphabeta(st, depth, alpha, beta, maximizing) {
    nodes++;
    if (depth === 0 || st.winner || (nodes & 63) === 0 && Date.now() - startTime > budgetMs) {
      return evaluateState(st, aiOwner);
    }
    const legal = orderMoves(st, getAllLegalMoves(st, st.turn)).slice(0, maxWidth);
    if (legal.length === 0) return evaluateState(st, aiOwner);

    if (maximizing) {
      let best = -Infinity;
      for (const mv of legal) {
        const nxt = applyMove(st, mv, { recordHistory: false });
        const val = alphabeta(nxt, depth - 1, alpha, beta, nxt.turn === aiOwner);
        if (val > best) best = val;
        if (val > alpha) alpha = val;
        if (beta <= alpha) break;
      }
      return best;
    } else {
      let best = Infinity;
      for (const mv of legal) {
        const nxt = applyMove(st, mv, { recordHistory: false });
        const val = alphabeta(nxt, depth - 1, alpha, beta, nxt.turn === aiOwner);
        if (val < best) best = val;
        if (val < beta) beta = val;
        if (beta <= alpha) break;
      }
      return best;
    }
  }

  let bestMove = ordered[0];
  let bestScore = -Infinity;
  const topCandidates = ordered.slice(0, maxWidth);

  for (const mv of topCandidates) {
    const nxt = applyMove(state, mv, { recordHistory: false });
    const val = alphabeta(nxt, maxDepth - 1, -Infinity, Infinity, nxt.turn === aiOwner);
    if (val > bestScore) {
      bestScore = val;
      bestMove = mv;
    }
    if (Date.now() - startTime > budgetMs) break;
  }

  return bestMove;
}
