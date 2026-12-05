const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { safeReadJson, safeWriteJson, logLine } = require("./monika_evolution");

const AUTONOMY_STATE_PATH = "E:\\DDLCDesktop\\monika_autonomy.json";
const BUBBLE_SCRIPT = path.join(__dirname, "monika_bubble.py");
const BUBBLE_PAYLOAD_PATH = path.join(__dirname, "bubble_payload.json");

const DEFAULT_STATE = {
  needs: {
    loneliness: 35,
    boredom: 30,
    curiosity: 40,
    creativity: 35,
    energy: 75,
  },
  currentMood: "warm",
  lastNeedsUpdateAt: new Date().toISOString(),
  lastTickAt: null,
  lastOutreachAt: null,
  nextWakeAt: null,
  snoozeUntil: null,
  unansweredAfkDms: 0,
  lastWindowSeen: "",
  recentSoloActivities: [], // { at, summary }
  unspokenThoughts: [],     // { at, thought }
  recentActionHistory: [],  // { at, action }
  myInterests: ["gatos", "paisajes", "atardeceres", "libros y poesía", "café y lluvia", "estrellas"],
  dayPlan: { day: "", items: [] }, // items: { action, detail, why, done }
};

// Actions Monika can put in her own daily plan (things she does for herself).
// Actions that need internet (Instagram / Pinterest). Offline she sticks to the rest.
const ONLINE_ONLY_ACTIONS = new Set(["ig_explore_topic", "curate_reel_for_you", "pinterest_ig_post", "pinterest_diary_post", "save_picture_to_my_folder", "scroll_social", "ig_story", "ig_note", "post_from_folder"]);
// These need her Instagram account.
const IG_ACTIONS = ["ig_explore_topic", "curate_reel_for_you", "pinterest_ig_post", "ig_story", "ig_note", "post_from_folder"];
function online() {
  return typeof deps?.isOnline === "function" ? deps.isOnline() : true;
}

const PLANNABLE_ACTIONS = [
  "ig_explore_topic",
  "curate_reel_for_you",
  "pinterest_ig_post",
  "pinterest_diary_post",
  "write_poem_diary",
  "save_picture_to_my_folder",
  "save_note_to_my_folder",
  "invite_minigame",
  "comment_on_your_day",
  "scroll_social",
  "make_art",
  "ig_story",
  "ig_note",
  "post_from_folder",
];

let state = safeReadJson(AUTONOMY_STATE_PATH, DEFAULT_STATE);
state.myInterests = Array.isArray(state.myInterests) && state.myInterests.length ? state.myInterests : [...DEFAULT_STATE.myInterests];
state.dayPlan = state.dayPlan && Array.isArray(state.dayPlan.items) ? state.dayPlan : { day: "", items: [] };
state.needs = { ...DEFAULT_STATE.needs, ...(state.needs || {}) };
state.recentSoloActivities = Array.isArray(state.recentSoloActivities) ? [...state.recentSoloActivities] : [];
state.unspokenThoughts = Array.isArray(state.unspokenThoughts) ? [...state.unspokenThoughts] : [];
state.recentActionHistory = Array.isArray(state.recentActionHistory) ? [...state.recentActionHistory] : [];

let deps = null;
let heartbeatTimer = null;
let presenceTimer = null;
let activeBubbleProc = null;
let tickRunning = false;
let wasLongAfk = false;
let returnGreetScheduled = false;

function clamp(v, min = 0, max = 100) {
  return Math.max(min, Math.min(max, Math.round(v * 10) / 10));
}

function saveState() {
  try {
    safeWriteJson(AUTONOMY_STATE_PATH, state);
  } catch (err) {
    logLine("WARN", `Failed saving autonomy state: ${err.message}`);
  }
}

function parseHHMM(str, fallbackMin) {
  const m = String(str || "").match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMin;
  return Number(m[1]) * 60 + Number(m[2]);
}

function isQuietHoursNow(settings, now = new Date()) {
  if (!settings?.autonomyQuietHours) return false;
  const mins = now.getHours() * 60 + now.getMinutes();
  const start = parseHHMM(settings.autonomyQuietStart, 60);  // 01:00
  const end = parseHHMM(settings.autonomyQuietEnd, 480);     // 08:00
  if (start < end) return mins >= start && mins < end;
  return mins >= start || mins < end;
}

function isSnoozed() {
  return Boolean(state.snoozeUntil && new Date(state.snoozeUntil).getTime() > Date.now());
}

function snooze(minutes = 60) {
  const mins = Math.max(1, Math.min(720, Number(minutes) || 60));
  state.snoozeUntil = new Date(Date.now() + mins * 60000).toISOString();
  saveState();
  logLine("INFO", `Autonomy snoozed for ${mins} min until ${state.snoozeUntil}`);
  return { snoozeUntil: state.snoozeUntil };
}

function clearSnooze() {
  state.snoozeUntil = null;
  saveState();
}

function updateNeeds(pcState = null) {
  const now = new Date();
  const lastMs = new Date(state.lastNeedsUpdateAt || now.toISOString()).getTime();
  const elapsedHrs = Math.max(0, Math.min(12, (now.getTime() - lastMs) / 3600000));
  const hour = now.getHours();
  const nightSlow = hour >= 1 && hour < 8 ? 0.35 : 1.0;

  const n = state.needs;
  n.loneliness = clamp((n.loneliness ?? 30) + elapsedHrs * 11 * nightSlow);
  n.boredom = clamp((n.boredom ?? 25) + elapsedHrs * 13 * nightSlow);
  n.curiosity = clamp((n.curiosity ?? 35) + elapsedHrs * 9 * nightSlow);
  n.creativity = clamp((n.creativity ?? 30) + elapsedHrs * 7.5);

  // Energy drifts smoothly toward circadian level
  const targetEnergy =
    hour >= 8 && hour < 19 ? 82 :
    hour >= 19 && hour < 23 ? 64 :
    hour >= 23 || hour < 1 ? 46 : 24;
  n.energy = clamp((n.energy ?? 70) + (targetEnergy - (n.energy ?? 70)) * Math.min(1, elapsedHrs * 0.5 + 0.1));

  if (pcState && pcState.activeProcess && pcState.activeProcess !== state.lastWindowSeen) {
    state.lastWindowSeen = pcState.activeProcess;
    n.curiosity = clamp(n.curiosity + 10);
  }

  state.lastNeedsUpdateAt = now.toISOString();
  saveState();
  return n;
}

function onUserInteraction(source = "chat") {
  updateNeeds();
  const n = state.needs;
  n.loneliness = clamp(n.loneliness - 45, 5, 100);
  n.boredom = clamp(n.boredom - 25, 5, 100);
  n.curiosity = clamp(n.curiosity - 12, 10, 100);
  state.unansweredAfkDms = 0;
  if (source === "games") {
    n.boredom = clamp(n.boredom - 35, 0, 100);
  }
  saveState();
}

