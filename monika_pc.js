const path = require("path");
const { execFile } = require("child_process");
const { safeReadJson, safeWriteJson, logLine } = require("./monika_evolution");

const TODOS_PATH = path.join(__dirname, "todos.json");
const TIMERS_PATH = path.join(__dirname, "timers.json");
const MAX_TIMER_MIN = 1440;
const MAX_LATE_FIRE_MS = 12 * 3600 * 1000; // timers missed while the bridge was off still fire if <12h late
let activeTimers = [];

const PC_STATE_SCRIPT = path.join(__dirname, "pc_state.py");

const ALLOWED_APPS = {
  notepad: "notepad.exe",
  calculator: "calc.exe",
  calc: "calc.exe",
  paint: "mspaint.exe",
  explorer: "explorer.exe",
  files: "explorer.exe",
  steam: "steam://open/main",
  spotify: "spotify:",
  discord: "discord:",
  youtube: "https://www.youtube.com",
  ytmusic: "https://music.youtube.com",
  music: "https://music.youtube.com",
  pinterest: "https://www.pinterest.com",
  google: "https://www.google.com",
  games: "http://127.0.0.1:11435/games",
  minigames: "http://127.0.0.1:11435/games",
  chess: "http://127.0.0.1:11435/games",
  diary: "http://127.0.0.1:11435/diary",
  monikastuff: "E:\\monika's stuff",
  vault: "E:\\monika's stuff",
  vscode: "code",
  edge: "msedge.exe",
  chrome: "chrome.exe",
  settings: "ms-settings:",
  taskmanager: "taskmgr.exe",
};

function runPcStateCmd(args, timeoutMs = 5000) {
  return new Promise((resolve) => {
    execFile("py", [PC_STATE_SCRIPT, ...args], { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      if (err || !stdout) return resolve({ ok: false, error: err?.message || "pc_state failed" });
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch {
        resolve({ ok: false, error: "Invalid pc_state JSON" });
      }
    });
  });
}

async function inspectPcState() {
  const res = await runPcStateCmd(["inspect"]);
  if (res && typeof res.idleSeconds === "number") return res;
  return { idleSeconds: 0, isFullscreen: false, activeWindow: "", activeProcess: "", ddlcRunning: false, failed: true };
}

async function listMonitors() {
  const res = await runPcStateCmd(["monitors"]);
  return Array.isArray(res?.monitors) ? res.monitors : [];
}

async function openDdlcDesktop(ddlcDir = "E:\\DDLCDesktop", { focus = true } = {}) {
  return runPcStateCmd(["open_ddlc", ddlcDir, focus ? "true" : "false"], 8000);
}

async function openUrlInBrowser(url) {
  return runPcStateCmd(["open_url", String(url || "")], 5000);
}

async function focusWindowByTitle(title) {
  return runPcStateCmd(["focus_title", String(title || "")], 5000);
}

// Pages that live inside the Monika App window instead of a browser tab.
const APP_TABS = { games: "games", minigames: "games", chess: "games", diary: "diary", panel: "", app: "", monikaapp: "" };
let appOpener = null;
function setAppOpener(fn) {
  appOpener = fn;
}

function loadTodos() {
  const data = safeReadJson(TODOS_PATH, { items: [] });
  return Array.isArray(data) ? data : (Array.isArray(data.items) ? data.items : []);
}

function saveTodos(list) {
  safeWriteJson(TODOS_PATH, { items: list });
}

function listTodos() {
  return loadTodos();
}

