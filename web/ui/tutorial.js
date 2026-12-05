// 4-step visual micro-tutorial explaining 3D rolling, classic jumping, the 6-step parity trap, and battle mode flanking.

const SEEN_KEY = "dittle_tutorial_seen_v1";
const DIE_SIZE = 36;

const PIP_COORDS = {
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
    [30, 24],
    [70, 24],
    [30, 50],
    [70, 50],
    [30, 76],
    [70, 76],
  ],
};

function sharedDefs(prefix) {
  return `
    <defs>
      <linearGradient id="${prefix}wood" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#e3c692"/>
        <stop offset="100%" stop-color="#cda464"/>
      </linearGradient>
      <linearGradient id="${prefix}ivory" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="62%" stop-color="#f8f4ea"/>
        <stop offset="100%" stop-color="#ebe3d3"/>
      </linearGradient>
      <linearGradient id="${prefix}obsidian" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#40444b"/>
        <stop offset="58%" stop-color="#222429"/>
        <stop offset="100%" stop-color="#141518"/>
      </linearGradient>
      <linearGradient id="${prefix}ivoryWin" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="100%" stop-color="#f4fbf7"/>
      </linearGradient>
      <linearGradient id="${prefix}ivoryLose" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="100%" stop-color="#fff5f5"/>
      </linearGradient>
    </defs>
  `;
}

function renderDie(prefix, x, y, face, { tone = "W", opacity = 1 } = {}) {
  const isDark = tone === "B";
  const bodyFill =
    tone === "B"
      ? `url(#${prefix}obsidian)`
      : tone === "win"
        ? `url(#${prefix}ivoryWin)`
        : tone === "lose"
          ? `url(#${prefix}ivoryLose)`
          : `url(#${prefix}ivory)`;
  const stroke =
    tone === "B"
      ? "#14161a"
      : tone === "win"
        ? "#257a52"
        : tone === "lose"
          ? "#c4332f"
          : "#b8a484";
  const strokeWidth = tone === "win" || tone === "lose" ? "1.9" : "1.2";
  const innerStroke = isDark ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.9)";
  const dotColor = isDark ? "#f7f6f2" : "#1c1f24";
  const accentColor = isDark ? "#ef5b4e" : "#cc3326";
  const bevelColor = isDark ? "rgba(0,0,0,0.68)" : "rgba(255,255,255,0.88)";
  const bevelDy = isDark ? -0.5 : 0.55;
  const rBase = face === 1 ? 4.4 : face === 6 ? 2.95 : 3.0;
  const scale = DIE_SIZE / 100;

  const pips = (PIP_COORDS[face] || [])
    .map(([px, py, isOne]) => {
      const cx = (x + px * scale).toFixed(2);
      const cy = (y + py * scale).toFixed(2);
      const cyBevel = (y + py * scale + bevelDy).toFixed(2);
      const fill = isOne ? accentColor : dotColor;
      return `<circle cx="${cx}" cy="${cyBevel}" r="${rBase}" fill="${bevelColor}"/><circle cx="${cx}" cy="${cy}" r="${rBase}" fill="${fill}"/>`;
    })
    .join("");

  const inner = `
    <rect x="${x + 1}" y="${y + 2.5}" width="${DIE_SIZE}" height="${DIE_SIZE}" rx="7.5" fill="rgba(42,26,8,0.16)"/>
    <rect data-tut-die="1" x="${x}" y="${y}" width="${DIE_SIZE}" height="${DIE_SIZE}" rx="7.5" fill="${bodyFill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>
    <rect x="${x + 1.2}" y="${y + 1.2}" width="${DIE_SIZE - 2.4}" height="${DIE_SIZE - 2.4}" rx="6.4" fill="none" stroke="${innerStroke}" stroke-width="1"/>
    ${pips}
  `;

  return opacity !== 1 ? `<g opacity="${opacity}">${inner}</g>` : inner;
}

function renderCaptureCross(x, y) {
  return `<path d="M${x + 11} ${y + 11}l14 14M${x + 25} ${y + 11}l-14 14" fill="none" stroke="#c4332f" stroke-width="2.2" stroke-linecap="round"/>`;
}

