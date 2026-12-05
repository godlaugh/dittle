// Deterministic state hash & compact wire protocol helpers.
import { cloneState, recomputeMetrics } from "./rules.js";

export const MSG_TYPES = Object.freeze({
  MOVE_INTENT: "MOVE_INTENT",
  MOVE_COMMIT: "MOVE_COMMIT",
  SYNC_SNAPSHOT: "SYNC_SNAPSHOT",
  HELLO_SYNC: "HELLO_SYNC",
  UNDO_REQUEST: "UNDO_REQUEST",
  UNDO_RESPONSE: "UNDO_RESPONSE",
  EMOTE: "EMOTE",
  REMATCH_REQUEST: "REMATCH_REQUEST",
  REMATCH_ACCEPT: "REMATCH_ACCEPT",
  PIE_SWAP: "PIE_SWAP",
  MODE_CHANGE: "MODE_CHANGE",
});

export function computeStateHash(state) {
  let parts = `${state.mode}|${state.pieRule ? 1 : 0}|${state.pieUsed ? 1 : 0}|${state.turn}|${state.seq}|${state.winner || ""}|`;
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      const cell = state.board[r][c];
      parts += cell ? `${cell.owner}${cell.die.top}${cell.die.north}${cell.die.east},` : ".,";
    }
  }
  // FNV-1a 32-bit
  let h = 0x811c9dc5;
  for (let i = 0; i < parts.length; i++) {
    h ^= parts.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function serializeSnapshot(state) {
  const clean = cloneState(state, false);
  return {
    snapshot: clean,
    stateHash: computeStateHash(clean),
  };
}

export function deserializeSnapshot(payload, options = {}) {
  if (!payload || !payload.snapshot) throw new Error("Invalid snapshot payload");
  if (!options.allowMissingHash && !payload.stateHash) {
    throw new Error("Missing snapshot stateHash");
  }
  const st = cloneState(payload.snapshot, false);
  recomputeMetrics(st);
  if (payload.stateHash && computeStateHash(st) !== payload.stateHash) {
    throw new Error("Snapshot stateHash mismatch");
  }
  return st;
}
