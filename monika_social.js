// Monika's presence on social networks: a visible window on the monitor you choose, scrolling, keeping
// pictures she likes, making her own images, and publishing posts, stories and notes.
// Rules enforced here in code: daily caps, nothing from "From you/Private", and no public text that
// names you or your people or carries contact details, links or file paths.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const monikaBrowser = require("./monika_browser");
const ig = require("./monika_ig_browser");
const igSocial = require("./monika_ig_social");
const monikaInstagram = require("./monika_instagram");
const monikaPc = require("./monika_pc");
const vault = require("./monika_vault");
const { safeReadJson, safeWriteJson, logLine } = require("./monika_evolution");

const STATE_PATH = "E:\\DDLCDesktop\\monika_social.json";
const ART_SCRIPT = path.join(__dirname, "monika_art.py");
const CAPS = { posts: 2, stories: 3, notes: 4, scrolls: 6 };
const NOTE_MAX = 60;
const SITES = {
  instagram: "https://www.instagram.com/",
  pinterest: "https://www.pinterest.com/",
  tiktok: "https://www.tiktok.com/foryou",
  youtube: "https://www.youtube.com/shorts",
  reddit: "https://www.reddit.com/",
  x: "https://x.com/home",
};
const SITE_SEARCH = {
  pinterest: (q) => `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(q)}`,
  youtube: (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
  tiktok: (q) => `https://www.tiktok.com/search?q=${encodeURIComponent(q)}`,
  reddit: (q) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}`,
  x: (q) => `https://x.com/search?q=${encodeURIComponent(q)}`,
};
const SITE_ALIASES = { insta: "instagram", ig: "instagram", twitter: "x", shorts: "youtube", youtubeshorts: "youtube" };
// Stories (and sometimes notes) only exist in Instagram's mobile web layout.
const MOBILE_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

let deps = { getSettings: () => ({}), getForbidden: () => [] };
let busy = false;

const state = safeReadJson(STATE_PATH, { day: "", counts: {}, lastSession: null });
const today = () => new Date().toLocaleDateString("sv-SE");
const rand = (min, max) => min + Math.floor(Math.random() * (max - min));

function counts() {
  if (state.day !== today()) {
    state.day = today();
    state.counts = {};
  }
  return state.counts;
}
const canDo = (kind) => (counts()[kind] || 0) < CAPS[kind];
function bump(kind) {
  counts()[kind] = (counts()[kind] || 0) + 1;
  safeWriteJson(STATE_PATH, state);
}
function requireCap(kind) {
  if (!canDo(kind)) throw new Error(`Daily limit reached for ${kind} (${CAPS[kind]}).`);
}

// Returns "" when the text is safe to publish, otherwise the reason it is not.
function checkPublicText(text, forbidden = deps.getForbidden()) {
  const t = String(text || "");
  const low = t.toLowerCase();
  for (const word of forbidden) {
    const w = String(word || "").toLowerCase().trim();
    if (w.length < 3) continue;
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "u");
    if (re.test(low)) return `it mentions "${word}"`;
  }
  if (/[\w.+-]+@[\w-]+\.\w{2,}/.test(t)) return "it contains an email address";
  if (/(?:\d[\s().-]?){8,}/.test(t)) return "it contains a phone-like number";
  if (/[a-z]:\\|\\\\/i.test(t)) return "it contains a file path";
  if (/https?:\/\/|www\./i.test(t)) return "it contains a link";
  return "";
}

function requireSafeText(text) {
  const why = checkPublicText(text);
  if (why) throw new Error(`Not published: ${why}.`);
}

function requirePublishable(imagePath) {
  if (!imagePath || !fs.existsSync(imagePath)) throw new Error("Image file not found.");
  const rel = path.relative(vault.VAULT_ROOT, imagePath);
  if (!rel.startsWith("..") && vault.isPrivatePath(rel)) throw new Error('Pictures in "Private" are never published.');
}

function siteKey(name) {
  const k = String(name || "instagram").toLowerCase().replace(/[^a-z]/g, "");
  const key = SITE_ALIASES[k] || k;
  if (!SITES[key]) throw new Error(`Unknown site "${name}". Use: ${Object.keys(SITES).join(", ")}.`);
  return key;
}

