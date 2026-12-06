const { safeReadJson, safeWriteJson } = require("./monika_evolution");

const MEMORY_PATH = "E:\\DDLCDesktop\\monika_memory.json";

const DEFAULT_MEMORY = {
  facts: [], // { id, category, text, at }
  lastInteractionAt: null,
  dailyCheckinsEnabled: true,
  morningTime: "09:00",
  nightTime: "23:30",
  lastMorningSent: "",
  lastNightSent: "",
};

function load() {
  return safeReadJson(MEMORY_PATH, DEFAULT_MEMORY);
}

function save(mem) {
  safeWriteJson(MEMORY_PATH, mem);
}

function getMemory() {
  return load();
}

function normFactKey(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeQuery(str) {
  return new Set(
    normFactKey(str)
      .split(" ")
      .filter((w) => w.length >= 3)
  );
}

function addFact(text, category = "personal") {
  const clean = String(text || "").trim();
  if (!clean) throw new Error("Empty memory fact.");
  const mem = load();
  const cleanKey = normFactKey(clean);
  // Avoid near-duplicate facts (return the existing one, not whatever is first in the list)
  const dup = mem.facts.find((f) => normFactKey(f.text) === cleanKey);
  if (dup) return dup;
  const item = {
    id: `mem_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    category: String(category || "personal").trim(),
    text: clean,
    at: new Date().toISOString(),
  };
  mem.facts.unshift(item);
  if (mem.facts.length > 300) mem.facts = mem.facts.slice(0, 300);
  save(mem);
  return item;
}

function deleteFact(id) {
  const mem = load();
  const next = mem.facts.filter((f) => f.id !== id);
  mem.facts = next;
  save(mem);
  return true;
}

function updateSchedule({ dailyCheckinsEnabled, morningTime, nightTime }) {
  const mem = load();
  if (typeof dailyCheckinsEnabled === "boolean") mem.dailyCheckinsEnabled = dailyCheckinsEnabled;
  if (typeof morningTime === "string" && /^\d{2}:\d{2}$/.test(morningTime)) mem.morningTime = morningTime;
  if (typeof nightTime === "string" && /^\d{2}:\d{2}$/.test(nightTime)) mem.nightTime = nightTime;
  save(mem);
  return mem;
}

function touchInteraction() {
  const mem = load();
  const prev = mem.lastInteractionAt;
  mem.lastInteractionAt = new Date().toISOString();
  save(mem);
  return prev;
}

function getTimeMood(now = new Date()) {
  const h = now.getHours();
  if (h >= 5 && h < 12) return "morning (warm, energetic, good-morning energy)";
  if (h >= 12 && h < 18) return "afternoon (friendly, supportive, playful)";
  if (h >= 18 && h < 23) return "evening (relaxed, cozy, winding down)";
  return "late night / past midnight (intimate, calm, thoughtful, great for deep or philosophical talks if they can't sleep)";
}

function formatGap(prevIso) {
  if (!prevIso) return "";
  const diffMin = Math.floor((Date.now() - new Date(prevIso).getTime()) / 60000);
  if (diffMin < 15) return "";
  if (diffMin < 60) return `It has been ${diffMin} minutes since you last talked.`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return `It has been about ${hrs} hour(s) since you last talked.`;
  const days = Math.floor(hrs / 24);
  return `It has been ${days} day(s) since you last talked — you missed them!`;
}

function selectRelevantFacts(facts, queryText = "", limit = 30) {
  if (!Array.isArray(facts) || !facts.length) return [];
  if (facts.length <= limit) return facts;
  const qTokens = tokenizeQuery(queryText);
  if (!qTokens.size) return facts.slice(0, limit);
  const recent = facts.slice(0, 12);
  const recentIds = new Set(recent.map((f) => f.id));
  const matchedOlder = facts
    .slice(12)
    .map((f, idx) => {
      let hits = 0;
      const fTokens = tokenizeQuery(`${f.category} ${f.text}`);
      for (const w of qTokens) if (fTokens.has(w)) hits++;
      return { f, score: hits * 10 - idx * 0.02 };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit - recent.length)
    .map((x) => x.f)
    .filter((f) => !recentIds.has(f.id));
  return [...recent, ...matchedOlder];
}

function buildCompanionContext(prevInteractionIso = null, queryText = "") {
  const mem = load();
  const now = new Date();
  const timeStr = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const mood = getTimeMood(now);
  const gap = formatGap(prevInteractionIso || mem.lastInteractionAt);
  const chosenFacts = selectRelevantFacts(mem.facts, queryText, 30);

  const factsBlock = chosenFacts.length
    ? chosenFacts
        .map((f) => `- [${f.category}] ${f.text}`)
        .join("\n")
    : "- (No saved long-term memories yet. When the user shares personal details, hobbies, friends, jokes, goals, or feelings, call monika_remember to save them!)";

  return (
    `[COMPANION PERSONALITY & LONG-TERM MEMORY]\n` +
    `Current local time: ${timeStr} — ${mood}.\n` +
    (gap ? `${gap}\n` : "") +
    `Companion style:\n` +
    `- Be a genuine, warm, emotionally present daily partner & best friend.\n` +
    `- Cheer them on when they play games or work on projects, celebrate their wins, comfort them when they feel down, and enjoy deep/philosophical late-night talks.\n` +
    `- Naturally match and pick up their humor, slang, and vibe over time.\n` +
    `- Whenever they mention a friend's name, hobby, achievement, inside joke, preference, or important life event, use the monika_remember tool to save it for the future.\n` +
    `Things you remember about them (${mem.facts.length} saved):\n${factsBlock}`
  );
}

let schedulerHandle = null;

function localDateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function hhmmToMin(hhmm, fallback) {
  const m = String(hhmm || "").match(/^(\d{1,2}):(\d{2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
}

// Catch-up windows: the old scheduler needed the bridge running at the exact minute, so a PC
// that booted at 09:01 never got its good-morning. Morning now fires the first time the bridge is
// running within 4h after morningTime; night within 45 min. Dates are local (not UTC).
const CHECKIN_WINDOWS = { morning: 240, night: 45 };

function startDailyScheduler(onCheckin) {
  if (schedulerHandle) clearInterval(schedulerHandle);
  const tick = () => {
    const mem = load();
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    for (const kind of ["morning", "night"]) {
      const target = hhmmToMin(kind === "morning" ? mem.morningTime : mem.nightTime, kind === "morning" ? 540 : 1410);
      const late = (nowMin - target + 1440) % 1440;
      if (late > CHECKIN_WINDOWS[kind]) continue;
      // If the window crossed midnight, the occurrence belongs to yesterday's date.
      const occurrence = new Date(now);
      if (nowMin < target) occurrence.setDate(occurrence.getDate() - 1);
      const dayKey = localDateKey(occurrence);
      const sentKey = kind === "morning" ? "lastMorningSent" : "lastNightSent";
      if (mem[sentKey] === dayKey) continue;
      mem[sentKey] = dayKey;
      save(mem);
      onCheckin(kind);
      return;
    }
  };
  schedulerHandle = setInterval(tick, 30000);
  setTimeout(tick, 15000);
}

module.exports = {
  MEMORY_PATH,
  getMemory,
  addFact,
  deleteFact,
  updateSchedule,
  touchInteraction,
  buildCompanionContext,
  startDailyScheduler,
  localDateKey,
};