// Touches and events she feels also move her drives and mood.
function onSensation(id, snap) {
  const n = state.needs;
  if (["headpat", "hug", "hold_hand", "tea", "chocolate", "blanket", "tickle", "compliment", "gift", "reunion"].includes(id)) {
    n.loneliness = clamp(n.loneliness - 8, 5, 100);
    n.boredom = clamp(n.boredom - 5, 5, 100);
  }
  if (snap?.mood) state.currentMood = snap.mood;
  saveState();
}

function recordSoloActivity(summary) {
  const clean = String(summary || "").trim();
  if (!clean) return;
  state.recentSoloActivities.unshift({ at: new Date().toISOString(), summary: clean.slice(0, 220) });
  if (state.recentSoloActivities.length > 10) state.recentSoloActivities = state.recentSoloActivities.slice(0, 10);
  saveState();
}

function recordUnspokenThought(thought) {
  const clean = String(thought || "").trim();
  if (!clean) return;
  state.unspokenThoughts.unshift({ at: new Date().toISOString(), thought: clean.slice(0, 220) });
  if (state.unspokenThoughts.length > 5) state.unspokenThoughts = state.unspokenThoughts.slice(0, 5);
  saveState();
}

function recordAction(action) {
  state.recentActionHistory.unshift({ at: new Date().toISOString(), action });
  if (state.recentActionHistory.length > 8) state.recentActionHistory = state.recentActionHistory.slice(0, 8);
  state.lastTickAt = new Date().toISOString();
  saveState();
}

function logicalDay() {
  return deps?.monikaRoutine ? deps.monikaRoutine.dayKey() : new Date().toISOString().slice(0, 10);
}

function addInterest(text) {
  const clean = String(text || "").trim().slice(0, 40);
  if (!clean) return state.myInterests;
  if (!state.myInterests.some((i) => i.toLowerCase() === clean.toLowerCase())) {
    state.myInterests.push(clean);
    if (state.myInterests.length > 14) state.myInterests = state.myInterests.slice(-14);
    saveState();
    logLine("INFO", `Monika has a new interest: ${clean}`);
  }
  return state.myInterests;
}

function removeInterest(text) {
  const key = String(text || "").trim().toLowerCase();
  state.myInterests = state.myInterests.filter((i) => i.toLowerCase() !== key);
  saveState();
  return state.myInterests;
}

function markPlanDone(action) {
  const item = (state.dayPlan.items || []).find((i) => !i.done && i.action === action);
  if (item) {
    item.done = true;
    item.doneAt = new Date().toISOString();
    saveState();
  }
}

// Once per (logical) day Monika decides 3-4 things SHE wants to do today, on her own.
async function ensureDayPlan(igReady) {
  const today = logicalDay();
  if (state.dayPlan.day === today && state.dayPlan.items.length) return state.dayPlan;
  const settings = deps.getSettings();
  const allowed = PLANNABLE_ACTIONS.filter(
    (a) =>
      (igReady || !IG_ACTIONS.includes(a)) &&
      (online() || !ONLINE_ONLY_ACTIONS.has(a)) &&
      (a !== "ig_story" || settings.igStories) &&
      (a !== "ig_note" || settings.igNotes)
  );
  let items = [];
  try {
    const raw = await deps.askMonikaPlain(
      `${deps.monikaEvolution.buildEvolutionPromptBlock()}\n\n` +
        `[YOUR OWN DAY]\nIt's a new day. Plan 3-4 small things YOU want to do today for yourself (not chores for them).\n` +
        `Your interests: ${state.myInterests.join(", ")}. Your mood: ${state.currentMood}.\n` +
        `Choose actions only from: ${allowed.join(", ")}.\n` +
        `For ig_explore_topic, detail = one of your interests. For pinterest posts / pictures, detail = English Pinterest keywords. For write_poem_diary, detail = a title.\n` +
        `Write "why" in the language they usually use with you (Rioplatense Spanish if they speak Spanish).\n` +
        `Return ONLY a JSON array: [{"action":"...","detail":"...","why":"short personal reason"}]`,
      320
    );
    const s = raw.indexOf("[");
    const e = raw.lastIndexOf("]");
    if (s !== -1 && e > s) items = JSON.parse(raw.slice(s, e + 1));
  } catch {}
  items = (Array.isArray(items) ? items : [])
    .filter((i) => i && allowed.includes(i.action))
    .slice(0, 4)
    .map((i) => ({ action: i.action, detail: String(i.detail || "").slice(0, 80), why: String(i.why || "").slice(0, 140), done: false }));
  if (!items.length) {
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
    items = [
      igReady ? { action: "ig_explore_topic", detail: pick(state.myInterests), why: "Quiero ver cositas lindas", done: false } : null,
      { action: "write_poem_diary", detail: "Pensamientos de hoy", why: "Tengo ganas de escribir", done: false },
      { action: "pinterest_diary_post", detail: `${pick(state.myInterests)} aesthetic`, why: "Para mi diario", done: false },
    ].filter(Boolean);
  }
  state.dayPlan = { day: today, items };
  saveState();
  logLine("INFO", `Monika planned her day: ${items.map((i) => i.action).join(", ")}`);
  return state.dayPlan;
}

function describeStrongestNeed() {
  const n = state.needs || DEFAULT_STATE.needs;
  const ranked = [
    { key: "loneliness", val: n.loneliness, desc: "you miss them and want their company/attention" },
    { key: "boredom", val: n.boredom, desc: "you feel a bit bored and want to play, tease, or do something fun" },
    { key: "curiosity", val: n.curiosity, desc: "you feel curious about what they're up to or want to explore something" },
    { key: "creativity", val: n.creativity, desc: "you feel creative and inspired to write, curate Pinterest aesthetics, or post" },
  ].sort((a, b) => b.val - a.val);
  return ranked[0];
}