// "secondary" | "primary" | "hidden". On her own she stays hidden while you have something fullscreen.
async function resolveMode(requested, { autonomous = false } = {}) {
  let mode = ["secondary", "primary", "hidden"].includes(requested) ? requested : deps.getSettings().socialWindow || "secondary";
  if (autonomous && mode !== "hidden") {
    const pc = await monikaPc.inspectPcState();
    if (pc.failed || pc.isFullscreen) mode = "hidden";
  }
  return mode;
}

// Must be called while holding the Instagram lock: switching visibility restarts her browser.
async function showPage(kind, mode) {
  await monikaBrowser.setHeadless(mode === "hidden");
  const p = kind === "instagram" ? await monikaBrowser.getInstagramPage() : await monikaBrowser.ensureBrowser();
  if (mode !== "hidden") {
    const monitors = await monikaPc.listMonitors();
    const area = (mode === "secondary" && monitors.find((m) => !m.primary)) || monitors.find((m) => m.primary) || monitors[0];
    await monikaBrowser.placeWindow(p, area).catch((err) => logLine("WARN", `Could not place her window: ${err.message}`));
  }
  return p;
}

async function exclusive(fn) {
  if (busy) throw new Error("She is already doing something on social media.");
  busy = true;
  try {
    return await fn();
  } catch (err) {
    if (/has been closed/i.test(err.message)) throw new Error("Her window was closed before she finished.");
    throw err;
  } finally {
    busy = false;
  }
}

// Logged-out visitors can get the login form right on "/", so the address alone is not enough.
async function isLoggedOut(site, p) {
  if (site !== "instagram") return false;
  if (/\/accounts\/(login|signup|emailsignup)/.test(p.url())) return true;
  return (await p.locator('input[type="password"]').count().catch(() => 0)) > 0;
}

async function checkLoggedOut(site, p) {
  if (await isLoggedOut(site, p)) {
    throw new Error("Instagram is not logged in on her account: open the window and log in once.");
  }
}

function parseSiteSpec(raw) {
  const s = String(raw || "instagram").trim();
  const m = s.match(/^([a-zA-Z ]{2,20})\s*:\s*(.+)$/);
  if (m) {
    try {
      return { key: siteKey(m[1]), query: m[2].trim().slice(0, 80) };
    } catch {}
  }
  return { key: siteKey(s), query: "" };
}

function siteUrl(key, query = "") {
  if (query && SITE_SEARCH[key]) return SITE_SEARCH[key](query);
  return SITES[key];
}

async function open({ site = "instagram", query = "", mode = "", autonomous = false } = {}) {
  const parsed = parseSiteSpec(site);
  const key = parsed.key;
  const q = String(query || parsed.query || "").trim();
  const where = await resolveMode(mode, { autonomous });
  return exclusive(() =>
    ig.withLock(async () => {
      const p = await showPage(key, where);
      await p.goto(siteUrl(key, q), { waitUntil: "domcontentloaded", timeout: 30000 });
      if (key === "instagram") await p.waitForTimeout(3500);
      logLine("INFO", `Monika opened ${key}${q ? ` (${q})` : ""} (${where})`);
      return { ok: true, site: key, query: q, window: where, url: p.url(), needsLogin: await isLoggedOut(key, p) };
    })
  );
}

// Runs in the page: the large picture closest to the middle of the screen.
function centerImage() {
  const mid = window.innerHeight / 2;
  let best = null;
  for (const img of document.images) {
    const r = img.getBoundingClientRect();
    if (r.width < 250 || r.height < 250 || r.bottom < 80 || r.top > window.innerHeight - 80) continue;
    const d = Math.abs((r.top + r.bottom) / 2 - mid);
    if (best && d >= best.d) continue;
    const article = img.closest("article");
    const link = article && Array.from(article.querySelectorAll('a[href^="/"]')).find((a) => /^\/[A-Za-z0-9._]{2,30}\/$/.test(a.getAttribute("href")));
    best = { d, src: img.currentSrc || img.src, alt: (img.alt || "").slice(0, 160), author: link ? link.getAttribute("href").slice(1, -1) : "" };
  }
  return best;
}

