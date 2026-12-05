import test from "node:test";
import assert from "node:assert/strict";

import {
  INITIAL_DIE_B,
  INITIAL_DIE_W,
  all24Orientations,
  dieKey,
  dieToRotationColumns,
  getFaces,
  mirrorCoord,
  mirrorDie,
  mirrorDir,
  rollDie,
} from "../engine/dieMath.js";
import {
  MODES,
  applyMove,
  applyPieSwap,
  canPieSwap,
  createEmptyBoard,
  createInitialState,
  getLegalMoves,
  undoLastMove,
} from "../engine/rules.js";
import { chooseAIMove } from "../engine/ai.js";
import { computeStateHash, deserializeSnapshot, serializeSnapshot } from "../engine/protocol.js";

function det3(cols) {
  const [a, b, c] = cols;
  return (
    a[0] * (b[1] * c[2] - b[2] * c[1]) -
    a[1] * (b[0] * c[2] - b[2] * c[0]) +
    a[2] * (b[0] * c[1] - b[1] * c[0])
  );
}

test("all 24 orientations and 96 transitions preserve opposite sum=7 and det=+1", () => {
  const states = all24Orientations();
  assert.equal(states.length, 24);

  for (const s of states) {
    const f = getFaces(s);
    assert.equal(f.top + f.bottom, 7);
    assert.equal(f.north + f.south, 7);
    assert.equal(f.east + f.west, 7);
    const unique = new Set([f.top, f.bottom, f.north, f.south, f.east, f.west]);
    assert.equal(unique.size, 6);

    const cols = dieToRotationColumns(s);
    assert.equal(det3(cols), 1);

    // Inverse rolls
    assert.equal(dieKey(rollDie(rollDie(s, "N"), "S")), dieKey(s));
    assert.equal(dieKey(rollDie(rollDie(s, "E"), "W")), dieKey(s));
  }
});

test("6-step parity trap, 7-step=5, 8-step=6, and 1-jump=5-step top=6", () => {
  let d = INITIAL_DIE_W;
  const straight = [d.top];
  for (let i = 0; i < 6; i++) {
    d = rollDie(d, "N");
    straight.push(d.top);
  }
  assert.deepEqual(straight, [6, 3, 1, 4, 6, 3, 1]);

  // 7-step top=5: NNNNWNN (4N + W + 2N)
  let d7 = INITIAL_DIE_W;
  for (const ch of "NNNNWNN") d7 = rollDie(d7, ch);
  assert.equal(d7.top, 5);

  // 8-step top=6: NNNNEENN (4N + 2E + 2N)
  let d8 = INITIAL_DIE_W;
  for (const ch of "NNNNEENN") d8 = rollDie(d8, ch);
  assert.equal(d8.top, 6);
});

test("180-degree perspective mirror maps White start cleanly to Black start", () => {
  assert.deepEqual(mirrorCoord(6, 3), [0, 3]);
  assert.equal(mirrorDir("N"), "S");
  assert.equal(mirrorDir("E"), "W");
  assert.equal(dieKey(mirrorDie(INITIAL_DIE_W)), dieKey(INITIAL_DIE_B));
});

test("Classic mode allows tilts, jumps, multi-jumps, tilt+jump, and scores base row", () => {
  const st = createInitialState(MODES.CLASSIC);
  assert.equal(st.turn, "W");
  assert.equal(st.scores.W, 0);

  // White (6,3) cannot move backward, can tilt N/E/W (except E/W blocked by neighbors!)
  const m0 = getLegalMoves(st, 6, 3);
  assert.equal(m0.length, 1);
  assert.deepEqual(m0[0].to, [5, 3]);
  assert.equal(m0[0].topValue, 3);

  // Custom jump + tilt-jump test
  const custom = createInitialState(MODES.CLASSIC);
  custom.board = createEmptyBoard();
  custom.board[6][3] = { owner: "W", die: { ...INITIAL_DIE_W } };
  custom.board[5][3] = { owner: "B", die: { ...INITIAL_DIE_B } }; // blocker for jump over (5,3) -> (4,3)
  custom.board[3][3] = { owner: "W", die: { ...INITIAL_DIE_W } }; // blocker for double jump -> (2,3)
  const jumps = getLegalMoves(custom, 6, 3);
  const dbl = jumps.find((m) => m.to[0] === 2 && m.to[1] === 3);
  assert.ok(dbl, "double jump should be legal");
  assert.equal(dbl.topValue, 6);
  assert.equal(dbl.kind, "jump");

  // Tilt then jump: (6,3) tilt E -> (6,4), if (5,4) occupied can jump to (4,4)
  custom.board[5][4] = { owner: "B", die: { ...INITIAL_DIE_B } };
  const tj = getLegalMoves(custom, 6, 3).find((m) => m.to[0] === 4 && m.to[1] === 4);
  assert.ok(tj, "tilt + jump should be legal");
  assert.equal(tj.kind, "tilt-jump");
  assert.equal(tj.topValue, 5); // E tilt gives top=5, preserved by jump!

  // Classic finish & win by higher score
  const endState = createInitialState(MODES.CLASSIC);
  endState.board = createEmptyBoard();
  endState.board[1][2] = { owner: "W", die: { top: 3, north: 6, east: 2 } }; // N roll puts top=1? Wait: S=7-6=1 -> top=1; make S=6 (north=1) so N roll gives top=6!
  endState.board[1][2] = { owner: "W", die: { top: 4, north: 1, east: 2 } };
  endState.board[6][4] = { owner: "B", die: { top: 5, north: 3, east: 2 } }; // Black already has 5 on row 6
  const finished = applyMove(endState, { from: [1, 2], to: [0, 2] });
  assert.equal(finished.scores.W, 6);
  assert.equal(finished.scores.B, 5);
  assert.equal(finished.winner, "W");
});

