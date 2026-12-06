"use strict";

const crypto = require("crypto");
const { logLine, safeReadJson, safeWriteJson } = require("./monika_evolution");

const VECTOR_PATH = process.env.MONIKA_VECTOR_PATH || "E:\\DDLCDesktop\\monika_vector_memory.json";
const DEFAULT_DIMS = 192;
const MAX_ITEMS_TRIGGER = 750;
const PRUNE_TARGET_ITEMS = 650;
const DEDUP_WINDOW = 60;
const DEDUP_COSINE_THRESHOLD = 0.92;
const REFLECTION_IMPORTANCE_THRESHOLD = 45;
const MIN_ITEMS_FOR_REFLECTION = 8;

const DEFAULT_STATE = {
  items: [],
  importanceAcc: 0,
  lastReflectionAt: null,
};

const AI_DRIFT_REGEX =
  /as an ai\b|as an artificial intelligence\b|como (una )?inteligencia artificial|language model|modelo de lenguaje|how can i assist you|en qu[eé] puedo ayudarte hoy|soy (un |una )?asistente virtual|i am (an |a )?(ai|virtual) assistant/i;

let state = null;
let reflectingStream = false;

function round4(num) {
  const val = Math.round(Number(num || 0) * 10000) / 10000;
  return val === 0 ? 0 : val;
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function hoursSince(isoStr, nowMs = Date.now()) {
  if (!isoStr) return 24;
  const ts = Date.parse(isoStr);
  if (!Number.isFinite(ts)) return 24;
  return Math.max(0, (nowMs - ts) / 3600000);
}

function formatRelativeAge(isoStr, nowMs = Date.now()) {
  const hrs = hoursSince(isoStr, nowMs);
  if (hrs < 1) return `${Math.max(1, Math.round(hrs * 60))}m ago`;
  if (hrs < 48) return `${Math.round(hrs)}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

function normalizeText(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cognateStem4(word) {
  let folded = word;
  if (folded.length >= 5) {
    folded = folded.replace(/^es(?=[tpcmn])/, "s");
  }
  folded = folded
    .replace(/ph/g, "f")
    .replace(/th/g, "t")
    .replace(/sc(?=[eiy])/g, "c")
    .replace(/y/g, "i");
  return folded.slice(0, 4);
}

function fnv1a(str, seed = 0x811c9dc5) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function hashFeature(vec, dims, feature, weight) {
  const hBucket = fnv1a(feature, 0x811c9dc5);
  const hSign = fnv1a(feature, 0x9e3779b9);
  const idx = hBucket % dims;
  const sign = (hSign & 1) === 0 ? 1 : -1;
  vec[idx] += sign * weight;
}

function embedLocal(text, dims = DEFAULT_DIMS) {
  const safeDims = Math.max(16, Math.floor(Number(dims) || DEFAULT_DIMS));
  const norm = normalizeText(text);
  if (!norm) return new Array(safeDims).fill(0);

  const vec = new Float64Array(safeDims);
  const words = norm.split(" ");

  for (let w = 0; w < words.length; w++) {
    const word = words[w];
    if (word.length < 3) continue;

    // 1. Word tokens (len >= 3, weight 2.0)
    hashFeature(vec, safeDims, `w:${word}`, 2.0);

    // 2. 4-char word stems/prefixes (weight 1.3, bridging ES/EN cognates)
    if (word.length >= 4) {
      const stem = cognateStem4(word);
      if (stem.length >= 3) {
        hashFeature(vec, safeDims, `s4:${stem}`, 1.3);
      }
    }

    // 3. Character 3-grams within words (weight 0.6)
    for (let i = 0; i <= word.length - 3; i++) {
      hashFeature(vec, safeDims, `g3:${word.slice(i, i + 3)}`, 0.6);
    }
  }

  let normSq = 0;
  for (let i = 0; i < safeDims; i++) {
    normSq += vec[i] * vec[i];
  }
  if (normSq === 0) return new Array(safeDims).fill(0);

  const invNorm = 1 / Math.sqrt(normSq);
  const out = new Array(safeDims);
  for (let i = 0; i < safeDims; i++) {
    out[i] = round4(vec[i] * invNorm);
  }
  return out;
}

function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = Number(a[i]) || 0;
    const vb = Number(b[i]) || 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return clamp(dot / (Math.sqrt(normA) * Math.sqrt(normB)), -1, 1);
}

function ensureLoaded() {
  if (state !== null) return state;
  const loaded = safeReadJson(VECTOR_PATH, DEFAULT_STATE);
  const rawItems = Array.isArray(loaded.items) ? loaded.items : [];
  const items = [];
  for (const it of rawItems) {
    if (!it || typeof it.text !== "string" || !it.text.trim()) continue;
    const hasValidVec = Array.isArray(it.vec) && it.vec.length === DEFAULT_DIMS;
    items.push({
      id: typeof it.id === "string" ? it.id : `mem_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      text: it.text.slice(0, 600),
      kind: typeof it.kind === "string" ? it.kind : "observation",
      importance: clamp(Math.round(Number(it.importance) || 5), 1, 10),
      tags: Array.isArray(it.tags) ? it.tags.map((t) => String(t || "").trim()).filter(Boolean) : [],
      meta: it.meta && typeof it.meta === "object" && !Array.isArray(it.meta) ? it.meta : {},
      createdAt: typeof it.createdAt === "string" ? it.createdAt : new Date().toISOString(),
      lastAccessedAt: typeof it.lastAccessedAt === "string" ? it.lastAccessedAt : (it.createdAt || new Date().toISOString()),
      accessCount: Math.max(0, Math.floor(Number(it.accessCount) || 0)),
      vec: hasValidVec ? it.vec : embedLocal(it.text, DEFAULT_DIMS),
    });
  }
  state = {
    items,
    importanceAcc: Number.isFinite(Number(loaded.importanceAcc)) ? Math.max(0, Number(loaded.importanceAcc)) : 0,
    lastReflectionAt: typeof loaded.lastReflectionAt === "string" ? loaded.lastReflectionAt : null,
  };
  return state;
}

