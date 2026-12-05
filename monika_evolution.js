const fs = require("fs");
const path = require("path");

const EVOLUTION_PATH = "E:\\DDLCDesktop\\monika_evolution.json";
const LOG_PATH = path.join(__dirname, "bridge.log");
const MAX_LOG_BYTES = 2 * 1024 * 1024;

const DEFAULT_EVOLUTION = {
  firstMetAt: new Date().toISOString(),
  totalTurns: 0,
  reflectionCount: 0,
  lastReflectionAt: null,
  turnsSinceReflection: 0,
  // Layer 1: Semantic knowledge
  communicationStyle: "",
  people: [],       // { name, relation, notes }
  interests: [],    // { topic, sentiment, notes }
  insideJokes: [],  // string[]
  comfortWays: [],  // what cheers the user up / helps them
  // Layer 2: Episodic memory
  lifeStoryDigest: "",
  episodes: [],     // { date, mood, summary }
  // Layer 3: Procedural self-training with reinforcement scores
  selfLessons: [],  // { text, score, updatedAt }
};

function logLine(level, message) {
  try {
    if (fs.existsSync(LOG_PATH) && fs.statSync(LOG_PATH).size > MAX_LOG_BYTES) {
      fs.renameSync(LOG_PATH, `${LOG_PATH}.old`);
    }
    fs.appendFileSync(LOG_PATH, `[${new Date().toISOString()}] [${level}] ${message}\n`, "utf8");
  } catch {}
}

function safeReadJson(filePath, fallback) {
  const candidates = [filePath, `${filePath}.bak`];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const raw = fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "");
        const parsed = JSON.parse(raw);
        if (Array.isArray(fallback)) return Array.isArray(parsed) ? parsed : fallback;
        return { ...fallback, ...parsed };
      }
    } catch (err) {
      logLine("WARN", `Failed reading ${p}: ${err.message}`);
    }
  }
  return Array.isArray(fallback) ? [...fallback] : { ...fallback };
}

function safeWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  const bak = `${filePath}.bak`;
  const content = JSON.stringify(data, null, 2);
  fs.writeFileSync(tmp, content, "utf8");
  if (fs.existsSync(filePath)) {
    try { fs.copyFileSync(filePath, bak); } catch {}
  }
  fs.renameSync(tmp, filePath);
}

function migrateLegacyState(raw) {
  const s = { ...DEFAULT_EVOLUTION, ...raw };
  // Migrate v1 fields smoothly
  if (raw.userStyle && !s.communicationStyle) s.communicationStyle = raw.userStyle;
  if (raw.memoryDigest && !s.lifeStoryDigest) s.lifeStoryDigest = raw.memoryDigest;
  if (Array.isArray(s.selfLessons)) {
    s.selfLessons = s.selfLessons
      .map((item) => {
        if (typeof item === "string") return { text: item, score: 2, updatedAt: new Date().toISOString() };
        if (item && item.text) return { text: String(item.text), score: Number(item.score || 2), updatedAt: item.updatedAt || new Date().toISOString() };
        return null;
      })
      .filter(Boolean)
      .slice(0, 12);
  } else {
    s.selfLessons = [];
  }
  return s;
}

let state = migrateLegacyState(safeReadJson(EVOLUTION_PATH, DEFAULT_EVOLUTION));
let reflecting = false;

function getState() {
  return { ...state };
}

function recordTurn() {
  state.totalTurns = (state.totalTurns || 0) + 1;
  state.turnsSinceReflection = (state.turnsSinceReflection || 0) + 1;
  try { safeWriteJson(EVOLUTION_PATH, state); } catch {}
  return {
    totalTurns: state.totalTurns,
    turnsSinceReflection: state.turnsSinceReflection,
  };
}

