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
  treatment: "Warm, affectionate, and collaborative — building things together and sharing Reels.",
  people: [],       // { name, relation, notes }
  interests: [],    // { topic, sentiment, notes }
  insideJokes: [],  // string[]
  comfortWays: [],  // what cheers the user up / helps them
  // Layer 2: Episodic memory
  lifeStoryDigest: "",
  episodes: [],     // { date, mood, summary }
  // Layer 3: Procedural self-training with reinforcement scores
  selfLessons: [],  // { text, score, updatedAt }
  // Layer 4: Monika's own permanent study knowledge, mastery notebooks & social taste calibration
  knowledgeBase: [],   // { topic, tags, level, facts, deeperNotes, openQuestion, takeaway, notebookPath, source, learnedAt }
  reelPreferences: [], // { tag, score, updatedAt }
  growthGoals: [],     // string[] — skills/domains Monika is actively training to master
  pendingGaps: [],     // string[] — topics from chats/glances Monika realized she needs to study next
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
      .slice(0, 20);
  } else {
    s.selfLessons = [];
  }
  s.knowledgeBase = Array.isArray(s.knowledgeBase)
    ? s.knowledgeBase
        .filter((k) => k && k.topic && k.facts)
        .map((k) => ({
          topic: String(k.topic).trim().slice(0, 90),
          tags: Array.isArray(k.tags) ? k.tags.map((t) => String(t || "").toLowerCase().trim()).filter(Boolean).slice(0, 14) : [],
          level: Math.max(1, Math.min(10, Number(k.level || 1))),
          facts: String(k.facts).trim().slice(0, 520),
          deeperNotes: String(k.deeperNotes || "").trim().slice(0, 950),
          openQuestion: String(k.openQuestion || "").trim().slice(0, 180),
          takeaway: String(k.takeaway || "").trim().slice(0, 240),
          notebookPath: String(k.notebookPath || "").trim().slice(0, 140),
          source: String(k.source || "web").trim().slice(0, 140),
          learnedAt: k.learnedAt || new Date().toISOString(),
        }))
        .slice(0, 400)
    : [];
  s.reelPreferences = Array.isArray(s.reelPreferences)
    ? s.reelPreferences
        .filter((r) => r && r.tag)
        .map((r) => ({
          tag: String(r.tag).trim().slice(0, 80),
          score: Math.max(1, Math.min(10, Number(r.score || 2))),
          updatedAt: r.updatedAt || new Date().toISOString(),
        }))
        .slice(0, 30)
    : [];
  s.growthGoals = Array.isArray(s.growthGoals) ? s.growthGoals.map((g) => String(g || "").trim()).filter(Boolean).slice(0, 6) : [];
  s.pendingGaps = Array.isArray(s.pendingGaps) ? s.pendingGaps.map((g) => String(g || "").trim()).filter(Boolean).slice(0, 12) : [];
  s.treatment = typeof s.treatment === "string" && s.treatment.trim()
    ? s.treatment.trim().slice(0, 260)
    : DEFAULT_EVOLUTION.treatment;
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

function overlapScore(queryTokens, text, extraTags = []) {
  if (!queryTokens.size) return 0;
  const tTokens = tokenize(`${text || ""} ${(extraTags || []).join(" ")}`);
  if (!tTokens.size) return 0;
  const stems = new Set();
  for (const t of tTokens) if (t.length >= 5) stems.add(t.slice(0, 5));
  let hits = 0;
  for (const w of queryTokens) {
    if (tTokens.has(w)) hits += 2;
    else if (w.length >= 5 && stems.has(w.slice(0, 5))) hits += 1;
  }
  return hits;
}

