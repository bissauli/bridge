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

function validateUrl(raw) {
  let u = String(raw || "").trim();
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  const parsed = new URL(u);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are allowed.");
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
    throw new Error("Localhost URLs are blocked in Monika's browser.");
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
async function placeWindow(p, area) {
  if (headlessMode || !area) return false;
  const cdp = await p.context().newCDPSession(p);
  try {
    const { windowId } = await cdp.send("Browser.getWindowForTarget");
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { left: area.x, top: area.y, width: area.w, height: area.h } });
    await p.bringToFront().catch(() => {});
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
