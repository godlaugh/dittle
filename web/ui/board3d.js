// 7x7 wooden board + real CSS 3D 6-face dice + smooth roll/jump animations + live move previews.
import { dieToMatrix3d, mirrorCoord, mirrorDie } from "../engine/dieMath.js";
import { BOARD_SIZE, MODES, targetRowFor } from "../engine/rules.js";

function pipSvg(faceValue, owner) {
  const dot = owner === "W" ? "#161618" : "#f7f6f2";
  const accent = owner === "W" ? "#cc3326" : "#ef5b4e";
  const coords = {
    1: [[50, 50, true]],
    2: [
      [29, 29],
      [71, 71],
    ],
    3: [
      [28, 28],
      [50, 50],
      [72, 72],
    ],
    4: [
      [29, 29],
      [71, 29],
      [29, 71],
      [71, 71],
    ],
    5: [
      [28, 28],
      [72, 28],
      [50, 50],
      [28, 72],
      [72, 72],
    ],
    6: [
      [30, 25],
      [70, 25],
      [30, 50],
      [70, 50],
      [30, 75],
      [70, 75],
    ],
  };
  const circles = (coords[faceValue] || [])
    .map(([cx, cy, isOne]) => {
      const r = faceValue === 1 ? 12.2 : 8.4;
      const fill = isOne ? accent : dot;
      const bevel =
        owner === "W"
          ? `<circle cx="${cx}" cy="${cy + 1.3}" r="${r}" fill="rgba(255,255,255,0.88)"/>`
          : `<circle cx="${cx}" cy="${cy - 1.1}" r="${r}" fill="rgba(0,0,0,0.68)"/>`;
      return `${bevel}<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>`;
    })
    .join("");
  return `<svg viewBox="0 0 100 100" class="face-pips" aria-hidden="true">${circles}</svg>`;
}

const FACE_ORDER = [
  { val: 6, cls: "face-6" },
  { val: 1, cls: "face-1" },
  { val: 3, cls: "face-3" },
  { val: 4, cls: "face-4" },
  { val: 2, cls: "face-2" },
  { val: 5, cls: "face-5" },
];

function createDieElement(owner, initialId) {
  const slot = document.createElement("div");
  slot.className = `die-slot die-${owner}`;
  slot.dataset.dieId = String(initialId);

  const stage = document.createElement("div");
  stage.className = "die-stage";

  const shadow = document.createElement("div");
  shadow.className = "die-shadow";

  const cube = document.createElement("div");
  cube.className = "die-cube";

  for (const { val, cls } of FACE_ORDER) {
    const face = document.createElement("div");
    face.className = `die-face ${cls}`;
    face.innerHTML = pipSvg(val, owner);
    cube.appendChild(face);
  }

  stage.appendChild(shadow);
  stage.appendChild(cube);
  slot.appendChild(stage);
  return slot;
}

