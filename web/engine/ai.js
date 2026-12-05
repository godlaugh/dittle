// Local heuristic + Alpha-Beta AI for Classic (Pur) and Battle (Contra) modes.
import {
  BOARD_SIZE,
  MODES,
  applyMove,
  getAllLegalMoves,
} from "./rules.js";

function boardSignature(state) {
  let s = `${state.mode}:${state.turn}:`;
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const cell = state.board[r][c];
      s += cell ? `${cell.owner}${cell.die.top}${cell.die.north}${cell.die.east}` : ".";
    }
  }
  return s;
}

function hasFriendlyFlankSupport(board, r, c, owner) {
  const opp = owner === "W" ? "B" : "W";
  const dirs = [
    [-1, 0],
    [1, 0],
    [0, 1],
    [0, -1],
  ];
  let adjToEnemy = false;
  for (const [dr, dc] of dirs) {
    const nr = r + dr;
    const nc = c + dc;
    if (nr < 0 || nr >= BOARD_SIZE || nc < 0 || nc >= BOARD_SIZE) continue;
    const cell = board[nr][nc];
    if (cell && cell.owner === opp) {
      adjToEnemy = true;
      break;
    }
  }
  if (!adjToEnemy) return false;

  for (let rr = Math.max(0, r - 2); rr <= Math.min(BOARD_SIZE - 1, r + 2); rr++) {
    for (let cc = Math.max(0, c - 2); cc <= Math.min(BOARD_SIZE - 1, c + 2); cc++) {
      if (rr === r && cc === c) continue;
      if (Math.abs(rr - r) + Math.abs(cc - c) <= 2) {
        const ally = board[rr][cc];
        if (ally && ally.owner === owner) return true;
      }
    }
  }
  return false;
}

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
        const rem = 6 - distFromHome;
        const centerBonus = (3 - Math.abs(3 - c)) * 0.8;
        let val = 0;
        if (rem === 0) {
          val = 54 + cell.die.top * 28;
        } else if (rem === 1) {
          const straightGoalTop = cell.owner === "W" ? 7 - cell.die.north : cell.die.north;
          val = distFromHome * 9 + straightGoalTop * 7.5 + cell.die.top * 2.0 + centerBonus;
        } else if (rem === 2) {
          val = distFromHome * 8.5 + (7 - cell.die.top) * 2.8 + cell.die.top * 1.4 + centerBonus;
        } else {
          val = distFromHome * 8 + cell.die.top * 1.5 + centerBonus;
        }
        score += cell.owner === aiOwner ? val : -val;
      }
    }
  } else {
    // Battle mode evaluation with breakthrough urgency & standoff flanking awareness
    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        const cell = state.board[r][c];
        if (!cell) continue;
        const dist = cell.owner === "W" ? 6 - r : r;
        const goalRow = cell.owner === "W" ? 0 : 6;
        let val = 38 + cell.die.top * 4.5 + dist * 13;
        if (cell.die.top === 1 && dist >= 1) val -= 8;
        val += (3 - Math.abs(3 - c)) * 1.6;
        if (dist === 5 && state.board[goalRow][c] === null) {
          val += 55 + (cell.owner === state.turn ? 15 : 0);
        } else if (dist === 4) {
          val += 14 + cell.die.top * 2;
        }
        if (hasFriendlyFlankSupport(state.board, r, c, cell.owner)) {
          val += 6;
        }
        score += cell.owner === aiOwner ? val : -val;
      }
    }
  }
  return score;
}