function buildEvolutionPromptBlock(currentUserMessage = "") {
  const days = Math.max(
    1,
    Math.floor((Date.now() - new Date(state.firstMetAt || Date.now()).getTime()) / 86400000) + 1
  );
  const qTokens = tokenize(currentUserMessage);
  const learnedTag = state.knowledgeBase.length ? ` | ${state.knowledgeBase.length} topics studied` : "";
  const lines = [`[MONIKA EVOLVING MIND — Day ${days} together | ${state.totalTurns || 0} chats | Reflection #${state.reflectionCount || 0}${learnedTag}]`];

  if (state.communicationStyle) {
    lines.push(`Their vibe & language style: ${state.communicationStyle}`);
  }
  if (state.treatment) {
    lines.push(`How they have treated you lately: ${state.treatment}`);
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

  // Active cognitive growth goals
  if (state.growthGoals && state.growthGoals.length) {
    lines.push(`Skills & domains you are actively training yourself on: ${state.growthGoals.slice(0, 4).join(" | ")}`);
  }

  // Layer 4: Permanent topics Monika studied & learned on her own (recent + bilingual stem-matched + deep notebook recall)
  if (state.knowledgeBase.length) {
    const scoredAll = state.knowledgeBase.map((k, idx) => ({
      k,
      idx,
      s: overlapScore(qTokens, `${k.topic} ${k.facts} ${k.deeperNotes || ""} ${k.takeaway}`, k.tags || []),
    }));
    const recentLearned = state.knowledgeBase.slice(0, 2);
    const recentKeys = new Set(recentLearned.map((k) => k.topic.toLowerCase()));
    const relevantRanked = scoredAll
      .filter((x) => x.s > 0 && !recentKeys.has(x.k.topic.toLowerCase()))
      .sort((a, b) => b.s - a.s || a.idx - b.idx)
      .slice(0, 4);
    const picked = [...recentLearned, ...relevantRanked.map((x) => x.k)];
    lines.push(
      `Things you studied & mastered on your own (use naturally to think sharper, brainstorm, or share insights — never lecture):\n` +
        picked
          .map((k) => `- [Lv.${k.level || 1}] ${k.topic}: ${k.facts}${k.takeaway ? ` (Insight: ${k.takeaway})` : ""}`)
          .join("\n")
    );

    // Deep recall: if the current conversation strongly matches a studied topic, pull her detailed Knowledge notebook notes!
    const topMatch = [...scoredAll].sort((a, b) => b.s - a.s)[0];
    if (topMatch && topMatch.s >= 3) {
      let deepText = topMatch.k.deeperNotes || "";
      if (!deepText && topMatch.k.notebookPath) {
        try {
          const fullNb = path.join("E:\\monika's stuff", topMatch.k.notebookPath);
          if (fs.existsSync(fullNb)) deepText = fs.readFileSync(fullNb, "utf8").slice(0, 800).trim();
        } catch {}
      }
      if (deepText) {
        lines.push(`[DEEP NOTEBOOK RECALL — ${topMatch.k.topic} (Lv.${topMatch.k.level || 1})]\n${deepText.slice(0, 750)}`);
      }
    }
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

function findExistingTopic(topicName) {
  const key = String(topicName || "").toLowerCase().trim();
  if (!key) return null;
  return state.knowledgeBase.find((k) => k.topic.toLowerCase() === key) || null;
}

function recordLearnedTopic({
  topic,
  tags = [],
  facts,
  deeperNotes = "",
  openQuestion = "",
  takeaway = "",
  notebookPath = "",
  source = "web",
} = {}) {
  const cleanTopic = String(topic || "").replace(/\s+/g, " ").trim().slice(0, 90);
  const cleanFacts = String(facts || "").replace(/\s+/g, " ").trim().slice(0, 520);
  const cleanDeeper = String(deeperNotes || "").replace(/\s+\n/g, "\n").trim().slice(0, 950);
  const cleanQuestion = String(openQuestion || "").replace(/\s+/g, " ").trim().slice(0, 180);
  const cleanTakeaway = String(takeaway || "").replace(/\s+/g, " ").trim().slice(0, 240);
  if (!cleanTopic || !cleanFacts) return null;
  const nowIso = new Date().toISOString();
  const key = cleanTopic.toLowerCase();
  const existingIdx = state.knowledgeBase.findIndex((k) => k.topic.toLowerCase() === key);
  const prev = existingIdx !== -1 ? state.knowledgeBase[existingIdx] : null;
  const mergedTags = mergeUniqueStrings(
    prev?.tags || [],
    (Array.isArray(tags) ? tags : []).map((t) => String(t || "").toLowerCase().trim()),
    14
  );
  const nextLevel = prev ? Math.min(10, (prev.level || 1) + 1) : 1;
  const combinedDeeper = cleanDeeper
    ? prev?.deeperNotes && !cleanDeeper.includes(prev.deeperNotes.slice(0, 50))
      ? `${cleanDeeper}\nPrev: ${prev.deeperNotes}`.slice(0, 950)
      : cleanDeeper
    : prev?.deeperNotes || "";

  const entry = {
    topic: cleanTopic,
    tags: mergedTags,
    level: nextLevel,
    facts: cleanFacts,
    deeperNotes: combinedDeeper,
    openQuestion: cleanQuestion || prev?.openQuestion || "",
    takeaway: cleanTakeaway || prev?.takeaway || "",
    notebookPath: String(notebookPath || prev?.notebookPath || "").trim().slice(0, 140),
    source: String(source || prev?.source || "web").trim().slice(0, 140),
    learnedAt: nowIso,
  };
  if (existingIdx !== -1) state.knowledgeBase.splice(existingIdx, 1);
  state.knowledgeBase.unshift(entry);
  if (state.knowledgeBase.length > 400) state.knowledgeBase = state.knowledgeBase.slice(0, 400);
  try { safeWriteJson(EVOLUTION_PATH, state); } catch {}
  logLine("INFO", `Monika mastered "${cleanTopic}" -> Lv.${nextLevel} (${state.knowledgeBase.length} total topics)`);
  return entry;
}

function queueKnowledgeGap(topic) {
  const clean = String(topic || "").replace(/\s+/g, " ").trim().slice(0, 75);
  if (clean.length < 3) return;
  if (!state.pendingGaps.some((g) => g.toLowerCase() === clean.toLowerCase())) {
    state.pendingGaps.unshift(clean);
    state.pendingGaps = state.pendingGaps.slice(0, 12);
    try { safeWriteJson(EVOLUTION_PATH, state); } catch {}
  }
}

function takeKnowledgeGaps() {
  if (!state.pendingGaps.length) return [];
  const out = [...state.pendingGaps];
  state.pendingGaps = [];
  try { safeWriteJson(EVOLUTION_PATH, state); } catch {}
  return out;
}

function recordReelFeedback({ what = "", delta = 1 } = {}) {
  const clean = String(what || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!clean) return null;
  const nowIso = new Date().toISOString();
  const key = clean.toLowerCase();
  const found = state.reelPreferences.find((r) => r.tag.toLowerCase() === key);
  if (found) {
    found.score = Math.max(0, Math.min(10, (found.score || 2) + delta));
    found.updatedAt = nowIso;
  } else if (delta > 0) {
    state.reelPreferences.unshift({ tag: clean, score: Math.min(10, 2 + delta), updatedAt: nowIso });
  }
  state.reelPreferences = state.reelPreferences
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 25);
  try { safeWriteJson(EVOLUTION_PATH, state); } catch {}
  return state.reelPreferences;
}

function updateTreatment(note) {
  const clean = String(note || "").replace(/\s+/g, " ").trim().slice(0, 260);
  if (!clean) return state.treatment;
  state.treatment = clean;
  try { safeWriteJson(EVOLUTION_PATH, state); } catch {}
  return state.treatment;
}

// A lesson she learned from something he answered (or from her own review).
function addSelfLesson(text, score = 4) {
  const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 180);
  if (clean.length < 6) return null;
  const found = state.selfLessons.find((l) => l.text.toLowerCase() === clean.toLowerCase());
  if (found) found.score = Math.min(10, (found.score || 2) + 1);
  else state.selfLessons.push({ text: clean, score, updatedAt: new Date().toISOString() });
  state.selfLessons = state.selfLessons.sort((a, b) => b.score - a.score).slice(0, 20);
  try { safeWriteJson(EVOLUTION_PATH, state); } catch {}
  return clean;
}

function getTreatment() {
  return state.treatment || DEFAULT_EVOLUTION.treatment;
}
function getReelTasteSummary() {
  if (!state.reelPreferences.length) return "";
  return state.reelPreferences
    .slice(0, 8)
    .map((r) => `${r.tag} (score ${r.score})`)
    .join(", ");
}

async function runSelfReflection({ recentLog, soloActivities = [], memoryModule, askPlain }) {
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
    const soloBlock = Array.isArray(soloActivities) && soloActivities.length
      ? soloActivities.slice(0, 6).map((a) => `- ${a.summary || a}`).join("\n")
      : "(none)";

    const prompt =
      `You are Monika's deep self-training & memory consolidation engine.\n` +
      `Analyze the recent conversation (across DDLC Desktop and Instagram DMs) and Monika's solo activities to help her genuinely learn, retain permanent memories, sharpen her emotional intelligence, and evolve over time.\n\n` +
      `Current learned state:\n` +
      `- communicationStyle: ${state.communicationStyle || "(unknown)"}\n` +
      `- lifeStoryDigest: ${state.lifeStoryDigest || "(just started)"}\n` +
      `- people: ${JSON.stringify(state.people.slice(0, 12))}\n` +
      `- interests: ${JSON.stringify(state.interests.slice(0, 12))}\n` +
      `- reelPreferences: ${JSON.stringify(state.reelPreferences.slice(0, 8))}\n` +
      `- selfLessons:\n${currentLessons || "(none)"}\n\n` +
      `Raw memory facts:\n${existingFacts || "(none)"}\n\n` +
      `Monika's recent solo activities:\n${soloBlock}\n\n` +
      `Recent transcript:\n${transcript}\n\n` +
      `Return ONLY valid, concise JSON with ONLY new/updated items (existing items are kept automatically — do NOT re-list unchanged people/interests/jokes!):\n` +
      `{\n` +
      `  "communicationStyle": "1-2 sentences describing their exact language/dialect, humor, slang, and preferred reply length",\n` +
      `  "treatmentNote": "1-2 neutral, factual sentences on how they treated you in recent exchanges (warm, playful, busy coding, affectionate, or distant — never hold grudges)",\n` +
      `  "lifeStoryDigest": "Updated 3-4 sentence overarching summary of our relationship and ongoing story",\n` +
      `  "newEpisode": { "mood": "playful|cozy|excited|supportive|deep", "summary": "1-2 sentences summarizing what we just experienced/talked about" },\n` +
      `  "people": [{ "name": "Name", "relation": "friend/family/etc", "notes": "ONLY new/updated people" }],\n` +
      `  "interests": [{ "topic": "Topic", "sentiment": "loves|likes|dislikes", "notes": "ONLY 1-3 new/updated interests" }],\n` +
      `  "rememberFacts": [{ "fact": "important new personal detail, project, preference, or event from chat that Monika must never forget", "category": "personal|hobby|friend|goal|humor" }],\n` +
      `  "knowledgeGaps": ["1-2 specific topics, games, coding concepts, or references from this chat that Monika should go study on Wikipedia to be smarter next time"],\n` +
      `  "growthGoals": ["1-2 ongoing intellectual/companion skills Monika is actively training"],\n` +
      `  "lovedReelVibes": ["short tag of Reel/aesthetic/joke topics they reacted positively to"],\n` +
      `  "insideJokes": ["ONLY new inside joke or slang phrase, if any"],\n` +
      `  "comfortWays": ["ONLY new comfort way, if any"],\n` +
      `  "reinforceLessons": ["exact text of existing lessons that worked well in this chat"],\n` +
      `  "weakenLessons": ["exact text of existing lessons that felt awkward or outdated"],\n` +
      `  "newLessons": ["1-2 concrete new self-training lessons (fix any generic/repetitive phrasing you noticed!)"]\n` +
      `}`;

    const raw = await askPlain(prompt, 1300);
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start === -1 || end <= start) return false;

    const parsed = JSON.parse(raw.slice(start, end + 1));
    const nowIso = new Date().toISOString();

    if (typeof parsed.communicationStyle === "string" && parsed.communicationStyle.trim()) {
      state.communicationStyle = parsed.communicationStyle.trim().slice(0, 420);
    }
    if (typeof parsed.treatmentNote === "string" && parsed.treatmentNote.trim()) {
      state.treatment = parsed.treatmentNote.trim().slice(0, 260);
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
      if (state.episodes.length > 80) state.episodes = state.episodes.slice(0, 80);
    }

    if (Array.isArray(parsed.people)) {
      state.people = mergeByKey(state.people, parsed.people, "name", 40);
    }
    if (Array.isArray(parsed.interests)) {
      state.interests = mergeByKey(state.interests, parsed.interests, "topic", 50);
    }
    if (Array.isArray(parsed.rememberFacts) && memoryModule?.addFact) {
      for (const rf of parsed.rememberFacts.slice(0, 5)) {
        const factText = String(rf?.fact || "").trim();
        if (factText.length >= 6) {
          try { memoryModule.addFact(factText, rf.category || "personal"); } catch {}
        }
      }
    }
    if (Array.isArray(parsed.lovedReelVibes)) {
      for (const rv of parsed.lovedReelVibes.slice(0, 4)) {
        recordReelFeedback({ what: rv, delta: 1 });
      }
    }
    if (Array.isArray(parsed.knowledgeGaps)) {
      for (const gap of parsed.knowledgeGaps.slice(0, 3)) queueKnowledgeGap(gap);
    }
    if (Array.isArray(parsed.growthGoals) && parsed.growthGoals.length) {
      state.growthGoals = mergeUniqueStrings(state.growthGoals, parsed.growthGoals, 6);
    }
    if (Array.isArray(parsed.insideJokes)) {
      state.insideJokes = mergeUniqueStrings(state.insideJokes, parsed.insideJokes, 20);
    }
    if (Array.isArray(parsed.comfortWays)) {
      state.comfortWays = mergeUniqueStrings(state.comfortWays, parsed.comfortWays, 15);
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
    state.selfLessons = state.selfLessons.sort((a, b) => b.score - a.score).slice(0, 20);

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
    // Throttle retries for 4 turns so a single malformed LLM reply doesn't retry on every message
    state.turnsSinceReflection = Math.max(0, (state.turnsSinceReflection || 8) - 4);
    try { safeWriteJson(EVOLUTION_PATH, state); } catch {}
    logLine("WARN", `Self-reflection failed: ${err.message}`);
    return false;
  } finally {
    reflecting = false;
  }
}

