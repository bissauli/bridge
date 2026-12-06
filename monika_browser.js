const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright-core");

const PROFILE_DIR = "E:\\DDLCDesktop\\monika_browser_profile";
const SCREENSHOT_PATH = path.join(__dirname, "monika_browser_last.jpg");

const BROWSER_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];

function findBrowserExecutable() {
  for (const p of BROWSER_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("No Chromium/Edge browser executable found on this PC.");
}

function isBlockedHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  if (h.includes(":")) return true;
  return /^(0|10|127)\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h);
}

function validateUrl(raw) {
  let u = String(raw || "").trim();
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  const parsed = new URL(u);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are allowed.");
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new Error("Local/private network URLs are blocked in Monika's browser.");
  }
  return parsed.toString();
}

let context = null;
let page = null;     // Dedicated tab for web browsing (/browser & search)
let igPage = null;   // Dedicated tab for Instagram DMs / Reels / Profile / Posts
let history = [];
let lastUpdated = null;
let headlessMode = true;
let launchPromise = null;

async function ensureContext() {
  if (context) {
    try {
      // Verify context is still alive
      context.pages();
      return context;
    } catch {
      context = null;
      page = null;
      igPage = null;
    }
  }
  if (launchPromise) return launchPromise;

  launchPromise = (async () => {
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    const executablePath = findBrowserExecutable();
    const ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
      executablePath,
      headless: headlessMode,
      viewport: headlessMode ? { width: 1280, height: 800 } : null,
      args: [
        "--disable-blink-features=AutomationControlled",
        "--no-first-run",
        "--no-default-browser-check",
      ],
    });
    ctx.on("close", () => {
      if (context === ctx) {
        context = null;
        page = null;
        igPage = null;
      }
    });
    context = ctx;
    return ctx;
  })();

  try {
    return await launchPromise;
  } finally {
    launchPromise = null;
  }
}

async function ensureBrowser() {
  const ctx = await ensureContext();
  if (page && !page.isClosed()) return page;
  const existing = ctx.pages().find((p) => p !== igPage && !p.isClosed());
  page = existing || (await ctx.newPage());
  page.setDefaultTimeout(15000);
  return page;
}

async function getInstagramPage() {
  const ctx = await ensureContext();
  if (igPage && !igPage.isClosed()) return igPage;
  // Reuse an already-open Instagram tab if present, otherwise open a clean dedicated tab
  const existingIg = ctx.pages().find((p) => p !== page && !p.isClosed() && p.url().includes("instagram.com"));
  if (existingIg) {
    igPage = existingIg;
  } else if (!page || page.isClosed()) {
    // First tab can be reserved for browsing, open dedicated IG tab cleanly
    page = ctx.pages()[0] || (await ctx.newPage());
    page.setDefaultTimeout(15000);
    igPage = await ctx.newPage();
  } else {
    igPage = await ctx.newPage();
  }
  igPage.setDefaultTimeout(15000);
  return igPage;
}

async function setHeadless(isHeadless) {
  const next = Boolean(isHeadless);
  if (next === headlessMode) return getStatus();
  headlessMode = next;
  const prevUrl = page && !page.isClosed() ? page.url() : "";
  await closeBrowser();
  if (prevUrl && prevUrl !== "about:blank") {
    await openUrl(prevUrl).catch(() => {});
  }
  return getStatus();
}

// Move the real window holding this tab onto a monitor work area (headed mode only).
async function placeWindow(p, area, { noFocus = false } = {}) {
  if (headlessMode || !area) return false;
  const cdp = await p.context().newCDPSession(p);
  try {
    const { windowId } = await cdp.send("Browser.getWindowForTarget");
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { left: area.x, top: area.y, width: area.w, height: area.h } });
    if (!noFocus) {
      await p.bringToFront().catch(() => {});
    }
    return true;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

const isHeadless = () => headlessMode;

