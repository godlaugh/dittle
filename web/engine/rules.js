// Deterministic rules engine for Dittle / Cublino (Classic/Pur & Battle/Contra).
import {
  INITIAL_DIE_B,
  INITIAL_DIE_W,
  cloneDie,
  dieKey,
  rollDie,
} from "./dieMath.js";

export const BOARD_SIZE = 7;

export const MODES = {
  CLASSIC: "classic",
  BATTLE: "battle",
};

const DIR_DELTA = {
  N: [-1, 0],
  S: [1, 0],
  E: [0, 1],
  W: [0, -1],
};

function forwardDirsFor(owner) {
  return owner === "W" ? ["N", "E", "W"] : ["S", "E", "W"];
}

export function createEmptyBoard() {
  return Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));
}

export function cloneBoard(board) {
  return board.map((row) =>
    row.map((cell) => (cell ? { owner: cell.owner, die: cloneDie(cell.die) } : null))
  );
}

export function createInitialState(mode = MODES.CLASSIC, options = {}) {
  const normalizedMode = mode === MODES.BATTLE ? MODES.BATTLE : MODES.CLASSIC;
  const board = createEmptyBoard();
  for (let c = 0; c < BOARD_SIZE; c++) {
    board[0][c] = { owner: "B", die: cloneDie(INITIAL_DIE_B) };
    board[6][c] = { owner: "W", die: cloneDie(INITIAL_DIE_W) };
  }
  const state = {
    mode: normalizedMode,
    pieRule: normalizedMode === MODES.BATTLE && !!options.pieRule,
    pieUsed: false,
    turn: "W",
    seq: 0,
    board,
    scores: { W: 0, B: 0 },
    counts: { W: 7, B: 7 },
    winner: null,
    winReason: null,
    lastMove: null,
    history: [],
  };
  recomputeMetrics(state);
  return state;
}

export function cloneState(state, includeHistory = true) {
  return {
    mode: state.mode,
    pieRule: state.pieRule,
    pieUsed: state.pieUsed,
    turn: state.turn,
    seq: state.seq,
    board: cloneBoard(state.board),
    scores: { ...state.scores },
    counts: { ...state.counts },
    winner: state.winner,
    winReason: state.winReason,
    lastMove: state.lastMove ? structuredClone(state.lastMove) : null,
    history: includeHistory ? state.history.slice() : [],
  };
}

function inBounds(r, c) {
  return r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE;
}

export function targetRowFor(owner) {
  return owner === "W" ? 0 : 6;
}

export function recomputeMetrics(state) {
  let wCount = 0;
  let bCount = 0;
  let wBaseScore = 0;
  let bBaseScore = 0;
  let wBaseCount = 0;
  let bBaseCount = 0;
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const cell = state.board[r][c];
      if (!cell) continue;
      if (cell.owner === "W") {
        wCount++;
        if (r === 0) {
          wBaseScore += cell.die.top;
          wBaseCount++;
        }
      } else {
        bCount++;
        if (r === 6) {
          bBaseScore += cell.die.top;
          bBaseCount++;
        }
      }
    }
  }
  state.counts = { W: wCount, B: bCount };
  state.scores = { W: wBaseScore, B: bBaseScore };
  return { wBaseCount, bBaseCount };
}