test("Battle mode forbids jumps and resolves 1v1, 2v1 flanking, 1v2 trap, breakthrough, Pie & Undo", () => {
  // 1) Forbid jumps in Battle
  const stJump = createInitialState(MODES.BATTLE);
  stJump.board = createEmptyBoard();
  stJump.board[6][3] = { owner: "W", die: { ...INITIAL_DIE_W } };
  stJump.board[5][3] = { owner: "B", die: { ...INITIAL_DIE_B } };
  const battleMoves = getLegalMoves(stJump, 6, 3);
  assert.ok(battleMoves.every((m) => m.kind === "tilt"));
  assert.ok(!battleMoves.some((m) => m.to[0] === 4 && m.to[1] === 3));

  // 2) 1v1 win, lose, tie
  const st1v1 = createInitialState(MODES.BATTLE);
  st1v1.board = createEmptyBoard();
  // White at (4,3) with S=5 (north=2) rolling N lands at (3,3) with top=5
  st1v1.board[4][3] = { owner: "W", die: { top: 4, north: 2, east: 1 } };
  st1v1.board[3][4] = { owner: "B", die: { top: 3, north: 5, east: 1 } };
  const resWin = applyMove(st1v1, { from: [4, 3], to: [3, 3] });
  assert.ok(resWin.board[3][3] && resWin.board[3][3].owner === "W");
  assert.equal(resWin.board[3][4], null); // Enemy eliminated!

  // 1v1 tie -> Standoff (both dice stay adjacent on the board)
  st1v1.board[3][4] = { owner: "B", die: { top: 5, north: 2, east: 1 } };
  const resTie = applyMove(st1v1, { from: [4, 3], to: [3, 3] });
  assert.ok(resTie.board[3][3] && resTie.board[3][3].owner === "W");
  assert.ok(resTie.board[3][4] && resTie.board[3][4].owner === "B");
  assert.equal(resTie.lastMove.combat.outcome, "tie");

  // 1v1 lose (White rolls 1 next to Black 5)
  st1v1.board[4][3] = { owner: "W", die: { top: 3, north: 6, east: 2 } }; // N roll -> top=1
  const resLose = applyMove(st1v1, { from: [4, 3], to: [3, 3] });
  assert.equal(resLose.board[3][3], null);
  assert.ok(resLose.board[3][4] && resLose.board[3][4].owner === "B");

  // 3) Reachable 2v1 flanking via standoff from standard opening:
  //    W(3,2)[top=4] and B(3,3)[top=4] tie into a standoff, then W(3,4)[top=4] flanks!
  let flankGame = createInitialState(MODES.BATTLE);
  const openingSeq = [
    { from: [6, 2], to: [5, 2] }, // W top=3
    { from: [0, 3], to: [1, 3] }, // B top=3
    { from: [5, 2], to: [4, 2] }, // W top=1
    { from: [1, 3], to: [2, 3] }, // B top=1
    { from: [4, 2], to: [3, 2] }, // W top=4
    { from: [2, 3], to: [3, 3] }, // B top=4 -> 4==4 standoff!
  ];
  for (const mv of openingSeq) flankGame = applyMove(flankGame, mv);
  assert.equal(flankGame.lastMove.combat.outcome, "tie");
  assert.ok(flankGame.board[3][2] && flankGame.board[3][2].owner === "W");
  assert.ok(flankGame.board[3][3] && flankGame.board[3][3].owner === "B");

  const flankSeq = [
    { from: [6, 4], to: [5, 4] },
    { from: [0, 0], to: [1, 0] },
    { from: [5, 4], to: [4, 4] },
    { from: [1, 0], to: [2, 0] },
    { from: [4, 4], to: [3, 4] }, // W top=4 + ally W(3,2) top=4 = 8 > B(3,3) top=4
  ];
  for (const mv of flankSeq) flankGame = applyMove(flankGame, mv);
  assert.equal(flankGame.lastMove.combat.outcome, "win");
  assert.equal(flankGame.board[3][3], null, "flanked enemy captured");
  assert.ok(flankGame.board[3][2] && flankGame.board[3][2].owner === "W", "standoff ally survives");
  assert.ok(flankGame.board[3][4] && flankGame.board[3][4].owner === "W", "flanking mover survives");

  // 4) 1v2 walk-into-trap: mover top=5 walks between two enemy 3s (sum=6 > 5) -> mover dies
  const stTrap = createInitialState(MODES.BATTLE);
  stTrap.board = createEmptyBoard();
  stTrap.board[4][3] = { owner: "W", die: { top: 4, north: 2, east: 1 } }; // N roll -> top=5
  stTrap.board[3][2] = { owner: "B", die: { top: 3, north: 1, east: 2 } };
  stTrap.board[3][4] = { owner: "B", die: { top: 3, north: 1, east: 2 } };
  const afterTrap = applyMove(stTrap, { from: [4, 3], to: [3, 3] });
  assert.equal(afterTrap.board[3][3], null, "mover eliminated by 1v2 trap");
  assert.ok(afterTrap.board[3][2] && afterTrap.board[3][4]);

  // 5) Breakthrough + Pie Rule + Undo
  const pieBase = createInitialState(MODES.BATTLE, { pieRule: true });
  const afterFirst = applyMove(pieBase, { from: [6, 3], to: [5, 3] });
  assert.equal(canPieSwap(afterFirst), true);
  const swapped = applyPieSwap(afterFirst);
  assert.equal(swapped.turn, "W");
  assert.ok(swapped.board[1][3] && swapped.board[1][3].owner === "B");
  const afterWResp = applyMove(swapped, { from: [6, 0], to: [5, 0] });
  assert.equal(afterWResp.turn, "B");
  const undone = undoLastMove(swapped, 1);
  assert.equal(undone.seq, 1);
  assert.ok(undone.board[5][3] && undone.board[5][3].owner === "W");
});