function orderMoves(state, moves) {
  const mover = state.turn;
  const goalRow = mover === "W" ? 0 : 6;
  const isBattle = state.mode === MODES.BATTLE;
  return moves
    .map((m) => {
      let priority = 0;
      const distGain = mover === "W" ? m.from[0] - m.to[0] : m.to[0] - m.from[0];
      priority += distGain * 14 + (distGain > 0 ? 4 : -2) + m.topValue * 2;
      if (m.to[0] === goalRow) {
        priority += isBattle ? 500 : 90 + m.topValue * 12;
      }
      if (m.kind === "jump" || m.kind === "tilt-jump") priority += 22;
      if (m.combat) {
        if (m.combat.outcome === "win") {
          priority += 120 + (m.combat.captures?.length || 1) * 40;
        } else if (m.combat.outcome === "tie") {
          priority += 8;
        } else if (m.combat.outcome === "lose") {
          priority -= 180;
        }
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

  // Build recent repetition counts from last 16 states + current state
  const recentCounts = new Map();
  const recentHist = (state.history || []).slice(-16);
  for (const h of recentHist) {
    const sig = boardSignature(h);
    recentCounts.set(sig, (recentCounts.get(sig) || 0) + 1);
  }
  const curSig = boardSignature(state);
  recentCounts.set(curSig, (recentCounts.get(curSig) || 0) + 1);

  const lastEntry =
    state.history && state.history.length >= 1
      ? state.history[state.history.length - 1]
      : null;
  const prevOwnMove =
    lastEntry && lastEntry.lastMove && lastEntry.lastMove.owner === aiOwner
      ? lastEntry.lastMove
      : null;

  function rootAdjustment(nxt, mv) {
    const sig = boardSignature(nxt);
    const seen = recentCounts.get(sig) || 0;
    let adj = 0;
    if (seen >= 2) adj -= 1200;
    else if (seen === 1) adj -= 140;

    if (
      prevOwnMove &&
      Array.isArray(prevOwnMove.from) &&
      Array.isArray(prevOwnMove.to) &&
      mv.from[0] === prevOwnMove.to[0] &&
      mv.from[1] === prevOwnMove.to[1] &&
      mv.to[0] === prevOwnMove.from[0] &&
      mv.to[1] === prevOwnMove.from[1]
    ) {
      adj -= 35;
    }

    const distGain = aiOwner === "W" ? mv.from[0] - mv.to[0] : mv.to[0] - mv.from[0];
    adj += distGain * 1.5;
    return adj;
  }

  if (difficulty === "easy") {
    let bestMove = ordered[0];
    let bestVal = -Infinity;
    for (const mv of ordered) {
      const nxt = applyMove(state, mv, { recordHistory: false });
      const val =
        evaluateState(nxt, aiOwner) +
        rootAdjustment(nxt, mv) +
        (Math.random() - 0.5) * 44;
      if (val > bestVal) {
        bestVal = val;
        bestMove = mv;
      }
    }
    return bestMove;
  }

  const isHard = difficulty === "hard";
  const maxWidth = isHard ? 14 : 6;
  const budgetMs = isHard ? 95 : 40;
  const startTime = Date.now();
  let nodes = 0;
  let timedOut = false;

  function alphabeta(st, depth, alpha, beta, maximizing, pathSigs) {
    nodes++;
    if ((nodes & 63) === 0 && Date.now() - startTime > budgetMs) {
      timedOut = true;
      return evaluateState(st, aiOwner);
    }
    if (depth === 0 || st.winner) {
      return evaluateState(st, aiOwner);
    }

    const legal = orderMoves(st, getAllLegalMoves(st, st.turn)).slice(0, maxWidth);
    if (legal.length === 0) return evaluateState(st, aiOwner);

    if (maximizing) {
      let best = -Infinity;
      for (const mv of legal) {
        const nxt = applyMove(st, mv, { recordHistory: false });
        const sig = boardSignature(nxt);
        let val;
        if (!nxt.winner && (pathSigs.has(sig) || (recentCounts.get(sig) || 0) >= 1)) {
          val = evaluateState(nxt, aiOwner) - 90;
        } else {
          pathSigs.add(sig);
          val = alphabeta(nxt, depth - 1, alpha, beta, nxt.turn === aiOwner, pathSigs);
          pathSigs.delete(sig);
        }
        if (val > best) best = val;
        if (val > alpha) alpha = val;
        if (timedOut || beta <= alpha) break;
      }
      return best;
    } else {
      let best = Infinity;
      for (const mv of legal) {
        const nxt = applyMove(st, mv, { recordHistory: false });
        const sig = boardSignature(nxt);
        let val;
        if (!nxt.winner && (pathSigs.has(sig) || (recentCounts.get(sig) || 0) >= 1)) {
          val = evaluateState(nxt, aiOwner) + 90;
        } else {
          pathSigs.add(sig);
          val = alphabeta(nxt, depth - 1, alpha, beta, nxt.turn === aiOwner, pathSigs);
          pathSigs.delete(sig);
        }
        if (val < best) best = val;
        if (val < beta) beta = val;
        if (timedOut || beta <= alpha) break;
      }
      return best;
    }
  }

  function searchRoot(depth, candidates) {
    let bestMove = candidates[0];
    let bestScore = -Infinity;
    const pathSigs = new Set([curSig]);

    for (const mv of candidates) {
      const nxt = applyMove(state, mv, { recordHistory: false });
      const nxtSig = boardSignature(nxt);
      const adj = rootAdjustment(nxt, mv);
      // Leave margin for positive progress adjustment (max ~9) when passing alpha to child
      const childAlpha = bestScore === -Infinity ? -Infinity : bestScore - 12;

      pathSigs.add(nxtSig);
      const raw = alphabeta(nxt, depth - 1, childAlpha, Infinity, nxt.turn === aiOwner, pathSigs);
      pathSigs.delete(nxtSig);

      const val = raw + adj;
      if (val > bestScore) {
        bestScore = val;
        bestMove = mv;
      }
      if (timedOut || Date.now() - startTime > budgetMs) {
        timedOut = true;
        break;
      }
    }
    return { bestMove, bestScore, completed: !timedOut };
  }

  const rootCandidates = ordered.slice(0, maxWidth);
  const d3 = searchRoot(3, rootCandidates);
  let chosen = d3.bestMove;

  if (isHard && d3.completed && Date.now() - startTime < 65) {
    // Reorder depth-4 search to put depth-3 best move first so early timeout never degrades move quality
    const d4Candidates = [chosen, ...rootCandidates.filter((m) => m !== chosen)];
    const d4 = searchRoot(4, d4Candidates);
    if (d4.completed || d4.bestScore >= d3.bestScore) {
      chosen = d4.bestMove;
    }
  }

  return chosen;
}
