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
let lastReactionsKey = "";
let lastError = "";
let lastActivity = "";
let aiHandler = null;
let busy = false;
let consecutiveErrors = 0;

// Wait briefly for a short background DM poll to finish instead of failing immediately with "ocupado".
async function waitForNotBusy(maxWaitMs = 12000) {
  const deadline = Date.now() + maxWaitMs;
  while (busy && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 400));
  }
  if (busy) throw new Error("El navegador de Monika está ocupado, intentá en un momento.");
}
// HARD RULE: Monika may only ever DM this one account (the user's own @, set in the panel).
let allowedDmTarget = "";
const threadUrlByUser = new Map(); // normalized username -> https://www.instagram.com/direct/t/<id>/

function normUser(u) {
  return String(u || "").replace(/^@/, "").trim().toLowerCase();
}

function setAllowedDmTarget(username) {
  const next = normUser(username);
  if (next !== allowedDmTarget) threadUrlByUser.clear();
  allowedDmTarget = next;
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

async function waitVisible(loc, timeout = 4000) {
  return loc.waitFor({ state: "visible", timeout }).then(() => true).catch(() => false);
}

async function dismissPopups(p) {
  for (const rx of [/Not Now|Ahora no/i, /Decline|Rechazar/i, /Only allow essential/i]) {
    const btn = p.getByRole("button", { name: rx }).first();
    if (await waitVisible(btn, 700)) {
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

function escRegex(s) {
  return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cleanThreadUrl(url) {
  return String(url || "").split("?")[0];
}

async function isUsersThread(p, cleanUser) {
  if (!p.url().includes("instagram.com/direct/t/")) return false;
  const cached = threadUrlByUser.get(cleanUser);
  if (cached && cleanThreadUrl(p.url()) === cached) return true;
  return p
    .evaluate((u) => {
      const main = document.querySelector('div[role="main"]') || document.body;
      if (Array.from(main.querySelectorAll('a[href^="/"]')).some((a) => (a.getAttribute("href") || "").toLowerCase() === `/${u}/`)) {
        return true;
      }
      const headerText = (main.innerText || "").slice(0, 260).toLowerCase();
      return headerText.includes(u);
    }, cleanUser)
    .catch(() => false);
}

async function openThread(p, username) {
  const cleanUser = assertAllowedDm(username);
  const diag = [];

  // 1. Already inside this user's direct thread
  if (await isUsersThread(p, cleanUser)) {
    checkChallengeOrLogin(p);
    await dismissPopups(p);
    threadUrlByUser.set(cleanUser, cleanThreadUrl(p.url()));
    return true;
  }

  // 2. Previously resolved /direct/t/<id>/ URL for this user
  const cached = threadUrlByUser.get(cleanUser);
  if (cached) {
    await p.goto(cached, { waitUntil: "domcontentloaded", timeout: 25000 });
    await p.waitForTimeout(2000);
    checkChallengeOrLogin(p);
    await dismissPopups(p);
    if (p.url().includes("instagram.com/direct/t/")) return true;
    threadUrlByUser.delete(cleanUser);
  }

  // 3. Direct inbox: wait for SPA to hydrate, then try visible match, search box, and New Message modal
  if (!p.url().includes("instagram.com/direct")) {
    await p.goto("https://www.instagram.com/direct/inbox/", {
      waitUntil: "domcontentloaded",
      timeout: 25000,
    });
  }
  const inboxReady = p.locator('input[name="searchInput"], input[placeholder*="Search" i], input[placeholder*="Buscar" i], input[aria-label*="Search" i], input[aria-label*="Buscar" i], [aria-label="New message"], [aria-label="Nuevo mensaje"], div[role="listitem"]').first();
  const hydrated = await waitVisible(inboxReady, 9000);
  checkChallengeOrLogin(p);
  await dismissPopups(p);
  diag.push(`inbox=${p.url()} hydrated=${hydrated}`);

  const exactLeafRx = new RegExp(`^@?${escRegex(cleanUser)}$`, "i");

  // 3a. Fast path if @username appears directly in the inbox sidebar
  const thread = p.getByText(exactLeafRx).first();
  if (await waitVisible(thread, 1500)) {
    await thread.click().catch(() => {});
    await p.waitForURL(/instagram\.com\/direct\/t\//, { timeout: 6000 }).catch(() => {});
    await p.waitForTimeout(1000);
    if (p.url().includes("instagram.com/direct/t/")) {
      threadUrlByUser.set(cleanUser, cleanThreadUrl(p.url()));
      return true;
    }
  }

  // 3b. Direct inbox search box (matches @username even when inbox shows Display Name)
  const searchInput = p.locator('input[name="searchInput"], input[placeholder*="Search" i], input[placeholder*="Buscar" i], input[aria-label*="Search" i], input[aria-label*="Buscar" i]').first();
  const hasSearch = await waitVisible(searchInput, 2500);
  diag.push(`search=${hasSearch}`);
  if (hasSearch) {
    await searchInput.click().catch(() => {});
    await searchInput.fill("").catch(() => {});
    await p.keyboard.type(cleanUser, { delay: 25 }).catch(() => {});
    const hit = p.getByText(exactLeafRx).first();
    const hasHit = await waitVisible(hit, 5000);
    diag.push(`searchHit=${hasHit}`);
    if (hasHit) {
      await hit.click().catch(() => {});
      await p.waitForURL(/instagram\.com\/direct\/t\//, { timeout: 8000 }).catch(() => {});
      await p.waitForTimeout(1200);
      if (p.url().includes("instagram.com/direct/t/")) {
        threadUrlByUser.set(cleanUser, cleanThreadUrl(p.url()));
        return true;
      }
    }
    await p.keyboard.press("Escape").catch(() => {});
    await p.waitForTimeout(300);
  }

  // 3c. "New message" / "Nuevo mensaje" compose modal opens existing threads by exact @username
  const composeBtn = p.locator('[aria-label="New message"], [aria-label="Nuevo mensaje"], svg[aria-label="New message"], svg[aria-label="Nuevo mensaje"]').first();
  const hasCompose = await waitVisible(composeBtn, 2500);
  diag.push(`compose=${hasCompose}`);
  if (hasCompose) {
    await composeBtn.click().catch(() => {});
    const dialog = p.locator('div[role="dialog"]').first();
    const queryBox = p.locator('input[name="queryBox"], div[role="dialog"] input[placeholder*="Search" i], div[role="dialog"] input[placeholder*="Buscar" i], div[role="dialog"] input').first();
    const hasQuery = await waitVisible(queryBox, 5000);
    diag.push(`queryBox=${hasQuery}`);
    if (hasQuery) {
      await queryBox.click().catch(() => {});
      await queryBox.fill("").catch(() => {});
      await p.keyboard.type(cleanUser, { delay: 25 }).catch(() => {});
      const dialogHit = dialog.getByText(exactLeafRx).first();
      const hasDialogHit = await waitVisible(dialogHit, 5000);
      diag.push(`dialogHit=${hasDialogHit}`);
      if (hasDialogHit) {
        await dialogHit.click().catch(() => {});
        await p.waitForTimeout(600);
        const chatBtn = p.locator('div[role="dialog"] button, div[role="dialog"] div[role="button"]').filter({ hasText: /^\s*(Chat|Chatear|Next|Siguiente)\s*$/i }).first();
        const hasChatBtn = await waitVisible(chatBtn, 4000);
        diag.push(`chatBtn=${hasChatBtn}`);
        if (hasChatBtn) {
          await chatBtn.click().catch(() => {});
          await p.waitForURL(/instagram\.com\/direct\/t\//, { timeout: 10000 }).catch(() => {});
          await p.waitForTimeout(1500);
          diag.push(`afterCompose=${p.url()}`);
          if (p.url().includes("instagram.com/direct/t/")) {
            threadUrlByUser.set(cleanUser, cleanThreadUrl(p.url()));
            return true;
          }
        }
      }
    }
  }

  // 4. Open from their profile's "Message" / "Enviar mensaje" button
  await p.goto(`https://www.instagram.com/${cleanUser}/`, {
    waitUntil: "domcontentloaded",
    timeout: 25000,
  });
  const msgBtn = p
    .locator('header button, header div[role="button"], main button, main div[role="button"]')
    .filter({ hasText: /^\s*(Message|Enviar mensaje|Mensaje)\s*$/i })
    .first();
  const hasMsgBtn = await waitVisible(msgBtn, 7000);
  checkChallengeOrLogin(p);
  await dismissPopups(p);
  diag.push(`profile=${p.url()} msgBtn=${hasMsgBtn}`);
  if (hasMsgBtn) {
    await msgBtn.click();
    await p.waitForURL(/instagram\.com\/direct\/t\//, { timeout: 10000 }).catch(() => {});
    await p.waitForTimeout(1500);
    checkChallengeOrLogin(p);
    await dismissPopups(p);
    if (p.url().includes("instagram.com/direct/t/")) {
      threadUrlByUser.set(cleanUser, cleanThreadUrl(p.url()));
      return true;
    }
  }

  logLine("WARN", `openThread(@${cleanUser}) failed: ${diag.join(" | ")}`);
  throw new Error(`No encontré el chat con "@${cleanUser}" en Instagram. Verificá que el chat no esté en Solicitudes y que la sesión siga abierta.`);
}

async function typeAndSendMessage(p, text) {
  const box = p.locator('div[role="textbox"][contenteditable="true"], textarea[placeholder*="Message"], textarea[placeholder*="Mensaje"]').first();
  const visible = await waitVisible(box, 8000);
  if (!visible) {
    const acceptBtn = p.locator('div[role="main"] button, div[role="main"] div[role="button"]').filter({ hasText: /^\s*(Accept|Aceptar)\s*$/i }).first();
    if (await waitVisible(acceptBtn, 1000)) {
      throw new Error("Tu chat está en Solicitudes de mensajes: tocá 'Aceptar' una vez en la ventana de Instagram de Monika.");
    }
    throw new Error("No encontré el cuadro de texto para escribir el mensaje en Instagram.");
  }
  await box.click();
  await p.waitForTimeout(200);
  const clean = String(text || "").replace(/\r?\n/g, " ").trim().slice(0, 900);
  await p.keyboard.type(clean, { delay: 16 });
  await p.keyboard.press("Enter");
  await p.waitForTimeout(800);
  const leftover = await box.innerText().then((t) => t.trim()).catch(() => "");
  if (leftover && !/^(message|mensaje)\.\.\.$/i.test(leftover)) {
    const sendBtn = p.locator('div[role="button"], button').filter({ hasText: /^\s*(Send|Enviar)\s*$/i }).first();
    if (await waitVisible(sendBtn, 1500)) {
      await sendBtn.click();
      await p.waitForTimeout(800);
    }
  }
}

async function sendDm(username, text) {
  const target = assertAllowedDm(username || targetUsername);
  await waitForNotBusy();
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

async function uploadProfilePhoto(p, photoPath) {
  if (!photoPath || !fs.existsSync(photoPath)) {
    throw new Error("Archivo de foto de perfil no encontrado.");
  }
  // Instagram's /accounts/edit/ page usually has a hidden <input type="file"> for the avatar.
  const directInput = p.locator('input[type="file"]').first();
  if ((await directInput.count().catch(() => 0)) > 0) {
    await directInput.setInputFiles(photoPath);
    await p.waitForTimeout(3500);
    return true;
  }

  const changeBtn = p
    .locator('button, div[role="button"]')
    .filter({ hasText: /^\s*(Change photo|Cambiar foto)\s*$/i })
    .first();
  if (!(await waitVisible(changeBtn, 6000))) {
    throw new Error("No encontré el botón 'Cambiar foto' en el perfil de Instagram.");
  }

  // Clicking "Change photo" either opens a filechooser directly (if no avatar yet) or opens a dialog with "Upload Photo".
  let chooser = null;
  const chooserPromise = p.waitForEvent("filechooser", { timeout: 3000 }).then((c) => (chooser = c)).catch(() => null);
  await changeBtn.click();
  await chooserPromise;
  if (chooser) {
    await chooser.setFiles(photoPath);
    await p.waitForTimeout(3500);
    return true;
  }

  const uploadBtn = p
    .locator('div[role="dialog"] button, div[role="dialog"] div[role="button"], button')
    .filter({ hasText: /^\s*(Upload photo|Subir foto)\s*$/i })
    .first();
  if (await waitVisible(uploadBtn, 4000)) {
    const [fc] = await Promise.all([
      p.waitForEvent("filechooser", { timeout: 8000 }).catch(() => null),
      uploadBtn.click(),
    ]);
    if (fc) {
      await fc.setFiles(photoPath);
      await p.waitForTimeout(3500);
      return true;
    }
  }

  const afterInput = p.locator('input[type="file"]').first();
  if ((await afterInput.count().catch(() => 0)) > 0) {
    await afterInput.setInputFiles(photoPath);
    await p.waitForTimeout(3500);
    return true;
  }
  throw new Error("Instagram no abrió el selector de archivo para la foto de perfil.");
}

async function editProfile({ name = "", bio = "", photoPath = "" }) {
  const cleanBio = String(bio || "").trim().slice(0, 150);
  const cleanName = String(name || "").trim().slice(0, 60);
  const cleanPhoto = String(photoPath || "").trim();
  if (!cleanBio && !cleanName && !cleanPhoto) {
    throw new Error("Indicá al menos una bio, un nombre o una foto para actualizar el perfil.");
  }
  await waitForNotBusy();
  busy = true;
  try {
    const p = await getActivePage();
    await p.goto("https://www.instagram.com/accounts/edit/", {
      waitUntil: "domcontentloaded",
      timeout: 25000,
    });
    const pageReady = p.locator('textarea#pepBio, textarea[name="biography"], textarea, input[type="file"], button').first();
    await waitVisible(pageReady, 8000);
    checkChallengeOrLogin(p);
    await dismissPopups(p);

    const updated = {};
    if (cleanPhoto) {
      await uploadProfilePhoto(p, cleanPhoto);
      const cropSave = p
        .locator('div[role="dialog"] button, div[role="dialog"] div[role="button"]')
        .filter({ hasText: /^\s*(Save|Guardar)\s*$/i })
        .first();
      if (await waitVisible(cropSave, 1500)) {
        await cropSave.click().catch(() => {});
        await p.waitForTimeout(2000);
      }
      updated.photo = true;
    }

    if (cleanBio) {
      const bioBox = p.locator('textarea#pepBio, textarea[name="biography"], textarea[placeholder*="Bio" i], textarea[placeholder*="Presentación" i], textarea').first();
      if (!(await waitVisible(bioBox, 8000))) {
        throw new Error("No encontré el campo de biografía en /accounts/edit/.");
      }
      await bioBox.fill(cleanBio);
      updated.bio = cleanBio;
    }

    if (cleanName) {
      const nameBox = p.locator('input#pepName, input[name="first_name"], input[placeholder*="Name" i], input[placeholder*="Nombre" i]').first();
      if (await waitVisible(nameBox, 2500)) {
        await nameBox.fill(cleanName);
        updated.name = cleanName;
      } else {
        updated.nameNote = "Instagram maneja el nombre desde el Centro de cuentas de Meta.";
      }
    }

    if (updated.bio || updated.name) {
      const saveBtn = p
        .locator('button, div[role="button"]')
        .filter({ hasText: /^\s*(Submit|Enviar|Save|Guardar)\s*$/i })
        .first();
      if (!(await waitVisible(saveBtn, 6000))) {
        throw new Error("No encontré el botón de guardar perfil en Instagram.");
      }
      await saveBtn.click();
      await p.waitForTimeout(2500);
    }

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
  await waitForNotBusy();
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
    if (await waitVisible(postSub, 1500)) {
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
      if (await waitVisible(capBox, 4000)) {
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
      const sharedNative = await tryNativeReelShare(p, dest, "¡Mirá este Reel que encontré recién!");
      if (!sharedNative) {
        await openThread(p, dest);
        await typeAndSendMessage(p, reelUrl);
        await typeAndSendMessage(p, "¡Mirá este Reel que encontré recién!");
      }
      lastActivity = `Monika te mandó un Reel a @${dest}`;
    }

    return { ok: true, reelUrl, hasSpecificReel, snippet, screenshotBase64: shotB64 };
  } finally {
    busy = false;
  }
}

// Try Instagram's native Share (paper-plane) button on the current Reel page so no raw URL text is sent.
async function tryNativeReelShare(p, target, message = "") {
  try {
    const shareSvg = p
      .locator('svg[aria-label="Share"], svg[aria-label="Compartir"], svg[aria-label="Share Post"], svg[aria-label="Enviar publicación"], [aria-label="Share"], [aria-label="Compartir"]')
      .first();
    if (!(await waitVisible(shareSvg, 5000))) return false;
    await shareSvg.click().catch(() => {});
    const dialog = p.locator('div[role="dialog"]').first();
    const queryBox = p
      .locator('div[role="dialog"] input[name="queryBox"], div[role="dialog"] input[placeholder*="Search" i], div[role="dialog"] input[placeholder*="Buscar" i], div[role="dialog"] input')
      .first();
    if (!(await waitVisible(queryBox, 5000))) return false;
    await queryBox.click().catch(() => {});
    await queryBox.fill("").catch(() => {});
    await p.keyboard.type(target, { delay: 25 });
    const exactLeafRx = new RegExp(`^@?${escRegex(target)}$`, "i");
    const hit = dialog.getByText(exactLeafRx).first();
    if (!(await waitVisible(hit, 5000))) {
      await p.keyboard.press("Escape").catch(() => {});
      return false;
    }
    await hit.click();
    await p.waitForTimeout(500);
    const cleanMsg = String(message || "").replace(/\r?\n/g, " ").trim().slice(0, 500);
    if (cleanMsg) {
      const msgBox = p
        .locator('div[role="dialog"] input[placeholder*="message" i], div[role="dialog"] input[placeholder*="mensaje" i], div[role="dialog"] textarea[placeholder*="message" i], div[role="dialog"] textarea[placeholder*="mensaje" i]')
        .first();
      if (await waitVisible(msgBox, 2000)) {
        await msgBox.click().catch(() => {});
        await p.keyboard.type(cleanMsg, { delay: 16 });
      }
    }
    const sendBtn = p
      .locator('div[role="dialog"] button, div[role="dialog"] div[role="button"]')
      .filter({ hasText: /^\s*(Send|Enviar)\s*$/i })
      .first();
    if (!(await waitVisible(sendBtn, 4000))) {
      await p.keyboard.press("Escape").catch(() => {});
      return false;
    }
    await sendBtn.click();
    await p.waitForTimeout(2000);
    return true;
  } catch {
    await p.keyboard.press("Escape").catch(() => {});
    return false;
  }
}

// Share a Reel to the owner natively (no raw URL text). Falls back to sending Reel + message separately.
async function shareReelToUser(username, reelUrl, message = "") {
  const target = assertAllowedDm(username || targetUsername);
  const url = String(reelUrl || "").trim();
  if (!url) throw new Error("Falta la URL del Reel.");
  await waitForNotBusy();
  busy = true;
  try {
    const p = await getActivePage();
    await p.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
    await waitVisible(p.locator('video, svg[aria-label="Share"], svg[aria-label="Compartir"]').first(), 8000);
    checkChallengeOrLogin(p);
    await dismissPopups(p);

    const cleanMsg = String(message || "").replace(/\r?\n/g, " ").trim();
    const nativeOk = await tryNativeReelShare(p, target, cleanMsg);
    if (!nativeOk) {
      await openThread(p, target);
      await typeAndSendMessage(p, url);
      if (cleanMsg) await typeAndSendMessage(p, cleanMsg);
    }
    lastActivity = `Monika te mandó un Reel a @${target}`;
    lastError = "";
    return { ok: true, to: target, nativeShare: nativeOk };
  } finally {
    busy = false;
  }
}

// Watch up to `count` Reels (max 12) in Monika's own feed and return screenshot + link + caption snippet
// for each, so the caller can look at them (vision) and send the best ones to the user.
async function collectReels(count = 8) {
  const targetCount = Math.max(1, Math.min(12, Number(count) || 8));
  return withIgPage(async (p) => {
    await p.goto("https://www.instagram.com/reels/", { waitUntil: "domcontentloaded", timeout: 25000 });
    await waitVisible(p.locator('video, a[href*="/reel/"], a[href*="/reels/"]').first(), 8000);
    await p.waitForTimeout(1500);
    checkChallengeOrLogin(p);
    await dismissPopups(p);
    const reels = [];
    const seen = new Set();
    for (let i = 0; i < targetCount + 5 && reels.length < targetCount; i++) {
      if (i > 0) {
        const prevUrl = p.url();
        await p.keyboard.press("ArrowDown").catch(() => {});
        await p.waitForTimeout(1600);
        if (p.url() === prevUrl) {
          await p.mouse.wheel(0, 750);
          await p.waitForTimeout(1500 + Math.floor(Math.random() * 900));
        }
      }
      const info = await p
        .evaluate(() => {
          const mid = window.innerHeight / 2;
          const links = Array.from(document.querySelectorAll('a[href*="/reel/"], a[href*="/reels/"]'))
            .filter((a) => /\/reels?\/[A-Za-z0-9_-]{5,}/.test(a.href))
            .map((a) => ({ href: a.href.split("?")[0], d: Math.abs(a.getBoundingClientRect().top - mid) }))
            .sort((x, y) => x.d - y.d);
          // Grab visible caption/hashtag text near the current Reel
          const caption = Array.from(document.querySelectorAll('span[dir="auto"], h1, div[dir="auto"]'))
            .filter((el) => {
              const r = el.getBoundingClientRect();
              return r.top > window.innerHeight * 0.45 && r.bottom < window.innerHeight && r.width > 80 && r.height > 12;
            })
            .map((el) => (el.innerText || "").replace(/\s+/g, " ").trim())
            .filter((t) => t.length >= 4 && t.length <= 220)
            .slice(0, 3)
            .join(" | ")
            .slice(0, 240);
          return { link: links[0]?.href || "", caption };
        })
        .catch(() => ({ link: "", caption: "" }));

      let url = p.url();
      if (!/\/reels?\/[A-Za-z0-9_-]{5,}/.test(url)) url = info.link;
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const shot = await p.screenshot({ type: "jpeg", quality: 58 });
      reels.push({ url: url.split("?")[0], caption: info.caption, screenshotBase64: shot.toString("base64") });
    }
    lastActivity = `Monika miró ${reels.length} Reels`;
    lastError = "";
    return reels;
  });
}

// Hold the same lock without opening a page (used while her browser switches between hidden and visible).
async function withLock(fn) {
  await waitForNotBusy();
  busy = true;
  try {
    return await fn();
  } finally {
    busy = false;
  }
}

// Run fn with Monika's Instagram tab, holding the busy lock so DM polling never collides with it.
async function withIgPage(fn) {
  await waitForNotBusy();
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

      // Detect emoji reaction pills on messages (including reactions to Reels/messages Monika sent on the right side)
      const reactions = [];
      for (const el of main.querySelectorAll('[role="button"], span')) {
        const r = el.getBoundingClientRect();
        if (r.width < 10 || r.width > 95 || r.height < 10 || r.height > 42 || r.left < mainRect.left + 20) continue;
        const t = (el.innerText || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
        if (!t || !/^[\p{Extended_Pictographic}\uFE0F\u200D]+(?:\s*\d+)?$/u.test(t)) continue;
        reactions.push({ emoji: t.slice(0, 12), top: Math.round(r.top) });
      }
      return { items: items.slice(-20), reactions: reactions.slice(-10) };
    });

    const filtered = extracted.items.filter((m) => m.isIncoming && !IGNORED_UI_TEXT.test(m.text));
    const lastIncoming = filtered[filtered.length - 1];
    const reactionsKey = extracted.reactions.map((r) => r.emoji).join("|");
    const lastReaction = extracted.reactions[extracted.reactions.length - 1];

    if (!lastRepliedKey) {
      lastRepliedKey = lastIncoming ? lastIncoming.text.slice(0, 140) : "__init__";
      lastReactionsKey = reactionsKey;
      lastActivity = `Conectada al chat con @${targetUsername}.`;
      lastError = "";
      consecutiveErrors = 0;
      return;
    }

    const msgKey = lastIncoming ? lastIncoming.text.slice(0, 140) : lastRepliedKey;
    const hasNewMsg = Boolean(lastIncoming) && msgKey !== lastRepliedKey;
    const hasNewReaction = !hasNewMsg && Boolean(lastReaction) && reactionsKey !== lastReactionsKey && reactionsKey.length >= lastReactionsKey.length;

    if (!hasNewMsg && !hasNewReaction) {
      if (reactionsKey !== lastReactionsKey) lastReactionsKey = reactionsKey;
      consecutiveErrors = 0;
      return;
    }

    await p.screenshot({ path: DM_SHOT_PATH, type: "jpeg", quality: 75 });
    const shotB64 = fs.readFileSync(DM_SHOT_PATH).toString("base64");

    lastRepliedKey = msgKey;
    lastReactionsKey = reactionsKey;
    const incomingText = hasNewMsg
      ? lastIncoming.text
      : `[Reaccionó con ${lastReaction.emoji} a tu mensaje/Reel]`;
    if (aiHandler) {
      const reply = await aiHandler({
        username: targetUsername,
        text: incomingText,
        screenshotBase64: shotB64,
      });
      if (reply) {
        await typeAndSendMessage(p, reply);
        lastActivity = hasNewMsg ? `Respondió a @${targetUsername}` : `Respondió a reacción ${lastReaction.emoji} de @${targetUsername}`;
      }
    }
    consecutiveErrors = 0;
    lastError = "";
  } catch (err) {
    if (/has been closed|target closed/i.test(err.message)) {
      // Window switched visibility or user closed her window; next poll re-opens cleanly without error backoff.
      return;
    }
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
  lastReactionsKey = "";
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
  shareReelToUser,
  collectReels,
  withIgPage,
  withLock,
  setLastActivity,
  setAllowedDmTarget,
  checkOnce,
  getStatus,
};
