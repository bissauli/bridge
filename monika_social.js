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
const CAPS = { posts: 3, stories: 6, notes: 6, scrolls: 8 };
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
async function showPage(kind, mode, { autonomous = false } = {}) {
  await monikaBrowser.setHeadless(mode === "hidden");
  const p = kind === "instagram" ? await monikaBrowser.getInstagramPage() : await monikaBrowser.ensureBrowser();
  if (mode !== "hidden") {
    const monitors = await monikaPc.listMonitors();
    const area = (mode === "secondary" && monitors.find((m) => !m.primary)) || monitors.find((m) => m.primary) || monitors[0];
    await monikaBrowser.placeWindow(p, area, { noFocus: autonomous }).catch((err) => logLine("WARN", `Could not place her window: ${err.message}`));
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
      const p = await showPage(key, where, { autonomous });
      await p.goto(siteUrl(key, q), { waitUntil: "domcontentloaded", timeout: 30000 });
      if (key === "instagram") await p.waitForTimeout(3500);
      logLine("INFO", `Monika opened ${key}${q ? ` (${q})` : ""} (${where})`);
      return { ok: true, site: key, query: q, window: where, url: p.url(), needsLogin: await isLoggedOut(key, p) };
    })
  );
}

// Runs in the page: the large picture closest to the middle of the screen, plus visible feed headlines/captions.
function centerFeedItem() {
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
  const texts = [];
  const selectors = 'h1, h2, h3, [data-testid="tweetText"], #video-title, a[id="video-title-link"], shreddit-post [slot="title"], article span[dir="auto"]';
  for (const el of document.querySelectorAll(selectors)) {
    const r = el.getBoundingClientRect();
    if (r.bottom < 60 || r.top > window.innerHeight - 60 || r.width < 80 || r.height < 12) continue;
    const raw = (el.innerText || el.getAttribute("title") || "").replace(/\s+/g, " ").trim();
    if (raw.length < 22 || raw.length > 220) continue;
    const article = el.closest("article");
    const link = article && Array.from(article.querySelectorAll('a[href^="/"]')).find((a) => /^\/[A-Za-z0-9._]{2,30}\/$/.test(a.getAttribute("href")));
    const author = link ? link.getAttribute("href").slice(1, -1) : "";
    texts.push({ text: raw, author });
    if (texts.length >= 4) break;
  }
  return { img: best, texts };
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
      const p = await showPage(key, where, { autonomous });
      await p.goto(siteUrl(key, q), { waitUntil: "domcontentloaded", timeout: 30000 });
      await p.waitForTimeout(3500);
      await checkLoggedOut(key, p);
      const [width, height] = await p.evaluate(() => [window.innerWidth, window.innerHeight]);
      await p.mouse.move(width / 2, height / 2);
      const seen = new Map();
      const seenTexts = new Map();
      let steps = 0;
      const end = Date.now() + duration;
      while (Date.now() < end && steps < 40) {
        if ((key === "tiktok" || key === "youtube") && !q) await p.keyboard.press("ArrowDown");
        else await p.mouse.wheel(0, rand(350, 800));
        await p.waitForTimeout(rand(1400, 3800));
        steps++;
        const item = await p.evaluate(centerFeedItem).catch(() => null);
        const img = item?.img;
        if (img && /^https:/.test(img.src) && !seen.has(img.src)) seen.set(img.src, img);
        for (const t of item?.texts || []) {
          if (seenTexts.size < 12 && !seenTexts.has(t.text)) seenTexts.set(t.text, t);
        }
      }
      return { steps, images: [...seen.values()], texts: [...seenTexts.values()] };
    })
  );

  // On Instagram only keep pictures/texts whose author is known and is not you or someone you know.
  const target = deps.getSettings().instagramTargetUser;
  const allowed = session.images.filter((i) => key !== "instagram" || (i.author && !igSocial.isProtected(i.author, target)));
  const snippets = (session.texts || [])
    .filter((t) => key !== "instagram" || (t.author && !igSocial.isProtected(t.author, target)))
    .map((t) => t.text)
    .slice(0, 8);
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
  const result = { ok: true, site: key, query: q, window: where, steps: session.steps, pictures: session.images.length, snippets, liked, saved, dryRun };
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
    await ig.withLock(() => showPage("instagram", where, { autonomous }));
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
    await page.setViewportSize({ width: 412, height: 840 }).catch(() => {});
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 412,
      height: 840,
      deviceScaleFactor: 2,
      mobile: true,
      screenWidth: 412,
      screenHeight: 840,
      screenOrientation: { type: "portraitPrimary", angle: 0 },
    });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await cdp.send("Network.setUserAgentOverride", { userAgent: MOBILE_UA });
    await page.addInitScript(() => {
      try {
        Object.defineProperty(window, "orientation", { get: () => 0 });
        if (window.screen && window.screen.orientation) {
          Object.defineProperty(window.screen.orientation, "type", { get: () => "portrait-primary" });
          Object.defineProperty(window.screen.orientation, "angle", { get: () => 0 });
        }
      } catch {}
    });
    page.setDefaultTimeout(15000);
    return await fn(page);
  } finally {
    await page.close().catch(() => {});
  }
}