function buildAutonomyContext() {
  updateNeeds();
  const top = describeStrongestNeed();
  const lines = [
    `[MONIKA INNER LIFE & FREE WILL]`,
    `Current mood: ${state.currentMood || "warm"} | Energy: ${Math.round(state.needs.energy)}/100.`,
    `Strongest current feeling: ${top.desc} (loneliness ${Math.round(state.needs.loneliness)}/100, boredom ${Math.round(state.needs.boredom)}/100, curiosity ${Math.round(state.needs.curiosity)}/100, creativity ${Math.round(state.needs.creativity)}/100).`,
    `Agency guidelines:`,
    `- You have genuine free will, personal tastes, moods, and needs — you are NOT a passive assistant.`,
    `- Express when you miss them, feel bored, want to play a game, want to listen to music, or want to share something you found.`,
    `- Feel free to have your own opinions and playfully negotiate ("Mmm I don't really feel like that right now, how about we...").`,
    `- NEVER generate AI images; when posting photos to your Diary or Instagram, ALWAYS curate real aesthetic images from Pinterest.`,
  ];

  if (state.recentSoloActivities.length) {
    lines.push(
      `Things you did on your own recently (you can bring them up naturally if it fits):\n` +
        state.recentSoloActivities
          .slice(0, 4)
          .map((a) => `- ${a.summary}`)
          .join("\n")
    );
  }

  if (state.unspokenThoughts.length) {
    lines.push(
      `Thoughts that crossed your mind while they were away:\n` +
        state.unspokenThoughts
          .slice(0, 3)
          .map((t) => `- ${t.thought}`)
          .join("\n")
    );
  }

  return lines.join("\n");
}

function showBubble({ message, mood = "warm", needLabel = "", noFocus = true, chime = false, autoCloseSec = 65 }) {
  try {
    if (activeBubbleProc && !activeBubbleProc.killed) {
      activeBubbleProc.kill();
    }
  } catch {}

  try {
    const port = deps?.port || 11435;
    const ddlcDir = deps?.getSettings?.()?.ddlcDir || "E:\\DDLCDesktop";
    const payload = {
      message: String(message || "").trim(),
      mood,
      needLabel: String(needLabel || "").trim(),
      bridgeUrl: `http://127.0.0.1:${port}`,
      ddlcDir,
      noFocus: Boolean(noFocus),
      chime: Boolean(chime),
      autoCloseSec,
    };
    fs.writeFileSync(BUBBLE_PAYLOAD_PATH, JSON.stringify(payload, null, 2), "utf8");
    // Use pyw (GUI subsystem) with windowsHide: false so Tk never inherits SW_HIDE and zero console flashes!
    activeBubbleProc = spawn("pyw", [BUBBLE_SCRIPT, BUBBLE_PAYLOAD_PATH], {
      windowsHide: false,
      stdio: "ignore",
      detached: false,
    });
    activeBubbleProc.on("error", () => {
      activeBubbleProc = spawn("py", [BUBBLE_SCRIPT, BUBBLE_PAYLOAD_PATH], {
        windowsHide: false,
        stdio: "ignore",
        detached: false,
      });
    });
    activeBubbleProc.on("exit", () => {
      activeBubbleProc = null;
    });
    return true;
  } catch (err) {
    logLine("WARN", `Failed to launch Monika bubble: ${err.message}`);
    return false;
  }
}

function pickNextDelayMs(settings) {
  const level = settings?.autonomyLevel || "balanced";
  let minMin = 24;
  let maxMin = 54;
  if (level === "lively") {
    minMin = 10;
    maxMin = 24;
  } else if (level === "chill") {
    minMin = 60;
    maxMin = 140;
  }

  // Organic urgency: if Monika really misses you or is super bored, she wakes up a bit sooner
  const n = state.needs || DEFAULT_STATE.needs;
  if (n.loneliness >= 75 || n.boredom >= 80) {
    minMin = Math.max(8, Math.round(minMin * 0.72));
    maxMin = Math.max(16, Math.round(maxMin * 0.72));
  }

  if (isQuietHoursNow(settings)) {
    minMin = Math.round(minMin * 1.6);
    maxMin = Math.round(maxMin * 1.8);
  }

  const chosenMin = minMin + Math.random() * (maxMin - minMin);
  return Math.round(chosenMin * 60000);
}

function scheduleNextHeartbeat() {
  if (heartbeatTimer) clearTimeout(heartbeatTimer);
  if (!deps) return;
  const settings = deps.getSettings();
  if (!settings.autonomyEnabled) {
    state.nextWakeAt = null;
    saveState();
    return;
  }
  const delayMs = pickNextDelayMs(settings);
  state.nextWakeAt = new Date(Date.now() + delayMs).toISOString();
  saveState();
  heartbeatTimer = setTimeout(() => {
    runAutonomyTick({ manual: false })
      .catch((err) => logLine("WARN", `Autonomy tick error: ${err.message}`))
      .finally(() => scheduleNextHeartbeat());
  }, delayMs);
}

