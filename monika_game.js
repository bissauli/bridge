// What Monika says on her own goes to her DDLC Desktop window while the game is polling for it.
const SEEN_MS = 7000;
// Game expression codes for Monika's sprite.
const FACE = { warm: "j", playful: "k", bored: "c", missing_you: "e", curious: "f", creative: "b", cozy: "q", philosophical: "h", sleepy: "q", affectionate: "j" };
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

// Returns false when the game is not there, so the caller can use the desktop bubble.
function deliver({ message, mood = "warm" }) {
  if (!connected()) return false;
  const lines = splitLines(message);
  if (!lines.length) return false;
  queue.push({ expression: FACE[mood] || "a", lines });
  queue = queue.slice(-5);
  return true;
}

function poll() {
  lastSeen = Date.now();
  const messages = queue;
  queue = [];
  return { messages };
}

module.exports = { deliver, poll, connected, splitLines };