function renderPreviewPill(cx, cy, text, tone = "normal") {
  const w = 30;
  const h = 20;
  const x = cx - w / 2;
  const y = cy - h / 2;
  const fill = tone === "jump" ? "#356085" : "#ffffff";
  const stroke = tone === "active" ? "#356085" : tone === "jump" ? "none" : "#c8bba4";
  const strokeWidth = tone === "active" ? "1.3" : tone === "jump" ? "0" : "1";
  const textFill = tone === "jump" ? "#ffffff" : tone === "active" ? "#284b6a" : "#22262c";
  return `
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5.5" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>
    <text x="${cx}" y="${cy + 4.2}" text-anchor="middle" font-size="11.5" font-weight="750" fill="${textFill}">${text}</text>
  `;
}

const STEPS = [
  {
    title: "1. 翻滚决定朝上点数",
    body: "只能向「前 / 左 / 右」推倒一格，不能后退或斜走。选中骰子后，棋盘会按移动方向标出翻过去的新点数（如 ↑3、←2、→5），无需硬背三维空间！",
    svg: `<svg viewBox="0 0 320 168" class="tut-illus" aria-hidden="true">
      ${sharedDefs("s1-")}
      <!-- Left 3x2 Hon-Kaya mini board -->
      <rect x="13" y="25" width="154" height="106" rx="9" fill="url(#s1-wood)" stroke="rgba(96,58,16,0.38)" stroke-width="1.2"/>
      <rect x="18" y="30" width="144" height="96" rx="2" fill="none" stroke="rgba(38,22,6,0.52)" stroke-width="1.2"/>
      <line x1="66" y1="30" x2="66" y2="126" stroke="rgba(42,24,6,0.34)" stroke-width="1"/>
      <line x1="114" y1="30" x2="114" y2="126" stroke="rgba(42,24,6,0.34)" stroke-width="1"/>
      <line x1="18" y1="78" x2="162" y2="78" stroke="rgba(42,24,6,0.34)" stroke-width="1"/>

      <!-- Legal preview cells + selected cell -->
      <rect x="66.5" y="30.5" width="47" height="47" fill="rgba(255,253,248,0.28)"/>
      ${renderPreviewPill(90, 54, "↑3")}

      <rect x="18.5" y="78.5" width="47" height="47" fill="rgba(255,253,248,0.28)"/>
      ${renderPreviewPill(42, 102, "←2")}

      <rect x="66.7" y="78.7" width="46.6" height="46.6" fill="rgba(255,252,242,0.34)" stroke="rgba(34,38,44,0.55)" stroke-width="1.4"/>
      ${renderDie("s1-", 72, 84, 6)}

      <rect x="114.7" y="78.7" width="46.6" height="46.6" fill="rgba(53,96,133,0.14)" stroke="#356085" stroke-width="1.3" stroke-dasharray="3.5 2.5"/>
      ${renderPreviewPill(138, 102, "→5", "active")}

      <!-- Curved roll arrow -->
      <path d="M176 92 Q206 68 235 88" fill="none" stroke="#3b4a59" stroke-width="2.2" stroke-linecap="round"/>
      <path d="M229 81l7 8-10 1" fill="none" stroke="#3b4a59" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="206" y="65" text-anchor="middle" font-size="11.5" font-weight="700" fill="#4b515a">右翻 90°</text>

      <!-- Right single Hon-Kaya target cell -->
      <rect x="239" y="57" width="58" height="58" rx="9" fill="url(#s1-wood)" stroke="rgba(96,58,16,0.38)" stroke-width="1.2"/>
      <rect x="244" y="62" width="48" height="48" rx="2" fill="rgba(53,96,133,0.08)" stroke="rgba(38,22,6,0.52)" stroke-width="1.2"/>
      ${renderDie("s1-", 250, 68, 5)}

      <text x="90" y="150" text-anchor="middle" font-size="11" font-weight="600" fill="#636871">选中后自动标出新点数</text>
      <text x="268" y="134" text-anchor="middle" font-size="11" font-weight="650" fill="#356085">顶面翻为 5</text>
    </svg>`,
  },
  {
    title: "2. 经典模式可借跳，点数不变",
    body: "前后左右紧挨着任何骰子（自己或对手都可以）时，可以直线飞跳到后面空位。借跳「不改变朝上点数」，而且能先翻滚一格再连续借跳！",
    svg: `<svg viewBox="0 0 320 168" class="tut-illus" aria-hidden="true">
      ${sharedDefs("s2-")}
      <!-- Centered 5x1 Hon-Kaya wooden strip -->
      <rect x="34" y="70" width="252" height="60" rx="9" fill="url(#s2-wood)" stroke="rgba(96,58,16,0.38)" stroke-width="1.2"/>
      <rect x="40" y="76" width="240" height="48" rx="2" fill="none" stroke="rgba(38,22,6,0.52)" stroke-width="1.2"/>
      <line x1="88" y1="76" x2="88" y2="124" stroke="rgba(42,24,6,0.34)" stroke-width="1"/>
      <line x1="136" y1="76" x2="136" y2="124" stroke="rgba(42,24,6,0.34)" stroke-width="1"/>
      <line x1="184" y1="76" x2="184" y2="124" stroke="rgba(42,24,6,0.34)" stroke-width="1"/>
      <line x1="232" y1="76" x2="232" y2="124" stroke="rgba(42,24,6,0.34)" stroke-width="1"/>

      <!-- Origin (white 6, subtle ghost), Enemy bridge (black 3), Mid jump pill, Ally bridge (white 4), Landed (white 6) -->
      <rect x="40.5" y="76.5" width="47" height="47" fill="rgba(255,253,248,0.18)"/>
      ${renderDie("s2-", 46, 82, 6, { opacity: 0.7 })}
      ${renderDie("s2-", 94, 82, 3, { tone: "B" })}

      <rect x="136.7" y="76.7" width="46.6" height="46.6" fill="rgba(53,96,133,0.14)" stroke="rgba(53,96,133,0.52)" stroke-width="1.2"/>
      ${renderPreviewPill(160, 100, "跳6", "jump")}

      ${renderDie("s2-", 190, 82, 4)}

      <rect x="232.7" y="76.7" width="46.6" height="46.6" fill="rgba(53,96,133,0.14)" stroke="rgba(53,96,133,0.52)" stroke-width="1.2"/>
      ${renderDie("s2-", 238, 82, 6)}

      <!-- Overhead jump arcs -->
      <path d="M64 74 Q112 26 156 72" fill="none" stroke="#356085" stroke-width="2" stroke-dasharray="4 3.2" stroke-linecap="round"/>
      <path d="M150 66l7 7-10-1" fill="none" stroke="#356085" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="112" y="36" text-anchor="middle" font-size="11" font-weight="700" fill="#356085">借敌跳</text>

      <path d="M164 72 Q208 26 254 74" fill="none" stroke="#356085" stroke-width="2" stroke-dasharray="4 3.2" stroke-linecap="round"/>
      <path d="M248 67l7 7-10-1" fill="none" stroke="#356085" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="208" y="36" text-anchor="middle" font-size="11" font-weight="700" fill="#356085">借己连跳</text>

      <text x="160" y="151" text-anchor="middle" font-size="11" font-weight="600" fill="#636871">敌我骰子皆可作桥 · 借跳不改变朝上点数</text>
    </svg>`,
  },
  {
    title: "3. 避开“直线 6 步拿 1 分”陷阱",
    body: "初始朝上 6 点如果傻傻直走 6 步到对面底线，顶面刚好翻成 1 点！想拿高分记得拐弯改奇偶，或借同伴搭桥飞跳冲线。",
    svg: `<svg viewBox="0 0 320 168" class="tut-illus" aria-hidden="true">
      ${sharedDefs("s3-")}
      <!-- Top Trap Card -->
      <rect x="8" y="6" width="304" height="74" rx="11" fill="#fef7f7" stroke="#f2cccc" stroke-width="1.2"/>
      <text x="18" y="22" font-size="11.5" font-weight="700" fill="#c4332f">直走 6 步冲线</text>
      <rect x="224" y="10" width="78" height="18" rx="9" fill="#fee2e2"/>
      <text x="263" y="22.5" text-anchor="middle" font-size="10.5" font-weight="700" fill="#c4332f">终局仅 1 分</text>

      ${renderDie("s3-", 20, 34, 6)}
      <text x="160" y="47" text-anchor="middle" font-size="10.8" font-weight="700" fill="#a84442">直翻：3 → 1 → 4 → 6 → 3</text>
      <path d="M68 57H252" fill="none" stroke="#d88e8e" stroke-width="1.6" stroke-linecap="round"/>
      <path d="M246 53l6 4-6 4" fill="none" stroke="#d88e8e" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="92" cy="57" r="2" fill="#d88e8e"/>
      <circle cx="126" cy="57" r="2" fill="#d88e8e"/>
      <circle cx="160" cy="57" r="2" fill="#d88e8e"/>
      <circle cx="194" cy="57" r="2" fill="#d88e8e"/>
      <circle cx="228" cy="57" r="2" fill="#d88e8e"/>
      ${renderDie("s3-", 264, 34, 1, { tone: "lose" })}

      <!-- Bottom Strategy Card -->
      <rect x="8" y="88" width="304" height="74" rx="11" fill="#f3faf6" stroke="#c0e2cd" stroke-width="1.2"/>
      <text x="18" y="104" font-size="11.5" font-weight="700" fill="#257a52">拐弯 / 借跳变向</text>
      <rect x="224" y="92" width="78" height="18" rx="9" fill="#dcfce7"/>
      <text x="263" y="104.5" text-anchor="middle" font-size="10.5" font-weight="700" fill="#257a52">稳拿 5~6 分</text>

      ${renderDie("s3-", 20, 116, 6)}
      <path d="M66 135 Q138 113 208 135" fill="none" stroke="#257a52" stroke-width="1.9" stroke-dasharray="4 3" stroke-linecap="round"/>
      <path d="M202 129l7 6-9 2" fill="none" stroke="#257a52" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="138" y="151" text-anchor="middle" font-size="10.8" font-weight="700" fill="#257a52">拐弯改奇偶 / 借跳保点</text>
      ${renderDie("s3-", 220, 116, 5, { tone: "win" })}
      ${renderDie("s3-", 264, 116, 6, { tone: "win" })}
    </svg>`,
  },
  {
    title: "4. 战斗模式：禁跳、碰撞与 2v1 夹击",
    body: "「战斗对决」全程禁跳，只能单步翻滚。落点紧贴敌骰即比大小（大吃小、同点相持）；多枚己骰同时贴敌则点数相加夹击吃子！率先存活冲到底线或吃光对手即胜。",
    svg: `<svg viewBox="0 0 320 168" class="tut-illus" aria-hidden="true">
      ${sharedDefs("s4-")}
      <!-- Top Card: 1v1 clash -->
      <rect x="8" y="6" width="304" height="74" rx="11" fill="#faf8f3" stroke="#e3dac7" stroke-width="1.2"/>
      <text x="18" y="22" font-size="11.5" font-weight="700" fill="#22262c">1v1 贴身比点（禁借跳）</text>
      <rect x="208" y="10" width="94" height="18" rx="9" fill="#e8eff6"/>
      <text x="255" y="22.5" text-anchor="middle" font-size="10.2" font-weight="700" fill="#284b6a">大吃小 · 同点相持</text>

      <!-- Left half: 5 > 3 capture -->
      ${renderDie("s4-", 18, 34, 5, { tone: "win" })}
      <text x="66" y="57" text-anchor="middle" font-size="15" font-weight="800" fill="#257a52">&gt;</text>
      ${renderDie("s4-", 78, 34, 3, { tone: "B", opacity: 0.66 })}
      ${renderCaptureCross(78, 34)}
      <rect x="120" y="43" width="28" height="18" rx="9" fill="#dcfce7"/>
      <text x="134" y="55.5" text-anchor="middle" font-size="9.8" font-weight="700" fill="#257a52">吃子</text>

      <!-- Divider -->
      <line x1="160" y1="34" x2="160" y2="70" stroke="rgba(34,38,44,0.14)" stroke-width="1" stroke-dasharray="3 2.5"/>

      <!-- Right half: 4 = 4 tie standoff -->
      ${renderDie("s4-", 172, 34, 4)}
      <text x="220" y="57" text-anchor="middle" font-size="15" font-weight="800" fill="#b57214">=</text>
      ${renderDie("s4-", 232, 34, 4, { tone: "B" })}
      <rect x="274" y="43" width="28" height="18" rx="9" fill="#fef3c7"/>
      <text x="288" y="55.5" text-anchor="middle" font-size="9.8" font-weight="700" fill="#b57214">相持</text>

      <!-- Bottom Card: 2v1 flanking -->
      <rect x="8" y="88" width="304" height="74" rx="11" fill="#f3faf6" stroke="#c0e2cd" stroke-width="1.2"/>
      <text x="18" y="104" font-size="11.5" font-weight="700" fill="#257a52">2v1 夹击吃子</text>
      <rect x="208" y="92" width="94" height="18" rx="9" fill="#dcfce7"/>
      <text x="255" y="104.5" text-anchor="middle" font-size="10.2" font-weight="700" fill="#257a52">合击 3+4=7 &gt; 6</text>

      <!-- 3-cell mini Hon-Kaya wooden strip -->
      <rect x="18" y="111" width="148" height="46" rx="7" fill="url(#s4-wood)" stroke="rgba(96,58,16,0.36)" stroke-width="1.1"/>
      <rect x="23" y="113" width="138" height="42" rx="2" fill="none" stroke="rgba(38,22,6,0.5)" stroke-width="1.1"/>
      <line x1="69" y1="113" x2="69" y2="155" stroke="rgba(42,24,6,0.34)" stroke-width="1"/>
      <line x1="115" y1="113" x2="115" y2="155" stroke="rgba(42,24,6,0.34)" stroke-width="1"/>
      ${renderDie("s4-", 28, 116, 3, { tone: "win" })}
      ${renderDie("s4-", 74, 116, 6, { tone: "B", opacity: 0.66 })}
      ${renderCaptureCross(74, 116)}
      ${renderDie("s4-", 120, 116, 4, { tone: "win" })}

      <!-- Right summary callout -->
      <text x="239" y="129" text-anchor="middle" font-size="11" font-weight="700" fill="#257a52">两侧紧贴 · 点数相加</text>
      <rect x="181" y="136" width="116" height="19" rx="9.5" fill="#257a52"/>
      <text x="239" y="149" text-anchor="middle" font-size="10.5" font-weight="700" fill="#ffffff">3 + 4 = 7 吃掉黑 6</text>
    </svg>`,
  },
];