export function resolveBattleCombat(board, tr, tc, movedDie, owner, ignoreCoord = null) {
  const opp = owner === "W" ? "B" : "W";
  const cellAt = (r, c) => {
    if (!inBounds(r, c)) return null;
    if (ignoreCoord && r === ignoreCoord[0] && c === ignoreCoord[1]) return null;
    return board[r][c];
  };

  const adjEnemies = [];
  for (const dir of ["N", "S", "E", "W"]) {
    const [dr, dc] = DIR_DELTA[dir];
    const nr = tr + dr;
    const nc = tc + dc;
    const cell = cellAt(nr, nc);
    if (cell && cell.owner === opp) {
      adjEnemies.push({ r: nr, c: nc, top: cell.die.top });
    }
  }
  if (adjEnemies.length === 0) {
    return { captures: [], alliesLost: [], selfLost: false, outcome: "none" };
  }

  if (adjEnemies.length === 1) {
    const enemy = adjEnemies[0];
    let allySum = movedDie.top;
    for (const dir of ["N", "S", "E", "W"]) {
      const [dr, dc] = DIR_DELTA[dir];
      const ar = enemy.r + dr;
      const ac = enemy.c + dc;
      if (ar === tr && ac === tc) continue;
      const cell = cellAt(ar, ac);
      if (cell && cell.owner === owner) {
        allySum += cell.die.top;
      }
    }
    if (allySum > enemy.top) {
      return { captures: [enemy], alliesLost: [], selfLost: false, outcome: "win" };
    }
    if (allySum === enemy.top) {
      // Tie creates a standoff on the board so a second friendly die can flank on a later turn
      return { captures: [], alliesLost: [], selfLost: false, outcome: "tie" };
    }
    return { captures: [], alliesLost: [], selfLost: true, outcome: "lose" };
  }

  // Landing adjacent to 2+ enemy dice: compare mover against sum of surrounding enemy top values
  const enemySum = adjEnemies.reduce((acc, e) => acc + e.top, 0);
  if (movedDie.top > enemySum) {
    return { captures: adjEnemies, alliesLost: [], selfLost: false, outcome: "win" };
  }
  if (movedDie.top === enemySum) {
    return { captures: [], alliesLost: [], selfLost: false, outcome: "tie" };
  }
  return { captures: [], alliesLost: [], selfLost: true, outcome: "lose" };
}

export function getLegalMoves(state, r, c) {
  if (state.winner) return [];
  const piece = inBounds(r, c) ? state.board[r][c] : null;
  if (!piece || piece.owner !== state.turn) return [];

  const dirs = forwardDirsFor(piece.owner);

  if (state.mode === MODES.BATTLE) {
    const moves = [];
    for (const dir of dirs) {
      const [dr, dc] = DIR_DELTA[dir];
      const nr = r + dr;
      const nc = c + dc;
      if (!inBounds(nr, nc) || state.board[nr][nc] !== null) continue;
      const finalDie = rollDie(piece.die, dir);
      const combat = resolveBattleCombat(state.board, nr, nc, finalDie, piece.owner, [r, c]);
      moves.push({
        from: [r, c],
        to: [nr, nc],
        steps: [{ type: "tilt", dir, to: [nr, nc] }],
        finalDie,
        topValue: finalDie.top,
        kind: "tilt",
        combat,
      });
    }
    return moves;
  }

  // Classic (Pur):
  // 1) Single tilt forward/left/right into empty square
  // 2) Straight orthogonal jump(s) over single adjacent die into empty square (orientation preserved)
  // 3) 1 tilt followed by jump(s)
  const bestByDestKey = new Map();
  const addCandidate = (tr, tc, steps, finalDie, kind) => {
    if (tr === r && tc === c) return;
    // Key by destination + finalDie key so multiple orientations on same landing square remain reachable if distinct,
    // preferring shortest steps for identical (tr, tc, die)
    const key = `${tr},${tc},${dieKey(finalDie)}`;
    const existing = bestByDestKey.get(key);
    if (!existing || steps.length < existing.steps.length) {
      bestByDestKey.set(key, {
        from: [r, c],
        to: [tr, tc],
        steps,
        finalDie,
        topValue: finalDie.top,
        kind,
        combat: null,
      });
    }
  };

  // BFS over jump chains starting from an anchor position (with piece removed from origin)
  const expandJumps = (startR, startC, die, baseSteps, kind) => {
    const queue = [{ cr: startR, cc: startC, steps: baseSteps }];
    const visited = new Set([`${startR},${startC}`]);
    while (queue.length) {
      const cur = queue.shift();
      for (const dir of dirs) {
        const [dr, dc] = DIR_DELTA[dir];
        const mr = cur.cr + dr;
        const mc = cur.cc + dc;
        const lr = cur.cr + dr * 2;
        const lc = cur.cc + dc * 2;
        if (!inBounds(lr, lc)) continue;
        // Origin square is vacated during the jump
        const midOccupied = (mr !== r || mc !== c) && state.board[mr][mc] !== null;
        const landEmpty = (lr === r && lc === c) || state.board[lr][lc] === null;
        if (!midOccupied || !landEmpty) continue;
        const posKey = `${lr},${lc}`;
        if (visited.has(posKey)) continue;
        visited.add(posKey);
        const nextSteps = [...cur.steps, { type: "jump", dir, to: [lr, lc] }];
        addCandidate(lr, lc, nextSteps, die, kind);
        queue.push({ cr: lr, cc: lc, steps: nextSteps });
      }
    }
  };

  // Pure jumps from origin
  expandJumps(r, c, piece.die, [], "jump");

  // Single tilts + optional chained jumps after tilt
  for (const dir of dirs) {
    const [dr, dc] = DIR_DELTA[dir];
    const nr = r + dr;
    const nc = c + dc;
    if (!inBounds(nr, nc) || state.board[nr][nc] !== null) continue;
    const tiltedDie = rollDie(piece.die, dir);
    const tiltSteps = [{ type: "tilt", dir, to: [nr, nc] }];
    addCandidate(nr, nc, tiltSteps, tiltedDie, "tilt");
    expandJumps(nr, nc, tiltedDie, tiltSteps, "tilt-jump");
  }

  return Array.from(bestByDestKey.values());
}

