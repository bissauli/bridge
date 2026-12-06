// Behavioral signal feedback loops & fine-tuning dataset builder for Monika's outreach and conversations.
const fs = require("fs");
const path = require("path");
const { safeReadJson, safeWriteJson, logLine } = require("./monika_evolution");

const FEEDBACK_PATH = "E:\\DDLCDesktop\\monika_feedback.json";
const FINETUNE_PATH = "E:\\DDLCDesktop\\monika_finetune_dataset.jsonl";

const STALE_OUTREACH_MS = 3 * 3600 * 1000;
const REPLY_WINDOW_MS = 4 * 3600 * 1000;
const MAX_OUTREACH_LOG = 120;
const MAX_FINETUNE_BYTES = 8 * 1024 * 1024;

const BUCKET_ORDER = ["morning", "afternoon", "evening", "late_night"];
const BUCKET_LABELS = {
  morning: "morning (08-11)",
  afternoon: "afternoon (12-17)",
  evening: "evening (18-23)",
  late_night: "late_night (00-07)",
};

const DEFAULT_FEEDBACK = {
  outreachLog: [],
  consecutiveIgnored: 0,
  statsByBucket: {},
  totalOutreach: 0,
  totalReplied: 0,
};

function getFeedbackPath() {
  return process.env.MONIKA_FEEDBACK_PATH || FEEDBACK_PATH;
}

function getFinetunePath() {
  return process.env.MONIKA_FINETUNE_PATH || FINETUNE_PATH;
}