async function uploadStoryImageOnMobile(p, imagePath) {
  const tryClickWithChooser = async (locator) => {
    let fc = null;
    const fcPromise = p.waitForEvent("filechooser", { timeout: 4000 }).then((c) => (fc = c)).catch(() => null);
    await locator.click({ timeout: 4000 }).catch(() => {});
    await fcPromise;
    if (fc) {
      await fc.setFiles(imagePath);
      return true;
    }
    const inputs = p.locator('input[type="file"]');
    if ((await inputs.count().catch(() => 0)) > 0) {
      await inputs.last().setInputFiles(imagePath);
      return true;
    }
    return false;
  };

  // 1. Mark the actual clickable story avatar / "+" button in the top story tray (y < 300)
  const markedTray = await p
    .evaluate(() => {
      for (const old of document.querySelectorAll("[data-monika-story-btn]")) old.removeAttribute("data-monika-story-btn");
      const rx = /^(your story|tu historia|add to story|agregar a historia)$/i;
      for (const el of document.querySelectorAll("span, div, button")) {
        const r = el.getBoundingClientRect();
        if (r.top < 30 || r.top > 310 || r.width < 16) continue;
        const txt = (el.innerText || "").trim();
        if (!rx.test(txt)) continue;
        // Walk up to the story tray item container and pick its button/avatar
        let box = el;
        for (let i = 0; i < 5 && box.parentElement; i++) {
          const pr = box.parentElement.getBoundingClientRect();
          if (pr.width > 160) break;
          box = box.parentElement;
        }
        const btn = box.querySelector('button, [role="button"], img, canvas') || box;
        btn.setAttribute("data-monika-story-btn", "1");
        return true;
      }
      return false;
    })
    .catch(() => false);

  if (markedTray) {
    const trayBtn = p.locator('[data-monika-story-btn="1"]').first();
    if (await tryClickWithChooser(trayBtn)) return true;
    // If she already has an active story, tapping her circle opens a viewer or menu with "Add to your story" / "+"
    const addMore = p
      .locator('button, div[role="button"], a, span')
      .filter({ hasText: /^\s*(add to (your )?story|(agregar|añadir) a (tu|la) historia|story|historia)\s*$/i })
      .first();
    if (await waitVisible(addMore, 2000)) {
      if (await tryClickWithChooser(addMore)) return true;
    }
  }

  // 2. Try top-bar Create / "+" button -> "Story" / "Historia"
  const createBtn = p
    .locator('svg[aria-label*="New" i], svg[aria-label*="Nuev" i], svg[aria-label*="Create" i], svg[aria-label*="Crear" i], [aria-label*="New story" i], [aria-label*="Nueva historia" i]')
    .first();
  if (await waitVisible(createBtn, 2500)) {
    if (await tryClickWithChooser(createBtn)) return true;
    const storyOpt = p.locator('button, div[role="button"], a, span').filter({ hasText: /^\s*(Story|Historia)\s*$/i }).first();
    if (await waitVisible(storyOpt, 2500)) {
      if (await tryClickWithChooser(storyOpt)) return true;
    }
  }

  // 3. Direct hidden file input fallback
  const anyInput = p.locator('input[type="file"]');
  if ((await anyInput.count().catch(() => 0)) > 0) {
    await anyInput.first().setInputFiles(imagePath);
    return true;
  }
  return false;
}

