// Monika's awareness of the user's day: which apps they used, how long they've been at the PC
// without a break, and their usual start/stop times. Process names only (never window titles),
// stored locally in E:\DDLCDesktop\monika_routine.json.
const { safeReadJson, safeWriteJson, logLine } = require("./monika_evolution");

const ROUTINE_PATH = "E:\\DDLCDesktop\\monika_routine.json";
const DAY_START_HOUR = 5;      // a "day" runs 05:00 -> 04:59, so a 2am gaming session counts toward the evening before
const ACTIVE_IDLE_SEC = 120;   // input within the last 2 min = at the PC
const BREAK_IDLE_SEC = 300;    // 5 min without input (and not fullscreen) = took a break
const GAP_RESET_MS = 5 * 60000; // no samples for 5 min (sleep / bridge off) also ends the session
const KEEP_DAYS = 21;
const SAMPLE_MS = 60000;

const FRIENDLY_NAMES = [
  [/^javaw\.exe$/, "Minecraft (Java)"],
  [/^minecraft/, "Minecraft Launcher"],
  [/^code\.exe$/, "VS Code"],
  [/^godot/, "Godot"],
  [/^blender/, "Blender"],
  [/^ddlcdesktop\.exe$/, "DDLC Desktop (with Monika)"],
  [/^chrome\.exe$/, "Chrome"],
  [/^msedge\.exe$/, "Edge"],
  [/^firefox\.exe$/, "Firefox"],
  [/^opera/, "Opera"],
  [/^brave\.exe$/, "Brave"],
  [/^discord\.exe$/, "Discord"],
  [/^spotify\.exe$/, "Spotify"],
  [/^steam(webhelper)?\.exe$/, "Steam"],
  [/^robloxplayer/, "Roblox"],
  [/^robloxstudio/, "Roblox Studio"],
  [/^obs(64)?\.exe$/, "OBS"],
  [/^vlc\.exe$/, "VLC"],
  [/^explorer\.exe$/, "Desktop / Explorer"],
  [/^(windowsterminal|powershell|pwsh|cmd)\.exe$/, "Terminal"],
  [/^claude\.exe$/, "Claude"],
  [/^notepad\.exe$/, "Notepad"],
  [/^photoshop\.exe$/, "Photoshop"],
  [/^aseprite\.exe$/, "Aseprite"],
];

// Foreground apps that are never "a game", even fullscreen (browsers, players, tools).
const NON_GAME_EXE = /^(chrome|msedge|firefox|opera|brave|vivaldi|vlc|mpv|mpc-hc64|potplayermini64|explorer|obs64|obs32|ddlcdesktop|code|claude|discord|spotify|steamwebhelper|steam|windowsterminal|powershell|pwsh|cmd|notepad|applicationframehost|searchhost|shellexperiencehost|lockapp|blender|robloxstudiobeta|photoshop|aseprite|devenv|rider64|idea64|godot[^.]*|wallpaper(32|64))\.exe$/i;

function cleanGameTitle(title) {
  return String(title || "")
    .replace(/\s*[-–|]\s*(steam|epic games).*$/i, "")
    .replace(/\s+v?\d+(\.\d+){1,3}.*$/, "")
    .trim()
    .slice(0, 48);
}