function addTodo(title, category = "homework") {
  const clean = String(title || "").trim();
  if (!clean) throw new Error("Todo title is empty.");
  const list = loadTodos();
  const item = {
    id: `t_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    title: clean,
    category: String(category || "general").trim(),
    done: false,
    createdAt: new Date().toISOString(),
  };
  list.unshift(item);
  saveTodos(list);
  return item;
}

function toggleTodo(idOrTitle, forceDone = null) {
  const list = loadTodos();
  const q = String(idOrTitle || "").toLowerCase().trim();
  if (!q) throw new Error("Todo id/title is empty.");
  const item =
    list.find((t) => t.id === idOrTitle) ||
    list.find((t) => t.title.toLowerCase() === q) ||
    list.find((t) => !t.done && t.title.toLowerCase().includes(q)) ||
    list.find((t) => t.title.toLowerCase().includes(q));
  if (!item) throw new Error(`Todo "${idOrTitle}" not found.`);
  item.done = forceDone === null ? !item.done : Boolean(forceDone);
  saveTodos(list);
  return item;
}

function deleteTodo(id) {
  const list = loadTodos();
  const next = list.filter((t) => t.id !== id);
  saveTodos(next);
  return next.length !== list.length;
}

function openApp(appName) {
  const key = String(appName || "").toLowerCase().replace(/\s+/g, "").trim();
  if (key === "ddlc" || key === "monika" || key === "ddlcdesktop") {
    openDdlcDesktop("E:\\DDLCDesktop", { focus: true }).catch(() => {});
    return { ok: true, launched: "ddlc", target: "E:\\DDLCDesktop\\DDLCDesktop.exe" };
  }
  if (key in APP_TABS && appOpener) {
    appOpener(APP_TABS[key]).catch(() => {});
    return { ok: true, launched: "monika_app", tab: APP_TABS[key] || "general" };
  }
  const target = ALLOWED_APPS[key];
  if (!target) {
    return {
      ok: false,
      error: `App "${appName}" is not in the safe launcher list. Supported: ddlc, ${Object.keys(ALLOWED_APPS).join(", ")}.`,
    };
  }
  execFile("explorer.exe", [target], { windowsHide: true }, () => {});
  return { ok: true, launched: key, target };
}

function mediaControl(action) {
  const keyMap = {
    play_pause: 179,
    pause: 179,
    play: 179,
    next: 176,
    prev: 177,
    previous: 177,
    mute: 173,
    vol_up: 175,
    vol_down: 174,
  };
  const vk = keyMap[String(action || "").toLowerCase().trim()];
  if (!vk) {
    return { ok: false, error: `Unknown media action "${action}". Use: play_pause, next, prev, vol_up, vol_down, mute.` };
  }
  const repeats = (vk === 175 || vk === 174) ? 5 : 1;
  const ps = `$w = New-Object -ComObject WScript.Shell; 1..${repeats} | ForEach-Object { $w.SendKeys([char]${vk}) }`;
  execFile("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", ps], { windowsHide: true }, () => {});
  return { ok: true, action };
}

// ---------- Timers / reminders (persisted to timers.json so they survive bridge restarts) ----------

let timerFireHandler = null;

function persistTimers() {
  try {
    safeWriteJson(TIMERS_PATH, {
      items: activeTimers.map(({ id, label, minutes, fireAt }) => ({ id, label, minutes, fireAt })),
    });
  } catch (err) {
    logLine("WARN", `Could not persist timers: ${err.message}`);
  }
}

function armTimer(entry, onFire) {
  const delay = Math.max(0, new Date(entry.fireAt).getTime() - Date.now());
  entry.handle = setTimeout(() => {
    activeTimers = activeTimers.filter((t) => t.id !== entry.id);
    persistTimers();
    const cb = onFire || timerFireHandler;
    if (typeof cb === "function") cb({ id: entry.id, label: entry.label, minutes: entry.minutes, late: entry.late || false });
  }, delay);
  activeTimers.push(entry);
}

// Minutes from now until the next local HH:MM (today if still ahead, else tomorrow).
function minutesUntilClock(hhmm) {
  const m = String(hhmm || "").trim().match(/^(\d{1,2})[:.](\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  const now = new Date();
  const target = new Date(now);
  target.setHours(h, mi, 0, 0);
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
  return (target.getTime() - now.getTime()) / 60000;
}

function setTimer(minutes, message, onFire, { atTime = "" } = {}) {
  let mins = Number(minutes);
  if (atTime) {
    const untilClock = minutesUntilClock(atTime);
    if (untilClock === null) throw new Error(`Invalid time "${atTime}". Use 24h HH:MM.`);
    mins = untilClock;
  }
  if (!Number.isFinite(mins) || mins <= 0 || mins > MAX_TIMER_MIN) {
    throw new Error(`Timer minutes must be between 0.1 and ${MAX_TIMER_MIN}.`);
  }
  const id = `timer_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const fireAt = new Date(Date.now() + mins * 60 * 1000).toISOString();
  const label = String(message || "Time is up!").trim();
  const roundedMin = Math.round(mins * 10) / 10;
  armTimer({ id, label, minutes: roundedMin, fireAt }, onFire);
  persistTimers();
  return { id, label, minutes: roundedMin, fireAt };
}

// Re-arm timers saved before the last shutdown. Ones that expired while the bridge was off fire right away
// (flagged late) if they are less than 12h overdue; older ones are dropped.
function restoreTimers(onFire) {
  timerFireHandler = onFire;
  const saved = safeReadJson(TIMERS_PATH, { items: [] });
  const items = Array.isArray(saved.items) ? saved.items : [];
  let restored = 0;
  let dropped = 0;
  for (const t of items) {
    if (!t || !t.id || !t.fireAt || activeTimers.some((a) => a.id === t.id)) continue;
    const overdueMs = Date.now() - new Date(t.fireAt).getTime();
    if (!Number.isFinite(overdueMs) || overdueMs > MAX_LATE_FIRE_MS) {
      dropped++;
      continue;
    }
    armTimer({ id: t.id, label: String(t.label || ""), minutes: Number(t.minutes) || 0, fireAt: t.fireAt, late: overdueMs > 0 }, onFire);
    restored++;
  }
  persistTimers();
  if (restored || dropped) logLine("INFO", `Timers restored: ${restored}, dropped (too old): ${dropped}`);
  return { restored, dropped };
}

function listTimers() {
  return activeTimers.map(({ id, label, minutes, fireAt }) => ({ id, label, minutes, fireAt }));
}

function cancelTimer(idOrLabel) {
  const q = String(idOrLabel || "").toLowerCase().trim();
  if (!q) return false;
  const idx = activeTimers.findIndex((t) => t.id === idOrLabel || t.label.toLowerCase().includes(q));
  if (idx === -1) return false;
  clearTimeout(activeTimers[idx].handle);
  activeTimers.splice(idx, 1);
  persistTimers();
  return true;
}

module.exports = {
  ALLOWED_APPS,
  listTodos,
  addTodo,
  toggleTodo,
  deleteTodo,
  openApp,
  mediaControl,
  setTimer,
  restoreTimers,
  listTimers,
  cancelTimer,
  inspectPcState,
  listMonitors,
  openDdlcDesktop,
  openUrlInBrowser,
  focusWindowByTitle,
  setAppOpener,
};