// Scroll a feed like a person would. judge({imageBase64, alt}) -> {score, what}; she keeps what scores 7+.
// Never likes, follows or comments: that stays in monika_ig_social.js with its own protections.
async function scroll({ site = "instagram", query = "", mode = "", seconds = 40, judge = null, dryRun = false, autonomous = false } = {}) {
  const parsed = parseSiteSpec(site);
  const key = parsed.key;
  const q = String(query || parsed.query || "").trim();
  if (!dryRun) requireCap("scrolls");
  const where = await resolveMode(mode, { autonomous });
  const duration = Math.max(10, Math.min(180, Number(seconds) || 40)) * 1000;

  const session = await exclusive(() =>
    ig.withLock(async () => {
      const p = await showPage(key, where);
      await p.goto(siteUrl(key, q), { waitUntil: "domcontentloaded", timeout: 30000 });
      await p.waitForTimeout(3500);
      await checkLoggedOut(key, p);
      const [width, height] = await p.evaluate(() => [window.innerWidth, window.innerHeight]);
      await p.mouse.move(width / 2, height / 2);
      const seen = new Map();
      let steps = 0;
      const end = Date.now() + duration;
      while (Date.now() < end && steps < 40) {
        if ((key === "tiktok" || key === "youtube") && !q) await p.keyboard.press("ArrowDown");
        else await p.mouse.wheel(0, rand(350, 800));
        await p.waitForTimeout(rand(1400, 3800));
        steps++;
        const img = await p.evaluate(centerImage).catch(() => null);
        if (img && /^https:/.test(img.src) && !seen.has(img.src)) seen.set(img.src, img);
      }
      return { steps, images: [...seen.values()] };
    })
  );

  // On Instagram only keep pictures whose author is known and is not you or someone you know.
  const target = deps.getSettings().instagramTargetUser;
  const allowed = session.images.filter((i) => key !== "instagram" || (i.author && !igSocial.isProtected(i.author, target)));
  const liked = [];
  const saved = [];
  if (judge) {
    for (const img of allowed.sort(() => Math.random() - 0.5).slice(0, 4)) {
      try {
        const res = await fetch(img.src, { signal: AbortSignal.timeout(15000) });
        if (!res.ok) continue;
        const verdict = await judge({ imageBase64: Buffer.from(await res.arrayBuffer()).toString("base64"), alt: img.alt });
        if (!verdict || !(Number(verdict.score) >= 7)) continue;
        liked.push({ what: String(verdict.what || img.alt || "").slice(0, 100), score: Number(verdict.score), author: img.author });
        if (!dryRun && saved.length < 2) saved.push((await vault.saveWebImage(img.src, { subfolder: "Pictures/Found" })).path);
      } catch (err) {
        logLine("WARN", `Could not look at a picture: ${err.message}`);
      }
    }
  }
  const result = { ok: true, site: key, window: where, steps: session.steps, pictures: session.images.length, liked, saved, dryRun };
  if (!dryRun) {
    state.lastSession = { at: new Date().toISOString(), site: key, steps: session.steps, saved };
    bump("scrolls");
  }
  logLine("INFO", `Monika scrolled ${key}: ${session.steps} steps, saw ${session.images.length} pictures, saved ${saved.length}`);
  return result;
}

async function publishPost({ imagePath, caption = "", publicUrl = "", mode = "", autonomous = false } = {}) {
  requirePublishable(imagePath);
  requireSafeText(caption);
  requireCap("posts");
  const where = await resolveMode(mode, { autonomous });
  const out = await exclusive(async () => {
    if (monikaInstagram.getStatus().connected && monikaInstagram.canPublishUrl(publicUrl)) return monikaInstagram.publishPhoto({ imageUrl: publicUrl, caption });
    await ig.withLock(() => showPage("instagram", where));
    return ig.publishPostInBrowser({ imagePath, caption });
  });
  bump("posts");
  vault.archivePublished("Posts", { imagePath, text: caption });
  return { ...out, ok: true };
}