export function shouldAutoShowTutorial() {
  try {
    return localStorage.getItem(SEEN_KEY) !== "1";
  } catch {
    return false;
  }
}

export function markTutorialSeen() {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    // Ignore storage errors
  }
}

export function mountTutorial(container, options = {}) {
  let stepIndex = 0;

  const overlay = document.createElement("div");
  overlay.className = "modal-backdrop";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.innerHTML = `
    <div class="modal-card tutorial-card">
      <div class="modal-header">
        <span class="badge-pill">30秒上手指南</span>
        <button type="button" class="ghost-btn tut-skip">跳过</button>
      </div>
      <div class="tut-body">
        ${STEPS.map(
          (step, i) => `
            <section class="tut-step${i === 0 ? "" : " is-inactive"}" data-step="${i}" aria-hidden="${i === 0 ? "false" : "true"}"${i === 0 ? "" : " inert"}>
              <h3 class="tut-title">${step.title}</h3>
              <div class="tut-visual">${step.svg}</div>
              <p class="tut-text">${step.body}</p>
            </section>
          `
        ).join("")}
      </div>
      <div class="modal-footer tut-footer">
        <div class="tut-dots"></div>
        <div class="tut-actions">
          <button type="button" class="secondary-btn tut-prev">上一步</button>
          <button type="button" class="primary-btn tut-next">下一步</button>
        </div>
      </div>
    </div>
  `;

  const stepEls = Array.from(overlay.querySelectorAll(".tut-step"));
  const dotsEl = overlay.querySelector(".tut-dots");
  const prevBtn = overlay.querySelector(".tut-prev");
  const nextBtn = overlay.querySelector(".tut-next");
  const skipBtn = overlay.querySelector(".tut-skip");

  function close() {
    markTutorialSeen();
    overlay.remove();
    options.onClose?.();
  }

  function render() {
    stepEls.forEach((elStep, i) => {
      const active = i === stepIndex;
      elStep.classList.toggle("is-inactive", !active);
      elStep.setAttribute("aria-hidden", String(!active));
      elStep.inert = !active;
    });
    dotsEl.innerHTML = STEPS.map(
      (_, i) => `<span class="tut-dot${i === stepIndex ? " active" : ""}"></span>`
    ).join("");
    prevBtn.disabled = stepIndex === 0;
    nextBtn.textContent = stepIndex === STEPS.length - 1 ? "开始玩" : "下一步";
  }

  prevBtn.addEventListener("click", () => {
    if (stepIndex > 0) {
      stepIndex--;
      render();
    }
  });
  nextBtn.addEventListener("click", () => {
    if (stepIndex < STEPS.length - 1) {
      stepIndex++;
      render();
    } else {
      close();
    }
  });
  skipBtn.addEventListener("click", close);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });

  render();
  container.appendChild(overlay);
  return close;
}
