// 3-step visual micro-tutorial explaining 3D rolling, classic jumping, and the 6-step parity trap.

const SEEN_KEY = "dittle_tutorial_seen_v1";

const STEPS = [
  {
    title: "1. 翻滚决定朝上点数",
    body: "只能向「前 / 左 / 右」推倒一格，不能后退或斜走。选中骰子后，棋盘会按移动方向标出翻过去的新点数（如 ↑3、←2、→5），无需硬背三维空间！",
    svg: `<svg viewBox="0 0 260 110" class="tut-illus" aria-hidden="true">
      <rect x="24" y="25" width="60" height="60" rx="12" fill="#ffffff" stroke="#c8c2b6" stroke-width="2"/>
      <circle cx="42" cy="43" r="4.2" fill="#22262c"/><circle cx="66" cy="43" r="4.2" fill="#22262c"/>
      <circle cx="42" cy="55" r="4.2" fill="#22262c"/><circle cx="66" cy="55" r="4.2" fill="#22262c"/>
      <circle cx="42" cy="67" r="4.2" fill="#22262c"/><circle cx="66" cy="67" r="4.2" fill="#22262c"/>
      <path d="M98 55h46m0 0l-9-8m9 8l-9 8" fill="none" stroke="#3b4a59" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="121" y="40" text-anchor="middle" font-size="12" font-weight="700" fill="#636871">右翻 90°</text>
      <rect x="160" y="25" width="60" height="60" rx="12" fill="#f0dbb4" stroke="#356085" stroke-width="2" stroke-dasharray="5 3"/>
      <rect x="172" y="42" width="36" height="26" rx="6" fill="#ffffff" stroke="#b9a88a" stroke-width="1"/>
      <text x="190" y="60" text-anchor="middle" font-size="13.5" font-weight="700" fill="#22262c">→5</text>
    </svg>`,
  },
  {
    title: "2. 经典模式可借跳，点数不变",
    body: "前后左右紧挨着任何骰子（自己或对手都可以）时，可以直线飞跳到后面空位。借跳「不改变朝上点数」，而且能先翻滚一格再连续借跳！",
    svg: `<svg viewBox="0 0 260 110" class="tut-illus" aria-hidden="true">
      <rect x="18" y="34" width="46" height="46" rx="10" fill="#ffffff" stroke="#c8c2b6" stroke-width="2"/>
      <text x="41" y="63" text-anchor="middle" font-size="20" font-weight="800" fill="#22262c">6</text>
      <rect x="107" y="40" width="46" height="46" rx="10" fill="#2b2d30" stroke="#45484f" stroke-width="2"/>
      <text x="130" y="69" text-anchor="middle" font-size="18" font-weight="800" fill="#f7f6f2">3</text>
      <path d="M52 30 Q130 2 204 34" fill="none" stroke="#356085" stroke-width="2.4" stroke-dasharray="5 4" stroke-linecap="round"/>
      <path d="M198 26l8 9-12 1" fill="none" stroke="#356085" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="194" y="34" width="48" height="48" rx="10" fill="#f0dbb4" stroke="#356085" stroke-width="2"/>
      <rect x="200" y="46" width="36" height="24" rx="6" fill="#356085"/>
      <text x="218" y="62.5" text-anchor="middle" font-size="13" font-weight="700" fill="#ffffff">跳6</text>
    </svg>`,
  },
  {
    title: "3. 避开“直线 6 步拿 1 分”陷阱",
    body: "初始朝上 6 点如果傻傻直走 6 步到对面底线，顶面刚好翻成 1 点！想拿高分记得拐弯改奇偶，或借同伴搭桥飞跳。若选「战斗对决」，则会禁跳比大小拼合击。",
    svg: `<svg viewBox="0 0 320 138" class="tut-illus" aria-hidden="true">
      <rect x="8" y="6" width="304" height="58" rx="10" fill="#fef6f6" stroke="#f2c6c6" stroke-width="1.2"/>
      <text x="18" y="22" font-size="11.5" font-weight="700" fill="#c4332f">直走 6 步冲线</text>
      <rect x="220" y="10" width="82" height="17" rx="8.5" fill="#fee2e2"/>
      <text x="261" y="22" text-anchor="middle" font-size="10.5" font-weight="700" fill="#c4332f">终局仅 1 分</text>

      <rect x="23" y="34" width="22" height="20" rx="5" fill="#ffffff" stroke="#e8c8c8" stroke-width="1"/>
      <text x="34" y="48" text-anchor="middle" font-size="12" font-weight="700" fill="#5e2a2a">6</text>
      <path d="M49 44h10m-3-3l3 3-3 3" fill="none" stroke="#d68888" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="65" y="34" width="22" height="20" rx="5" fill="#ffffff" stroke="#e8c8c8" stroke-width="1"/>
      <text x="76" y="48" text-anchor="middle" font-size="12" font-weight="700" fill="#5e2a2a">3</text>
      <path d="M91 44h10m-3-3l3 3-3 3" fill="none" stroke="#d68888" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="107" y="34" width="22" height="20" rx="5" fill="#ffffff" stroke="#e8c8c8" stroke-width="1"/>
      <text x="118" y="48" text-anchor="middle" font-size="12" font-weight="700" fill="#5e2a2a">1</text>
      <path d="M133 44h10m-3-3l3 3-3 3" fill="none" stroke="#d68888" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="149" y="34" width="22" height="20" rx="5" fill="#ffffff" stroke="#e8c8c8" stroke-width="1"/>
      <text x="160" y="48" text-anchor="middle" font-size="12" font-weight="700" fill="#5e2a2a">4</text>
      <path d="M175 44h10m-3-3l3 3-3 3" fill="none" stroke="#d68888" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="191" y="34" width="22" height="20" rx="5" fill="#ffffff" stroke="#e8c8c8" stroke-width="1"/>
      <text x="202" y="48" text-anchor="middle" font-size="12" font-weight="700" fill="#5e2a2a">6</text>
      <path d="M217 44h10m-3-3l3 3-3 3" fill="none" stroke="#d68888" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="233" y="34" width="22" height="20" rx="5" fill="#ffffff" stroke="#e8c8c8" stroke-width="1"/>
      <text x="244" y="48" text-anchor="middle" font-size="12" font-weight="700" fill="#5e2a2a">3</text>
      <path d="M259 44h10m-3-3l3 3-3 3" fill="none" stroke="#d68888" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="275" y="34" width="22" height="20" rx="5" fill="#c4332f"/>
      <text x="286" y="48" text-anchor="middle" font-size="12.5" font-weight="800" fill="#ffffff">1</text>

      <rect x="8" y="72" width="304" height="58" rx="10" fill="#f3faf6" stroke="#bde0cb" stroke-width="1.2"/>
      <text x="18" y="88" font-size="11.5" font-weight="700" fill="#257a52">拐弯 / 借跳变向</text>
      <rect x="220" y="76" width="82" height="17" rx="8.5" fill="#dcfce7"/>
      <text x="261" y="88" text-anchor="middle" font-size="10.5" font-weight="700" fill="#257a52">稳拿 5~6 分</text>

      <rect x="23" y="99" width="24" height="22" rx="5" fill="#ffffff" stroke="#b6d8c3" stroke-width="1"/>
      <text x="35" y="114" text-anchor="middle" font-size="12.5" font-weight="700" fill="#22262c">6</text>
      <path d="M55 110 Q136 92 214 110" fill="none" stroke="#257a52" stroke-width="1.8" stroke-dasharray="4 3" stroke-linecap="round"/>
      <path d="M208 106l6 4-6 4" fill="none" stroke="#257a52" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="135" y="118" text-anchor="middle" font-size="11" font-weight="600" fill="#257a52">改变旋转轴与奇偶</text>
      <rect x="222" y="99" width="24" height="22" rx="5" fill="#257a52"/>
      <text x="234" y="114" text-anchor="middle" font-size="12.5" font-weight="800" fill="#ffffff">5</text>
      <rect x="256" y="99" width="24" height="22" rx="5" fill="#257a52"/>
      <text x="268" y="114" text-anchor="middle" font-size="12.5" font-weight="800" fill="#ffffff">6</text>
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
      <div class="tut-body"></div>
      <div class="modal-footer tut-footer">
        <div class="tut-dots"></div>
        <div class="tut-actions">
          <button type="button" class="secondary-btn tut-prev">上一步</button>
          <button type="button" class="primary-btn tut-next">下一步</button>
        </div>
      </div>
    </div>
  `;

  const bodyEl = overlay.querySelector(".tut-body");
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
    const step = STEPS[stepIndex];
    bodyEl.innerHTML = `
      <h3 class="tut-title">${step.title}</h3>
      <div class="tut-visual">${step.svg}</div>
      <p class="tut-text">${step.body}</p>
    `;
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