async function withMobilePage(desktopPage, fn) {
  const context = desktopPage.context();
  const page = await context.newPage();
  try {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 412, height: 840, deviceScaleFactor: 2, mobile: true });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await cdp.send("Network.setUserAgentOverride", { userAgent: MOBILE_UA });
    page.setDefaultTimeout(15000);
    return await fn(page);
  } finally {
    await page.close().catch(() => {});
  }
}

// dryRun walks up to the final button, saves a screenshot of what would be published and stops.
async function publishStory({ imagePath, text = "", mode = "", dryRun = false, autonomous = false } = {}) {
  requirePublishable(imagePath);
  requireSafeText(text);
  if (!dryRun) requireCap("stories");
  const where = await resolveMode(mode, { autonomous });
  const result = await exclusive(async () => {
    await ig.withLock(() => showPage("instagram", where));
    return ig.withIgPage((desktop, h) =>
      withMobilePage(desktop, async (p) => {
        await p.goto(SITES.instagram, { waitUntil: "domcontentloaded", timeout: 30000 });
        await p.waitForTimeout(3500);
        h.checkChallengeOrLogin(p);
        await checkLoggedOut("instagram", p);
        await h.dismissPopups(p);
        const trigger = p.getByRole("button", { name: /your story|tu historia/i }).or(p.getByText(/^(your story|tu historia)$/i)).first();
        if (!(await trigger.isVisible({ timeout: 6000 }).catch(() => false))) {
          throw new Error('Could not find "Your story" on Instagram (not logged in, or Instagram changed the page).');
        }
        const [chooser] = await Promise.all([p.waitForEvent("filechooser", { timeout: 10000 }), trigger.click()]);
        await chooser.setFiles(imagePath);
        const share = p.getByRole("button", { name: /add to (your )?story|(agregar|añadir) a (tu|la) historia/i }).first();
        await share.waitFor({ state: "visible", timeout: 12000 });
        if (dryRun) {
          const shot = path.join(vault.VAULT_ROOT, "Stories", "prueba (no publicada).jpg");
          await p.screenshot({ path: shot, type: "jpeg", quality: 80 });
          return { ok: true, dryRun: true, screenshot: shot };
        }
        await share.click();
        await p.waitForTimeout(6000);
        return { ok: true, dryRun: false };
      })
    );
  });
  if (!dryRun) {
    bump("stories");
    vault.archivePublished("Stories", { imagePath, text });
    ig.setLastActivity("Monika subió una historia.");
  }
  return result;
}

async function waitVisible(loc, timeout = 5000) {
  return loc.waitFor({ state: "visible", timeout }).then(() => true).catch(() => false);
}

async function writeNoteOn(p, text, dryRun, h) {
  await p.goto("https://www.instagram.com/direct/inbox/", { waitUntil: "domcontentloaded", timeout: 30000 });
  const inboxHydrated = p.locator('input[placeholder*="Search" i], input[placeholder*="Buscar" i], [aria-label="New message"], [aria-label="Nuevo mensaje"], div[role="listitem"]').first();
  await waitVisible(inboxHydrated, 8000);
  await p.waitForTimeout(1200);
  h.checkChallengeOrLogin(p);
  await checkLoggedOut("instagram", p);
  await h.dismissPopups(p);

  const trigger = p
    .getByText(/^(your note|tu nota|leave a note|deja una nota|share a note|compartir una nota|note\.\.\.|nota\.\.\.|share a thought\.\.\.|comparte una idea\.\.\.)$/i)
    .first();
  if (!(await waitVisible(trigger, 5000))) return null;
  await trigger.click();
  await p.waitForTimeout(1200);

  // If she already had a Note active, Instagram shows a menu with "Leave a new note" / "Dejar una nota nueva" first.
  const replaceBtn = p
    .locator('div[role="dialog"] button, div[role="dialog"] div[role="button"], button')
    .filter({ hasText: /leave a new note|dejar una nota nueva|new note|nueva nota/i })
    .first();
  if (await waitVisible(replaceBtn, 1500)) {
    await replaceBtn.click();
    await p.waitForTimeout(1000);
  }

  const box = p
    .locator('div[role="dialog"] textarea, div[role="dialog"] input[type="text"], div[role="dialog"] [contenteditable="true"], textarea[maxlength="60"], textarea[placeholder*="thought" i], textarea[placeholder*="idea" i], textarea[placeholder*="nota" i]')
    .first();
  if (!(await waitVisible(box, 8000))) return null;
  await box.click();
  await p.keyboard.type(text, { delay: 25 });

  const share = p
    .locator('div[role="dialog"] button, div[role="dialog"] div[role="button"], button, div[role="button"]')
    .filter({ hasText: /^\s*(Share|Compartir)\s*$/i })
    .first();
  if (!(await waitVisible(share, 8000))) return null;
  if (dryRun) {
    await p.keyboard.press("Escape").catch(() => {});
    return { ok: true, dryRun: true, text };
  }
  await share.click();
  await p.waitForTimeout(3000);
  return { ok: true, dryRun: false, text };
}