async function capturePageState(p) {
  try {
    await p.screenshot({ path: SCREENSHOT_PATH, type: "jpeg", quality: 72 });
    lastUpdated = new Date().toISOString();
  } catch {}

  const state = await p.evaluate(() => {
    const title = document.title || "";
    const bodyText = (document.body?.innerText || "")
      .replace(/\s+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, 3500);
    const links = Array.from(document.querySelectorAll("a[href]"))
      .map((a) => ({
        text: (a.innerText || "").replace(/\s+/g, " ").trim().slice(0, 80),
        href: a.href,
      }))
      .filter((l) => l.text && /^https?:\/\//i.test(l.href))
      .slice(0, 15);
    return { title, text: bodyText, links };
  });

  const url = p.url();
  if (url && url !== "about:blank") {
    const entry = { url, title: state.title || url, at: new Date().toISOString() };
    if (!history.length || history[0].url !== url) {
      history.unshift(entry);
      if (history.length > 25) history = history.slice(0, 25);
    }
  }
  return { url, ...state };
}

async function openUrl(rawUrl) {
  const url = validateUrl(rawUrl);
  const p = await ensureBrowser();
  await p.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
  await p.waitForTimeout(800);
  return capturePageState(p);
}

async function searchWeb(query) {
  const q = String(query || "").trim();
  if (!q) throw new Error("Empty search query.");
  const url = `https://www.bing.com/search?q=${encodeURIComponent(q)}`;
  const p = await ensureBrowser();
  await p.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
  await p.waitForTimeout(800);
  return capturePageState(p);
}

const WIKI_HEADERS = {
  "User-Agent": "MonikaCompanionBridge/1.0 (local desktop companion; educational reading)",
  Accept: "application/json",
};

async function resolveWikipediaTarget(query, preferredLang = "es") {
  const clean = String(query || "").trim();
  const looksEnglish = /\b(the|of|in|and|subculture|modeling|history|philosophy|design|engine|game|consciousness|fashion|anime|style|theory)\b/i.test(clean) && !/[áéíóúñ]/i.test(clean);
  const primary = preferredLang === "en" || looksEnglish ? "en" : "es";
  const secondary = primary === "es" ? "en" : "es";
  const langs = [primary, secondary];

  if (!clean || /^random$/i.test(clean)) {
    const r = await fetch(`https://${primary}.wikipedia.org/api/rest_v1/page/random/summary`, {
      headers: WIKI_HEADERS,
      signal: AbortSignal.timeout(10000),
    });
    if (r.ok) {
      const d = await r.json();
      const pageUrl = d?.content_urls?.desktop?.page || `https://${primary}.wikipedia.org/wiki/${encodeURIComponent(d.title || "")}`;
      return { lang: primary, title: d.title || "Wikipedia", url: pageUrl, extract: d.extract || "" };
    }
  }

  let fallbackCandidate = null;
  const qNorm = clean.toLowerCase();
  for (const l of langs) {
    try {
      const apiUrl =
        `https://${l}.wikipedia.org/w/api.php?action=query&list=search` +
        `&srsearch=${encodeURIComponent(clean)}&srlimit=3&utf8=1&format=json`;
      const res = await fetch(apiUrl, { headers: WIKI_HEADERS, signal: AbortSignal.timeout(10000) });
      if (!res.ok) continue;
      const data = await res.json();
      const hits = data?.query?.search || [];
      const exactish = hits.find((h) => h?.title && (h.title.toLowerCase() === qNorm || h.title.toLowerCase().includes(qNorm) || qNorm.includes(h.title.toLowerCase())));
      const hit = exactish || hits[0];
      if (!hit || !hit.title) continue;
      const slug = encodeURIComponent(hit.title.replace(/ /g, "_"));
      const sumRes = await fetch(`https://${l}.wikipedia.org/api/rest_v1/page/summary/${slug}`, {
        headers: WIKI_HEADERS,
        signal: AbortSignal.timeout(8000),
      }).catch(() => null);
      const sumData = sumRes && sumRes.ok ? await sumRes.json().catch(() => ({})) : {};
      const cand = {
        lang: l,
        title: hit.title,
        url: sumData?.content_urls?.desktop?.page || `https://${l}.wikipedia.org/wiki/${slug}`,
        extract: String(sumData?.extract || "").trim(),
      };
      if (exactish) return cand;
      if (!fallbackCandidate) fallbackCandidate = cand;
    } catch {}
  }
  return fallbackCandidate;
}

async function readWikipedia(topic = "", preferredLang = "es") {
  const target = await resolveWikipediaTarget(topic, preferredLang);
  if (!target) {
    throw new Error(`No Wikipedia article found for "${topic}".`);
  }
  try {
    const p = await ensureBrowser();
    await p.goto(validateUrl(target.url), { waitUntil: "domcontentloaded", timeout: 20000 });
    await p.waitForTimeout(700);
    try {
      await p.screenshot({ path: SCREENSHOT_PATH, type: "jpeg", quality: 72 });
      lastUpdated = new Date().toISOString();
    } catch {}
    const parsed = await p.evaluate(() => {
      const heading = (document.querySelector("#firstHeading")?.innerText || document.title || "").trim();
      const paras = Array.from(document.querySelectorAll("#mw-content-text .mw-parser-output > p"))
        .map((el) => (el.innerText || "").replace(/\[\d+\]/g, "").replace(/\s+/g, " ").trim())
        .filter((t) => t.length >= 45)
        .slice(0, 8);
      const related = [];
      const seen = new Set();
      for (const a of document.querySelectorAll("#mw-content-text .mw-parser-output > p a[href^='/wiki/']")) {
        const href = a.getAttribute("href") || "";
        if (!href || href.includes(":") || href.includes("#")) continue;
        const label = (a.getAttribute("title") || a.innerText || "").trim();
        if (label.length < 3 || label.length > 60 || /^\d+$/.test(label)) continue;
        const k = label.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        related.push(label);
        if (related.length >= 8) break;
      }
      return { heading, text: paras.join("\n\n").slice(0, 4200), related };
    });
    const finalUrl = p.url();
    if (finalUrl && finalUrl !== "about:blank") {
      const entry = { url: finalUrl, title: parsed.heading || target.title, at: new Date().toISOString() };
      if (!history.length || history[0].url !== finalUrl) {
        history.unshift(entry);
        if (history.length > 25) history = history.slice(0, 25);
      }
    }
    return {
      ok: true,
      url: finalUrl,
      lang: target.lang,
      title: parsed.heading || target.title,
      text: parsed.text || target.extract,
      relatedTopics: parsed.related || [],
    };
  } catch {
    // Fallback to clean REST summary extract if Playwright tab is busy or offline-cached
    return {
      ok: Boolean(target.extract),
      url: target.url,
      lang: target.lang,
      title: target.title,
      text: target.extract,
      relatedTopics: [],
    };
  }
}

async function searchAndReadWeb(query) {
  const serp = await searchWeb(query);
  const skipHost = /(^|\.)(bing\.com|microsoft\.com|msn\.com|go\.microsoft\.com|login\.live\.com)$/i;
  const candidate = (serp.links || []).find((l) => {
    try {
      const u = new URL(l.href);
      return (u.protocol === "https:" || u.protocol === "http:") && !skipHost.test(u.hostname) && !isBlockedHost(u.hostname) && l.text.length >= 10;
    } catch {
      return false;
    }
  });
  if (!candidate) return serp;
  try {
    const p = await ensureBrowser();
    await p.goto(validateUrl(candidate.href), { waitUntil: "domcontentloaded", timeout: 18000 });
    await p.waitForTimeout(800);
    const articleText = await p
      .evaluate(() => {
        const root = document.querySelector("article, main, [role='main']") || document.body;
        const paras = Array.from(root.querySelectorAll("p"))
          .map((el) => (el.innerText || "").replace(/\s+/g, " ").trim())
          .filter((t) => t.length >= 40)
          .slice(0, 10);
        return paras.join("\n\n").slice(0, 3800);
      })
      .catch(() => "");
    const snap = await capturePageState(p);
    return {
      ...snap,
      text: articleText.length >= 160 ? articleText : snap.text,
      searchedQuery: query,
    };
  } catch {
    return serp;
  }
}

async function clickText(targetText) {
  const t = String(targetText || "").trim();
  if (!t) throw new Error("Missing link/button text to click.");
  const p = await ensureBrowser();
  const locator = p.getByText(t, { exact: false }).first();
  await locator.click({ timeout: 8000 });
  await p.waitForLoadState("domcontentloaded", { timeout: 10000 }).catch(() => {});
  await p.waitForTimeout(700);
  return capturePageState(p);
}

async function scrollPage(direction = "down") {
  const p = await ensureBrowser();
  const delta = direction === "up" ? -600 : 600;
  await p.mouse.wheel(0, delta);
  await p.waitForTimeout(400);
  return capturePageState(p);
}

async function readPage() {
  const p = await ensureBrowser();
  return capturePageState(p);
}

async function closeBrowser() {
  if (context) {
    const ctx = context;
    context = null;
    page = null;
    igPage = null;
    try { await ctx.close(); } catch {}
  }
}

function getStatus() {
  const activeTab = (page && !page.isClosed()) ? page : ((igPage && !igPage.isClosed()) ? igPage : null);
  return {
    running: Boolean(context && activeTab),
    headless: headlessMode,
    url: activeTab ? activeTab.url() : "",
    profileDir: PROFILE_DIR,
    hasScreenshot: fs.existsSync(SCREENSHOT_PATH),
    lastUpdated,
    history,
  };
}

function getPage() {
  return page;
}

module.exports = {
  PROFILE_DIR,
  SCREENSHOT_PATH,
  openUrl,
  searchWeb,
  searchAndReadWeb,
  readWikipedia,
  clickText,
  scrollPage,
  readPage,
  closeBrowser,
  setHeadless,
  getStatus,
  getPage,
  getInstagramPage,
  ensureBrowser,
  placeWindow,
  isHeadless,
};