export function createBoard3D(rootEl, { onCellTap, onMoveTap } = {}) {
  rootEl.innerHTML = `
    <div class="board-frame">
      <div class="board-surface" role="grid" aria-label="7x7 Dittle 棋盘">
        <div class="board-cells"></div>
        <div class="dice-layer"></div>
        <div class="preview-layer"></div>
      </div>
    </div>
  `;

  const cellsEl = rootEl.querySelector(".board-cells");
  const diceLayerEl = rootEl.querySelector(".dice-layer");
  const previewLayerEl = rootEl.querySelector(".preview-layer");

  const cellNodes = Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE));
  for (let dr = 0; dr < BOARD_SIZE; dr++) {
    for (let dc = 0; dc < BOARD_SIZE; dc++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `board-cell ${(dr + dc) % 2 === 0 ? "light" : "dark"}`;
      if (dr === 0) btn.classList.add("goal-top");
      if (dr === 6) btn.classList.add("goal-bottom");
      btn.dataset.dr = String(dr);
      btn.dataset.dc = String(dc);
      btn.setAttribute("role", "gridcell");
      cellsEl.appendChild(btn);
      cellNodes[dr][dc] = btn;
    }
  }

  let currentPerspective = "W";
  let currentLegalByDest = new Map();
  let lastRenderedSeq = -1;
  let lastRenderedMode = null;
  let lastRenderedPerspective = "W";
  let activeSlots = new Map(); // canonical key `${r},${c}` -> { slot, owner }
  let nextDieUid = 1;

  function toDisplay(r, c) {
    return currentPerspective === "B" ? mirrorCoord(r, c) : [r, c];
  }

  function toCanonical(dr, dc) {
    return currentPerspective === "B" ? mirrorCoord(dr, dc) : [dr, dc];
  }

  function handleDisplayClick(dr, dc) {
    const [r, c] = toCanonical(dr, dc);
    const destKey = `${r},${c}`;
    if (currentLegalByDest.has(destKey)) {
      const variants = currentLegalByDest.get(destKey);
      onMoveTap?.(variants[0], variants);
      return;
    }
    onCellTap?.(r, c);
  }

  cellsEl.addEventListener("click", (e) => {
    const btn = e.target.closest(".board-cell");
    if (!btn) return;
    handleDisplayClick(Number(btn.dataset.dr), Number(btn.dataset.dc));
  });

  previewLayerEl.addEventListener("click", (e) => {
    const marker = e.target.closest(".move-target");
    if (!marker) return;
    handleDisplayClick(Number(marker.dataset.dr), Number(marker.dataset.dc));
  });

  function positionSlot(slot, dr, dc) {
    slot.style.transform = `translate3d(${dc * 100}%, ${dr * 100}%, 0)`;
  }

  function orientSlot(slot, die, isSelected, isGoal, isDisabled) {
    const displayDie = currentPerspective === "B" ? mirrorDie(die) : die;
    const cube = slot.querySelector(".die-cube");
    cube.style.transform = dieToMatrix3d(displayDie);
    slot.classList.toggle("selected", isSelected);
    slot.classList.toggle("on-goal", isGoal);
    slot.classList.toggle("disabled-turn", isDisabled);
  }

  function resetAllDice(state, selectedCoord, perspective) {
    diceLayerEl.innerHTML = "";
    activeSlots = new Map();
    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        const cell = state.board[r][c];
        if (!cell) continue;
        const [dr, dc] = toDisplay(r, c);
        const slot = createDieElement(cell.owner, nextDieUid++);
        positionSlot(slot, dr, dc);
        const isSel = !!(selectedCoord && selectedCoord[0] === r && selectedCoord[1] === c);
        const isGoal = r === targetRowFor(cell.owner);
        const isDisabled = cell.owner !== state.turn;
        orientSlot(slot, cell.die, isSel, isGoal, isDisabled);
        slot.dataset.r = String(r);
        slot.dataset.c = String(c);
        diceLayerEl.appendChild(slot);
        activeSlots.set(`${r},${c}`, { slot, owner: cell.owner });
      }
    }
    lastRenderedSeq = state.seq;
    lastRenderedMode = state.mode;
    lastRenderedPerspective = perspective;
  }

  function syncDiceSmoothly(state, selectedCoord) {
    const lm = state.lastMove;
    const nextSlots = new Map();

    // If a move just happened, move the moved piece node first so CSS transitions animate cleanly
    if (lm && Array.isArray(lm.from) && Array.isArray(lm.to)) {
      const fromKey = `${lm.from[0]},${lm.from[1]}`;
      const toKey = `${lm.to[0]},${lm.to[1]}`;
      const movedEntry = activeSlots.get(fromKey);
      if (movedEntry) {
        activeSlots.delete(fromKey);
        const landed = state.board[lm.to[0]][lm.to[1]];
        if (landed && landed.owner === movedEntry.owner) {
          const [dr, dc] = toDisplay(lm.to[0], lm.to[1]);
          positionSlot(movedEntry.slot, dr, dc);
          const stage = movedEntry.slot.querySelector(".die-stage");
          if (lm.kind === "jump" || lm.kind === "tilt-jump") {
            stage.classList.remove("hop-anim");
            void stage.offsetWidth;
            stage.classList.add("hop-anim");
          }
          movedEntry.slot.dataset.r = String(lm.to[0]);
          movedEntry.slot.dataset.c = String(lm.to[1]);
          nextSlots.set(toKey, movedEntry);
        } else {
          // Moved piece died on arrival (e.g. Battle tie/lose): move briefly to target then fade out
          const [dr, dc] = toDisplay(lm.to[0], lm.to[1]);
          positionSlot(movedEntry.slot, dr, dc);
          movedEntry.slot.classList.add("die-captured");
          setTimeout(() => movedEntry.slot.remove(), 260);
        }
      }
    }

    // Reconcile remaining board squares
    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        const key = `${r},${c}`;
        const cell = state.board[r][c];
        const [dr, dc] = toDisplay(r, c);
        if (!cell) {
          const leftover = activeSlots.get(key);
          if (leftover) {
            activeSlots.delete(key);
            leftover.slot.classList.add("die-captured");
            setTimeout(() => leftover.slot.remove(), 260);
          }
          continue;
        }
        let entry = nextSlots.get(key) || activeSlots.get(key);
        if (entry && entry.owner === cell.owner) {
          activeSlots.delete(key);
        } else {
          if (entry) {
            activeSlots.delete(key);
            entry.slot.remove();
          }
          entry = { slot: createDieElement(cell.owner, nextDieUid++), owner: cell.owner };
          positionSlot(entry.slot, dr, dc);
          diceLayerEl.appendChild(entry.slot);
        }
        const isSel = !!(selectedCoord && selectedCoord[0] === r && selectedCoord[1] === c);
        const isGoal = r === targetRowFor(cell.owner);
        const isDisabled = !state.winner && cell.owner !== state.turn;
        orientSlot(entry.slot, cell.die, isSel, isGoal, isDisabled);
        entry.slot.dataset.r = String(r);
        entry.slot.dataset.c = String(c);
        nextSlots.set(key, entry);
      }
    }

    // Clean any orphaned nodes
    for (const orphan of activeSlots.values()) {
      orphan.slot.classList.add("die-captured");
      setTimeout(() => orphan.slot.remove(), 260);
    }

    activeSlots = nextSlots;
    lastRenderedSeq = state.seq;
  }

  function render({
    state,
    perspective = "W",
    selectedCoord = null,
    legalMoves = [],
    showPreview = true,
  }) {
    currentPerspective = perspective;

    // Group legal moves by destination (tr, tc), sorting highest topValue first
    currentLegalByDest = new Map();
    for (const mv of legalMoves) {
      const k = `${mv.to[0]},${mv.to[1]}`;
      const list = currentLegalByDest.get(k);
      if (list) list.push(mv);
      else currentLegalByDest.set(k, [mv]);
    }
    for (const list of currentLegalByDest.values()) {
      list.sort((a, b) => b.topValue - a.topValue || a.steps.length - b.steps.length);
    }

    // Cell highlights (selected, last move)
    const lm = state.lastMove;
    const lmFrom = lm && lm.from ? `${lm.from[0]},${lm.from[1]}` : null;
    const lmTo = lm && lm.to ? `${lm.to[0]},${lm.to[1]}` : null;

    for (let dr = 0; dr < BOARD_SIZE; dr++) {
      for (let dc = 0; dc < BOARD_SIZE; dc++) {
        const [r, c] = toCanonical(dr, dc);
        const key = `${r},${c}`;
        const cellBtn = cellNodes[dr][dc];
        const hasPiece = Boolean(state.board[r][c]);
        const isSel = Boolean(selectedCoord && selectedCoord[0] === r && selectedCoord[1] === c);
        const isLegal = currentLegalByDest.has(key);

        cellBtn.classList.toggle("cell-selected", isSel);
        cellBtn.classList.toggle("cell-last-from", lmFrom === key);
        cellBtn.classList.toggle("cell-last-to", lmTo === key);
        cellBtn.classList.toggle("cell-legal", isLegal);

        const ariaParts = [`行${r + 1}列${c + 1}`];
        if (hasPiece) {
          ariaParts.push(
            `${state.board[r][c].owner === "W" ? "白" : "黑"}骰${state.board[r][c].die.top}点`
          );
        }
        cellBtn.setAttribute("aria-label", ariaParts.join(" "));
      }
    }

    // Smooth animate on sequential 1-step forward moves, or update selection in place on same seq
    const sameContext =
      lastRenderedPerspective === perspective && lastRenderedMode === state.mode;
    const canAnimateStep =
      sameContext &&
      state.seq === lastRenderedSeq + 1 &&
      lm &&
      lm.type !== "pie-swap";

    if (sameContext && state.seq === lastRenderedSeq && activeSlots.size > 0) {
      for (const [key, entry] of activeSlots.entries()) {
        const [r, c] = key.split(",").map(Number);
        const cell = state.board[r][c];
        if (!cell) continue;
        const isSel = !!(selectedCoord && selectedCoord[0] === r && selectedCoord[1] === c);
        const isGoal = r === targetRowFor(cell.owner);
        const isDisabled = !state.winner && cell.owner !== state.turn;
        entry.slot.classList.toggle("selected", isSel);
        entry.slot.classList.toggle("on-goal", isGoal);
        entry.slot.classList.toggle("disabled-turn", isDisabled);
      }
    } else if (canAnimateStep) {
      syncDiceSmoothly(state, selectedCoord);
    } else {
      resetAllDice(state, selectedCoord, perspective);
    }

    // Render target highlights & point/combat preview overlays
    previewLayerEl.innerHTML = "";
    for (const [destKey, variants] of currentLegalByDest.entries()) {
      const primary = variants[0];
      const [tr, tc] = destKey.split(",").map(Number);
      const [tdr, tdc] = toDisplay(tr, tc);

      const fromCoord = primary.from || selectedCoord;
      let dirArrow = "→";
      if (fromCoord) {
        const [fdr, fdc] = toDisplay(fromCoord[0], fromCoord[1]);
        const ddr = tdr - fdr;
        const ddc = tdc - fdc;
        if (ddr < 0 && ddc === 0) dirArrow = "↑";
        else if (ddr > 0 && ddc === 0) dirArrow = "↓";
        else if (ddc < 0 && ddr === 0) dirArrow = "←";
        else if (ddc > 0 && ddr === 0) dirArrow = "→";
        else if (Math.abs(ddr) >= Math.abs(ddc)) dirArrow = ddr < 0 ? "↑" : "↓";
        else dirArrow = ddc < 0 ? "←" : "→";
      }

      const marker = document.createElement("button");
      marker.type = "button";
      marker.className = "move-target";
      marker.dataset.dr = String(tdr);
      marker.dataset.dc = String(tdc);
      marker.style.left = `${(tdc * 100) / BOARD_SIZE}%`;
      marker.style.top = `${(tdr * 100) / BOARD_SIZE}%`;

      let badgeText = "";
      let toneClass = "tone-roll";

      if (showPreview) {
        if (state.mode === MODES.BATTLE && primary.combat) {
          const outcome = primary.combat.outcome;
          if (outcome === "win") {
            toneClass = "tone-win";
            badgeText = `吃 ${primary.topValue}`;
          } else if (outcome === "tie") {
            toneClass = "tone-tie";
            badgeText = `持 ${primary.topValue}`;
          } else if (outcome === "lose") {
            toneClass = "tone-lose";
            badgeText = `危 ${primary.topValue}`;
          } else {
            badgeText = `${dirArrow}${primary.topValue}`;
          }
        } else if (primary.kind === "jump" || primary.kind === "tilt-jump") {
          toneClass = "tone-jump";
          badgeText = `跳${primary.topValue}`;
        } else {
          badgeText = `${dirArrow}${primary.topValue}`;
        }
        if (variants.length > 1) {
          badgeText += "+";
        }
      }

      marker.classList.add(toneClass);
      marker.innerHTML = badgeText
        ? `<span class="preview-badge">${badgeText}</span>`
        : `<span class="preview-dot"></span>`;
      marker.setAttribute(
        "aria-label",
        `落点 行${tr + 1}列${tc + 1} ${badgeText || "可走"}`
      );
      previewLayerEl.appendChild(marker);
    }
  }

  return { render };
}