async function postNote({ text, mode = "", dryRun = false, autonomous = false } = {}) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("The note is empty.");
  if (clean.length > NOTE_MAX) throw new Error(`Instagram notes are ${NOTE_MAX} characters at most.`);
  requireSafeText(clean);
  if (!dryRun) requireCap("notes");
  const where = await resolveMode(mode, { autonomous });
  const result = await exclusive(async () => {
    await ig.withLock(() => showPage("instagram", where));
    return ig.withIgPage(async (desktop, h) => {
      const done = (await writeNoteOn(desktop, clean, dryRun, h)) || (await withMobilePage(desktop, (p) => writeNoteOn(p, clean, dryRun, h)));
      if (!done) throw new Error("This Instagram web version does not offer notes for her account.");
      return done;
    });
  });
  if (!dryRun) {
    bump("notes");
    vault.archivePublished("Notes", { text: clean });
    ig.setLastActivity(`Monika publicó una nota: ${clean}`);
  }
  return result;
}

// Her own images: a card or a collage made from text and pictures in her folder.
function createArt({ title = "", text = "", images = [], size = "post" } = {}) {
  const list = (Array.isArray(images) ? images : [images]).filter(Boolean).slice(0, 4);
  if (!title && !text && !list.length) return Promise.reject(new Error("Nothing to make: give a title, text or pictures."));
  const paths = list.map((rel) => vault.getFullPathForImage(rel));
  const name = `${new Date().toLocaleString("sv-SE").replace(/:/g, "")}${size === "story" ? " historia" : ""}.jpg`;
  // The guard cannot read text once it is drawn into a picture, so decide here whether it may ever be published.
  const personal = list.some((rel) => vault.isPrivatePath(rel)) || Boolean(checkPublicText(`${title}
${text}`));
  const folder = personal ? "Creations/Private" : "Creations";
  const out = path.join(vault.VAULT_ROOT, folder, name);
  const specPath = path.join(os.tmpdir(), `monika_art_${process.pid}_${Date.now()}.json`);
  fs.writeFileSync(specPath, JSON.stringify({ out, size, title, text, images: paths }), "utf8");
  return new Promise((resolve, reject) => {
    execFile("py", [ART_SCRIPT, specPath], { timeout: 30000, windowsHide: true }, (err, _stdout, stderr) => {
      fs.rmSync(specPath, { force: true });
      if (err || !fs.existsSync(out)) return reject(new Error(`Image maker failed: ${String(stderr || err?.message).trim().split("\n").pop()}`));
      logLine("INFO", `Monika made an image: ${folder}/${name}`);
      resolve({ ok: true, path: `${folder}/${name}`, fullPath: out, madeFrom: list, personal });
    });
  });
}

function init(dependencies) {
  deps = { ...deps, ...dependencies };
}

function getPublicState() {
  const c = counts();
  return {
    busy,
    caps: { ...CAPS },
    counts: Object.fromEntries(Object.keys(CAPS).map((k) => [k, c[k] || 0])),
    lastSession: state.lastSession,
    sites: Object.keys(SITES),
    noteMax: NOTE_MAX,
  };
}

module.exports = { init, open, scroll, publishPost, publishStory, postNote, createArt, checkPublicText, canDo, getPublicState, SITES };
