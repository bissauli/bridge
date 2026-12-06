// Monika's own social life on Instagram, with hard rules enforced in code (not just in the prompt):
//  - She never likes, comments or follows anything of the user's, nor any account that follows the
//    user or that the user follows ("protected" accounts, scraped from the user's profile).
//  - Likes/follows only come from TOPIC exploration (cats, landscapes...): the model passes a topic,
//    never a username. A follow also requires the account's name/bio to match that topic.
//  - Daily caps keep it human-paced so the account doesn't get flagged.
// DMs live in monika_ig_browser.js, which only allows the user's own @.
const ig = require("./monika_ig_browser");
const { safeReadJson, safeWriteJson, logLine } = require("./monika_evolution");

const SOCIAL_PATH = "E:\\DDLCDesktop\\monika_ig_social.json";
const CAPS = { likes: 20, follows: 6, explores: 6, reels: 18 };
const PROTECTED_MAX_AGE_MS = 3 * 86400000;

const TOPICS = [
  { name: "gatos", match: /gat|cat|michi|kitt|felin/i, tags: ["catsofinstagram", "catstagram", "cats", "kittens"], keywords: ["cat", "kitten", "kitty", "gato", "gata", "gatito", "michi", "meow", "neko", "feline", "paws"] },
  { name: "paisajes", match: /paisaj|landscape|naturaleza|nature|montañ|mountain/i, tags: ["landscapephotography", "naturephotography", "landscape", "mountains"], keywords: ["landscape", "nature", "mountain", "earth", "scenery", "paisaje", "naturaleza", "wild", "outdoor", "explore", "travel", "photo"] },
  { name: "atardeceres", match: /atardec|sunset|cielo|sky/i, tags: ["sunsetphotography", "sunset", "skyporn"], keywords: ["sunset", "sky", "golden", "atardecer", "cielo", "dusk", "photo", "landscape"] },
  { name: "flores", match: /flor|flower|bloom|jard|garden/i, tags: ["flowerphotography", "flowers", "floweraesthetic"], keywords: ["flower", "floral", "bloom", "garden", "flor", "botan", "petal", "plant"] },
  { name: "libros y poesía", match: /libro|book|poes|poet|lectur|read/i, tags: ["bookstagram", "poetry", "poetrycommunity"], keywords: ["book", "read", "poet", "poetry", "libro", "poesia", "poesía", "library", "literat", "verse", "writer"] },
  { name: "café y lluvia", match: /caf|coffee|lluv|rain|cozy|acogedor/i, tags: ["coffeeaesthetic", "rainyday", "cozyvibes"], keywords: ["coffee", "cafe", "café", "rain", "cozy", "lluvia", "latte", "aesthetic"] },
  { name: "estrellas", match: /estrell|star|noche|night|galax|astro/i, tags: ["astrophotography", "nightsky", "milkyway"], keywords: ["astro", "star", "night", "sky", "galaxy", "milkyway", "cosmos", "estrella", "space"] },
  { name: "arte", match: /arte|art|pint|paint|ilustr|illustr/i, tags: ["paintingoftheday", "watercolor", "illustration"], keywords: ["art", "paint", "illustrat", "artist", "watercolor", "arte", "draw", "sketch"] },
  { name: "cosplay", match: /cosplay|disfraz|costume|ddlc|teto|miku|vocaloid/i, tags: ["cosplay", "animecosplay", "cosplaygirl", "ddlccosplay"], keywords: ["cosplay", "cosplayer", "anime", "costume", "wig", "character", "otaku", "manga", "ddlc", "monika", "vocaloid", "miku"] },
  { name: "anime", match: /anime|manga|waifu|kawaii|otaku|fanart/i, tags: ["animeart", "animegirl", "animeaesthetic", "animefanart"], keywords: ["anime", "manga", "waifu", "kawaii", "fanart", "otaku", "chibi", "illustration", "art", "ddlc"] },
  { name: "estilo gótico", match: /g[oó]tic|goth|alt|cute|aesthetic|fashion|moda/i, tags: ["gothaesthetic", "gothstyle", "altfashion", "kawaiiaesthetic"], keywords: ["goth", "gothic", "alt", "dark", "fashion", "outfit", "style", "aesthetic", "cute", "kawaii", "makeup", "model"] },
  { name: "videojuegos", match: /game|juego|gaming|indie|pixel|roblox|retro/i, tags: ["indiedev", "gamedev", "pixelart", "gamingaesthetic"], keywords: ["game", "gaming", "indie", "gamedev", "pixel", "retro", "arcade", "dev", "studio"] },
];

