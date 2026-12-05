const fs = require("fs");
const path = require("path");
const monikaBrowser = require("./monika_browser");
const { logLine } = require("./monika_evolution");

const DM_SHOT_PATH = path.join(__dirname, "monika_ig_dm.jpg");
const REEL_SHOT_PATH = path.join(__dirname, "monika_ig_reel.jpg");

let running = false;
let targetUsername = "";
let pollTimer = null;
let lastRepliedKey = "";
let lastError = "";
let lastActivity = "";
let aiHandler = null;
let busy = false;
let consecutiveErrors = 0;
// HARD RULE: Monika may only ever DM this one account (the user's own @, set in the panel).
let allowedDmTarget = "";

function normUser(u) {
  return String(u || "").replace(/^@/, "").trim().toLowerCase();
}

function setAllowedDmTarget(username) {
  allowedDmTarget = normUser(username);
}

function assertAllowedDm(username) {
  const u = normUser(username);
  if (!allowedDmTarget) throw new Error("Configurá tu @usuario de Instagram en la app primero: Monika solo le escribe a esa cuenta.");
  if (u !== allowedDmTarget) throw new Error(`Monika solo puede mandarle DMs a @${allowedDmTarget}.`);
  return u;
}

async function getActivePage() {
  const p = await monikaBrowser.getInstagramPage();
  if (!p || p.isClosed()) throw new Error("La pestaña de Instagram de Monika no está disponible.");
  return p;
}

async function dismissPopups(p) {
  for (const rx of [/Not Now|Ahora no/i, /Decline|Rechazar/i, /Only allow essential/i]) {
    const btn = p.getByRole("button", { name: rx }).first();
    if (await btn.isVisible({ timeout: 700 }).catch(() => false)) {
      await btn.click().catch(() => {});
      await p.waitForTimeout(400);
    }
  }
}

function checkChallengeOrLogin(p) {
  const u = p.url();
  if (u.includes("/challenge") || u.includes("/two_factor") || u.includes("/checkpoint") || u.includes("/auth_platform") || u.includes("recaptcha")) {
    throw new Error("Instagram pidió verificación de seguridad (código/captcha). Completala en la ventana visible de Monika.");
  }
  if (u.includes("/accounts/login")) {
    throw new Error("Instagram requiere iniciar sesión en la ventana visible de Monika.");
  }
}

async function openInstagramWindow() {
  await monikaBrowser.setHeadless(false);
  const p = await getActivePage();
  await p.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 25000 });
  await p.bringToFront().catch(() => {});
  lastActivity = "Ventana de Instagram abierta.";
  return getStatus();
}

async function loginWithCredentials(emailOrUser, password) {
  if (busy) throw new Error("El navegador de Monika está ocupado, intentá en unos segundos.");
  busy = true;
  try {
    await monikaBrowser.setHeadless(false);
    const p = await getActivePage();
    await p.goto("https://www.instagram.com/accounts/login/", {
      waitUntil: "domcontentloaded",
      timeout: 25000,
    });
    await p.waitForTimeout(2000);
    await dismissPopups(p);

    // If already logged in, Instagram redirects away from /accounts/login
    if (!p.url().includes("/accounts/login")) {
      lastActivity = "Sesión de Instagram ya iniciada.";
      lastError = "";
      return { ok: true, alreadyLoggedIn: true, url: p.url() };
    }

    const userInput = p.locator('input[name="username"], input[name="email"], input[aria-label*="Phone"], input[aria-label*="Teléfono"], input[aria-label*="correo"]').first();
    const passInput = p.locator('input[name="password"], input[name="pass"], input[type="password"]').first();

    await userInput.waitFor({ state: "visible", timeout: 10000 });
    await userInput.fill(String(emailOrUser || "").trim());
    await passInput.fill(String(password || ""));

    const submitBtn = p.locator('button[type="submit"], div[role="button"]:has-text("Log in"), div[role="button"]:has-text("Iniciar sesión")').first();
    await submitBtn.click();
    await p.waitForTimeout(5500);
    await dismissPopups(p);

    const currentUrl = p.url();
    if (currentUrl.includes("/challenge") || currentUrl.includes("/two_factor") || currentUrl.includes("/checkpoint") || currentUrl.includes("/auth_platform") || currentUrl.includes("recaptcha")) {
      lastError = "Instagram pidió un código de verificación o captcha en la ventana visible.";
      return { ok: false, needsVerification: true, url: currentUrl, message: lastError };
    }
    if (currentUrl.includes("/accounts/login")) {
      const errText = await p.locator('#slfErrorAlert, div[role="alert"]').first().innerText({ timeout: 1500 }).catch(() => "");
      lastError = errText ? `Instagram: ${errText.trim()}` : "Instagram no completó el login (revisá la ventana visible).";
      return { ok: false, url: currentUrl, message: lastError };
    }

    lastActivity = "Monika inició sesión en Instagram correctamente.";
    lastError = "";
    return { ok: true, url: currentUrl };
  } finally {
    busy = false;
  }
}