function toDate(input = new Date()) {
  if (input instanceof Date) return input;
  const d = new Date(input);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

function getTimeBucket(input = new Date()) {
  const hour = typeof input === "number" ? input : toDate(input).getHours();
  if (hour >= 8 && hour <= 11) return "morning";
  if (hour >= 12 && hour <= 17) return "afternoon";
  if (hour >= 18 && hour <= 23) return "evening";
  return "late_night";
}

function ensureBucketStats(state, bucket) {
  const key = BUCKET_LABELS[bucket] ? bucket : "late_night";
  if (!state.statsByBucket[key] || typeof state.statsByBucket[key] !== "object" || Array.isArray(state.statsByBucket[key])) {
    state.statsByBucket[key] = {
      sent: 0,
      replied: 0,
      ignored: 0,
      reactions: 0,
      totalLatencyMin: 0,
      avgLatencyMin: null,
    };
  }
  const b = state.statsByBucket[key];
  if (!Number.isFinite(b.sent)) b.sent = 0;
  if (!Number.isFinite(b.replied)) b.replied = 0;
  if (!Number.isFinite(b.ignored)) b.ignored = 0;
  if (!Number.isFinite(b.reactions)) b.reactions = 0;
  if (!Number.isFinite(b.totalLatencyMin)) b.totalLatencyMin = 0;
  if (b.avgLatencyMin === undefined) {
    b.avgLatencyMin = b.replied > 0 ? Math.round(b.totalLatencyMin / b.replied) : null;
  }
  return b;
}

function loadState() {
  const raw = safeReadJson(getFeedbackPath(), DEFAULT_FEEDBACK);
  return {
    outreachLog: Array.isArray(raw.outreachLog) ? raw.outreachLog : [],
    consecutiveIgnored: Number.isFinite(raw.consecutiveIgnored) ? raw.consecutiveIgnored : 0,
    statsByBucket: raw.statsByBucket && typeof raw.statsByBucket === "object" && !Array.isArray(raw.statsByBucket)
      ? { ...raw.statsByBucket }
      : {},
    totalOutreach: Number.isFinite(raw.totalOutreach) ? raw.totalOutreach : 0,
    totalReplied: Number.isFinite(raw.totalReplied) ? raw.totalReplied : 0,
  };
}

function saveState(state) {
  try {
    safeWriteJson(getFeedbackPath(), {
      outreachLog: state.outreachLog,
      consecutiveIgnored: state.consecutiveIgnored,
      statsByBucket: state.statsByBucket,
      totalOutreach: state.totalOutreach,
      totalReplied: state.totalReplied,
    });
  } catch (err) {
    logLine("WARN", `Failed saving feedback state: ${err.message}`);
  }
}

function expireStaleInState(state, nowMs = Date.now()) {
  const tsNow = nowMs instanceof Date ? nowMs.getTime() : Number(nowMs) || Date.now();
  let changed = false;
  for (const item of state.outreachLog) {
    if (!item || item.replied || item.ignored) continue;
    if (tsNow - Number(item.ts || 0) > STALE_OUTREACH_MS) {
      item.ignored = true;
      state.consecutiveIgnored += 1;
      const bucket = item.bucket || getTimeBucket(typeof item.hour === "number" ? item.hour : item.ts);
      ensureBucketStats(state, bucket).ignored += 1;
      changed = true;
    }
  }
  return changed;
}

function expireStaleOutreach(nowMs = Date.now()) {
  const state = loadState();
  if (expireStaleInState(state, nowMs)) {
    saveState(state);
  }
  return state;
}

function recordOutreach({ channel = "ig", action = "send_ig_dm", topic = "", preview = "", now = new Date() } = {}) {
  const nowDate = toDate(now);
  const ts = nowDate.getTime();
  const hour = nowDate.getHours();
  const bucket = getTimeBucket(hour);

  const state = loadState();
  expireStaleInState(state, ts);

  const entry = {
    id: `${ts.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    ts,
    hour,
    bucket,
    channel: String(channel || "ig"),
    action: String(action || "send_ig_dm"),
    topic: String(topic || "").trim().slice(0, 60),
    preview: String(preview || "").replace(/\s+/g, " ").trim().slice(0, 120),
    replied: false,
    gotReaction: false,
    ignored: false,
    latencyMin: null,
  };

  state.outreachLog.push(entry);
  if (state.outreachLog.length > MAX_OUTREACH_LOG) {
    state.outreachLog = state.outreachLog.slice(-MAX_OUTREACH_LOG);
  }
  state.totalOutreach += 1;
  ensureBucketStats(state, bucket).sent += 1;

  saveState(state);
  return entry;
}

function findMatchingOutreach(outreachLog, channel, nowMs) {
  const isCandidate = (item) => {
    if (!item || item.replied) return false;
    const ageMs = nowMs - Number(item.ts || 0);
    return ageMs >= -60000 && ageMs <= REPLY_WINDOW_MS;
  };

  if (channel) {
    for (let i = outreachLog.length - 1; i >= 0; i -= 1) {
      const item = outreachLog[i];
      if (isCandidate(item) && item.channel === channel) return item;
    }
  }
  for (let i = outreachLog.length - 1; i >= 0; i -= 1) {
    const item = outreachLog[i];
    if (isCandidate(item)) return item;
  }
  return null;
}

function recordUserReply({ channel = "ig", isReaction = false, userText = "", prevAssistantText = "", now = new Date() } = {}) {
  void userText;
  void prevAssistantText;
  const nowDate = toDate(now);
  const nowMs = nowDate.getTime();

  const state = loadState();
  expireStaleInState(state, nowMs);
  state.consecutiveIgnored = 0;

  const item = findMatchingOutreach(state.outreachLog, channel, nowMs);
  if (item) {
    const bucket = item.bucket || getTimeBucket(typeof item.hour === "number" ? item.hour : item.ts);
    const b = ensureBucketStats(state, bucket);
    if (item.ignored) {
      item.ignored = false;
      if (b.ignored > 0) b.ignored -= 1;
    }
    item.replied = true;
    item.gotReaction = Boolean(isReaction);
    item.latencyMin = Math.max(0, Math.round((nowMs - Number(item.ts || 0)) / 60000));

    b.replied += 1;
    if (isReaction) b.reactions += 1;
    b.totalLatencyMin += item.latencyMin;
    b.avgLatencyMin = Math.round(b.totalLatencyMin / b.replied);
    state.totalReplied += 1;
  }

  saveState(state);
  return {
    matchedOutreach: item || null,
    consecutiveIgnored: state.consecutiveIgnored,
    totalReplied: state.totalReplied,
  };
}

function getConsecutiveIgnored(nowMs = Date.now()) {
  const state = expireStaleOutreach(nowMs);
  return state.consecutiveIgnored;
}

function resolveOutreachType(item) {
  if (item.channel === "ddlc" && (!item.action || item.action === "send_ig_dm")) return "ddlc";
  return item.action || item.channel || "send_ig_dm";
}

function buildFeedbackSummary(nowMs = Date.now()) {
  const state = expireStaleOutreach(nowMs);
  if (state.totalOutreach === 0 && state.outreachLog.length === 0 && state.consecutiveIgnored < 2) {
    return "";
  }

  const lines = [];

  const bucketParts = [];
  for (const key of BUCKET_ORDER) {
    const b = state.statsByBucket[key];
    if (!b || !b.sent) continue;
    const rate = Math.round((b.replied / b.sent) * 100);
    const detail = b.replied > 0 && Number.isFinite(b.avgLatencyMin)
      ? `${b.replied}/${b.sent}, ~${b.avgLatencyMin}m`
      : b.ignored > 0
        ? `${b.replied}/${b.sent}, unanswered`
        : `${b.replied}/${b.sent}, pending`;
    bucketParts.push(`${BUCKET_LABELS[key]} ${rate}% (${detail})`);
  }
  if (bucketParts.length) {
    lines.push(`Timing reply rates (${state.totalReplied}/${state.totalOutreach} overall): ${bucketParts.join("; ")}.`);
  }

  const byType = new Map();
  for (const item of state.outreachLog) {
    if (!item) continue;
    const type = resolveOutreachType(item);
    const cur = byType.get(type) || { sent: 0, replied: 0, reactions: 0 };
    cur.sent += 1;
    if (item.replied) cur.replied += 1;
    if (item.gotReaction) cur.reactions += 1;
    byType.set(type, cur);
  }
  if (byType.size) {
    const sortedTypes = [...byType.entries()].sort((a, b) => {
      const rateDiff = (b[1].replied / b[1].sent) - (a[1].replied / a[1].sent);
      if (Math.abs(rateDiff) > 0.001) return rateDiff;
      if (b[1].reactions !== a[1].reactions) return b[1].reactions - a[1].reactions;
      return b[1].sent - a[1].sent;
    });
    const typeParts = sortedTypes.map(([type, s]) => {
      const rate = Math.round((s.replied / s.sent) * 100);
      const rx = s.reactions > 0 ? `, ${s.reactions} reaction${s.reactions > 1 ? "s" : ""}` : "";
      return `${type} ${rate}% (${s.replied}/${s.sent}${rx})`;
    });
    lines.push(`Outreach performance: ${typeParts.join(", ")}.`);
  }

  if (state.consecutiveIgnored >= 3) {
    lines.push(`Backoff warning: ${state.consecutiveIgnored} consecutive outreach messages went unanswered — stop proactive pinging and enjoy quiet solo activities until a reply arrives.`);
  } else if (state.consecutiveIgnored >= 2) {
    lines.push(`Caution: ${state.consecutiveIgnored} consecutive outreach messages went unanswered — avoid double-texting and keep space.`);
  }

  return lines.join("\n");
}

function containsSensitiveLeak(text) {
  const s = String(text || "");
  if (!s) return false;
  if (/AIza[0-9A-Za-z_-]*/.test(s)) return true;
  if (/\bsk-[0-9A-Za-z_-]{16,}\b/.test(s)) return true;
  if (/\b[A-Za-z]:[\\/]/.test(s)) return true;
  if (/\bfile:\/\/\//i.test(s)) return true;
  if (/\\\\[A-Za-z0-9_.-]+\\[A-Za-z0-9_.$+-]+/.test(s)) return true;
  if (/(?:^|[\s"'`(])\/(?:Users|home|tmp|var|etc|mnt|opt)\/\S+/.test(s)) return true;
  return false;
}