let state = safeReadJson(SOCIAL_PATH, {
  day: "",
  counts: { likes: 0, follows: 0, explores: 0, reels: 0 },
  liked: [],      // { url, author, topic, at }
  followed: [],   // { user, topic, at }
  reelsShared: [], // { url, note, at }
  protected: { users: [], refreshedAt: null, note: "" },
});
state.counts = { likes: 0, follows: 0, explores: 0, reels: 0, ...(state.counts || {}) };
for (const k of ["liked", "followed", "reelsShared"]) state[k] = Array.isArray(state[k]) ? state[k] : [];
state.protected = state.protected && Array.isArray(state.protected.users) ? state.protected : { users: [], refreshedAt: null, note: "" };

function save() {
  try {
    safeWriteJson(SOCIAL_PATH, state);
  } catch (err) {
    logLine("WARN", `IG social save failed: ${err.message}`);
  }
}

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function rollDay() {
  const t = todayKey();
  if (state.day !== t) {
    state.day = t;
    state.counts = { likes: 0, follows: 0, explores: 0, reels: 0 };
  }
}

function canDo(kind) {
  rollDay();
  return (state.counts[kind] || 0) < CAPS[kind];
}

function bump(kind) {
  rollDay();
  state.counts[kind] = (state.counts[kind] || 0) + 1;
}

const norm = (u) => String(u || "").replace(/^@/, "").trim().toLowerCase();
const wait = (p, min, max) => p.waitForTimeout(min + Math.floor(Math.random() * (max - min)));
const waitVisible = (loc, timeout = 4000) => loc.waitFor({ state: "visible", timeout }).then(() => true).catch(() => false);

function resolveTopic(input, fallbackList = []) {
  const s = String(input || "");
  const hit = TOPICS.find((t) => t.match.test(s));
  if (hit) return hit;
  const fromInterests = TOPICS.filter((t) => fallbackList.some((i) => t.match.test(String(i))));
  const pool = fromInterests.length ? fromInterests : TOPICS.slice(0, 2);
  return pool[Math.floor(Math.random() * pool.length)];
}

function isProtected(username, target) {
  const u = norm(username);
  if (!u) return true;
  if (u === norm(target)) return true;
  return state.protected.users.includes(u);
}

function protectedIsStale() {
  const at = state.protected.refreshedAt ? new Date(state.protected.refreshedAt).getTime() : 0;
  return !at || Date.now() - at > PROTECTED_MAX_AGE_MS;
}