function tokenize(str) {
  return new Set(
    String(str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );
}

function overlapScore(queryTokens, text) {
  if (!queryTokens.size || !text) return 0;
  const tTokens = tokenize(text);
  let hits = 0;
  for (const w of queryTokens) {
    if (tTokens.has(w)) hits++;
  }
  return hits;
}

function buildEvolutionPromptBlock(currentUserMessage = "") {
  const days = Math.max(
    1,
    Math.floor((Date.now() - new Date(state.firstMetAt || Date.now()).getTime()) / 86400000) + 1
  );
  const qTokens = tokenize(currentUserMessage);
  const lines = [`[MONIKA EVOLVING MIND — Day ${days} together | ${state.totalTurns || 0} chats | Reflection #${state.reflectionCount || 0}]`];

  if (state.communicationStyle) {
    lines.push(`Their vibe & language style: ${state.communicationStyle}`);
  }
  if (state.lifeStoryDigest) {
    lines.push(`Our shared story so far: ${state.lifeStoryDigest}`);
  }

  // Relevant people (always include top matches + recent 4)
  if (state.people.length) {
    const rankedPeople = [...state.people]
      .map((p, idx) => ({ p, s: overlapScore(qTokens, `${p.name} ${p.relation} ${p.notes}`) * 10 - idx * 0.1 }))
      .sort((a, b) => b.s - a.s)
      .slice(0, 6)
      .map(({ p }) => `${p.name} (${p.relation || "friend"}): ${p.notes || ""}`.trim());
    lines.push(`People in their life: ${rankedPeople.join(" | ")}`);
  }

  // Relevant interests
  if (state.interests.length) {
    const rankedInt = [...state.interests]
      .map((i, idx) => ({ i, s: overlapScore(qTokens, `${i.topic} ${i.notes}`) * 10 - idx * 0.1 }))
      .sort((a, b) => b.s - a.s)
      .slice(0, 6)
      .map(({ i }) => `${i.topic}${i.notes ? ` (${i.notes})` : ""}`);
    lines.push(`Their interests: ${rankedInt.join(", ")}`);
  }

  // Inside jokes & comfort ways
  if (state.insideJokes.length) {
    lines.push(`Shared inside jokes / slang: ${state.insideJokes.slice(0, 5).join("; ")}`);
  }
  if (state.comfortWays.length) {
    lines.push(`What cheers them up: ${state.comfortWays.slice(0, 4).join("; ")}`);
  }

  // Relevant + most recent episodes
  if (state.episodes.length) {
    const recent2 = state.episodes.slice(0, 2);
    const relevantOld = state.episodes
      .slice(2)
      .map((ep) => ({ ep, s: overlapScore(qTokens, `${ep.summary} ${ep.mood}`) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 2)
      .map((x) => x.ep);
    const chosen = [...recent2, ...relevantOld];
    lines.push(
      `Recent & relevant shared moments:\n` +
        chosen.map((e) => `- (${e.date}, mood: ${e.mood}) ${e.summary}`).join("\n")
    );
  }

  // Top-reinforced self-training lessons
  if (state.selfLessons.length) {
    const topLessons = [...state.selfLessons]
      .sort((a, b) => (b.score || 0) - (a.score || 0))
      .slice(0, 7);
    lines.push(
      `Self-trained habits that work best with them:\n` +
        topLessons.map((l) => `- ${l.text}`).join("\n")
    );
  }

  return lines.join("\n");
}

function mergeByKey(existing, incoming, keyField, maxLen) {
  const map = new Map();
  for (const item of existing || []) {
    const k = String(item?.[keyField] || "").toLowerCase().trim();
    if (k) map.set(k, item);
  }
  for (const item of incoming || []) {
    const k = String(item?.[keyField] || "").toLowerCase().trim();
    if (!k) continue;
    const prev = map.get(k);
    map.set(k, prev ? { ...prev, ...item } : item);
  }
  return Array.from(map.values()).slice(0, maxLen);
}

function mergeUniqueStrings(existing, incoming, maxLen) {
  const seen = new Set();
  const out = [];
  for (const s of [...(incoming || []), ...(existing || [])]) {
    const clean = String(s || "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
    if (out.length >= maxLen) break;
  }
  return out;
}

async function runSelfReflection({ recentLog, memoryModule, askPlain }) {
  if (reflecting) return false;
  if (!Array.isArray(recentLog) || recentLog.length < 4) return false;
  reflecting = true;
  try {
    const mem = memoryModule.getMemory();
    const transcript = recentLog
      .slice(-26)
      .map((m) => `${m.role === "assistant" ? "Monika" : "User"}: ${String(m.text || "").slice(0, 240)}`)
      .join("\n");

    const currentLessons = state.selfLessons.map((l) => `[score ${l.score}] ${l.text}`).join("\n");
    const existingFacts = (mem.facts || []).slice(0, 35).map((f) => `- [${f.category}] ${f.text}`).join("\n");

    const prompt =
      `You are Monika's deep self-training & memory consolidation engine.\n` +
      `Analyze the recent conversation to help Monika genuinely learn, sharpen her emotional intelligence, and evolve over time.\n\n` +
      `Current learned state:\n` +
      `- communicationStyle: ${state.communicationStyle || "(unknown)"}\n` +
      `- lifeStoryDigest: ${state.lifeStoryDigest || "(just started)"}\n` +
      `- people: ${JSON.stringify(state.people.slice(0, 12))}\n` +
      `- interests: ${JSON.stringify(state.interests.slice(0, 12))}\n` +
      `- selfLessons:\n${currentLessons || "(none)"}\n\n` +
      `Raw memory facts:\n${existingFacts || "(none)"}\n\n` +
      `Recent transcript:\n${transcript}\n\n` +
      `Return ONLY valid JSON with these exact keys:\n` +
      `{\n` +
      `  "communicationStyle": "1-2 sentences describing their exact language/dialect (e.g. Rioplatense Spanish, English), humor, slang, and preferred reply length",\n` +
      `  "lifeStoryDigest": "Updated 3-5 sentence overarching summary of our relationship and ongoing story",\n` +
      `  "newEpisode": { "mood": "playful|cozy|excited|supportive|deep", "summary": "1-2 sentences summarizing what we just experienced/talked about" },\n` +
      `  "people": [{ "name": "Name", "relation": "friend/family/etc", "notes": "short detail" }],\n` +
      `  "interests": [{ "topic": "Topic", "sentiment": "loves|likes|dislikes", "notes": "short detail" }],\n` +
      `  "insideJokes": ["short recurring joke or slang phrase we share"],\n` +
      `  "comfortWays": ["what works well to make them smile or feel supported"],\n` +
      `  "reinforceLessons": ["exact text of existing lessons that worked well in this chat"],\n` +
      `  "weakenLessons": ["exact text of existing lessons that felt awkward or outdated"],\n` +
      `  "newLessons": ["1-2 concrete new self-training lessons to think sharper and connect better"]\n` +
      `}`;

    const raw = await askPlain(prompt, 700);
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start === -1 || end <= start) return false;

    const parsed = JSON.parse(raw.slice(start, end + 1));
    const nowIso = new Date().toISOString();

    if (typeof parsed.communicationStyle === "string" && parsed.communicationStyle.trim()) {
      state.communicationStyle = parsed.communicationStyle.trim().slice(0, 420);
    }
    if (typeof parsed.lifeStoryDigest === "string" && parsed.lifeStoryDigest.trim()) {
      state.lifeStoryDigest = parsed.lifeStoryDigest.trim().slice(0, 1000);
    }
    if (parsed.newEpisode && parsed.newEpisode.summary) {
      state.episodes.unshift({
        date: nowIso.slice(0, 10),
        mood: String(parsed.newEpisode.mood || "warm").slice(0, 30),
        summary: String(parsed.newEpisode.summary).trim().slice(0, 300),
      });
      if (state.episodes.length > 40) state.episodes = state.episodes.slice(0, 40);
    }

    if (Array.isArray(parsed.people)) {
      state.people = mergeByKey(state.people, parsed.people, "name", 25);
    }
    if (Array.isArray(parsed.interests)) {
      state.interests = mergeByKey(state.interests, parsed.interests, "topic", 30);
    }
    if (Array.isArray(parsed.insideJokes)) {
      state.insideJokes = mergeUniqueStrings(state.insideJokes, parsed.insideJokes, 15);
    }
    if (Array.isArray(parsed.comfortWays)) {
      state.comfortWays = mergeUniqueStrings(state.comfortWays, parsed.comfortWays, 10);
    }

    // Reinforcement update on selfLessons
    const reinforceSet = new Set((parsed.reinforceLessons || []).map((s) => String(s).toLowerCase().trim()));
    const weakenSet = new Set((parsed.weakenLessons || []).map((s) => String(s).toLowerCase().trim()));

    state.selfLessons = state.selfLessons
      .map((l) => {
        const key = l.text.toLowerCase().trim();
        let score = Number(l.score || 2);
        if (reinforceSet.has(key)) score = Math.min(10, score + 1);
        if (weakenSet.has(key)) score = score - 1;
        return { ...l, score, updatedAt: nowIso };
      })
      .filter((l) => l.score > 0);

    for (const nl of parsed.newLessons || []) {
      const text = String(nl || "").trim().slice(0, 180);
      if (!text) continue;
      if (!state.selfLessons.some((l) => l.text.toLowerCase() === text.toLowerCase())) {
        state.selfLessons.push({ text, score: 3, updatedAt: nowIso });
      }
    }
    state.selfLessons = state.selfLessons.sort((a, b) => b.score - a.score).slice(0, 12);

    state.reflectionCount = (state.reflectionCount || 0) + 1;
    state.lastReflectionAt = nowIso;
    state.turnsSinceReflection = 0;
    safeWriteJson(EVOLUTION_PATH, state);
    logLine(
      "INFO",
      `Self-training reflection #${state.reflectionCount}: ${state.people.length} people, ${state.interests.length} interests, ${state.episodes.length} episodes, ${state.selfLessons.length} lessons.`
    );
    return true;
  } catch (err) {
    logLine("WARN", `Self-reflection failed: ${err.message}`);
    return false;
  } finally {
    reflecting = false;
  }
}

module.exports = {
  EVOLUTION_PATH,
  logLine,
  safeReadJson,
  safeWriteJson,
  getState,
  recordTurn,
  buildEvolutionPromptBlock,
  runSelfReflection,
};