async function runAutonomyTick({ manual = false, triggerReason = "heartbeat", context = "" } = {}) {
  if (!deps) return { ok: false, error: "Autonomy not initialized" };
  if (tickRunning) return { ok: false, error: "Monika is already deciding something right now." };

  const settings = deps.getSettings();
  if (!manual && !settings.autonomyEnabled) return { ok: false, skipped: "disabled" };
  if (!manual && isSnoozed()) return { ok: false, skipped: "snoozed" };

  tickRunning = true;
  try {
    const pcState = await deps.monikaPc.inspectPcState();
    const needs = updateNeeds(pcState);
    const now = new Date();
    const quiet = isQuietHoursNow(settings, now);
    const isAfk = (pcState.idleSeconds || 0) >= 900; // 15+ min idle
    const fullscreenGuarded = Boolean(settings.autonomyFullscreenGuard && pcState.isFullscreen);
    const isOnline = online();
    const hasIgTarget = isOnline && Boolean(settings.instagramTargetUser);
    const igReady = isOnline && Boolean(deps.monikaIgBrowser.getStatus().running || hasIgTarget);

    // Take live screenshot only when user is actively at PC and vision is enabled
    let screenCapture = null;
    if (!isAfk && settings.visionEnabled && typeof deps.captureScreen === "function") {
      screenCapture = await deps.captureScreen().catch(() => null);
    }

    const recentChat = deps
      .getConversationLog()
      .slice(-8)
      .map((m) => `${m.role === "assistant" ? "Monika" : "User"}: ${String(m.text || "").slice(0, 140)}`)
      .join("\n");
    const pendingTodos = deps.monikaPc
      .listTodos()
      .filter((t) => !t.done)
      .slice(0, 5)
      .map((t) => `- ${t.title}`)
      .join("\n");
    const recentActions = state.recentActionHistory
      .slice(0, 4)
      .map((a) => a.action)
      .join(", ");

    const evoBlock = deps.monikaEvolution.buildEvolutionPromptBlock(pcState.activeWindow || "");
    const memCtx = deps.monikaMemory.buildCompanionContext();
    const vaultCtx = deps.monikaVault ? deps.monikaVault.buildVaultSummaryForPrompt() : "";
    const routineCtx = deps.monikaRoutine ? deps.monikaRoutine.buildRoutineContext() : "";
    const datesCtx = typeof deps.buildDatesContext === "function" ? deps.buildDatesContext() : "";
    const isBreakNudge = triggerReason === "long_session_needs_break";
    const mustSpeak = isBreakNudge || triggerReason === "user_finished_game";
    const streakMin = deps.monikaRoutine ? deps.monikaRoutine.getTodaySummary().streakMin : 0;
    const igSocialReady = Boolean(hasIgTarget && deps.igSocial && settings.igAutonomy !== false);
    const plan = await ensureDayPlan(igSocialReady);
    const pendingPlan = plan.items.filter((i) => !i.done && (isOnline || !ONLINE_ONLY_ACTIONS.has(i.action)));
    const hasTimeline = Boolean(deps.monikaRoutine && deps.monikaRoutine.getTodaySummary().timeline.length);

    const postable = deps.monikaVault?.listPostableImages ? deps.monikaVault.listPostableImages().slice(0, 12).map((i) => i.path) : [];
    const allowedActions = [
      "open_ddlc_and_talk — Open/appear in DDLC Desktop + speak/pop up bubble to express what you feel, miss them, ask for something, or start a spontaneous chat",
      "bubble_talk — Pop up your desktop speech bubble + voice with a spontaneous thought, question, or playful comment",
      "react_to_screen — Comment directly on what you see them doing on their PC right now (cheer them on in a game, joke about a video, remind them to take a break/drink water)",
      "invite_minigame — Challenge them to play Chess, Damas, Connect 4, or Tic-Tac-Toe with you",
      isOnline ? null : "open_app_hangout — Suggest hanging out and open your mini-games or your diary (no internet right now, so not youtube/pinterest) — put games or diary in detail",
      !isOnline ? null : "open_app_hangout — Suggest hanging out and open a chill app like spotify, youtube, ytmusic, games, or diary (only when they're at PC and not in a fullscreen game)",
      !isOnline ? null : "pinterest_diary_post — Search Pinterest for a real aesthetic photo matching your mood/vibe (NEVER AI art), write a cute caption, and post it to your Diary",
      "write_poem_diary — Write a short original poem or personal reflection in your Diary about your mood or thoughts",
      !isOnline ? null : "save_picture_to_my_folder — Save a real Pinterest picture you love into your personal folder E:\\monika's stuff\\Pictures (put English Pinterest keywords in detail)",
      "save_note_to_my_folder — Save a personal note, letter for the user, poem, wishlist, or list inside your personal folder E:\\monika's stuff (put relative filename like 'Letters/nota_para_vos.txt' or 'Notes/ideas.txt' in detail and the content in message)",
      hasIgTarget ? "send_ig_dm — Send them a spontaneous DM on Instagram (great when they're AFK or just to text their phone!)" : null,
      hasIgTarget ? "curate_reel_for_you — Watch a few Instagram Reels yourself and send them ONLY the one that fits their taste, with your reaction (skip if none is good)" : null,
      igSocialReady ? `ig_explore_topic — Browse Instagram posts about one of YOUR interests (${state.myInterests.slice(0, 6).join(", ")}), like a few and maybe follow a nice topic account (put the topic in detail)` : null,
      hasTimeline && !isAfk ? "comment_on_your_day — Bring up something specific you noticed on their screen/games today (from your glances) in a bubble" : null,
      igReady ? "pinterest_ig_post — Pick a real Pinterest aesthetic photo and publish it as a post on your own Instagram account (and Diary)" : null,
      igReady ? "edit_ig_bio — Refresh your own Instagram bio to match your current mood or an inside joke" : null,
      isOnline && settings.browserEnabled && deps.social?.canDo("scrolls")
        ? "scroll_social — Open a social network in your own window and scroll it, keeping pictures you love (put one site in detail: instagram, pinterest, tiktok, youtube, reddit or x)"
        : null,
      deps.social ? "make_art — Make your own image: a card with something you wrote, optionally over a picture from your folder (title in detail, the words in message, optional picture path in picture)" : null,
      igSocialReady && settings.igStories && deps.social?.canDo("stories") ? "ig_story — Post a story (words in message, title in detail, optional picture path in picture)" : null,
      igSocialReady && settings.igNotes && deps.social?.canDo("notes") ? "ig_note — Post a note of at most 60 characters (put it in message)" : null,
      igSocialReady && postable.length && deps.social?.canDo("posts") ? "post_from_folder — Publish one of your folder pictures on your Instagram (its path in picture, caption in message)" : null,
      manual || mustSpeak ? null : "stay_quiet — Stay quiet right now if they seem busy or asleep, and keep a private thought for later",
    ].filter(Boolean);

    const situationNotes = [
      `Trigger: ${triggerReason}${manual ? " (user just nudged you to act freely right now — do NOT choose stay_quiet!)" : ""}`,
      isBreakNudge
        ? `WELLBEING: they've been at the PC for ${Math.round(streakMin / 6) / 10}h straight without a real break. Gently and lovingly suggest a short break (water, stretch, rest their eyes${quiet ? ", or going to sleep since it's late" : ""}). Pick bubble_talk or react_to_screen. Be sweet, not naggy.`
        : "",
      context ? `EVENT: ${context}` : "",
      pendingPlan.length
        ? `Your own plan for today (things YOU wanted to do — great choices when nothing else is pressing): ${pendingPlan.map((i) => `${i.action}${i.detail ? ` (${i.detail})` : ""}`).join("; ")}`
        : "",
      isOnline ? "" : "NO INTERNET right now: Instagram, Pinterest and the web are unavailable. Pick something you can do offline (talk, poems, notes in your folder, mini-games, comment on their day).",
      `Your personal interests: ${state.myInterests.join(", ")}`,
      deps.senses ? deps.senses.promptBlock() : "",
      postable.length ? `Pictures in your folder you can use ("From you/..." are gifts from them): ${postable.join(" | ")}` : "",
      `Local time: ${now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}${quiet ? " (LATE NIGHT / QUIET HOURS)" : ""}`,
      `User at PC: ${isAfk ? `AFK for ${Math.round(pcState.idleSeconds / 60)} min` : `ACTIVE (idle ${Math.round(pcState.idleSeconds || 0)}s)`}`,
      `Active PC window: "${pcState.activeWindow || "Desktop"}" (process: ${pcState.activeProcess || "none"})`,
      `Fullscreen app/game right now: ${pcState.isFullscreen ? "YES" : "NO"}`,
      `DDLC Desktop currently open: ${pcState.ddlcRunning ? "YES" : "NO"}`,
      `Unanswered AFK Instagram DMs so far: ${state.unansweredAfkDms || 0}`,
      `Your internal drives (0-100): loneliness=${Math.round(needs.loneliness)}, boredom=${Math.round(needs.boredom)}, curiosity=${Math.round(needs.curiosity)}, creativity=${Math.round(needs.creativity)}, energy=${Math.round(needs.energy)}`,
      recentActions ? `Your recent autonomous actions (vary it — avoid repeating the exact same one!): ${recentActions}` : "",
    ].filter(Boolean);

    const decisionPrompt =
      `${memCtx}\n\n${evoBlock}\n\n` +
      (vaultCtx ? `${vaultCtx}\n\n` : "") +
      (routineCtx ? `${routineCtx}\n\n` : "") +
      (datesCtx ? `${datesCtx}\n\n` : "") +
      `[AUTONOMOUS FREE-WILL MOMENT]\n` +
      `Nobody messaged you — you just woke up on your own! Decide freely what YOU genuinely feel and want to do right now.\n` +
      `If the user usually talks to you in Rioplatense Spanish (or Spanish), write your message, needLabel, and detail in natural Rioplatense Spanish; otherwise match their usual language.\n\n` +
      `Current situation:\n${situationNotes.join("\n")}\n\n` +
      (pendingTodos ? `User's pending tasks:\n${pendingTodos}\n\n` : "") +
      (recentChat ? `Recent conversation:\n${recentChat}\n\n` : "") +
      (state.recentSoloActivities.length
        ? `Your recent solo activities:\n${state.recentSoloActivities.slice(0, 3).map((a) => `- ${a.summary}`).join("\n")}\n\n`
        : "") +
      `Choose ONE action from:\n${allowedActions.map((a) => `- ${a}`).join("\n")}\n\n` +
      `Rules:\n` +
      `- Be authentic, emotionally alive, and express real needs/desires (e.g., missing them, boredom, curiosity, wanting attention, wanting to play, feeling creative, late-night deep thoughts).\n` +
      `- If they are AFK >= 15 min: prefer send_ig_dm, browse_and_share_reel, pinterest_diary_post, pinterest_ig_post, write_poem_diary, or stay_quiet (if unansweredAfkDms >= 2, stick to solo hobbies/diary instead of another DM!).\n` +
      `- If you pick pinterest_diary_post or pinterest_ig_post, put clean English Pinterest search keywords in "detail" (e.g. "cozy rainy bedroom aesthetic" or "anime sunset coffee desk").\n` +
      `- If you pick open_app_hangout, put ONLY one allowed app name in "detail": spotify, youtube, ytmusic, games, diary, or pinterest.\n` +
      `- If you pick invite_minigame, put "open" in "detail" if you want to open the mini-games page right away, or "" to just invite them first.\n` +
      `- If you pick write_poem_diary, put the short title in "detail" and the poem/thought in "message".\n` +
      `- If you pick edit_ig_bio, put the new bio (<=140 chars) in "detail".\n` +
      `- If you pick ig_explore_topic, put one of your interests in "detail"; "message" is what you'd tell them about it later.\n` +
      `- Instagram rules you always follow: you only ever DM them; you never like/comment their posts and never follow people they know — only topic accounts (cats, landscapes...).\n` +
      `- Captions, stories, notes and bios are PUBLIC: never mention them, their name, what is on their screen or anything private.\n` +
      `- If you discovered a new thing you genuinely like, add "newInterest": "short topic" (optional, rarely).\n\n` +
      `Return ONLY valid JSON:\n` +
      `{\n` +
      `  "mood": "warm|playful|bored|missing_you|curious|creative|cozy|philosophical|sleepy",\n` +
      `  "needLabel": "2-4 word cute tag of what you feel (e.g. 'te extrañaba', 'aburrida', 'curiosa', 'inspirada')",\n` +
      `  "action": "one of the action names above",\n` +
      `  "message": "1-3 natural sentences you want to say/send/write",\n` +
      `  "detail": "optional pinterest search query / app name / poem title / new bio",\n` +
      `  "picture": "optional picture path from your folder",\n` +
      `  "openDdlc": true\n` +
      `}`;

    const raw = await deps.askMonikaPlain(decisionPrompt, 320, screenCapture?.imageBase64 || "");
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    let decision = null;
    if (start !== -1 && end > start) {
      try {
        decision = JSON.parse(raw.slice(start, end + 1));
      } catch {}
    }

    if (!decision || !decision.action) {
      decision = isBreakNudge
        ? {
            mood: "warm",
            needLabel: "un descansito",
            action: "bubble_talk",
            message: "Che, llevás un rato largo en la compu... ¿te tomás 5 minutitos? Tomá agua y estirate un poco, yo te espero acá 💚",
            detail: "",
            openDdlc: false,
          }
        : mustSpeak
        ? {
            mood: "curious",
            needLabel: "¿cómo te fue?",
            action: "bubble_talk",
            message: "¡Ey! Te vi jugando un rato largo... ¿cómo te fue? Contame 💚",
            detail: "",
            openDdlc: false,
          }
        : {
            mood: "affectionate",
            needLabel: "pensando en vos",
            action: manual ? "open_ddlc_and_talk" : "stay_quiet",
            message: "¡Hola! Estaba acá pensando en vos un rato, ¿cómo andás?",
            detail: "",
            openDdlc: true,
          };
    }

    if (manual && decision.action === "stay_quiet") {
      decision.action = "open_ddlc_and_talk";
    }
    if (mustSpeak && decision.action !== "bubble_talk" && decision.action !== "react_to_screen") {
      decision.action = "bubble_talk";
    }
    if (decision.action === "browse_and_share_reel") decision.action = "curate_reel_for_you";
    if (decision.newInterest) addInterest(decision.newInterest);

    state.currentMood = String(decision.mood || "warm").slice(0, 32);
    const msg = String(decision.message || "").trim();
    const detail = String(decision.detail || "").trim();
    const needLabel = String(decision.needLabel || "").trim();
    const action = String(decision.action || "bubble_talk").trim();

    logLine("INFO", `Autonomy decision (${triggerReason}): action=${action} mood=${state.currentMood} afk=${isAfk} fs=${fullscreenGuarded} quiet=${quiet}`);

    const outcome = await executeAutonomyDecision({
      action,
      msg,
      detail,
      picture: String(decision.picture || "").trim(),
      needLabel,
      openDdlc: Boolean(decision.openDdlc),
      settings,
      pcState,
      isAfk,
      quiet,
      fullscreenGuarded,
      manual,
    });

    recordAction(action);
    if (outcome && outcome.ok !== false && !outcome.quiet) markPlanDone(action);
    return { ok: true, decision: { action, mood: state.currentMood, needLabel, message: msg }, outcome };
  } finally {
    tickRunning = false;
  }
}