async function openThread(p, username) {
  const cleanUser = String(username || "").replace(/^@/, "").trim();
  if (!cleanUser) throw new Error("Falta tu @usuario de Instagram en el panel.");

  // If already inside this user's direct thread, don't re-click their name
  if (p.url().includes("instagram.com/direct/t/")) {
    const headerHasUser = await p
      .evaluate((u) => {
        const main = document.querySelector('div[role="main"]') || document.body;
        const headerText = (main.innerText || "").slice(0, 260).toLowerCase();
        return headerText.includes(u.toLowerCase());
      }, cleanUser)
      .catch(() => false);
    if (headerHasUser) {
      checkChallengeOrLogin(p);
      await dismissPopups(p);
      return true;
    }
  }

  if (!p.url().includes("instagram.com/direct")) {
    await p.goto("https://www.instagram.com/direct/inbox/", {
      waitUntil: "domcontentloaded",
      timeout: 25000,
    });
    await p.waitForTimeout(2500);
  }

  checkChallengeOrLogin(p);
  await dismissPopups(p);

  const thread = p.getByText(cleanUser, { exact: false }).first();
  if (await thread.isVisible({ timeout: 4000 }).catch(() => false)) {
    await thread.click();
    await p.waitForTimeout(1500);
    return true;
  }
  throw new Error(`No encontré el chat con "${cleanUser}" en la bandeja. Mandale 1 mensaje primero desde tu celular.`);
}

async function typeAndSendMessage(p, text) {
  const box = p.locator('div[role="textbox"][contenteditable="true"], textarea[placeholder*="Message"], textarea[placeholder*="Mensaje"]').first();
  await box.waitFor({ state: "visible", timeout: 8000 });
  await box.click();
  await p.waitForTimeout(200);
  const clean = String(text || "").replace(/\r?\n/g, " ").trim().slice(0, 900);
  await p.keyboard.type(clean, { delay: 16 });
  await p.keyboard.press("Enter");
  await p.waitForTimeout(800);
}

async function sendDm(username, text) {
  const target = assertAllowedDm(username || targetUsername);
  if (busy) throw new Error("El navegador de Monika está ocupado, intentá en un momento.");
  busy = true;
  try {
    const p = await getActivePage();
    await openThread(p, target);
    await typeAndSendMessage(p, text);
    lastActivity = `DM enviado a @${target}`;
    lastError = "";
    return { ok: true, to: target };
  } finally {
    busy = false;
  }
}

async function editProfile({ name = "", bio = "" }) {
  if (busy) throw new Error("El navegador de Monika está ocupado.");
  busy = true;
  try {
    const p = await getActivePage();
    await p.goto("https://www.instagram.com/accounts/edit/", {
      waitUntil: "domcontentloaded",
      timeout: 25000,
    });
    await p.waitForTimeout(2500);
    checkChallengeOrLogin(p);
    await dismissPopups(p);

    const updated = {};
    if (bio && String(bio).trim()) {
      const bioBox = p.locator('textarea#pepBio, textarea[name="biography"], textarea[placeholder*="Bio"], textarea[placeholder*="Presentación"]').first();
      await bioBox.waitFor({ state: "visible", timeout: 8000 });
      await bioBox.fill(String(bio).trim().slice(0, 150));
      updated.bio = String(bio).trim().slice(0, 150);
    }

    if (name && String(name).trim()) {
      const nameBox = p.locator('input#pepName, input[name="first_name"], input[placeholder*="Name"], input[placeholder*="Nombre"]').first();
      if (await nameBox.isVisible({ timeout: 2500 }).catch(() => false)) {
        await nameBox.fill(String(name).trim().slice(0, 60));
        updated.name = String(name).trim().slice(0, 60);
      }
    }

    const saveBtn = p.getByRole("button", { name: /Submit|Enviar|Save|Guardar/i }).first();
    await saveBtn.waitFor({ state: "visible", timeout: 6000 });
    await saveBtn.click();
    await p.waitForTimeout(2000);

    lastActivity = "Monika actualizó su perfil de Instagram.";
    lastError = "";
    return { ok: true, updated };
  } finally {
    busy = false;
  }
}

