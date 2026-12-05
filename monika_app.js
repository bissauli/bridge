// "Monika App": the panel, games, diary and browser in one desktop window (Edge app mode: no address
// bar or tabs, own taskbar entry and window). Single instance — if the window is already open we
// focus it and tell it which tab to show (the page polls /api/app/poll every few seconds).
const fs = require("fs");
const { spawn } = require("child_process");
const { logLine } = require("./monika_evolution");

const APP_TITLE = "Monika App";
const PROFILE_DIR = "E:\\DDLCDesktop\\monika_app_profile";
const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];

let lastPollAt = 0;
let lastLaunchAt = 0;
let pendingNav = null;

function findEdge() {
  return EDGE_CANDIDATES.find((p) => fs.existsSync(p)) || "";
}

// Called by the app page every few seconds: marks the window as alive and hands over a pending tab switch.
function notePoll() {
  lastPollAt = Date.now();
  const nav = pendingNav;
  pendingNav = null;
  return nav;
}

function isOpen() {
  return Date.now() - lastPollAt < 9000;
}

function cleanTab(tab) {
  return String(tab || "").replace(/[^a-z0-9-]/gi, "").slice(0, 32);
}

async function open(tab = "", { port = 11435, focusByTitle = null } = {}) {
  const t = cleanTab(tab);
  if (isOpen() || Date.now() - lastLaunchAt < 8000) {
    if (t) pendingNav = t;
    if (typeof focusByTitle === "function") await focusByTitle(APP_TITLE).catch(() => {});
    return { ok: true, action: "focused", tab: t };
  }
  const edge = findEdge();
  if (!edge) return { ok: false, error: "Microsoft Edge not found (needed to show the Monika app window)." };
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  lastLaunchAt = Date.now();
  const url = `http://127.0.0.1:${port}/?app=1${t ? `#${t}` : ""}`; // ?app=1: only this window answers tab-switch requests
  const child = spawn(
    edge,
    [
      `--app=${url}`,
      `--user-data-dir=${PROFILE_DIR}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1280,860",
      "--disable-features=Translate,msEdgeSidebarV2,msHubApps,msUndersideButton",
    ],
    { detached: true, stdio: "ignore", windowsHide: false }
  );
  child.on("error", (err) => logLine("WARN", `Monika App launch failed: ${err.message}`));
  child.unref();
  logLine("INFO", `Monika App window launched${t ? ` (tab ${t})` : ""}`);
  return { ok: true, action: "launched", tab: t };
}

module.exports = { APP_TITLE, open, notePoll, isOpen };