export function getAllLegalMoves(state, owner = state.turn) {
  if (state.winner || owner !== state.turn) return [];
  const all = [];
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const cell = state.board[r][c];
      if (cell && cell.owner === owner) {
        all.push(...getLegalMoves(state, r, c));
      }
    }
  }
  return all;
}

export function canPieSwap(state) {
  return (
    state.mode === MODES.BATTLE &&
    state.pieRule &&
    !state.pieUsed &&
    state.seq === 1 &&
    state.turn === "B" &&
    !state.winner
  );
}

export function applyPieSwap(state) {
  if (!canPieSwap(state)) {
    throw new Error("Pie swap is not available in the current state");
  }
  const snap = cloneState(state, false);
  const next = cloneState(state, true);
  next.history.push(snap);

  // Swap board symmetrically so Black takes over White's opening move (board mirrored 180 deg)
  // Practically in online/pass-play: swap ownership of every die and mirror? No — Pie Rule means Black chooses to take White's side (becomes W, current W becomes B, and turn passes back to new B = old W? Or simpler: swap pieces/turn flag cleanly!).
  // Specifically: flip owners on board? Wait: if Black chooses to take White's opening position, White's piece stays at row 5, and now Black controls White's pieces? If Black swaps colors with White, turn remains Black (to move second? No, new Black hasn't moved yet — wait: White just moved 1st, so after swapping sides, the player who moved 1st now plays Black and moves next!).
  // For UI/engine simplicity: mirror board 180 deg so Black's moved piece sits at row 1 for Black, OR simply set pieUsed=true and give turn to "W" while swapping player seats in UI. Even cleaner in board-only engine: swap all owners AND mirror 180 deg AND flip turn to "B" -> actually flipping board 180 deg swaps W/B roles cleanly while keeping W at bottom!
  const newBoard = createEmptyBoard();
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const cell = state.board[r][c];
      if (!cell) continue;
      newBoard[6 - r][6 - c] = {
        owner: cell.owner === "W" ? "B" : "W",
        die: {
          top: cell.die.top,
          north: 7 - cell.die.north,
          east: 7 - cell.die.east,
        },
      };
    }
  }
  next.board = newBoard;
  next.pieUsed = true;
  next.turn = "W";
  next.seq += 1;
  next.lastMove = { type: "pie-swap" };
  recomputeMetrics(next);
  return next;
}

export function findMatchingLegalMove(state, moveSpec) {
  const [fr, fc] = moveSpec.from;
  const [tr, tc] = moveSpec.to;
  const legal = getLegalMoves(state, fr, fc);
  const stepSig = Array.isArray(moveSpec.steps)
    ? moveSpec.steps.map((s) => `${s.type}:${s.dir}`).join(">")
    : null;

  if (stepSig) {
    const exact = legal.find(
      (m) =>
        m.to[0] === tr &&
        m.to[1] === tc &&
        m.steps.map((s) => `${s.type}:${s.dir}`).join(">") === stepSig
    );
    if (exact) return exact;
  }
  let candidates = legal.filter((m) => m.to[0] === tr && m.to[1] === tc);
  if (candidates.length === 0) return null;
  if (moveSpec.topValue != null) {
    const byTop = candidates.filter((m) => m.topValue === moveSpec.topValue);
    if (byTop.length > 0) candidates = byTop;
  }
  candidates.sort((a, b) => b.topValue - a.topValue || a.steps.length - b.steps.length);
  return candidates[0];
}