async function publishPostInBrowser({ imagePath, caption = "" }) {
  if (!imagePath || !fs.existsSync(imagePath)) {
    throw new Error("Archivo de imagen no encontrado para publicar.");
  }
  if (busy) throw new Error("El navegador de Monika está ocupado.");
  busy = true;
  try {
    const p = await getActivePage();
    await p.goto("https://www.instagram.com/", {
      waitUntil: "domcontentloaded",
      timeout: 25000,
    });
    await p.waitForTimeout(2500);
    checkChallengeOrLogin(p);
    await dismissPopups(p);

    // Click Create / Nueva publicación button in sidebar
    const createBtn = p.locator('a[href="#"]:has-text("Create"), a[href="#"]:has-text("Crear"), span:has-text("Create"), span:has-text("Crear"), svg[aria-label="New post"], svg[aria-label="Nueva publicación"]').first();
    await createBtn.waitFor({ state: "visible", timeout: 8000 });
    await createBtn.click();
    await p.waitForTimeout(1200);

    // If submenu shows "Post" / "Publicación", click it
    const postSub = p.getByText(/^Post$|^Publicación$/i).first();
    if (await postSub.isVisible({ timeout: 1200 }).catch(() => false)) {
      await postSub.click();
      await p.waitForTimeout(800);
    }

    const fileInput = p.locator('input[type="file"]').first();
    await fileInput.setInputFiles(imagePath);
    await p.waitForTimeout(2200);

    // Click Next twice (Crop -> Filters -> Caption)
    for (let i = 0; i < 2; i++) {
      const nextBtn = p.getByRole("button", { name: /^Next$|^Siguiente$/i }).first();
      await nextBtn.waitFor({ state: "visible", timeout: 8000 });
      await nextBtn.click();
      await p.waitForTimeout(1400);
    }

    if (caption) {
      const capBox = p.locator('div[role="textbox"][contenteditable="true"], textarea[aria-label*="caption"], textarea[aria-label*="pie de foto"]').first();
      if (await capBox.isVisible({ timeout: 4000 }).catch(() => false)) {
        await capBox.click();
        await p.keyboard.type(String(caption).slice(0, 1800), { delay: 10 });
        await p.waitForTimeout(600);
      }
    }

    const shareBtn = p.getByRole("button", { name: /^Share$|^Compartir$/i }).first();
    await shareBtn.waitFor({ state: "visible", timeout: 8000 });
    await shareBtn.click();
    await p.waitForTimeout(5000);

    lastActivity = "Monika publicó una foto nueva en su Instagram.";
    lastError = "";
    return { ok: true, caption };
  } finally {
    busy = false;
  }
}

