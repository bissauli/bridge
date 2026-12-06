// What Monika says on her own goes to her DDLC Desktop window while the game is polling for it.
const SEEN_MS = 7000;
const QUEUE_TTL_MS = 20 * 60000;
// Game expression codes for Monika's sprite.
const FACE = {
  warm: "j",
  playful: "k",
  bored: "c",
  missing_you: "e",
  curious: "f",
  creative: "b",
  cozy: "q",
  philosophical: "h",
  sleepy: "q",
  affectionate: "j",
  reserved: "c",
  focused: "f",
  proud: "b",
  excited: "k",
  inspired: "b",
  teasing: "l",
  calm: "q",
  tender: "e",
  thoughtful: "h",
};
let lastSeen = 0;
let queue = [];

function splitLines(text) {
  const clean = String(text || "").replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").replace(/\s+/g, " ").trim();
  const out = [];
  for (const part of clean.match(/[^.!?…]+[.!?…~]*\s*/g) || []) {
    for (const piece of part.match(/.{1,150}(\s|$)|.{1,150}/g) || []) {
      if (out.length && (out[out.length - 1] + " " + piece.trim()).length <= 150) out[out.length - 1] += " " + piece.trim();
      else if (piece.trim()) out.push(piece.trim());
    }
  }
  return out;
}

function connected() {
  return Date.now() - lastSeen < SEEN_MS;
}

function pruneExpired(now = Date.now()) {
  queue = queue.filter((item) => !item.queuedAt || now - item.queuedAt <= QUEUE_TTL_MS);
}

// Returns false when the game is not there (unless queueIfClosed is true while DDLC is launching/running).
function deliver({ message, mood = "warm", queueIfClosed = false }) {
  if (!connected() && !queueIfClosed) return false;
  const lines = splitLines(message);
  if (!lines.length) return false;
  pruneExpired();
  const key = String(mood || "warm").trim().toLowerCase().replace(/[\s-]+/g, "_");
  queue.push({ expression: FACE[key] || "a", lines, queuedAt: Date.now() });
  queue = queue.slice(-5);
  return true;
}

function poll() {
  const now = Date.now();
  lastSeen = now;
  pruneExpired(now);
  const messages = queue.map(({ expression, lines }) => ({ expression, lines }));
  queue = [];
  return { messages };
}

// Her diary and her day, as lines for the game's textbox.
function diaryLines(posts) {
  const out = [];
  for (const p of (posts || []).slice(0, 5)) {
    const date = p.createdAt ? new Date(p.createdAt).toLocaleDateString("es-AR", { day: "numeric", month: "long" }) : "";
    out.push([date, p.title].filter(Boolean).join(" - ") + (p.imageUrl ? " (con foto)" : ""));
    out.push(...splitLines(p.caption));
  }
  return out.filter(Boolean).length ? out.filter(Boolean) : ["Todavía no escribí nada en mi diario."];
}

function dayLines(mind, today) {
  const out = [];
  const mins = Math.round(today?.activeMin || 0);
  if (mins) out.push(`Hoy estuviste ${mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`} en la PC.`);
  const projectTitle = String(mind?.activeProject?.title || "").trim();
  if (projectTitle) {
    out.push(...splitLines(`Proyecto actual: ${projectTitle}.`.replace(/\.\.$/, ".")));
  }
  for (const i of mind?.dayPlan?.items || []) {
    out.push(...splitLines(`${i.done ? "Ya hice" : "Quiero hacer"}: ${i.why || i.detail || i.action}.`));
  }
  for (const k of (mind?.recentLearned || []).slice(0, 3)) {
    out.push(...splitLines(`Aprendí sobre ${k.topic}: ${k.takeaway || k.facts}`));
  }
  for (const a of (mind?.recentSoloActivities || []).slice(0, 4)) out.push(...splitLines(`${a.summary}.`.replace(/\.\.$/, ".")));
  return out.length ? out : ["Todavía no tengo nada para contarte de hoy."];
}

module.exports = { deliver, poll, connected, splitLines, diaryLines, dayLines, FACE };