export function applyMove(state, moveSpec, options = {}) {
  const recordHistory = options.recordHistory !== false;
  const matched = findMatchingLegalMove(state, moveSpec);
  if (!matched) {
    throw new Error(`Illegal move: ${JSON.stringify(moveSpec)}`);
  }

  const next = cloneState(state, recordHistory);
  if (recordHistory) {
    next.history.push(cloneState(state, false));
  }

  const [fr, fc] = matched.from;
  const [tr, tc] = matched.to;
  const mover = state.turn;
  const opp = mover === "W" ? "B" : "W";

  next.board[fr][fc] = null;

  if (next.mode === MODES.BATTLE) {
    const combat = resolveBattleCombat(next.board, tr, tc, matched.finalDie, mover);
    for (const cap of combat.captures) {
      next.board[cap.r][cap.c] = null;
    }
    for (const lost of combat.alliesLost) {
      next.board[lost.r][lost.c] = null;
    }
    if (!combat.selfLost) {
      next.board[tr][tc] = { owner: mover, die: cloneDie(matched.finalDie) };
    }
    matched.combat = combat;
  } else {
    next.board[tr][tc] = { owner: mover, die: cloneDie(matched.finalDie) };
  }

  next.seq += 1;
  next.lastMove = {
    from: [fr, fc],
    to: [tr, tc],
    steps: matched.steps.map((s) => ({ ...s, to: [...s.to] })),
    topValue: matched.topValue,
    kind: matched.kind,
    owner: mover,
    combat: matched.combat,
  };

  const { wBaseCount, bBaseCount } = recomputeMetrics(next);

  if (next.mode === MODES.CLASSIC) {
    const wDone = next.counts.W > 0 && wBaseCount === next.counts.W;
    const bDone = next.counts.B > 0 && bBaseCount === next.counts.B;
    if (wDone || bDone) {
      finishClassicByScore(next);
    } else {
      next.turn = opp;
      if (getAllLegalMoves(next, next.turn).length === 0) {
        // If opponent has no legal moves, check if current player also has none or finish by score
        next.turn = mover;
        if (getAllLegalMoves(next, next.turn).length === 0) {
          finishClassicByScore(next);
        }
      }
    }
  } else {
    // Battle mode win conditions:
    // 1) Any surviving die on opposite base row
    // 2) Opponent has 0 dice left
    // 3) Next player has 0 legal moves
    if (wBaseCount > 0) {
      next.winner = "W";
      next.winReason = "breakthrough";
    } else if (bBaseCount > 0) {
      next.winner = "B";
      next.winReason = "breakthrough";
    } else if (next.counts.B === 0 && next.counts.W === 0) {
      next.winner = "DRAW";
      next.winReason = "mutual-elimination";
    } else if (next.counts.B === 0) {
      next.winner = "W";
      next.winReason = "elimination";
    } else if (next.counts.W === 0) {
      next.winner = "B";
      next.winReason = "elimination";
    } else {
      next.turn = opp;
      if (getAllLegalMoves(next, opp).length === 0) {
        next.winner = mover;
        next.winReason = "stalemate";
      }
    }
  }

  return next;
}

function finishClassicByScore(state) {
  if (state.scores.W > state.scores.B) {
    state.winner = "W";
  } else if (state.scores.B > state.scores.W) {
    state.winner = "B";
  } else {
    state.winner = "DRAW";
  }
  state.winReason = "score";
}

export function undoLastMove(state, steps = 1) {
  if (!state.history || state.history.length === 0 || steps <= 0) return null;
  const remaining = state.history.slice();
  let popped = null;
  for (let i = 0; i < steps; i++) {
    if (remaining.length === 0) break;
    popped = remaining.pop();
  }
  if (!popped) return null;
  const restored = cloneState(popped, false);
  restored.history = remaining;
  return restored;
}