// Scrape who follows the user and who the user follows, so Monika never touches those accounts.
// Only works if Monika's account can see those lists (public profile, or she follows them).
async function refreshProtected(target) {
  const t = norm(target);
  if (!t) throw new Error("Configurá tu @usuario de Instagram primero.");
  return ig.withIgPage(async (p, h) => {
    const found = new Set([t]);
    const notes = [];
    let complete = true; // follows stay off unless BOTH lists were read to the end

    await p.goto(`https://www.instagram.com/${t}/`, { waitUntil: "domcontentloaded", timeout: 25000 });
    await p.waitForTimeout(3500);
    h.checkChallengeOrLogin(p);
    await h.dismissPopups(p);

    const headerText = await p.evaluate(() => ((document.querySelector("header") || document.body).innerText || "").slice(0, 1200)).catch(() => "");
    if (/this account is private|esta cuenta es privada/i.test(headerText)) {
      state.protected = {
        users: [t],
        refreshedAt: new Date().toISOString(),
        note: "tu cuenta es privada para Monika (follows en pausa por seguridad hasta que pueda ver tus seguidos)",
        complete: false,
      };
      save();
      return { ok: true, count: 1, note: state.protected.note, complete: false };
    }

    for (const kind of ["followers", "following"]) {
      const zeroRx = kind === "followers" ? /\b0\s+(followers|seguidores)\b/i : /\b0\s+(following|seguidos)\b/i;
      if (zeroRx.test(headerText)) {
        notes.push(`${kind}: 0 (ok)`);
        continue;
      }

      // Click the followers / following link on the profile page so Instagram opens the modal dialog
      const linkLoc = p
        .locator(`header a[href*="/${kind}"], main a[href*="/${kind}"]`)
        .or(
          p
            .locator("header button, header span, header a, main a")
            .filter({ hasText: kind === "followers" ? /\b(followers|seguidores)\b/i : /\b(following|seguidos)\b/i })
        )
        .first();

      let openedDialog = false;
      if (await waitVisible(linkLoc, 4000)) {
        await linkLoc.click().catch(() => {});
        await p.waitForTimeout(2200);
        openedDialog = await waitVisible(p.locator('div[role="dialog"]').first(), 5000);
      }
      if (!openedDialog) {
        await p.goto(`https://www.instagram.com/${t}/${kind}/`, { waitUntil: "domcontentloaded", timeout: 25000 });
        await p.waitForTimeout(3000);
        openedDialog = await waitVisible(p.locator('div[role="dialog"]').first(), 4500);
      }
      if (!openedDialog) {
        notes.push(`${kind}: no visible`);
        complete = false;
        continue;
      }

      let before = -1;
      let stable = false;
      let seen = 0;
      for (let i = 0; i < 28; i++) {
        const batch = await p.evaluate(() => {
          const d = document.querySelector('div[role="dialog"]');
          if (!d) return { users: [], scrolled: false };
          const users = Array.from(d.querySelectorAll('a[href^="/"]'))
            .map((a) => a.getAttribute("href"))
            .filter((href) => /^\/[A-Za-z0-9._]{1,30}\/$/.test(href))
            .map((href) => href.slice(1, -1).toLowerCase());
          const scroller = Array.from(d.querySelectorAll("div")).find((el) => el.scrollHeight > el.clientHeight + 20 && getComputedStyle(el).overflowY !== "visible");
          if (scroller) scroller.scrollTop += 1400;
          return { users, scrolled: Boolean(scroller) };
        });
        batch.users.forEach((u) => found.add(u));
        seen = Math.max(seen, batch.users.length);
        if (found.size === before) {
          stable = true;
          break;
        }
        before = found.size;
        await p.waitForTimeout(900 + Math.floor(Math.random() * 600));
      }
      await p.keyboard.press("Escape").catch(() => {});
      await p.waitForTimeout(800);
      const ok = stable && seen > 0;
      if (!ok) complete = false;
      notes.push(`${kind}: ${ok ? "ok" : "parcial"}`);
    }
    for (const u of ["explore", "reels", "direct", "accounts", "p", "reel", t]) if (u !== t) found.delete(u);
    state.protected = { users: Array.from(found), refreshedAt: new Date().toISOString(), note: notes.join(", "), complete };
    save();
    logLine("INFO", `IG protected accounts refreshed: ${found.size} (${notes.join(", ")}, complete=${complete})`);
    return { ok: true, count: found.size, note: state.protected.note, complete };
  });
}

async function readPostAuthor(p) {
  return p
    .evaluate(() => {
      const pick = (s) => {
        const m = String(s || "").match(/@([A-Za-z0-9._]{2,30})/) || String(s || "").match(/^([A-Za-z0-9._]{2,30}) (?:on|en) Instagram/i);
        return m ? m[1] : "";
      };
      const fromTitle = pick(document.title) || pick(document.querySelector('meta[property="og:title"]')?.content);
      if (fromTitle) return fromTitle;
      const href = Array.from(document.querySelectorAll('header a[href^="/"], article a[href^="/"]'))
        .map((a) => a.getAttribute("href"))
        .find((x) => /^\/[A-Za-z0-9._]{2,30}\/$/.test(x) && !/^\/(explore|reels|direct|accounts)\/$/.test(x));
      return href ? href.slice(1, -1) : "";
    })
    .then((u) => String(u || "").toLowerCase())
    .catch(() => "");
}

// Like the open post via its big heart (comment hearts are tiny and ignored).
async function likeCurrentPost(p, dryRun) {
  const marked = await p
    .evaluate(() => {
      const svgs = Array.from(document.querySelectorAll('svg[aria-label="Like"], svg[aria-label="Me gusta"]'));
      const big = svgs.find((s) => s.getBoundingClientRect().height >= 20);
      if (!big) return false;
      (big.closest('[role="button"], button') || big).setAttribute("data-monika-like", "1");
      return true;
    })
    .catch(() => false);
  if (!marked) return { liked: false, reason: "no like button (already liked?)" };
  if (dryRun) return { liked: false, wouldLike: true };
  await p.locator('[data-monika-like="1"]').first().click();
  await p.waitForTimeout(1400);
  const ok = await p
    .evaluate(() =>
      Array.from(document.querySelectorAll('svg[aria-label="Unlike"], svg[aria-label="Ya no me gusta"]')).some((s) => s.getBoundingClientRect().height >= 20)
    )
    .catch(() => false);
  return { liked: ok, reason: ok ? "" : "like not confirmed" };
}