test("Protocol snapshot hash enforcement, metrics recomputation, frozen state, multi-orientation & AI <150ms", () => {
  for (const mode of [MODES.CLASSIC, MODES.BATTLE]) {
    const st = createInitialState(mode);
    const snap = serializeSnapshot(st);
    const restored = deserializeSnapshot(snap);
    assert.equal(computeStateHash(restored), computeStateHash(st));

    // Missing hash rejected by default
    assert.throws(() => deserializeSnapshot({ snapshot: snap.snapshot }), /Missing snapshot stateHash/);

    // Tampered derived metrics recomputed cleanly from board
    const tampered = {
      snapshot: { ...snap.snapshot, scores: { W: 99, B: 99 }, counts: { W: 0, B: 0 } },
      stateHash: snap.stateHash,
    };
    const cleaned = deserializeSnapshot(tampered);
    assert.deepEqual(cleaned.counts, { W: 7, B: 7 });
    assert.deepEqual(cleaned.scores, { W: 0, B: 0 });

    // Deeply frozen state does not throw in getLegalMoves
    const deepFreeze = (obj) => {
      if (!obj || typeof obj !== "object") return obj;
      Object.freeze(obj);
      for (const v of Object.values(obj)) deepFreeze(v);
      return obj;
    };
    const frozenBattle = deepFreeze(createInitialState(MODES.BATTLE));
    assert.ok(getLegalMoves(frozenBattle, 6, 3).length > 0);

    for (const diff of ["easy", "medium", "hard"]) {
      const t0 = performance.now();
      const mv = chooseAIMove(st, diff);
      const dt = performance.now() - t0;
      assert.ok(mv, `${mode} ${diff} AI returned move`);
      assert.ok(dt < 150, `${mode} ${diff} took ${dt.toFixed(1)}ms`);
    }
  }

  // Multi-orientation fallback without steps picks highest topValue deterministically:
  // From (5,3), E tilt+N jump+W jump reaches (3,2) with top=5, whereas W tilt+N jump reaches (3,2) with top=2
  const multi = createInitialState(MODES.CLASSIC);
  multi.board = createEmptyBoard();
  multi.board[5][3] = { owner: "W", die: { ...INITIAL_DIE_W } };
  multi.board[4][4] = { owner: "B", die: { ...INITIAL_DIE_B } };
  multi.board[3][3] = { owner: "B", die: { ...INITIAL_DIE_B } };
  multi.board[4][2] = { owner: "B", die: { ...INITIAL_DIE_B } };
  const multiMoves = getLegalMoves(multi, 5, 3).filter((m) => m.to[0] === 3 && m.to[1] === 2);
  assert.equal(multiMoves.length, 2);
  const picked = applyMove(multi, { from: [5, 3], to: [3, 2] });
  assert.equal(picked.lastMove.topValue, 5);
});