function appendFinetunePair({ mood = "warm", context = "", userText = "", assistantText = "", signal = "engaged_reply" } = {}) {
  const cleanUser = String(userText || "").trim();
  const cleanAssistant = String(assistantText || "").trim();
  const cleanContext = String(context || "").trim();

  if (!cleanUser || !cleanAssistant) return false;
  if (containsSensitiveLeak(cleanUser) || containsSensitiveLeak(cleanAssistant) || containsSensitiveLeak(cleanContext)) {
    return false;
  }

  const targetPath = getFinetunePath();
  try {
    if (fs.existsSync(targetPath) && fs.statSync(targetPath).size > MAX_FINETUNE_BYTES) {
      return false;
    }
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const record = {
      ts: new Date().toISOString(),
      signal: String(signal || "engaged_reply"),
      mood: String(mood || "warm"),
      messages: [
        { role: "system", content: cleanContext },
        { role: "user", content: cleanUser },
        { role: "assistant", content: cleanAssistant },
      ],
    };
    fs.appendFileSync(targetPath, `${JSON.stringify(record)}\n`, "utf8");
    return true;
  } catch (err) {
    logLine("WARN", `Failed appending finetune pair: ${err.message}`);
    return false;
  }
}

module.exports = {
  FEEDBACK_PATH,
  FINETUNE_PATH,
  getTimeBucket,
  expireStaleOutreach,
  recordOutreach,
  recordUserReply,
  getConsecutiveIgnored,
  buildFeedbackSummary,
  appendFinetunePair,
};