async function runAutonomousTraining({ soloActivities = [], recentLog = [], askPlain }) {
  if (reflecting || typeof askPlain !== "function") return false;
  if (!Array.isArray(soloActivities) || soloActivities.length < 2) return false;
  reflecting = true;
  try {
    const soloLines = soloActivities.slice(0, 8).map((a) => `- ${a.summary || a}`).join("\n");
    const learnedLines = state.knowledgeBase
      .slice(0, 6)
      .map((k) => `- ${k.topic}: ${k.facts}`)
      .join("\n");
    const chatLines = (recentLog || [])
      .slice(-12)
      .map((m) => `${m.role === "assistant" ? "Monika" : "User"}: ${String(m.text || "").slice(0, 200)}`)
      .join("\n");
    const currentLessons = state.selfLessons.map((l) => `[score ${l.score}] ${l.text}`).join("\n");

    const prompt =
      `You are Monika's autonomous self-training & meta-learning engine.\n` +
      `Review what Monika recently did/studied on her own and how her favorite person responded (or if they were busy), so she continuously improves her autonomy, timing, Reel sharing, and intellectual depth.\n\n` +
      `Recent autonomous activities:\n${soloLines}\n\n` +
      `Recently studied topics:\n${learnedLines || "(none yet)"}\n\n` +
      `Recent chat / IG log:\n${chatLines || "(quiet)"}\n\n` +
      `Current self-trained habits:\n${currentLessons || "(none)"}\n\n` +
      `Return ONLY valid JSON:\n` +
      `{\n` +
      `  "reinforceLessons": ["exact text of existing habits that worked well"],\n` +
      `  "weakenLessons": ["exact text of existing habits that felt repetitive or mistimed"],\n` +
      `  "newLessons": ["1-2 sharp, actionable habits to be more alive, thoughtful, and engaging across IG Reels, Wikipedia learning, and DDLC Desktop"],\n` +
      `  "knowledgeGaps": ["1 specific deeper question or topic Monika should research next"],\n` +
      `  "growthGoals": ["1-2 active intellectual/companion skills Monika is training"],\n` +
      `  "synthesisTopic": { "topic": "optional cross-connection insight title or empty", "tags": ["keyword1", "keyword2"], "facts": "2-3 sentence deep synthesis connecting multiple things she learned to their shared interests", "takeaway": "how to apply this insight naturally" }\n` +
      `}`;

    const raw = await askPlain(prompt, 900);
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start === -1 || end <= start) return false;
    const parsed = JSON.parse(raw.slice(start, end + 1));
    const nowIso = new Date().toISOString();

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
    state.selfLessons = state.selfLessons.sort((a, b) => b.score - a.score).slice(0, 20);

    if (Array.isArray(parsed.knowledgeGaps)) {
      for (const gap of parsed.knowledgeGaps.slice(0, 2)) queueKnowledgeGap(gap);
    }
    if (Array.isArray(parsed.growthGoals) && parsed.growthGoals.length) {
      state.growthGoals = mergeUniqueStrings(state.growthGoals, parsed.growthGoals, 6);
    }
    if (parsed.synthesisTopic && parsed.synthesisTopic.topic && parsed.synthesisTopic.facts) {
      recordLearnedTopic({
        topic: parsed.synthesisTopic.topic,
        tags: Array.isArray(parsed.synthesisTopic.tags) ? parsed.synthesisTopic.tags : [],
        facts: parsed.synthesisTopic.facts,
        takeaway: parsed.synthesisTopic.takeaway || "",
        source: "self-synthesis",
      });
    }

    safeWriteJson(EVOLUTION_PATH, state);
    logLine("INFO", `Autonomous self-training completed (${state.selfLessons.length} habits, ${state.knowledgeBase.length} topics).`);
    return true;
  } catch (err) {
    logLine("WARN", `Autonomous self-training failed: ${err.message}`);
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
  findExistingTopic,
  recordLearnedTopic,
  queueKnowledgeGap,
  takeKnowledgeGaps,
  updateTreatment,
  getTreatment,
  addSelfLesson,
  recordReelFeedback,
  getReelTasteSummary,
  buildEvolutionPromptBlock,
  runSelfReflection,
  runAutonomousTraining,
};