function saveState() {
  if (!state) return;
  try {
    safeWriteJson(VECTOR_PATH, state);
  } catch (err) {
    logLine("WARN", `Failed saving vector memory: ${err.message}`);
  }
}

function getVectorState() {
  return ensureLoaded();
}

// Weekly self-review: she sees her weakest memories and decides what to forget or keep.
// Facts she was told and reflections are protected from deletion.
function isProtected(item) {
  return item.kind === "fact" || item.kind === "reflection" || item.kind === "lesson" || (item.importance || 5) >= 9;
}

function listForReview(max = 40) {
  const s = ensureLoaded();
  const nowMs = Date.now();
  return s.items
    .map((it) => ({ it, score: computeRetentionScore(it, nowMs) }))
    .sort((a, b) => a.score - b.score)
    .slice(0, max)
    .map(({ it }) => ({ id: it.id, text: it.text.slice(0, 160), kind: it.kind, importance: it.importance, protected: isProtected(it), ageDays: Math.round(hoursSince(it.createdAt, nowMs) / 24) }));
}

function applyReview({ forgetIds = [], boostIds = [] } = {}) {
  const s = ensureLoaded();
  try {
    require("fs").copyFileSync(VECTOR_PATH, `${VECTOR_PATH}.review.bak`);
  } catch {}
  const forget = new Set((Array.isArray(forgetIds) ? forgetIds : []).map(String));
  const maxDrop = Math.floor(s.items.length * 0.4);
  let dropped = 0;
  s.items = s.items.filter((it) => {
    if (forget.has(it.id) && !isProtected(it) && dropped < maxDrop) {
      dropped++;
      return false;
    }
    return true;
  });
  const boost = new Set((Array.isArray(boostIds) ? boostIds : []).map(String));
  let boosted = 0;
  for (const it of s.items) {
    if (boost.has(it.id)) {
      it.importance = clamp((it.importance || 5) + 2, 1, 10);
      it.lastAccessedAt = new Date().toISOString();
      boosted++;
    }
  }
  saveState();
  return { dropped, boosted, remaining: s.items.length };
}