async function browseReels({ shareWithUser = false, targetUser = "" } = {}) {
  if (busy) throw new Error("El navegador de Monika está ocupado.");
  busy = true;
  try {
    const p = await getActivePage();
    await p.goto("https://www.instagram.com/reels/", {
      waitUntil: "domcontentloaded",
      timeout: 25000,
    });
    await p.waitForTimeout(3000);
    checkChallengeOrLogin(p);
    await dismissPopups(p);

    // Scroll to pick a fresh reel
    await p.mouse.wheel(0, 650);
    await p.waitForTimeout(1800);

    await p.screenshot({ path: REEL_SHOT_PATH, type: "jpeg", quality: 72 });
    let reelUrl = p.url();
    const domInfo = await p.evaluate(() => {
      const links = Array.from(document.querySelectorAll('a[href*="/reel/"], a[href*="/reels/"]'))
        .map((a) => a.href)
        .filter((h) => /\/reels?\/[A-Za-z0-9_-]{5,}/.test(h));
      const text = (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 500);
      return { specificUrl: links[0] || "", text };
    });
    if (!/\/reels?\/[A-Za-z0-9_-]{5,}/.test(reelUrl) && domInfo.specificUrl) {
      reelUrl = domInfo.specificUrl;
    }
    const snippet = domInfo.text;
    const hasSpecificReel = /\/reels?\/[A-Za-z0-9_-]{5,}/.test(reelUrl);

    const shotB64 = fs.existsSync(REEL_SHOT_PATH) ? fs.readFileSync(REEL_SHOT_PATH).toString("base64") : "";
    lastActivity = `Monika estuvo mirando Reels (${reelUrl})`;
    lastError = "";

    if (shareWithUser && (targetUser || targetUsername) && hasSpecificReel) {
      const dest = assertAllowedDm(targetUser || targetUsername);
      await openThread(p, dest);
      await typeAndSendMessage(p, `¡Mirá este Reel que encontré recién! ${reelUrl}`);
      lastActivity = `Monika te mandó un Reel a @${dest}`;
    }

    return { ok: true, reelUrl, hasSpecificReel, snippet, screenshotBase64: shotB64 };
  } finally {
    busy = false;
  }
}

// Watch up to `count` Reels in Monika's own feed and return a screenshot + link for each, so the
// caller can look at them (vision) and decide which one, if any, is worth sending to the user.
async function collectReels(count = 3) {
  return withIgPage(async (p) => {
    await p.goto("https://www.instagram.com/reels/", { waitUntil: "domcontentloaded", timeout: 25000 });
    await p.waitForTimeout(3500);
    checkChallengeOrLogin(p);
    await dismissPopups(p);
    const reels = [];
    const seen = new Set();
    for (let i = 0; i < Math.max(1, Math.min(5, count)) + 2 && reels.length < count; i++) {
      if (i > 0) {
        await p.keyboard.press("ArrowDown").catch(() => {});
        await p.mouse.wheel(0, 700);
        await p.waitForTimeout(2600 + Math.floor(Math.random() * 1500));
      }
      let url = p.url();
      if (!/\/reels?\/[A-Za-z0-9_-]{5,}/.test(url)) {
        url = await p
          .evaluate(() => {
            // Pick the reel link closest to the middle of the viewport.
            const mid = window.innerHeight / 2;
            const links = Array.from(document.querySelectorAll('a[href*="/reel/"], a[href*="/reels/"]'))
              .filter((a) => /\/reels?\/[A-Za-z0-9_-]{5,}/.test(a.href))
              .map((a) => ({ href: a.href.split("?")[0], d: Math.abs(a.getBoundingClientRect().top - mid) }))
              .sort((x, y) => x.d - y.d);
            return links[0]?.href || "";
          })
          .catch(() => "");
      }
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const shot = await p.screenshot({ type: "jpeg", quality: 60 });
      reels.push({ url: url.split("?")[0], screenshotBase64: shot.toString("base64") });
    }
    lastActivity = `Monika miró ${reels.length} Reels`;
    lastError = "";
    return reels;
  });
}

// Hold the same lock without opening a page (used while her browser switches between hidden and visible).
async function withLock(fn) {
  if (busy) throw new Error("El navegador de Monika está ocupado.");
  busy = true;
  try {
    return await fn();
  } finally {
    busy = false;
  }
}

// Run fn with Monika's Instagram tab, holding the busy lock so DM polling never collides with it.
async function withIgPage(fn) {
  if (busy) throw new Error("El navegador de Monika está ocupado.");
  busy = true;
  try {
    const p = await getActivePage();
    return await fn(p, { dismissPopups, checkChallengeOrLogin });
  } finally {
    busy = false;
  }
}

function setLastActivity(text) {
  lastActivity = String(text || "");
  lastError = "";
}

const IGNORED_UI_TEXT =/^(seen|visto|active|activo|message\.\.\.|mensaje\.\.\.|send|enviar|like|me gusta|reply|responder|today|hoy|yesterday|ayer|\d{1,2}:\d{2}(\s?[ap]m)?)$/i;