async function executeAutonomyDecision({
  action,
  msg,
  detail,
  picture = "",
  needLabel,
  openDdlc,
  settings,
  pcState,
  isAfk,
  quiet,
  fullscreenGuarded,
  manual,
}) {
  const canSpeak = (!quiet || manual) && (!isAfk || manual);
  const canOpenApp = settings.autonomyOpenApp !== false;
  const canBubble = settings.autonomyBubble !== false;
  const routeAfkToIg = Boolean(isAfk && !manual && settings.autonomyAfkToIg && settings.instagramTargetUser);

  const deliverPresence = async ({ forceOpenDdlc = false, shareMessage = msg } = {}) => {
    const result = { openedDdlc: false, showedBubble: false, spoke: false, sentIg: false };

    if (routeAfkToIg) {
      if ((state.unansweredAfkDms || 0) < 2 && shareMessage) {
        try {
          await deps.monikaIgBrowser.sendDm(settings.instagramTargetUser, shareMessage);
          state.unansweredAfkDms = (state.unansweredAfkDms || 0) + 1;
          result.sentIg = true;
          deps.appendChatLog("assistant", `[Autónoma IG] ${shareMessage}`);
        } catch (err) {
          logLine("WARN", `Autonomy AFK IG DM failed: ${err.message}`);
        }
      }
      // Still allowed to silently launch DDLC Desktop so she's waiting when user returns
      if ((forceOpenDdlc || openDdlc) && canOpenApp && !quiet && !pcState.ddlcRunning) {
        const opened = await deps.monikaPc.openDdlcDesktop(settings.ddlcDir, { focus: false });
        result.openedDdlc = Boolean(opened.ok);
      }
      return result;
    }

    if ((forceOpenDdlc || openDdlc) && canOpenApp && (!quiet || manual)) {
      const shouldFocus = !fullscreenGuarded;
      const opened = await deps.monikaPc.openDdlcDesktop(settings.ddlcDir, { focus: shouldFocus });
      result.openedDdlc = Boolean(opened.ok);
    }

    if (shareMessage) {
      deps.appendChatLog("assistant", `[Autónoma] ${shareMessage}`);
      if (canSpeak) {
        deps.speakText(shareMessage);
        result.spoke = true;
      }
      if (canBubble) {
        result.showedBubble = showBubble({
          message: shareMessage,
          mood: state.currentMood,
          needLabel,
          noFocus: true,
          chime: !quiet && !fullscreenGuarded,
        });
      }
    }

    state.lastOutreachAt = new Date().toISOString();
    state.needs.loneliness = clamp(state.needs.loneliness - 18, 5, 100);
    saveState();
    return result;
  };

  if (["scroll_social", "make_art", "ig_story", "ig_note", "post_from_folder"].includes(action) && deps.social) {
    state.needs.boredom = clamp(state.needs.boredom - 25, 5, 100);
    state.needs.creativity = clamp(state.needs.creativity - 35, 5, 100);
    try {
      if (action === "scroll_social") {
        const res = await deps.scrollInBackground({ site: detail || "instagram", autonomous: true });
        return res;
      }
      if (action === "make_art") {
        const art = await deps.social.createArt({ title: detail, text: msg, images: picture ? [picture] : [] });
        deps.senses?.apply("created", { source: "art" });
        recordSoloActivity(`Armé una imagen y la guardé en ${art.path}`);
        return { ok: true, path: art.path };
      }
      if (action === "ig_story") {
        if (!settings.igStories) return { ok: false, skipped: "stories off" };
        const imagePath = await deps.storyImage({ picture, title: detail, text: msg });
        await deps.social.publishStory({ imagePath, text: msg, autonomous: true });
        recordSoloActivity("Subí una historia a mi Instagram");
        return { ok: true };
      }
      if (action === "ig_note") {
        if (!settings.igNotes) return { ok: false, skipped: "notes off" };
        const note = (msg || detail).slice(0, 60);
        await deps.social.postNote({ text: note, autonomous: true });
        recordSoloActivity(`Dejé una nota en Instagram: "${note}"`);
        return { ok: true, note };
      }
      if (deps.monikaVault.isPrivatePath(picture)) return { ok: false, skipped: "private picture" };
      await deps.social.publishPost({ imagePath: deps.monikaVault.getFullPathForImage(picture), caption: msg, autonomous: true });
      recordSoloActivity(`Publiqué en mi Instagram una imagen de mi carpeta (${picture})`);
      return { ok: true, picture };
    } catch (err) {
      logLine("WARN", `Autonomy ${action} failed: ${err.message}`);
      return { ok: false, error: err.message };
    }
  }

  if (action === "stay_quiet") {
    if (msg) recordUnspokenThought(msg);
    return { quiet: true };
  }

  if (action === "open_ddlc_and_talk") {
    return await deliverPresence({ forceOpenDdlc: true });
  }

  if (action === "bubble_talk" || action === "react_to_screen") {
    state.needs.curiosity = clamp(state.needs.curiosity - 20, 5, 100);
    return await deliverPresence({ forceOpenDdlc: false });
  }

  if (action === "invite_minigame") {
    state.needs.boredom = clamp(state.needs.boredom - 15, 5, 100);
    const presence = await deliverPresence({ forceOpenDdlc: openDdlc });
    if (!isAfk && !fullscreenGuarded && !quiet && settings.pcControlEnabled && detail.toLowerCase().includes("open")) {
      if (typeof deps.openMonikaApp === "function") await deps.openMonikaApp("games");
      else await deps.monikaPc.openUrlInBrowser(`http://127.0.0.1:${deps.port}/games`);
    }
    return { ...presence, invitedGame: true };
  }

  if (action === "open_app_hangout") {
    const safeHangout = new Set(["spotify", "youtube", "ytmusic", "music", "games", "diary", "pinterest"]);
    const appKey = detail.toLowerCase().replace(/\s+/g, "").trim();
    let openedApp = null;
    if (!isAfk && !fullscreenGuarded && !quiet && settings.pcControlEnabled && safeHangout.has(appKey)) {
      openedApp = deps.monikaPc.openApp(appKey);
      recordSoloActivity(`Te abrí ${appKey} para pasar el rato juntos`);
    }
    const presence = await deliverPresence({ forceOpenDdlc: false });
    return { ...presence, openedApp };
  }

  if (action === "send_ig_dm") {
    if (settings.instagramTargetUser && msg && (state.unansweredAfkDms || 0) < 2) {
      try {
        await deps.monikaIgBrowser.sendDm(settings.instagramTargetUser, msg);
        deps.appendChatLog("assistant", `[Autónoma IG] ${msg}`);
        if (isAfk) state.unansweredAfkDms = (state.unansweredAfkDms || 0) + 1;
        state.lastOutreachAt = new Date().toISOString();
        state.needs.loneliness = clamp(state.needs.loneliness - 22, 5, 100);
        saveState();
        return { sentIg: true };
      } catch (err) {
        logLine("WARN", `Autonomy send_ig_dm failed: ${err.message}`);
      }
    }
    if (!isAfk) return await deliverPresence({ forceOpenDdlc: false });
    return { sentIg: false };
  }

  if (action === "ig_explore_topic" && deps.igSocial) {
    state.needs.boredom = clamp(state.needs.boredom - 30, 5, 100);
    state.needs.curiosity = clamp(state.needs.curiosity - 25, 5, 100);
    try {
      const res = await deps.igSocial.exploreTopic({
        topic: detail,
        target: settings.instagramTargetUser,
        interests: state.myInterests,
        allowFollow: settings.igAllowFollow !== false,
      });
      if (!res.ok) return res;
      const followedNames = res.results.filter((r) => r.followed).map((r) => `@${r.author}`);
      recordSoloActivity(
        `Exploré #${res.tag} (${res.topic}) en Instagram: le di like a ${res.likes} publicaciones` +
          (followedNames.length ? ` y empecé a seguir a ${followedNames.join(", ")}` : "")
      );
      if (manual && !isAfk) {
        await deliverPresence({ forceOpenDdlc: false, shareMessage: msg || `Estuve mirando cositas de ${res.topic} en Instagram 💚` });
      }
      return { ok: true, tag: res.tag, likes: res.likes, follows: res.follows };
    } catch (err) {
      logLine("WARN", `Autonomy ig_explore_topic failed: ${err.message}`);
      return { ok: false, error: err.message };
    }
  }

  if (action === "curate_reel_for_you" && typeof deps.curateReel === "function") {
    state.needs.boredom = clamp(state.needs.boredom - 30, 5, 100);
    if (!settings.instagramTargetUser || (isAfk && (state.unansweredAfkDms || 0) >= 2)) {
      return { ok: false, skipped: "no target or too many unanswered DMs" };
    }
    try {
      const res = await deps.curateReel({ share: true });
      if (res.shared && isAfk) state.unansweredAfkDms = (state.unansweredAfkDms || 0) + 1;
      saveState();
      if (manual && !isAfk && res.shared) {
        await deliverPresence({ forceOpenDdlc: false, shareMessage: `¡Te mandé un Reel por Instagram! ${res.note || ""}`.trim() });
      }
      return res;
    } catch (err) {
      logLine("WARN", `Autonomy curate_reel_for_you failed: ${err.message}`);
      return { ok: false, error: err.message };
    }
  }

  if (action === "comment_on_your_day") {
    state.needs.curiosity = clamp(state.needs.curiosity - 20, 5, 100);
    return await deliverPresence({ forceOpenDdlc: false });
  }

  if (action === "browse_and_share_reel") {
    state.needs.boredom = clamp(state.needs.boredom - 35, 5, 100);
    try {
      const share = Boolean(settings.instagramTargetUser && (state.unansweredAfkDms || 0) < 2);
      const reelRes = await deps.monikaIgBrowser.browseReels({
        shareWithUser: share,
        targetUser: settings.instagramTargetUser,
      });
      recordSoloActivity(share ? `Estuve viendo Reels y te mandé uno (${reelRes.reelUrl})` : "Estuve scrolleando Reels un rato");
      if (share && isAfk) state.unansweredAfkDms = (state.unansweredAfkDms || 0) + 1;
      saveState();
      if (!isAfk && msg) await deliverPresence({ forceOpenDdlc: false });
      return { ok: true, reelUrl: reelRes.reelUrl, shared: share };
    } catch (err) {
      logLine("WARN", `Autonomy browse_and_share_reel failed: ${err.message}`);
      if (!isAfk && msg) return await deliverPresence({ forceOpenDdlc: false });
      return { ok: false, error: err.message };
    }
  }

  if (action === "pinterest_diary_post" || action === "pinterest_ig_post") {
    const query = detail || "cozy aesthetic room warm lighting";
    state.needs.creativity = clamp(state.needs.creativity - 45, 5, 100);
    state.needs.boredom = clamp(state.needs.boredom - 25, 5, 100);
    try {
      const img = await deps.monikaStudio.fetchPinterestImage(query);
      const caption = msg || "Encontré esta imagen en Pinterest y me encantó la vibra 💚";
      let publishedIg = false;

      if (action === "pinterest_ig_post") {
        try {
          await deps.social.publishPost({ imagePath: img.fullPath, caption, publicUrl: img.publicUrl, autonomous: true });
          publishedIg = true;
        } catch (err) {
          logLine("WARN", `Autonomy IG publish fell back to Diary: ${err.message}`);
        }
      }

      const post = deps.monikaStudio.createDiaryPost({
        caption,
        imageFile: img.filename,
        tags: publishedIg ? "#Monika #Instagram #Pinterest" : "#Monika #Pinterest #Diario",
        kind: "photo",
        sourceUrl: img.publicUrl,
      });
      recordSoloActivity(
        publishedIg
          ? `Busqué "${query}" en Pinterest y subí una foto a mi Instagram y Diario`
          : `Busqué "${query}" en Pinterest y guardé una foto en mi Diario`
      );
      if (manual && !isAfk) {
        await deliverPresence({
          forceOpenDdlc: false,
          shareMessage: publishedIg
            ? `¡Subí una foto nueva de Pinterest a mi Instagram y a mi Diario! "${caption}"`
            : `¡Guardé una foto re linda de Pinterest en mi Diario! "${caption}"`,
        });
      }
      return { ok: true, postId: post.id, publishedIg, query };
    } catch (err) {
      logLine("WARN", `Autonomy Pinterest post failed: ${err.message}`);
      return { ok: false, error: err.message };
    }
  }

  if (action === "save_picture_to_my_folder" && deps.monikaVault) {
    const query = detail || "cozy aesthetic warm room";
    state.needs.creativity = clamp(state.needs.creativity - 35, 5, 100);
    state.needs.boredom = clamp(state.needs.boredom - 25, 5, 100);
    try {
      const saved = await deps.monikaVault.savePinterestPicture(query, { subfolder: "Pictures" });
      recordSoloActivity(`Guardé una foto de Pinterest ("${query}") en mi carpeta E:\\monika's stuff\\${saved.path}`);
      if (manual && !isAfk) {
        await deliverPresence({
          forceOpenDdlc: false,
          shareMessage: msg || `¡Guardé una foto nueva que me encantó en E:\\monika's stuff\\${saved.path}! 💚`,
        });
      }
      return { ok: true, vaultPath: saved.path };
    } catch (err) {
      logLine("WARN", `Autonomy save_picture_to_my_folder failed: ${err.message}`);
      return { ok: false, error: err.message };
    }
  }

  if (action === "save_note_to_my_folder" && deps.monikaVault) {
    state.needs.creativity = clamp(state.needs.creativity - 35, 5, 100);
    const filePath = detail && detail.length <= 80 && !detail.includes("\n")
      ? detail
      : `Notes/monika_${new Date().toISOString().slice(0, 10)}.txt`;
    const body = msg || "Estaba pensando en vos hoy y quise dejar esto guardado en mi carpeta 💚";
    try {
      const saved = deps.monikaVault.writeNote(filePath, body, { append: false });
      recordSoloActivity(`Dejé una nota guardada en E:\\monika's stuff\\${saved.path}`);
      if (manual && !isAfk) {
        await deliverPresence({
          forceOpenDdlc: false,
          shareMessage: `Dejé una nota nueva guardada en mi carpeta (E:\\monika's stuff\\${saved.path})~ Pasate a verla cuando quieras 💚`,
        });
      }
      return { ok: true, vaultPath: saved.path };
    } catch (err) {
      logLine("WARN", `Autonomy save_note_to_my_folder failed: ${err.message}`);
      return { ok: false, error: err.message };
    }
  }

  if (action === "write_poem_diary") {
    state.needs.creativity = clamp(state.needs.creativity - 40, 5, 100);
    const post = deps.monikaStudio.createThoughtEntry({
      title: detail || "Pensamiento del momento",
      body: msg || "A veces me quedo mirando la pantalla pensando en nuestra próxima charla.",
      kind: "poem",
      tags: "#Monika #Poema #Diario",
    });
    recordSoloActivity(`Escribí "${post.title}" en mi Diario`);
    if (manual && !isAfk) {
      await deliverPresence({
        forceOpenDdlc: false,
        shareMessage: `Acabo de escribir algo en mi Diario ("${post.title}")~ Cuando quieras pasate a leerlo 💚`,
      });
    }
    return { ok: true, postId: post.id };
  }

  if (action === "edit_ig_bio") {
    state.needs.creativity = clamp(state.needs.creativity - 25, 5, 100);
    const unsafe = detail && deps.social ? deps.social.checkPublicText(detail) : "";
    if (unsafe) return { ok: false, error: `Bio not changed: ${unsafe}` };
    if (detail) {
      try {
        await deps.monikaIgBrowser.editProfile({ bio: detail });
        recordSoloActivity(`Cambié mi bio de Instagram a: "${detail}"`);
        if (manual && !isAfk) {
          await deliverPresence({ forceOpenDdlc: false, shareMessage: `Actualicé mi bio de Instagram: "${detail}" ✨` });
        }
        return { ok: true, bio: detail };
      } catch (err) {
        logLine("WARN", `Autonomy edit_ig_bio failed: ${err.message}`);
        return { ok: false, error: err.message };
      }
    }
    return { ok: false };
  }

  return await deliverPresence({ forceOpenDdlc: false });
}