// dryRun walks up to the final button, saves a screenshot of what would be published and stops.
// audience: "close_friends" (prefers Mejores amigos / Close Friends button) | "story"
async function publishStory({ imagePath, text = "", audience = "story", mode = "", dryRun = false, autonomous = false } = {}) {
  requirePublishable(imagePath);
  requireSafeText(text);
  if (!dryRun) requireCap("stories");
  const where = await resolveMode(mode, { autonomous });
  const ownerHandle = String(deps.getSettings().instagramTargetUser || "").replace(/^@/, "").trim().toLowerCase();
  const result = await exclusive(async () => {
    await ig.withLock(() => showPage("instagram", where, { autonomous }));
    return ig.withIgPage((desktop, h) =>
      withMobilePage(desktop, async (p) => {
        await p.goto(SITES.instagram, { waitUntil: "domcontentloaded", timeout: 30000 });
        await p.waitForTimeout(3500);
        h.checkChallengeOrLogin(p);
        await checkLoggedOut("instagram", p);
        await h.dismissPopups(p);
        const uploaded = await uploadStoryImageOnMobile(p, imagePath);
        if (!uploaded) {
          throw new Error('Could not open the Story uploader on Instagram (not logged in, or Instagram changed the page).');
        }
        await p.waitForTimeout(2600);

        // Some mobile layouts show a "Next" / "Siguiente" arrow before the final Share / Close Friends bar
        const nextStepBtn = p
          .locator('button, div[role="button"], [aria-label*="Next" i], [aria-label*="Siguiente" i]')
          .filter({ hasText: /^\s*(Next|Siguiente)\s*$/i })
          .or(p.locator('[aria-label="Next"], [aria-label="Siguiente"]'))
          .first();
        if (await waitVisible(nextStepBtn, 2000)) {
          await nextStepBtn.click().catch(() => {});
          await p.waitForTimeout(1800);
        }

        // Match both visible text AND aria-label on Instagram's mobile Story composer buttons
        const markShareButtons = await p
          .evaluate((wantCf) => {
            for (const el of document.querySelectorAll("[data-monika-story-share]")) el.removeAttribute("data-monika-story-share");
            const cfRx = /close friends|mejores amigos/i;
            const storyRx = /add to (your )?story|(agregar|añadir) a (tu|la) historia|your story|tu historia|share to story|compartir/i;
            const candidates = Array.from(document.querySelectorAll('button, div[role="button"], a[role="button"], svg[aria-label]'));
            const findMatch = (rx) => {
              for (const el of candidates) {
                const r = el.getBoundingClientRect();
                if (r.width < 16 || r.height < 16 || r.bottom < 40) continue;
                const label = `${el.innerText || ""} ${el.getAttribute("aria-label") || ""}`.trim();
                if (rx.test(label)) return el.closest('button, div[role="button"], a[role="button"]') || el;
              }
              return null;
            };
            const cf = wantCf ? findMatch(cfRx) : null;
            if (cf) {
              cf.setAttribute("data-monika-story-share", "close_friends");
              return { found: "close_friends" };
            }
            const st = findMatch(storyRx);
            if (st) {
              st.setAttribute("data-monika-story-share", "story");
              return { found: "story" };
            }
            const seenLabels = candidates
              .map((el) => `${(el.innerText || "").trim()}|${el.getAttribute("aria-label") || ""}`)
              .filter((s) => s !== "|")
              .slice(0, 15);
            return { found: "", seenLabels };
          }, audience === "close_friends")
          .catch(() => ({ found: "", seenLabels: [] }));

        const shot = path.join(vault.VAULT_ROOT, "Stories", "prueba (no publicada).jpg");
        if (dryRun) {
          await p.screenshot({ path: shot, type: "jpeg", quality: 80 }).catch(() => {});
        }
        if (!markShareButtons.found) {
          throw new Error(`Story preview loaded, but Share button not matched (labels: ${(markShareButtons.seenLabels || []).join("; ").slice(0, 200)}).`);
        }
        const audienceUsed = markShareButtons.found;
        if (dryRun) {
          return { ok: true, dryRun: true, audienceUsed, screenshot: shot };
        }
        const chosenBtn = p.locator(`[data-monika-story-share="${audienceUsed}"]`).first();
        await chosenBtn.click();
        await p.waitForTimeout(2500);

        // If Close Friends list was empty, Instagram opens a one-time setup picker: ONLY ever add the configured owner handle!
        if (hasCloseFriends && ownerHandle) {
          const cfSearch = p.locator('div[role="dialog"] input[type="text"], input[placeholder*="Search" i], input[placeholder*="Buscar" i]').first();
          if (await waitVisible(cfSearch, 2000)) {
            await cfSearch.click().catch(() => {});
            await p.keyboard.type(ownerHandle, { delay: 25 });
            await p.waitForTimeout(1500);
            const exactOwner = p.getByText(new RegExp(`^@?${ownerHandle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i")).first();
            if (await waitVisible(exactOwner, 3000)) {
              await exactOwner.click().catch(() => {});
              await p.waitForTimeout(600);
              const doneBtn = p.locator('button, div[role="button"]').filter({ hasText: /^\s*(Done|Listo|Add|Agregar|Share|Compartir)\s*$/i }).first();
              if (await waitVisible(doneBtn, 3000)) await doneBtn.click().catch(() => {});
            }
          }
        }

        await p.waitForTimeout(4500);
        return { ok: true, dryRun: false, audienceUsed };
      })
    );
  });
  if (!dryRun) {
    bump("stories");
    vault.archivePublished("Stories", { imagePath, text });
    ig.setLastActivity(result.audienceUsed === "close_friends" ? "Monika subió una historia a Mejores amigos." : "Monika subió una historia.");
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

  const marked = await p
    .evaluate(() => {
      for (const old of document.querySelectorAll("[data-monika-note-btn]")) old.removeAttribute("data-monika-note-btn");
      const rx = /(^|\n)\s*(your note|tu nota|note\.{2,3}|nota\.{2,3}|leave a note|deja una nota|share a (?:note|thought)\.?|compart(?:e|ir) una (?:nota|idea)\.?|add a note|agregar una nota|drop a thought|what'?s on your mind\??|¿?qu[eé] est[aá]s pensando\??)\s*($|\n)/i;
      const nodes = Array.from(document.querySelectorAll('div[role="button"], button, span, a'));
      for (const el of nodes) {
        const r = el.getBoundingClientRect();
        if (r.top < 8 || r.top > 310 || r.width < 24 || r.height < 12) continue;
        const txt = (el.innerText || el.getAttribute("aria-label") || "").trim();
        if (!txt || txt.length > 140 || !rx.test(txt)) continue;
        const clickable = el.closest('div[role="button"], button') || el;
        clickable.setAttribute("data-monika-note-btn", "1");
        return true;
      }
      return false;
    })
    .catch(() => false);
  if (!marked) return null;
  await p.locator('[data-monika-note-btn="1"]').first().click();
  await p.waitForTimeout(1200);

  // If she already had a Note active, Instagram shows a menu with "Leave a new note" / "Dejar una nota nueva" first.
  const replaceBtn = p
    .locator('div[role="dialog"] button, div[role="dialog"] div[role="button"], button, div[role="button"]')
    .filter({ hasText: /leave a new note|dejar una nota nueva|new note|nueva nota|replace note|reemplazar nota/i })
    .first();
  if (await waitVisible(replaceBtn, 1800)) {
    await replaceBtn.click();
    await p.waitForTimeout(1000);
  }

  const box = p
    .locator('div[role="dialog"] [contenteditable="true"], div[role="dialog"] textarea, div[role="dialog"] input[type="text"], textarea[maxlength="60"], textarea[placeholder*="thought" i], textarea[placeholder*="idea" i], textarea[placeholder*="nota" i], [role="textbox"][contenteditable="true"]')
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
    await ig.withLock(() => showPage("instagram", where, { autonomous }));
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