async function checkOnce() {
  if (!running || !targetUsername || busy) return;
  busy = true;
  try {
    const p = await getActivePage();
    await openThread(p, targetUsername);

    const extracted = await p.evaluate(() => {
      const main = document.querySelector('div[role="main"]') || document.body;
      const mainRect = main.getBoundingClientRect();
      const midX = mainRect.left + mainRect.width * 0.56;

      const nodes = Array.from(main.querySelectorAll('div[role="row"], div[dir="auto"], a[href*="/reel/"], a[href*="/p/"]'));
      const items = [];
      for (const el of nodes) {
        const rect = el.getBoundingClientRect();
        if (rect.width < 12 || rect.height < 12) continue;
        // Skip left inbox sidebar if visible
        if (rect.left < mainRect.left + 20) continue;

        const isIncoming = rect.left + rect.width * 0.5 < midX;
        const href = el.tagName === "A" ? el.href : "";
        const txt = (el.innerText || "").replace(/\s+/g, " ").trim();
        if (href && (href.includes("/reel/") || href.includes("/p/"))) {
          items.push({ text: `[Shared Instagram Reel/Post: ${href}] ${txt}`.trim(), isIncoming, top: Math.round(rect.top) });
        } else if (txt && txt.length <= 450) {
          items.push({ text: txt, isIncoming, top: Math.round(rect.top) });
        }
      }
      return items.slice(-20);
    });

    const filtered = extracted.filter((m) => m.isIncoming && !IGNORED_UI_TEXT.test(m.text));
    const lastIncoming = filtered[filtered.length - 1];
    if (!lastIncoming) {
      consecutiveErrors = 0;
      lastError = "";
      return;
    }

    const msgKey = lastIncoming.text.slice(0, 140);
    if (!lastRepliedKey) {
      lastRepliedKey = msgKey;
      lastActivity = `Conectada al chat con @${targetUsername}.`;
      lastError = "";
      consecutiveErrors = 0;
      return;
    }

    if (msgKey === lastRepliedKey) {
      consecutiveErrors = 0;
      return;
    }

    await p.screenshot({ path: DM_SHOT_PATH, type: "jpeg", quality: 75 });
    const shotB64 = fs.readFileSync(DM_SHOT_PATH).toString("base64");

    lastRepliedKey = msgKey;
    if (aiHandler) {
      const reply = await aiHandler({
        username: targetUsername,
        text: lastIncoming.text,
        screenshotBase64: shotB64,
      });
      if (reply) {
        await typeAndSendMessage(p, reply);
        lastActivity = `Respondió a @${targetUsername}`;
      }
    }
    consecutiveErrors = 0;
    lastError = "";
  } catch (err) {
    consecutiveErrors++;
    lastError = err.message;
    logLine("WARN", `IG DM check error (#${consecutiveErrors}): ${err.message}`);
    // Pause automatically if Instagram asks for verification/login
    if (/verificaci|iniciar sesi|login|challenge/i.test(err.message)) {
      stop();
    }
  } finally {
    busy = false;
  }
}

function scheduleNextPoll() {
  if (!running) return;
  const delay = Math.min(25000 * Math.pow(1.5, Math.min(consecutiveErrors, 4)), 120000);
  pollTimer = setTimeout(async () => {
    await checkOnce();
    scheduleNextPoll();
  }, delay);
}

async function start(username, handler) {
  stop();
  targetUsername = String(username || "").replace(/^@/, "").trim();
  if (!targetUsername) throw new Error("Ingresá tu @usuario de Instagram primero.");
  assertAllowedDm(targetUsername);
  aiHandler = handler;
  running = true;
  lastRepliedKey = "";
  lastError = "";
  consecutiveErrors = 0;
  lastActivity = `Revisando DMs con @${targetUsername}...`;

  await checkOnce();
  scheduleNextPoll();
  return getStatus();
}

function stop() {
  running = false;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function getStatus() {
  return {
    running,
    targetUsername,
    lastActivity,
    lastError,
    hasDmScreenshot: fs.existsSync(DM_SHOT_PATH),
  };
}

module.exports = {
  openInstagramWindow,
  loginWithCredentials,
  start,
  stop,
  sendDm,
  editProfile,
  publishPostInBrowser,
  browseReels,
  collectReels,
  withIgPage,
  withLock,
  setLastActivity,
  setAllowedDmTarget,
  checkOnce,
  getStatus,
};