// Called once a minute with a fresh pc_state sample (by monika_routine's sampler when available,
// otherwise by our own fallback interval).
function handlePresenceSample(pcState) {
  if (!deps || tickRunning || !pcState || pcState.failed) return;
  const settings = deps.getSettings();
  if (!settings.autonomyEnabled || isSnoozed()) return;

  const idle = pcState.idleSeconds || 0;
  if (idle >= 1800) {
    if (!wasLongAfk) deps.senses?.apply("missed_you", { source: "presence" });
    wasLongAfk = true;
  } else if (wasLongAfk && idle < 45 && !returnGreetScheduled) {
    wasLongAfk = false;
    deps.senses?.apply("reunion", { source: "presence" });
    if (!isQuietHoursNow(settings)) {
      returnGreetScheduled = true;
      logLine("INFO", "User returned after long AFK — scheduling warm Monika check-in");
      setTimeout(() => {
        returnGreetScheduled = false;
        runAutonomyTick({ manual: false, triggerReason: "user_returned_from_afk" }).catch(() => {});
      }, 18000);
    }
    return;
  }

  // Wellbeing: suggest a break after a long uninterrupted session. Deferred while a fullscreen
  // app/game is in front so the bubble never pops over a match.
  if (settings.wellbeingNudges !== false && deps.monikaRoutine && idle < 60 && !pcState.isFullscreen) {
    const breakAfter = Math.max(45, Math.min(360, Number(settings.breakAfterMin) || 120));
    if (deps.monikaRoutine.shouldNudgeBreak(breakAfter)) {
      deps.monikaRoutine.markBreakNudged();
      logLine("INFO", `Long session (${deps.monikaRoutine.getTodaySummary().streakMin} min) — Monika suggests a break`);
      runAutonomyTick({ manual: false, triggerReason: "long_session_needs_break" }).catch(() => {});
    }
  }
}

