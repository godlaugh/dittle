import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const BASE_URL = "http://127.0.0.1:18140";
const CHROMIUM_EXEC = "/home/admin/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome";
const SHOTS_DIR = "/home/admin/aistudio/dittle/qa-shots";

fs.mkdirSync(SHOTS_DIR, { recursive: true });

function attachErrorCollector(page, label, errors) {
  page.on("pageerror", (err) => errors.push(`${label} pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push(`${label} console.error: ${msg.text()}`);
    }
  });
}

async function assertNoOverflow(page, label, checkVerticalFit = false) {
  const dims = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
    sh: document.documentElement.scrollHeight,
    ch: document.documentElement.clientHeight,
  }));
  assert.ok(dims.sw <= dims.cw, `${label} horizontal overflow: scrollWidth=${dims.sw} > clientWidth=${dims.cw}`);
  if (checkVerticalFit) {
    assert.ok(dims.sh <= dims.ch + 2, `${label} vertical scroll overflow: scrollHeight=${dims.sh} > clientHeight=${dims.ch}`);
  }
}

async function run() {
  const browser = await chromium.launch({
    executablePath: CHROMIUM_EXEC,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  const errors = [];

  try {
    // 1) Viewport layout audit (375x667, 390x844, 1440x900)
    for (const vp of [
      { width: 375, height: 667, portraitFit: true },
      { width: 390, height: 844, portraitFit: true },
      { width: 1440, height: 900, portraitFit: false },
    ]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const p = await ctx.newPage();
      attachErrorCollector(p, `vp-${vp.width}x${vp.height}`, errors);
      await p.goto(BASE_URL, { waitUntil: "networkidle" });
      await assertNoOverflow(p, `Lobby ${vp.width}x${vp.height}`, false);

      const measureLobby = () =>
        p.evaluate(() => ({
          cardHeight: document.querySelector(".play-card").getBoundingClientRect().height,
          heroTop: document.querySelector(".lobby-hero").getBoundingClientRect().top,
        }));

      const mOnline = await measureLobby();
      if (vp.width === 390) {
        await p.screenshot({ path: path.join(SHOTS_DIR, "00-lobby.png") });
      }

      await p.click("#tab-ai");
      await p.waitForSelector("#panel-ai:not(.is-inactive)");
      await p.waitForTimeout(180);
      const mAi = await measureLobby();
      if (vp.width === 390) {
        await p.screenshot({ path: path.join(SHOTS_DIR, "00b-lobby-ai.png") });
      }

      await p.click("#tab-pass");
      await p.waitForSelector("#panel-pass:not(.is-inactive)");
      await p.waitForTimeout(180);
      const mPass = await measureLobby();
      if (vp.width === 390) {
        await p.screenshot({ path: path.join(SHOTS_DIR, "00c-lobby-pass.png") });
      }

      assert.ok(
        Math.abs(mAi.cardHeight - mOnline.cardHeight) <= 0.5,
        `Lobby ${vp.width}x${vp.height} play-card height shifted on AI tab: ${mOnline.cardHeight} -> ${mAi.cardHeight}`
      );
      assert.ok(
        Math.abs(mPass.cardHeight - mOnline.cardHeight) <= 0.5,
        `Lobby ${vp.width}x${vp.height} play-card height shifted on Pass tab: ${mOnline.cardHeight} -> ${mPass.cardHeight}`
      );
      assert.ok(
        Math.abs(mAi.heroTop - mOnline.heroTop) <= 0.5,
        `Lobby ${vp.width}x${vp.height} hero top shifted on AI tab: ${mOnline.heroTop} -> ${mAi.heroTop}`
      );
      assert.ok(
        Math.abs(mPass.heroTop - mOnline.heroTop) <= 0.5,
        `Lobby ${vp.width}x${vp.height} hero top shifted on Pass tab: ${mOnline.heroTop} -> ${mPass.heroTop}`
      );

      if (vp.width === 390) {
        await p.click("#btn-lobby-settings");
        await p.waitForSelector("#modal-settings:not(.hidden)");
        await p.screenshot({ path: path.join(SHOTS_DIR, "00d-settings.png") });
        await p.click("#btn-settings-close");
        await p.waitForSelector("#modal-settings", { state: "hidden" });
      }

      if (vp.width === 375 || vp.width === 390) {
        await p.click("#btn-lobby-help");
        await p.waitForSelector(".tutorial-card");

        const tutMetrics = [];
        const expectedDieCounts = [2, 4, 5, 7];
        for (let idx = 0; idx < expectedDieCounts.length; idx++) {
          if (idx > 0) {
            await p.click(".tut-next");
          }
          await p.waitForSelector(`.tut-step[data-step="${idx}"]:not(.is-inactive)`);
          await p.waitForTimeout(180);
          const m = await p.evaluate((stepIdx) => {
            const card = document.querySelector(".tutorial-card").getBoundingClientRect();
            const vis = document
              .querySelector(`.tut-step[data-step="${stepIdx}"] .tut-visual`)
              .getBoundingClientRect();
            const dice = Array.from(
              document.querySelectorAll(`.tut-step[data-step="${stepIdx}"] [data-tut-die]`)
            ).map((node) => {
              const r = node.getBoundingClientRect();
              return { w: r.width, h: r.height };
            });
            return { cardHeight: card.height, visualHeight: vis.height, dice };
          }, idx);
          assert.equal(
            m.dice.length,
            expectedDieCounts[idx],
            `Tutorial ${vp.width}x${vp.height} step ${idx + 1} expected ${expectedDieCounts[idx]} dice, got ${m.dice.length}`
          );
          tutMetrics.push(m);
          if (vp.width === 390) {
            await p.screenshot({ path: path.join(SHOTS_DIR, `0${6 + idx}-tutorial-step${idx + 1}.png`) });
          }
        }

        const baseCardH = tutMetrics[0].cardHeight;
        const baseVisH = tutMetrics[0].visualHeight;
        const baseDieW = tutMetrics[0].dice[0].w;
        const baseDieH = tutMetrics[0].dice[0].h;
        for (let idx = 0; idx < tutMetrics.length; idx++) {
          const m = tutMetrics[idx];
          assert.ok(
            Math.abs(m.cardHeight - baseCardH) <= 0.5,
            `Tutorial ${vp.width}x${vp.height} modal height jitter at step ${idx + 1}: ${baseCardH} vs ${m.cardHeight}`
          );
          assert.ok(
            Math.abs(m.visualHeight - baseVisH) <= 0.5,
            `Tutorial ${vp.width}x${vp.height} visual box height jitter at step ${idx + 1}: ${baseVisH} vs ${m.visualHeight}`
          );
          for (const d of m.dice) {
            assert.ok(
              Math.abs(d.w - d.h) <= 0.5,
              `Tutorial ${vp.width}x${vp.height} step ${idx + 1} die not square: ${d.w}x${d.h}`
            );
            assert.ok(
              Math.abs(d.w - baseDieW) <= 0.5 && Math.abs(d.h - baseDieH) <= 0.5,
              `Tutorial ${vp.width}x${vp.height} step ${idx + 1} die size mismatch: expected ${baseDieW}x${baseDieH}, got ${d.w}x${d.h}`
            );
          }
        }

        await p.click(".tut-skip");
        await p.waitForSelector(".tutorial-card", { state: "detached" });
        await p.waitForSelector("#help-new-dot", { state: "hidden" });
      }

      await p.click("#tab-pass");
      await p.click("#btn-pass-play");
      await p.waitForSelector("#view-game:not(.hidden)");
      await assertNoOverflow(p, `Game ${vp.width}x${vp.height}`, vp.portraitFit);
      await ctx.close();
    }

    // 2) Dual-Phone Live Multiplayer E2E (390x844 Host & Guest)
    const hostCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const guestCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const hostPage = await hostCtx.newPage();
    const guestPage = await guestCtx.newPage();
    attachErrorCollector(hostPage, "Host", errors);
    attachErrorCollector(guestPage, "Guest", errors);

    await hostPage.goto(BASE_URL, { waitUntil: "networkidle" });
    await hostPage.click("#btn-create-room");
    await hostPage.waitForSelector("#modal-qr:not(.hidden)");

    const roomCode = (await hostPage.textContent("#qr-room-code")).trim();
    assert.match(roomCode, /^\d{4}$/, `Invalid 4-digit room code: ${roomCode}`);

    const qrBox = await hostPage.locator("#qr-svg-box svg").boundingBox();
    assert.ok(qrBox && qrBox.width > 100 && qrBox.height > 100, "QR SVG missing or too small");
    await hostPage.screenshot({ path: path.join(SHOTS_DIR, "01-lobby-qr.png") });

    // Guest joins by QR link
    await guestPage.goto(`${BASE_URL}/?room=${roomCode}`, { waitUntil: "networkidle" });
    await guestPage.waitForFunction(() => {
      const txt = document.querySelector("#lbl-net-text")?.textContent?.trim();
      return txt === "内网直连" || txt === "稳定中继";
    });
    await hostPage.waitForFunction(() => {
      const txt = document.querySelector("#lbl-net-text")?.textContent?.trim();
      return txt === "内网直连" || txt === "稳定中继";
    });

    // Host closes QR modal and makes opening move (6,3)->(5,3)
    await hostPage.click("#btn-qr-go");
    await hostPage.waitForSelector("#modal-qr", { state: "hidden" });
    await hostPage.click('.board-cell[data-dr="6"][data-dc="3"]');
    await hostPage.waitForSelector('.move-target[data-dr="5"][data-dc="3"]');
    const hostBadge = (await hostPage.textContent('.move-target[data-dr="5"][data-dc="3"] .preview-badge')).trim();
    assert.equal(hostBadge, "↑3", `Expected preview badge ↑3, got ${hostBadge}`);
    await hostPage.screenshot({ path: path.join(SHOTS_DIR, "02-host-classic-preview.png") });

    await hostPage.click('.move-target[data-dr="5"][data-dc="3"]');
    await hostPage.waitForSelector('.die-slot[data-r="5"][data-c="3"]');

    // Guest receives mirrored move & plays Black bottom-center die (display 6,3 -> canonical 0,3 -> 1,3)
    await guestPage.waitForSelector('.die-slot[data-r="5"][data-c="3"]');
    await guestPage.waitForSelector('#turn-badge-self:not(.hidden)');
    await guestPage.click('.board-cell[data-dr="6"][data-dc="3"]');
    await guestPage.waitForSelector('.move-target[data-dr="5"][data-dc="3"]');
    await guestPage.click('.move-target[data-dr="5"][data-dc="3"]');

    // Host receives Guest move & gets turn back
    await hostPage.waitForSelector('.die-slot[data-r="1"][data-c="3"]');
    await hostPage.waitForSelector('#turn-badge-self:not(.hidden)');

    // Guest sends Emote -> Host displays it
    await guestPage.click("#btn-emote-open");
    await guestPage.click('[data-emote="spark"]');
    await hostPage.waitForSelector("#emote-opp:not(.hidden)");
    const oppEmoteText = (await hostPage.textContent("#emote-opp")).trim();
    assert.ok(oppEmoteText.includes("妙啊"), `Host should display 妙啊 emote, got ${oppEmoteText}`);

    // Guest reloads page and restores live room snapshot (seq=2)
    await guestPage.reload({ waitUntil: "networkidle" });
    await guestPage.waitForSelector("#view-game:not(.hidden)");
    await guestPage.waitForSelector('.die-slot[data-r="5"][data-c="3"]');
    await guestPage.waitForSelector('.die-slot[data-r="1"][data-c="3"]');
    await guestPage.waitForSelector('#turn-badge-opp:not(.hidden)');

    // Host requests Undo -> Guest approves -> Black returns to (0,3)
    await hostPage.click("#btn-undo");
    await guestPage.waitForSelector("#modal-prompt:not(.hidden)");
    await guestPage.click('#prompt-actions button.primary-btn');
    await guestPage.waitForSelector('.die-slot[data-r="0"][data-c="3"]');
    await hostPage.waitForSelector('.die-slot[data-r="0"][data-c="3"]');
    await guestPage.waitForSelector('#turn-badge-self:not(.hidden)');

    await hostCtx.close();
    await guestCtx.close();

    // 3) Battle Mode vs Medium AI (390x844)
    const aiCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const aiPage = await aiCtx.newPage();
    attachErrorCollector(aiPage, "BattleAI", errors);
    await aiPage.goto(BASE_URL, { waitUntil: "networkidle" });
    await aiPage.click("#mode-battle");
    await aiPage.click("#tab-ai");
    await aiPage.click("#btn-ai-medium");
    await aiPage.click("#btn-start-ai");
    await aiPage.click('.board-cell[data-dr="6"][data-dc="3"]');
    await aiPage.click('.move-target[data-dr="5"][data-dc="3"]');
    await aiPage.waitForFunction(() => document.querySelectorAll('.die-slot[data-r="1"]').length > 0);
    await aiPage.waitForSelector('#turn-badge-self:not(.hidden)');
    await aiPage.click('.board-cell[data-dr="5"][data-dc="3"]');
    assert.equal((await aiPage.textContent('.move-target[data-dr="4"][data-dc="3"] .preview-badge')).trim(), "↑1");
    assert.equal((await aiPage.textContent('.move-target[data-dr="5"][data-dc="2"] .preview-badge')).trim(), "←2");
    assert.equal((await aiPage.textContent('.move-target[data-dr="5"][data-dc="4"] .preview-badge')).trim(), "→5");
    await aiPage.screenshot({ path: path.join(SHOTS_DIR, "03-battle-board.png") });
    await aiCtx.close();

    // 4) Pass-and-Play on Desktop 1440x900
    const deskCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const deskPage = await deskCtx.newPage();
    attachErrorCollector(deskPage, "Desktop", errors);
    await deskPage.goto(BASE_URL, { waitUntil: "networkidle" });
    await deskPage.click("#tab-pass");
    await deskPage.click("#btn-pass-play");
    await assertNoOverflow(deskPage, "Desktop PassPlay 1440x900", false);

    const oppTransform = await deskPage.evaluate(() => {
      const strip = document.getElementById("strip-opponent");
      return getComputedStyle(strip).transform;
    });
    assert.ok(oppTransform && oppTransform !== "none", `Expected rotated-180 opponent strip transform, got ${oppTransform}`);

    await deskPage.click('.board-cell[data-dr="6"][data-dc="3"]');
    await deskPage.click('.move-target[data-dr="5"][data-dc="3"]');
    await deskPage.click('.board-cell[data-dr="0"][data-dc="3"]');
    await deskPage.click('.move-target[data-dr="1"][data-dc="3"]');
    await deskPage.waitForTimeout(260);
    await deskPage.screenshot({ path: path.join(SHOTS_DIR, "04-passplay-desktop.png") });
    await deskCtx.close();

    // 5) Dual-Phone Offline QR WebRTC Handshake E2E (390x844, zero server signaling)
    const offHostCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const offGuestCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const offHost = await offHostCtx.newPage();
    const offGuest = await offGuestCtx.newPage();
    attachErrorCollector(offHost, "OfflineHost", errors);
    attachErrorCollector(offGuest, "OfflineGuest", errors);

    await offHost.goto(BASE_URL, { waitUntil: "networkidle" });
    await offHost.click("#btn-offline-qr");
    await offHost.click("#btn-offline-host");
    await offHost.waitForSelector('#offline-host-qr[data-token] svg');
    const offerToken = (await offHost.getAttribute("#offline-host-qr", "data-token"))?.trim();
    assert.ok(offerToken && offerToken.startsWith("DO1:"), `Expected DO1 token, got ${offerToken}`);
    await assertNoOverflow(offHost, "Offline QR Host Modal 390x844", false);
    await offHost.screenshot({ path: path.join(SHOTS_DIR, "05-offline-qr.png") });

    await offGuest.goto(BASE_URL, { waitUntil: "networkidle" });
    await offGuest.click("#btn-offline-qr");
    await offGuest.click("#btn-offline-guest");
    await offGuest.fill("#offline-offer-input", offerToken);
    await offGuest.click("#btn-offline-gen-answer");
    await offGuest.waitForSelector('#offline-guest-qr[data-token] svg');
    const answerToken = (await offGuest.getAttribute("#offline-guest-qr", "data-token"))?.trim();
    assert.ok(answerToken && answerToken.startsWith("DA1:"), `Expected DA1 token, got ${answerToken}`);
    await assertNoOverflow(offGuest, "Offline QR Guest Modal 390x844", false);

    await offHost.fill("#offline-answer-input", answerToken);
    await offHost.click("#btn-offline-confirm-answer");

    await Promise.all([
      offHost.waitForSelector("#view-game:not(.hidden)"),
      offGuest.waitForSelector("#view-game:not(.hidden)"),
      offHost.waitForFunction(() => document.querySelector("#lbl-net-text")?.textContent?.trim() === "离线直连"),
      offGuest.waitForFunction(() => document.querySelector("#lbl-net-text")?.textContent?.trim() === "离线直连"),
    ]);
    assert.equal((await offHost.textContent("#lbl-room-tag"))?.trim(), "离线互扫");
    assert.equal((await offGuest.textContent("#lbl-room-tag"))?.trim(), "离线互扫");
    await assertNoOverflow(offHost, "Offline Game Host 390x844", true);
    await assertNoOverflow(offGuest, "Offline Game Guest 390x844", true);

    // Mirrored move exchange over pure offline WebRTC DataChannel
    await offHost.click('.board-cell[data-dr="6"][data-dc="3"]');
    await offHost.waitForSelector('.move-target[data-dr="5"][data-dc="3"]');
    await offHost.click('.move-target[data-dr="5"][data-dc="3"]');
    await offHost.waitForSelector('.die-slot[data-r="5"][data-c="3"]');

    await offGuest.waitForSelector('.die-slot[data-r="5"][data-c="3"]');
    await offGuest.waitForSelector('#turn-badge-self:not(.hidden)');
    await offGuest.click('.board-cell[data-dr="6"][data-dc="3"]');
    await offGuest.waitForSelector('.move-target[data-dr="5"][data-dc="3"]');
    await offGuest.click('.move-target[data-dr="5"][data-dc="3"]');

    await offHost.waitForSelector('.die-slot[data-r="1"][data-c="3"]');
    await offHost.waitForSelector('#turn-badge-self:not(.hidden)');

    await offHostCtx.close();
    await offGuestCtx.close();

    assert.equal(errors.length, 0, `Errors detected during QA:\n${errors.join("\n")}`);
    console.log("ALL E2E CHECKS PASSED WITH 0 ERRORS AND 0 OVERFLOWS");
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error("QA VERIFICATION FAILED:", err);
  process.exit(1);
});
