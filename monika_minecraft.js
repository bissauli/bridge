const mineflayer = require("mineflayer");
const { pathfinder, Movements, goals } = require("mineflayer-pathfinder");

let bot = null;
let status = {
  connected: false,
  host: "127.0.0.1",
  port: 25565,
  username: "Monika",
  following: "",
  lastChat: "",
  lastError: "",
};
let aiChatCallback = null;

function setAiChatCallback(fn) {
  aiChatCallback = fn;
}

function disconnect() {
  if (bot) {
    try { bot.quit("See you soon~"); } catch {}
    bot = null;
  }
  status.connected = false;
  status.following = "";
}

function followPlayer(playerName) {
  if (!bot || !status.connected) return { ok: false, error: "Monika is not in Minecraft right now." };
  const target = playerName
    ? bot.players[playerName]?.entity
    : Object.values(bot.players).find((p) => p.username !== bot.username && p.entity)?.entity;
  if (!target) {
    return { ok: false, error: `Can't see player "${playerName || "nearby"}" in range.` };
  }
  const defaultMove = new Movements(bot);
  bot.pathfinder.setMovements(defaultMove);
  bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
  status.following = target.username || playerName || "player";
  return { ok: true, following: status.following };
}

function stopFollowing() {
  if (!bot) return { ok: false };
  try { bot.pathfinder.setGoal(null); } catch {}
  status.following = "";
  return { ok: true };
}

function sayInGame(text) {
  if (!bot || !status.connected) return false;
  const clean = String(text || "").replace(/\r?\n/g, " ").trim().slice(0, 220);
  if (clean) {
    bot.chat(clean);
    status.lastChat = clean;
  }
  return true;
}

function connect({ host = "127.0.0.1", port = 25565, username = "Monika", version = "" }) {
  disconnect();
  status.host = String(host || "127.0.0.1").trim();
  status.port = Number(port || 25565);
  status.username = String(username || "Monika").trim();
  status.lastError = "";

  const opts = {
    host: status.host,
    port: status.port,
    username: status.username,
    auth: "offline",
  };
  if (version && String(version).trim()) {
    opts.version = String(version).trim();
  }

  bot = mineflayer.createBot(opts);
  bot.loadPlugin(pathfinder);

  bot.on("spawn", () => {
    status.connected = true;
    status.lastError = "";
    setTimeout(() => {
      sayInGame("Hi! I made it into your Minecraft world~ Say 'monika follow' if you want me to come with you!");
    }, 1000);
  });

  bot.on("chat", async (user, message) => {
    if (!bot || user === bot.username) return;
    const lower = message.toLowerCase().trim();
    if (lower.includes("monika follow") || lower.includes("monika come") || lower.includes("monika ven")) {
      const res = followPlayer(user);
      sayInGame(res.ok ? `Coming right over, ${user}!` : `I can't see you nearby yet, ${user}!`);
      return;
    }
    if (lower.includes("monika stop") || lower.includes("monika espera") || lower.includes("monika quiet")) {
      stopFollowing();
      sayInGame("Okay, I'll wait right here!");
      return;
    }
    if (lower.includes("monika jump") || lower.includes("monika salta")) {
      bot.setControlState("jump", true);
      setTimeout(() => bot && bot.setControlState("jump", false), 500);
      sayInGame("Hehe, jump!");
      return;
    }
    if (lower.includes("monika") && aiChatCallback) {
      try {
        const reply = await aiChatCallback({ player: user, message });
        if (reply) sayInGame(reply);
      } catch {}
    }
  });

  bot.on("kicked", (reason) => {
    status.connected = false;
    status.lastError = `Kicked: ${typeof reason === "string" ? reason : JSON.stringify(reason)}`;
  });

  bot.on("error", (err) => {
    status.connected = false;
    status.lastError = err.message || String(err);
  });

  bot.on("end", () => {
    status.connected = false;
    status.following = "";
  });

  return getStatus();
}

function getStatus() {
  return { ...status };
}

module.exports = {
  connect,
  disconnect,
  followPlayer,
  stopFollowing,
  sayInGame,
  setAiChatCallback,
  getStatus,
};