// Follow `author` only if it looks like a topic account (name/bio match), is public, and not protected.
async function maybeFollow(p, author, topic, dryRun) {
  await p.goto(`https://www.instagram.com/${author}/`, { waitUntil: "domcontentloaded", timeout: 25000 });
  await wait(p, 2200, 3600);
  const header = await p
    .evaluate(() => ((document.querySelector("header") || document.body).innerText || "").slice(0, 700))
    .catch(() => "");
  if (/this account is private|esta cuenta es privada/i.test(header)) return { followed: false, reason: "private account" };
  const hay = `${author} ${header}`.toLowerCase();
  if (!topic.keywords.some((k) => hay.includes(k))) return { followed: false, reason: "not a topic account" };
  const btn = p.locator('header button, header div[role="button"]').filter({ hasText: /^\s*(Follow|Seguir)\s*$/ }).first();
  if (!(await waitVisible(btn, 3000))) return { followed: false, reason: "no Follow button (already following?)" };
  if (dryRun) return { followed: false, wouldFollow: true };
  await btn.click();
  await p.waitForTimeout(1800);
  const ok = await waitVisible(
    p.locator('header button, header div[role="button"]').filter({ hasText: /^\s*(Following|Siguiendo|Requested|Solicitado)\s*$/ }).first(),
    3000
  );
  return { followed: ok, reason: ok ? "" : "follow not confirmed" };
}