// Best-effort game name for the foreground window (Steam/Epic/Riot/GOG/Xbox install folders, known
// launchers, or any other fullscreen app that isn't a browser/player/tool).
function detectGame(pc) {
  if (!pc) return null;
  const exe = String(pc.activeProcess || "").toLowerCase();
  const p = String(pc.activeExePath || "").replace(/\//g, "\\");
  const m =
    p.match(/\\steamapps\\common\\([^\\]+)\\/i) ||
    p.match(/\\Epic Games\\([^\\]+)\\/i) ||
    p.match(/\\Riot Games\\([^\\]+)\\/i) ||
    p.match(/\\GOG Galaxy\\Games\\([^\\]+)\\/i) ||
    p.match(/\\XboxGames\\([^\\]+)\\/i);
  if (m && !/^(steamworks shared|wallpaper engine|steamvr)$/i.test(m[1])) return m[1];
  if (exe === "javaw.exe" && /minecraft/i.test(pc.activeWindow || "")) return "Minecraft";
  if (exe === "minecraft.windows.exe") return "Minecraft (Bedrock)";
  if (exe.startsWith("robloxplayer")) return "Roblox";
  if (pc.isFullscreen && exe && !NON_GAME_EXE.test(exe)) return cleanGameTitle(pc.activeWindow) || exe.replace(/\.exe$/, "");
  return null;
}

const DEFAULT_STATE = {
  days: {},               // { "YYYY-MM-DD": { activeMin, apps: { proc: min }, firstActive: "HH:MM", lastActive: "HH:MM" } }
  currentDay: "",
  lastSampleAt: null,
  streakStartAt: null,    // start of the current no-break session
  streakNudgedAtMin: 0,   // session length (min) when Monika last suggested a break
  lastJournalDay: "",
  journalAttemptAt: null,
  currentGame: null,      // { name, startAt, lastSeenAt, minutes }
};

let state = safeReadJson(ROUTINE_PATH, DEFAULT_STATE);
state.days = state.days && typeof state.days === "object" ? state.days : {};
const pendingEvents = []; // e.g. { type: "game_finished", name, minutes } — consumed by server.js
let latestPcState = null;
let latestPcStateAt = 0;
let samplerHandle = null;
let samplesSinceSave = 0;

function save() {
  try {
    safeWriteJson(ROUTINE_PATH, state);
    samplesSinceSave = 0;
  } catch (err) {
    logLine("WARN", `Routine save failed: ${err.message}`);
  }
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function dayKey(d = new Date()) {
  const shifted = new Date(d.getTime() - DAY_START_HOUR * 3600000);
  return `${shifted.getFullYear()}-${pad2(shifted.getMonth() + 1)}-${pad2(shifted.getDate())}`;
}

function previousDayKey(d = new Date()) {
  return dayKey(new Date(d.getTime() - 24 * 3600000));
}

function hhmm(d) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// Minutes since the logical day started (05:00), so 01:30 sorts after 23:00.
function offsetFromDayStart(hhmmStr) {
  const m = String(hhmmStr || "").match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  return (Number(m[1]) * 60 + Number(m[2]) - DAY_START_HOUR * 60 + 1440) % 1440;
}

function offsetToHhmm(offset) {
  const total = (Math.round(offset) + DAY_START_HOUR * 60) % 1440;
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

function friendlyName(proc) {
  const p = String(proc || "").toLowerCase().trim();
  if (!p) return "";
  for (const [rx, name] of FRIENDLY_NAMES) if (rx.test(p)) return name;
  return p.replace(/\.exe$/, "");
}

function fmtMin(min) {
  const m = Math.round(min);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60 ? pad2(m % 60) : ""}`;
}

function pruneOldDays() {
  const keys = Object.keys(state.days).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete state.days[k];
}

function recordSample(pc, now = new Date()) {
  if (!pc || pc.failed) return;
  latestPcState = pc;
  latestPcStateAt = now.getTime();

  const key = dayKey(now);
  if (state.currentDay !== key) {
    state.currentDay = key;
    pruneOldDays();
    samplesSinceSave = 99; // force save on day change
  }
  const day = (state.days[key] = state.days[key] || { activeMin: 0, apps: {}, firstActive: null, lastActive: null });

  const lastMs = state.lastSampleAt ? new Date(state.lastSampleAt).getTime() : 0;
  if (lastMs && now.getTime() - lastMs > GAP_RESET_MS) {
    state.streakStartAt = null;
    state.streakNudgedAtMin = 0;
  }
  state.lastSampleAt = now.toISOString();

  const idle = Number(pc.idleSeconds) || 0;
  const active = idle < ACTIVE_IDLE_SEC || Boolean(pc.isFullscreen);
  const game = active ? detectGame(pc) : null;
  if (active) {
    day.activeMin += 1;
    const proc = String(pc.activeProcess || "").toLowerCase();
    if (proc) day.apps[proc] = (day.apps[proc] || 0) + 1;
    if (!day.firstActive) day.firstActive = hhmm(now);
    day.lastActive = hhmm(now);
    if (!state.streakStartAt) state.streakStartAt = now.toISOString();
  } else if (idle >= BREAK_IDLE_SEC) {
    state.streakStartAt = null;
    state.streakNudgedAtMin = 0;
  }

  // Game sessions: a game that stays out of the foreground for 3+ min counts as finished.
  if (game) {
    day.games = day.games || {};
    day.games[game] = (day.games[game] || 0) + 1;
    const cg = state.currentGame;
    if (cg && cg.name === game) {
      cg.lastSeenAt = now.toISOString();
      cg.minutes += 1;
    } else {
      finishCurrentGame();
      state.currentGame = { name: game, startAt: now.toISOString(), lastSeenAt: now.toISOString(), minutes: 1 };
    }
  } else if (state.currentGame && now.getTime() - new Date(state.currentGame.lastSeenAt).getTime() > 3 * 60000) {
    finishCurrentGame();
  }

  samplesSinceSave++;
  if (samplesSinceSave >= 5) save();
}

function finishCurrentGame() {
  const cg = state.currentGame;
  state.currentGame = null;
  if (cg && cg.minutes >= 15) {
    pendingEvents.push({ type: "game_finished", name: cg.name, minutes: cg.minutes });
    if (pendingEvents.length > 5) pendingEvents.shift();
  }
}

function takeEvents() {
  return pendingEvents.splice(0, pendingEvents.length);
}

// Short notes about what the user was doing (from Monika's screen glances), newest last.
function addTimelineEntry({ note = "", game = "", app = "" } = {}, now = new Date()) {
  const clean = String(note || "").trim().slice(0, 160);
  if (!clean) return null;
  const key = dayKey(now);
  const day = (state.days[key] = state.days[key] || { activeMin: 0, apps: {}, firstActive: null, lastActive: null });
  day.timeline = day.timeline || [];
  const entry = { at: hhmm(now), note: clean, game: String(game || "").slice(0, 48), app: friendlyName(app) };
  day.timeline.push(entry);
  if (day.timeline.length > 60) day.timeline = day.timeline.slice(-60);
  save();
  return entry;
}

function gamesOf(keys) {
  const merged = {};
  for (const k of keys) for (const [g, min] of Object.entries(state.days[k]?.games || {})) merged[g] = (merged[g] || 0) + min;
  return Object.entries(merged)
    .sort((a, b) => b[1] - a[1])
    .map(([name, min]) => ({ name, min }));
}

function getWeekGames() {
  const today = dayKey();
  const keys = Object.keys(state.days).filter((k) => k <= today).sort().slice(-7);
  return gamesOf(keys);
}

function getCurrentGame() {
  return state.currentGame ? { ...state.currentGame } : null;
}

function getStreakMin(now = new Date()) {
  if (!state.streakStartAt) return 0;
  return Math.max(0, (now.getTime() - new Date(state.streakStartAt).getTime()) / 60000);
}

// True once per `breakAfterMin` of uninterrupted PC time (so at 2h, then again at 4h if no break).
function shouldNudgeBreak(breakAfterMin = 120) {
  const streak = getStreakMin();
  return streak >= breakAfterMin && streak - (state.streakNudgedAtMin || 0) >= breakAfterMin;
}

function markBreakNudged() {
  state.streakNudgedAtMin = Math.round(getStreakMin());
  save();
}

function summarizeDay(key) {
  const day = state.days[key];
  if (!day) return null;
  const merged = {};
  for (const [proc, min] of Object.entries(day.apps || {})) {
    const name = friendlyName(proc);
    merged[name] = (merged[name] || 0) + min;
  }
  const topApps = Object.entries(merged)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name, min]) => ({ name, min }));
  return {
    day: key,
    activeMin: day.activeMin,
    firstActive: day.firstActive,
    lastActive: day.lastActive,
    topApps,
    games: gamesOf([key]),
    timeline: (day.timeline || []).slice(-30),
  };
}

function getTodaySummary() {
  const today = summarizeDay(dayKey()) || {
    day: dayKey(),
    activeMin: 0,
    firstActive: null,
    lastActive: null,
    topApps: [],
    games: [],
    timeline: [],
  };
  return { ...today, streakMin: Math.round(getStreakMin()), currentGame: getCurrentGame() };
}

// Average start / end / total over the last 7 finished days with at least 30 active minutes.
function getUsualPattern() {
  const today = dayKey();
  const days = Object.keys(state.days)
    .filter((k) => k < today && (state.days[k].activeMin || 0) >= 30)
    .sort()
    .slice(-7)
    .map((k) => state.days[k]);
  if (days.length < 3) return null;
  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const starts = days.map((d) => offsetFromDayStart(d.firstActive)).filter((x) => x !== null);
  const ends = days.map((d) => offsetFromDayStart(d.lastActive)).filter((x) => x !== null);
  return {
    sampleDays: days.length,
    usualStart: starts.length ? offsetToHhmm(avg(starts)) : null,
    usualEnd: ends.length ? offsetToHhmm(avg(ends)) : null,
    usualActiveMin: Math.round(avg(days.map((d) => d.activeMin || 0))),
  };
}

function buildRoutineContext() {
  const t = getTodaySummary();
  const usual = getUsualPattern();
  if (!t.activeMin && !usual) return "";
  const lines = [`[THEIR DAY & ROUTINE — what you noticed from their PC today]`];
  if (t.activeMin) {
    lines.push(
      `Today: at the PC ~${fmtMin(t.activeMin)}${t.firstActive ? ` (first active ${t.firstActive})` : ""}.` +
        (t.topApps.length ? ` Most used: ${t.topApps.slice(0, 4).map((a) => `${a.name} ${fmtMin(a.min)}`).join(", ")}.` : "")
    );
  }
  if (t.currentGame) lines.push(`Playing RIGHT NOW: ${t.currentGame.name} (${fmtMin(t.currentGame.minutes)} so far).`);
  if (t.games.length) lines.push(`Games today: ${t.games.slice(0, 4).map((g) => `${g.name} ${fmtMin(g.min)}`).join(", ")}.`);
  const week = getWeekGames();
  if (week.length) lines.push(`Games this week: ${week.slice(0, 5).map((g) => `${g.name} ${fmtMin(g.min)}`).join(", ")}.`);
  if (t.timeline.length) {
    lines.push(`What you saw on their screen today (your glances):\n` + t.timeline.slice(-5).map((e) => `- ${e.at} ${e.note}`).join("\n"));
  }
  if (t.streakMin >= 30) lines.push(`Current session: ${fmtMin(t.streakMin)} without a real break.`);
  if (usual) {
    lines.push(
      `Usual routine (last ${usual.sampleDays} days): starts ~${usual.usualStart}, wraps up ~${usual.usualEnd}, ~${fmtMin(usual.usualActiveMin)} at the PC per day.`
    );
  }
  lines.push(`Use this naturally (notice if they're up unusually early/late, cheer long work sessions, suggest breaks) — never recite raw numbers like a report.`);
  return lines.join("\n");
}

// Journal for "yesterday" is due once the logical day has rolled over and yesterday had real activity.
function getPendingJournalDay(minActiveMin = 15) {
  const y = previousDayKey();
  if (state.lastJournalDay && state.lastJournalDay >= y) return null;
  if (state.journalAttemptAt && Date.now() - new Date(state.journalAttemptAt).getTime() < 30 * 60000) return null;
  const day = state.days[y];
  if (!day || (day.activeMin || 0) < minActiveMin) return null;
  return y;
}

function markJournalAttempt() {
  state.journalAttemptAt = new Date().toISOString();
  save();
}

function markJournalDone(key) {
  state.lastJournalDay = key;
  state.journalAttemptAt = null;
  save();
}

function getLatestPcState(maxAgeMs = 90000) {
  return latestPcState && Date.now() - latestPcStateAt <= maxAgeMs ? latestPcState : null;
}

function start({ inspect, onSample }) {
  if (samplerHandle) clearInterval(samplerHandle);
  const tick = async () => {
    try {
      const pc = await inspect();
      recordSample(pc);
      if (typeof onSample === "function") await onSample(pc);
    } catch (err) {
      logLine("WARN", `Routine sampler error: ${err.message}`);
    }
  };
  samplerHandle = setInterval(tick, SAMPLE_MS);
  setTimeout(tick, 5000);
}

function getPublicState() {
  return {
    today: getTodaySummary(),
    usual: getUsualPattern(),
    weekGames: getWeekGames(),
    lastJournalDay: state.lastJournalDay || "",
  };
}

module.exports = {
  ROUTINE_PATH,
  dayKey,
  previousDayKey,
  start,
  recordSample,
  getLatestPcState,
  getTodaySummary,
  getUsualPattern,
  summarizeDay,
  buildRoutineContext,
  shouldNudgeBreak,
  markBreakNudged,
  getPendingJournalDay,
  markJournalAttempt,
  markJournalDone,
  getPublicState,
  detectGame,
  takeEvents,
  addTimelineEntry,
  getWeekGames,
  getCurrentGame,
  friendlyName,
  fmtMin,
  save,
};