function computeRetentionScore(item, nowMs) {
  const imp = (item.importance || 5) / 10;
  const hrsCreated = hoursSince(item.createdAt, nowMs);
  const hrsAccess = hoursSince(item.lastAccessedAt || item.createdAt, nowMs);
  const recency = (item.importance || 5) <= 4
    ? Math.pow(0.975, hrsCreated)
    : Math.pow(0.993, hrsAccess);
  const accessBonus = Math.min(0.15, (item.accessCount || 0) * 0.03);
  return 0.6 * imp + 0.4 * recency + accessBonus;
}

function pruneMemoriesIfNeeded(nowMs = Date.now()) {
  if (!state || state.items.length <= MAX_ITEMS_TRIGGER) return 0;

  const targetDrop = state.items.length - PRUNE_TARGET_ITEMS;
  if (targetDrop <= 0) return 0;

  const trivialCandidates = [];
  const moderateCandidates = [];

  for (let idx = 0; idx < state.items.length; idx++) {
    const it = state.items[idx];
    if (it.kind === "reflection" || (it.importance || 5) >= 8) {
      continue;
    }
    const score = computeRetentionScore(it, nowMs);
    if ((it.importance || 5) <= 4) {
      trivialCandidates.push({ idx, score });
    } else {
      moderateCandidates.push({ idx, score });
    }
  }

  trivialCandidates.sort((a, b) => a.score - b.score);
  const dropIndices = new Set();

  for (const c of trivialCandidates) {
    if (dropIndices.size >= targetDrop) break;
    dropIndices.add(c.idx);
  }

  if (dropIndices.size < targetDrop && moderateCandidates.length > 0) {
    moderateCandidates.sort((a, b) => a.score - b.score);
    for (const c of moderateCandidates) {
      if (dropIndices.size >= targetDrop) break;
      dropIndices.add(c.idx);
    }
  }

  if (dropIndices.size > 0) {
    state.items = state.items.filter((_, idx) => !dropIndices.has(idx));
    logLine("INFO", `Pruned ${dropIndices.size} decayed vector memories (now ${state.items.length}).`);
  }
  return dropIndices.size;
}