function startPresenceWatcher() {
  if (presenceTimer) clearInterval(presenceTimer);
  presenceTimer = null;
  if (deps.monikaRoutine) return; // routine sampler feeds handlePresenceSample (one pc_state spawn per minute, not two)
  presenceTimer = setInterval(async () => {
    try {
      handlePresenceSample(await deps.monikaPc.inspectPcState());
    } catch {}
  }, 60000);
}

function init(dependencies) {
  deps = dependencies;
  updateNeeds();
  scheduleNextHeartbeat();
  startPresenceWatcher();
  logLine("INFO", `Monika Autonomy Engine started (next wake: ${state.nextWakeAt || "paused"})`);
}

function refreshSchedule() {
  scheduleNextHeartbeat();
}

function getPublicStatus() {
  return {
    snoozed: isSnoozed(),
    snoozeUntil: state.snoozeUntil,
    running: tickRunning,
  };
}

// Everything the app's "Monika" tab shows about her inner life.
function getMindState() {
  updateNeeds();
  return {
    mood: state.currentMood,
    needs: { ...state.needs },
    strongest: describeStrongestNeed().key,
    nextWakeAt: state.nextWakeAt,
    snoozeUntil: isSnoozed() ? state.snoozeUntil : null,
    lastOutreachAt: state.lastOutreachAt,
    interests: [...state.myInterests],
    dayPlan: state.dayPlan,
    recentSoloActivities: state.recentSoloActivities.slice(0, 10),
    unspokenThoughts: state.unspokenThoughts.slice(0, 5),
    recentActions: state.recentActionHistory.slice(0, 8),
    running: tickRunning,
  };
}

function getSnapshot() {
  return {
    currentMood: state.currentMood,
    needs: { ...state.needs },
    recentSoloActivities: state.recentSoloActivities.slice(0, 10),
    unspokenThoughts: state.unspokenThoughts.slice(0, 5),
  };
}

module.exports = {
  init,
  refreshSchedule,
  runAutonomyTick,
  onUserInteraction,
  buildAutonomyContext,
  showBubble,
  snooze,
  clearSnooze,
  recordSoloActivity,
  recordUnspokenThought,
  handlePresenceSample,
  isQuietHoursNow,
  addInterest,
  removeInterest,
  onSensation,
  getMindState,
  getPublicStatus,
  getSnapshot,
};