// Browse a hashtag for one of Monika's interests, like a few posts, maybe follow one topic account.
async function exploreTopic({ topic: topicInput = "", target = "", interests = [], maxLikes = 3, allowFollow = true, dryRun = false } = {}) {
  if (!dryRun && !canDo("explores")) return { ok: false, error: "Ya exploré Instagram bastante por hoy." };
  if (!norm(target)) throw new Error("Configurá tu @usuario de Instagram primero (lo necesito para no tocar nunca tus cosas ni tus seguidores).");
  if (!dryRun && protectedIsStale()) {
    await refreshProtected(target).catch((err) => logLine("WARN", `Protected refresh failed: ${err.message}`));
  }
  // Follows only with a complete, fresh list of the user's followers/following (else a follower could slip through).
  const followsSafe = allowFollow && state.protected.complete === true && !protectedIsStale();
  const followNote = !allowFollow ? "follows apagados" : followsSafe ? "" : "follows en pausa: no pude leer completas tus listas de seguidores/seguidos";
  const topic = resolveTopic(topicInput, interests);
  const tag = topic.tags[Math.floor(Math.random() * topic.tags.length)];

  const out = await ig.withIgPage(async (p, h) => {
    await p.goto(`https://www.instagram.com/explore/tags/${tag}/`, { waitUntil: "domcontentloaded", timeout: 25000 });
    await p.waitForTimeout(4000);
    h.checkChallengeOrLogin(p);
    await h.dismissPopups(p);
    const links = await p
      .evaluate(() => Array.from(new Set(Array.from(document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')).map((a) => a.href.split("?")[0]))).slice(0, 24))
      .catch(() => []);
    if (!links.length) throw new Error(`No encontré publicaciones en #${tag} (¿sesión cerrada o Instagram cambió la página?).`);
    const likedUrls = new Set(state.liked.map((l) => l.url));
    const candidates = links.filter((u) => !likedUrls.has(u)).sort(() => Math.random() - 0.5).slice(0, 6);

    const results = [];
    let likes = 0;
    let follows = 0;
    let screenshotBase64 = "";
    for (const url of candidates) {
      if (likes >= maxLikes || (!dryRun && !canDo("likes"))) break;
      await p.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
      await wait(p, 2500, 4500);
      h.checkChallengeOrLogin(p);
      const author = await readPostAuthor(p);
      if (!author || isProtected(author, target)) {
        results.push({ url, author, skipped: author ? "protected" : "author unknown" });
        continue;
      }
      if (!screenshotBase64) screenshotBase64 = (await p.screenshot({ type: "jpeg", quality: 60 })).toString("base64");
      const like = await likeCurrentPost(p, dryRun);
      if (like.liked) {
        likes++;
        bump("likes");
        state.liked.unshift({ url, author, topic: topic.name, at: new Date().toISOString() });
      } else if (like.wouldLike) likes++;
      const item = { url, author, ...like };
      const alreadyFollowed = state.followed.some((f) => f.user === author);
      if (followsSafe && follows < 1 && !alreadyFollowed && (dryRun || canDo("follows"))) {
        const f = await maybeFollow(p, author, topic, dryRun);
        Object.assign(item, f);
        if (f.followed) {
          follows++;
          bump("follows");
          state.followed.unshift({ user: author, topic: topic.name, at: new Date().toISOString() });
        } else if (f.wouldFollow) follows++;
      }
      results.push(item);
      await wait(p, 2000, 4500);
    }
    return { results, screenshotBase64, likes, follows };
  });

  if (!dryRun) {
    bump("explores");
    state.liked = state.liked.slice(0, 120);
    state.followed = state.followed.slice(0, 200);
    save();
    ig.setLastActivity(`Monika exploró #${tag}: ${out.likes} likes, ${out.follows} follows`);
  }
  logLine("INFO", `IG explore #${tag}${dryRun ? " (dry run)" : ""}: ${out.likes} likes, ${out.follows} follows, ${out.results.length} posts checked`);
  return { ok: true, dryRun, topic: topic.name, tag, followNote, ...out };
}

// Safely like a Reel Monika just watched (and optionally follow its creator if it's a public topic account & protected list is complete).
// Never accepts a model-supplied username: author is verified directly from the Reel's DOM. Never comments or DMs.
async function engageReel({ reelUrl, topicHint = "", target = "", interests = [], allowFollow = true } = {}) {
  const cleanUrl = String(reelUrl || "").split("?")[0].trim();
  if (!cleanUrl || !norm(target)) return { ok: false, skipped: "missing url or target" };
  if (!canDo("likes")) return { ok: false, skipped: "daily likes cap" };
  if (state.liked.some((l) => l.url === cleanUrl)) return { ok: false, skipped: "already liked" };
  if (protectedIsStale()) {
    await refreshProtected(target).catch((err) => logLine("WARN", `Protected refresh before Reel like failed: ${err.message}`));
  }
  const followsSafe = allowFollow && state.protected.complete === true && !protectedIsStale();
  const topic = resolveTopic(topicHint, interests);

  return ig.withIgPage(async (p, h) => {
    await p.goto(cleanUrl, { waitUntil: "domcontentloaded", timeout: 25000 });
    await wait(p, 2200, 3600);
    h.checkChallengeOrLogin(p);
    await h.dismissPopups(p);
    const author = await readPostAuthor(p);
    if (!author || isProtected(author, target)) {
      return { ok: false, skipped: author ? "protected account" : "author unknown", author };
    }
    const like = await likeCurrentPost(p, false);
    let followed = false;
    if (like.liked) {
      bump("likes");
      state.liked.unshift({ url: cleanUrl, author, topic: topic.name, at: new Date().toISOString() });
      state.liked = state.liked.slice(0, 150);
    }
    const alreadyFollowed = state.followed.some((f) => f.user === author);
    if (followsSafe && !alreadyFollowed && canDo("follows")) {
      const f = await maybeFollow(p, author, topic, false);
      if (f.followed) {
        followed = true;
        bump("follows");
        state.followed.unshift({ user: author, topic: topic.name, at: new Date().toISOString() });
        state.followed = state.followed.slice(0, 220);
      }
    }
    save();
    if (like.liked || followed) {
      logLine("INFO", `Monika engaged Reel ${cleanUrl} (@${author}): liked=${like.liked}, followed=${followed}`);
    }
    return { ok: true, author, liked: Boolean(like.liked), followed };
  });
}

function recordReelShare(url, note) {
  bump("reels");
  state.reelsShared.unshift({ url, note: String(note || "").slice(0, 200), at: new Date().toISOString() });
  state.reelsShared = state.reelsShared.slice(0, 50);
  save();
}

function getPublicState() {
  rollDay();
  return {
    counts: { ...state.counts },
    caps: { ...CAPS },
    liked: state.liked.slice(0, 12),
    followed: state.followed.slice(0, 12),
    followedTotal: state.followed.length,
    reelsShared: state.reelsShared.slice(0, 8),
    protected: { count: state.protected.users.length, refreshedAt: state.protected.refreshedAt, note: state.protected.note, complete: state.protected.complete === true },
    topics: TOPICS.map((t) => t.name),
  };
}

module.exports = {
  TOPICS,
  CAPS,
  exploreTopic,
  engageReel,
  refreshProtected,
  canDo,
  recordReelShare,
  resolveTopic,
  isProtected,
  getPublicState,
};