function addMemory({ text, kind = "observation", importance = 5, tags = [], meta = {} } = {}) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return null;

  const s = ensureLoaded();
  const storedText = clean.slice(0, 600);
  const clampedImp = clamp(
    Math.round(Number.isFinite(Number(importance)) ? Number(importance) : 5),
    1,
    10
  );
  const cleanTags = Array.isArray(tags)
    ? Array.from(new Set(tags.map((t) => String(t || "").trim()).filter(Boolean))).slice(0, 12)
    : [];
  const cleanMeta = meta && typeof meta === "object" && !Array.isArray(meta) ? { ...meta } : {};
  const vec = embedLocal(storedText, DEFAULT_DIMS);
  const nowIso = new Date().toISOString();

  // Deduplicate near-identical memories within the last 60 items
  const windowStart = Math.max(0, s.items.length - DEDUP_WINDOW);
  for (let i = s.items.length - 1; i >= windowStart; i--) {
    const existing = s.items[i];
    const sim = cosine(vec, existing.vec);
    if (sim >= DEDUP_COSINE_THRESHOLD) {
      const prevImp = existing.importance || 5;
      existing.lastAccessedAt = nowIso;
      existing.importance = Math.max(prevImp, clampedImp);
      existing.accessCount = (existing.accessCount || 0) + 1;
      if (cleanTags.length > 0) {
        existing.tags = Array.from(new Set([...(existing.tags || []), ...cleanTags])).slice(0, 12);
      }
      if (Object.keys(cleanMeta).length > 0) {
        existing.meta = { ...(existing.meta || {}), ...cleanMeta };
      }
      if (clampedImp > prevImp) {
        s.importanceAcc = (s.importanceAcc || 0) + (clampedImp - prevImp);
      }
      saveState();
      return existing;
    }
  }

  const item = {
    id: `mem_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
    text: storedText,
    kind: String(kind || "observation"),
    importance: clampedImp,
    tags: cleanTags,
    meta: cleanMeta,
    createdAt: nowIso,
    lastAccessedAt: nowIso,
    accessCount: 0,
    vec,
  };

  s.items.push(item);
  s.importanceAcc = (s.importanceAcc || 0) + clampedImp;
  pruneMemoriesIfNeeded(Date.now());
  saveState();
  return item;
}

function retrieveRelevant(query, { k = 6, kinds = null, minScore = 0.18, touch = false } = {}) {
  const s = ensureLoaded();
  if (s.items.length === 0 || k <= 0) return [];

  const cleanQuery = normalizeText(query);
  const hasQuery = cleanQuery.length > 0;
  const qVec = hasQuery ? embedLocal(query, DEFAULT_DIMS) : null;
  const kindSet = Array.isArray(kinds) && kinds.length > 0
    ? new Set(kinds.map(String))
    : typeof kinds === "string" && kinds
      ? new Set([kinds])
      : null;

  const nowMs = Date.now();
  const scored = [];

  for (let i = 0; i < s.items.length; i++) {
    const item = s.items[i];
    if (kindSet && !kindSet.has(item.kind)) continue;

    const sim = hasQuery ? cosine(qVec, item.vec) : 0;
    if (hasQuery && sim < 0.08) continue;

    const impVal = item.importance || 5;
    const recency = impVal <= 3
      ? Math.pow(0.975, hoursSince(item.createdAt, nowMs))
      : Math.pow(0.993, hoursSince(item.lastAccessedAt || item.createdAt, nowMs));
    const imp = impVal / 10;
    const totalScore = 0.55 * sim + 0.27 * imp + 0.18 * recency;

    if (totalScore < minScore) continue;
    scored.push({ item, totalScore, sim });
  }

  scored.sort((a, b) => b.totalScore - a.totalScore);
  const top = scored.slice(0, Math.max(0, Math.floor(k)));

  if (touch && top.length > 0) {
    const nowIso = new Date().toISOString();
    for (const entry of top) {
      entry.item.lastAccessedAt = nowIso;
      entry.item.accessCount = (entry.item.accessCount || 0) + 1;
    }
    saveState();
  }

  return top.map(({ item, totalScore, sim }) => ({
    id: item.id,
    text: item.text,
    kind: item.kind,
    importance: item.importance,
    createdAt: item.createdAt,
    score: round4(totalScore),
    sim: round4(sim),
  }));
}

function buildVectorMemoryBlock(query, { k = 6 } = {}) {
  const retrieved = retrieveRelevant(query, { k, touch: true });
  const extraReflections = query
    ? retrieveRelevant(query, { k: 2, kinds: ["reflection"], minScore: 0.18, touch: false })
    : [];

  const seen = new Set();
  const merged = [];
  for (const item of [...retrieved, ...extraReflections]) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }

  if (merged.length === 0) return "";

  const nowMs = Date.now();
  const reflections = merged.filter((m) => m.kind === "reflection");
  const memories = merged.filter((m) => m.kind !== "reflection");

  const lines = ["[MEMORY STREAM RECALL]"];
  if (reflections.length > 0) {
    lines.push("Synthesized reflections:");
    for (const r of reflections) {
      lines.push(`- ${r.text}`);
    }
  }
  if (memories.length > 0) {
    lines.push("Relevant episodes:");
    for (const m of memories) {
      lines.push(`- (${m.kind}, ${formatRelativeAge(m.createdAt, nowMs)}) ${m.text}`);
    }
  }
  return lines.join("\n");
}

async function maybeReflectOnStream({ askPlain, force = false } = {}) {
  const s = ensureLoaded();
  if (reflectingStream || typeof askPlain !== "function") return [];
  if (s.items.length < MIN_ITEMS_FOR_REFLECTION) return [];
  if (!force && (s.importanceAcc || 0) < REFLECTION_IMPORTANCE_THRESHOLD) return [];

  reflectingStream = true;
  try {
    s.importanceAcc = 0;
    saveState();

    const recent = s.items.slice(-20);
    const streamDump = recent
      .map((m, idx) => `${idx + 1}. [${m.kind} | imp:${m.importance}] ${m.text}`)
      .join("\n");

    const prompt =
      "You are Monika's Stanford-style memory reflection engine.\n" +
      "Review these 20 recent memory stream entries and synthesize 2-3 higher-level insights, recurring themes, emotional patterns, or intellectual connections (do not merely restate a single entry; write concise, perceptive syntheses in the dominant language of the memories).\n\n" +
      `Recent memory stream:\n${streamDump}\n\n` +
      "Return ONLY valid JSON:\n" +
      '{"insights": [{"text": "concise higher-level insight", "importance": 8}]}';

    const raw = String((await askPlain(prompt, 380)) || "");
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start === -1 || end <= start) return [];

    const parsed = JSON.parse(raw.slice(start, end + 1));
    const rawInsights = Array.isArray(parsed.insights) ? parsed.insights.slice(0, 3) : [];
    const added = [];

    for (const entry of rawInsights) {
      const text = typeof entry === "string" ? entry : String((entry && entry.text) || "").trim();
      if (!text || text.length < 12) continue;
      const stored = addMemory({
        text,
        kind: "reflection",
        importance: 9,
        tags: ["reflection"],
      });
      if (stored) {
        added.push(stored);
      }
    }

    s.importanceAcc = 0;
    s.lastReflectionAt = new Date().toISOString();
    saveState();

    if (added.length > 0) {
      logLine("INFO", `Synthesized ${added.length} higher-level memory reflections.`);
    }
    return added;
  } catch (err) {
    logLine("WARN", `maybeReflectOnStream failed: ${err.message}`);
    return [];
  } finally {
    reflectingStream = false;
  }
}

function checkRepetition(candidateText, recentTexts = [], threshold = 0.76) {
  const cleanCandidate = normalizeText(candidateText);
  if (!cleanCandidate || !Array.isArray(recentTexts) || recentTexts.length === 0) {
    return { repetitive: false, maxSim: 0, closest: null };
  }

  const candVec = embedLocal(candidateText, DEFAULT_DIMS);
  let maxSim = 0;
  let closest = null;

  for (let i = 0; i < recentTexts.length; i++) {
    const entry = recentTexts[i];
    const rText = typeof entry === "string" ? entry : String((entry && entry.text) || "");
    if (!normalizeText(rText)) continue;

    const sim = cosine(candVec, embedLocal(rText, DEFAULT_DIMS));
    if (sim > maxSim) {
      maxSim = sim;
      closest = rText;
    }
  }

  const roundedMax = round4(maxSim);
  return {
    repetitive: roundedMax >= threshold,
    maxSim: roundedMax,
    closest,
  };
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function checkCharacterDrift(text, forbiddenWords = []) {
  const raw = String(text || "");
  if (!raw.trim()) {
    return { drifted: false, reason: "" };
  }

  const aiMatch = raw.match(AI_DRIFT_REGEX);
  if (aiMatch) {
    return {
      drifted: true,
      reason: `ai_assistant_drift:${aiMatch[0].toLowerCase()}`,
    };
  }

  if (Array.isArray(forbiddenWords) && forbiddenWords.length > 0) {
    const normRaw = normalizeText(raw);
    for (const word of forbiddenWords) {
      const needle = String(word || "").trim();
      if (!needle) continue;

      const startsWord = /^[\p{L}\p{N}_]/u.test(needle);
      const endsWord = /[\p{L}\p{N}_]$/u.test(needle);
      const pattern =
        (startsWord ? "(?:^|[^\\p{L}\\p{N}_])" : "") +
        escapeRegExp(needle) +
        (endsWord ? "(?=$|[^\\p{L}\\p{N}_])" : "");
      const rx = new RegExp(pattern, "iu");
      if (rx.test(raw)) {
        return {
          drifted: true,
          reason: `forbidden_word:${needle.toLowerCase()}`,
        };
      }

      // Also check accent-stripped normalized word boundaries for multi-lingual safety
      const normNeedle = normalizeText(needle);
      if (normNeedle && normNeedle.length >= 2) {
        const normRx = new RegExp(`(?:^|\\s)${escapeRegExp(normNeedle)}(?=$|\\s)`, "i");
        if (normRx.test(normRaw)) {
          return {
            drifted: true,
            reason: `forbidden_word:${needle.toLowerCase()}`,
          };
        }
      }
    }
  }

  return { drifted: false, reason: "" };
}

module.exports = {
  VECTOR_PATH,
  normalizeText,
  embedLocal,
  cosine,
  getVectorState,
  listForReview,
  applyReview,
  addMemory,
  retrieveRelevant,
  buildVectorMemoryBlock,
  maybeReflectOnStream,
  checkRepetition,
  checkCharacterDrift,
};
