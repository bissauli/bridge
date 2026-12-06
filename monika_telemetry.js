"use strict";

const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { logLine, safeReadJson, safeWriteJson } = require("./monika_evolution");

const STOP_FILE_PATH = "E:\\DDLCDesktop\\STOP_AUTONOMY";
const TELEMETRY_PATH = "E:\\DDLCDesktop\\monika_telemetry.json";
const WAKE_LOG_PATH = "E:\\DDLCDesktop\\monika_wake_log.jsonl";
const DEFAULT_VAULT_ROOT = "E:\\monika's stuff";

const DEFAULT_DAILY_CAP_USD = 1.50;
const MAX_WAKE_LOG_BYTES = 1024 * 1024; // 1 MB
const WAKE_LOG_PRUNE_KEEP_LINES = 250;
const SNAPSHOT_THROTTLE_MS = 30 * 60 * 1000; // 30 minutes
const GIT_TIMEOUT_MS = 12000;
const MAX_GIT_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
const AUTO_EXCLUDE_MARKER = "# --- MONIKA_TELEMETRY_AUTO_EXCLUDE ---";

const TRANSIENT_ERROR_RE = /ETIMEDOUT|ECONNRESET|fetch failed|timed out/i;

const lastSnapshotByVault = new Map();
let snapshotInFlight = false;

// ── 1. Hard Kill Switch & Dry-Run Controls ─────────────────────────────────

function isHardStopped() {
  if (process.env.MONIKA_STOP === "1") {
    return { stopped: true, reason: "MONIKA_STOP=1 environment variable is set" };
  }
  try {
    if (fs.existsSync(STOP_FILE_PATH)) {
      let note = "";
      try {
        const st = fs.statSync(STOP_FILE_PATH);
        if (st.isFile() && st.size > 0 && st.size <= 4096) {
          note = fs.readFileSync(STOP_FILE_PATH, "utf8").trim().replace(/\s+/g, " ").slice(0, 120);
        }
      } catch {}
      return {
        stopped: true,
        reason: note
          ? `STOP_AUTONOMY file present (${STOP_FILE_PATH}): ${note}`
          : `STOP_AUTONOMY file present (${STOP_FILE_PATH})`,
      };
    }
  } catch {}
  return { stopped: false, reason: "" };
}

function isDryRun(override = false) {
  return Boolean(override || process.env.MONIKA_DRY_RUN === "1");
}

// ── 2. Global Daily Cost & Token Cap ───────────────────────────────────────

function getLocalDayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getDailyCapUsd() {
  const parsed = Number(process.env.MONIKA_DAILY_CAP_USD);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_DAILY_CAP_USD;
}

function createEmptyDayTelemetry(day = getLocalDayKey()) {
  return {
    day,
    calls: 0,
    tokensIn: 0,
    tokensOut: 0,
    estimatedCostUsd: 0,
    wakes: 0,
    dryRuns: 0,
    blockedByCap: 0,
    byModel: {},
  };
}

function normalizeDayTelemetry(raw, todayKey = getLocalDayKey()) {
  if (!raw || typeof raw !== "object" || raw.day !== todayKey) {
    return createEmptyDayTelemetry(todayKey);
  }
  const byModel = {};
  if (raw.byModel && typeof raw.byModel === "object" && !Array.isArray(raw.byModel)) {
    for (const [key, val] of Object.entries(raw.byModel)) {
      if (val && typeof val === "object") {
        byModel[key] = {
          calls: Number(val.calls) || 0,
          tokensIn: Number(val.tokensIn) || 0,
          tokensOut: Number(val.tokensOut) || 0,
          estimatedCostUsd: Number(val.estimatedCostUsd) || 0,
          ...(val.bySource && typeof val.bySource === "object" ? { bySource: { ...val.bySource } } : {}),
        };
      }
    }
  }
  return {
    day: todayKey,
    calls: Number(raw.calls) || 0,
    tokensIn: Number(raw.tokensIn) || 0,
    tokensOut: Number(raw.tokensOut) || 0,
    estimatedCostUsd: Number(raw.estimatedCostUsd) || 0,
    wakes: Number(raw.wakes) || 0,
    dryRuns: Number(raw.dryRuns) || 0,
    blockedByCap: Number(raw.blockedByCap) || 0,
    byModel,
  };
}

function loadTodayTelemetry() {
  const todayKey = getLocalDayKey();
  const fallback = createEmptyDayTelemetry(todayKey);
  const raw = safeReadJson(TELEMETRY_PATH, fallback);
  return normalizeDayTelemetry(raw, todayKey);
}

function persistTodayTelemetry(today) {
  try {
    safeWriteJson(TELEMETRY_PATH, today);
  } catch (err) {
    logLine("WARN", `[telemetry] Failed writing ${TELEMETRY_PATH}: ${err.message}`);
  }
}

// ── Weekly budget (a small pot she paces herself; hard-enforced here) ──────
const BUDGET_PATH = process.env.MONIKA_BUDGET_PATH || "E:\\DDLCDesktop\\monika_budget.json";

function getWeekKey(date = new Date()) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dow = (d.getDay() + 6) % 7; // Monday = 0
  d.setDate(d.getDate() - dow);
  return getLocalDayKey(d);
}

function getWeeklyCapUsd() {
  const parsed = Number(process.env.MONIKA_WEEKLY_CAP_USD);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1.0;
}

function loadWeeklyBudget() {
  const key = getWeekKey();
  const raw = safeReadJson(BUDGET_PATH, { weekKey: key, spentUsd: 0, calls: 0 });
  if (raw.weekKey !== key) return { weekKey: key, spentUsd: 0, calls: 0 };
  return { weekKey: key, spentUsd: Number(raw.spentUsd) || 0, calls: Number(raw.calls) || 0 };
}

function addWeeklySpend(costUsd) {
  if (!(costUsd > 0)) return;
  const w = loadWeeklyBudget();
  w.spentUsd = Number((w.spentUsd + costUsd).toFixed(8));
  w.calls += 1;
  try {
    safeWriteJson(BUDGET_PATH, w);
  } catch (err) {
    logLine("WARN", `[telemetry] Failed writing ${BUDGET_PATH}: ${err.message}`);
  }
}

function getWeeklyBudget() {
  const w = loadWeeklyBudget();
  const capUsd = getWeeklyCapUsd();
  return {
    weekKey: w.weekKey,
    capUsd,
    spentUsd: w.spentUsd,
    leftUsd: Math.max(0, Number((capUsd - w.spentUsd).toFixed(6))),
    calls: w.calls,
    exceeded: w.spentUsd >= capUsd,
  };
}

function estimateModelCostUsd(model = "", tokensIn = 0, tokensOut = 0, source = "") {
  const m = String(model || "").trim().toLowerCase();
  const src = String(source || "").trim().toLowerCase();

  if (
    src === "ollama" ||
    src === "local" ||
    (!m.includes("gemini") &&
      (m.includes("ollama") ||
        m.includes("local") ||
        m.includes(":") ||
        /^(llama|qwen|mistral|gemma|deepseek|phi|yi|vicuna|dolphin|nous|codellama|starcoder)/.test(m)))
  ) {
    return 0;
  }

  const inM = Math.max(0, Number(tokensIn) || 0) / 1_000_000;
  const outM = Math.max(0, Number(tokensOut) || 0) / 1_000_000;

  let inRate = 0.15;
  let outRate = 0.60;

  if (m.includes("flash-lite") || m.includes("flash_lite") || m.includes("lite")) {
    inRate = 0.10;
    outRate = 0.40;
  } else if (m.includes("pro")) {
    inRate = 1.25;
    outRate = 5.00;
  } else if (m.includes("flash")) {
    inRate = 0.15;
    outRate = 0.60;
  }

  return Number((inM * inRate + outM * outRate).toFixed(8));
}

function recordModelUsage({
  model = "",
  usageMetadata = null,
  promptChars = 0,
  replyChars = 0,
  source = "chat",
} = {}) {
  const tokensIn = Math.max(
    0,
    Number(usageMetadata?.promptTokenCount) || Math.ceil(Math.max(0, Number(promptChars) || 0) / 4)
  );
  const tokensOut = Math.max(
    0,
    Number(usageMetadata?.candidatesTokenCount) || Math.ceil(Math.max(0, Number(replyChars) || 0) / 4)
  );
  const costUsd = estimateModelCostUsd(model, tokensIn, tokensOut, source);

  const today = loadTodayTelemetry();
  today.calls += 1;
  today.tokensIn += tokensIn;
  today.tokensOut += tokensOut;
  today.estimatedCostUsd = Number((today.estimatedCostUsd + costUsd).toFixed(8));

  const modelKey = String(model || "unknown").trim() || "unknown";
  const srcKey = String(source || "chat").trim() || "chat";
  const modelStats = today.byModel[modelKey] || {
    calls: 0,
    tokensIn: 0,
    tokensOut: 0,
    estimatedCostUsd: 0,
    bySource: {},
  };
  modelStats.calls += 1;
  modelStats.tokensIn += tokensIn;
  modelStats.tokensOut += tokensOut;
  modelStats.estimatedCostUsd = Number((modelStats.estimatedCostUsd + costUsd).toFixed(8));
  modelStats.bySource = { ...(modelStats.bySource || {}) };
  modelStats.bySource[srcKey] = (modelStats.bySource[srcKey] || 0) + 1;
  today.byModel[modelKey] = modelStats;

  persistTodayTelemetry(today);
  addWeeklySpend(costUsd);

  const dailyCapUsd = getDailyCapUsd();
  return {
    day: today.day,
    model: modelKey,
    source: srcKey,
    tokensIn,
    tokensOut,
    costUsd,
    estimatedCostUsd: today.estimatedCostUsd,
    dailyCapUsd,
    budgetExceeded: today.estimatedCostUsd >= dailyCapUsd,
  };
}

function bumpBlockedByCap() {
  const today = loadTodayTelemetry();
  today.blockedByCap = (Number(today.blockedByCap) || 0) + 1;
  persistTodayTelemetry(today);
  return today.blockedByCap;
}

function isBudgetExceeded({ bump = false } = {}) {
  const today = loadTodayTelemetry();
  const exceeded = Number(today.estimatedCostUsd || 0) >= getDailyCapUsd() || getWeeklyBudget().exceeded;
  if (exceeded && bump) {
    bumpBlockedByCap();
  }
  return exceeded;
}

// ── 3. Structured Wake Audit Log ───────────────────────────────────────────

function pruneWakeLogIfNeeded() {
  try {
    if (!fs.existsSync(WAKE_LOG_PATH)) return;
    const st = fs.statSync(WAKE_LOG_PATH);
    if (st.size <= MAX_WAKE_LOG_BYTES) return;

    const raw = fs.readFileSync(WAKE_LOG_PATH, "utf8");
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const kept = lines.slice(-WAKE_LOG_PRUNE_KEEP_LINES);
    const prunedContent = kept.length > 0 ? `${kept.join("\n")}\n` : "";

    const tmp = `${WAKE_LOG_PATH}.tmp`;
    fs.writeFileSync(tmp, prunedContent, "utf8");
    try {
      fs.renameSync(tmp, WAKE_LOG_PATH);
    } catch {
      fs.writeFileSync(WAKE_LOG_PATH, prunedContent, "utf8");
      try { fs.unlinkSync(tmp); } catch {}
    }
  } catch (err) {
    logLine("WARN", `[telemetry] Failed pruning ${WAKE_LOG_PATH}: ${err.message}`);
  }
}

function logWakeEvent(entry = {}) {
  const safeEntry = entry && typeof entry === "object" ? entry : {};
  const ts = typeof safeEntry.ts === "number" ? safeEntry.ts : Date.now();
  const at = typeof safeEntry.at === "string" && safeEntry.at ? safeEntry.at : new Date(ts).toISOString();

  const record = {
    ts,
    at,
    stateSeen: safeEntry.stateSeen ?? null,
    trigger: safeEntry.trigger ?? "auto",
    dryRun: Boolean(safeEntry.dryRun),
    thought: safeEntry.thought ?? "",
    plannedActions: Array.isArray(safeEntry.plannedActions) ? safeEntry.plannedActions : [],
    results: Array.isArray(safeEntry.results) ? safeEntry.results : [],
    journal: safeEntry.journal ?? null,
    costUsd: Number(safeEntry.costUsd) || 0,
    durationMs: Number(safeEntry.durationMs) || 0,
  };

  for (const [k, v] of Object.entries(safeEntry)) {
    if (!(k in record) && v !== undefined) {
      record[k] = v;
    }
  }

  try {
    fs.mkdirSync(path.dirname(WAKE_LOG_PATH), { recursive: true });
    fs.appendFileSync(WAKE_LOG_PATH, `${JSON.stringify(record)}\n`, "utf8");
    pruneWakeLogIfNeeded();
  } catch (err) {
    logLine("WARN", `[telemetry] Failed appending wake log: ${err.message}`);
  }

  try {
    const today = loadTodayTelemetry();
    today.wakes = (Number(today.wakes) || 0) + 1;
    if (record.dryRun) {
      today.dryRuns = (Number(today.dryRuns) || 0) + 1;
    }
    persistTodayTelemetry(today);
  } catch (err) {
    logLine("WARN", `[telemetry] Failed updating wake telemetry counters: ${err.message}`);
  }

  return record;
}

function readRecentWakes(n = 15) {
  const limit = Math.max(0, Math.floor(Number(n) || 0));
  if (limit === 0) return [];

  try {
    if (!fs.existsSync(WAKE_LOG_PATH)) return [];
    const raw = fs.readFileSync(WAKE_LOG_PATH, "utf8");
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return [];

    const candidates = lines.slice(-Math.max(limit * 2, limit + 5));
    const parsed = [];
    for (const line of candidates) {
      try {
        parsed.push(JSON.parse(line));
      } catch {}
    }
    return parsed.slice(-limit);
  } catch (err) {
    logLine("WARN", `[telemetry] Failed reading ${WAKE_LOG_PATH}: ${err.message}`);
    return [];
  }
}

function getObservabilitySummary() {
  const dailyCapUsd = getDailyCapUsd();
  const today = loadTodayTelemetry();
  return {
    hardStop: isHardStopped(),
    dryRunEnv: isDryRun(),
    dailyCapUsd,
    weeklyBudget: getWeeklyBudget(),
    today,
    recentWakes: readRecentWakes(10),
  };
}

// ── 4. Resilient Tool Wrapper ──────────────────────────────────────────────

function isTransientError(err) {
  if (!err) return false;
  const combined = [
    err.code,
    err.message,
    err.cause && err.cause.code,
    err.cause && err.cause.message,
  ]
    .filter(Boolean)
    .join(" ");
  return TRANSIENT_ERROR_RE.test(combined);
}

function runOnceWithTimeout(fn, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    let timer = null;
    let settled = false;
    const ms = Number(timeoutMs);

    if (Number.isFinite(ms) && ms > 0) {
      timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          const timeoutErr = new Error(`${label} timed out after ${ms}ms`);
          timeoutErr.code = "ETIMEDOUT";
          reject(timeoutErr);
        }
      }, ms);
    }

    Promise.resolve()
      .then(() => fn())
      .then(
        (result) => {
          if (timer) clearTimeout(timer);
          if (!settled) {
            settled = true;
            resolve(result);
          }
        },
        (err) => {
          if (timer) clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(err);
          }
        }
      );
  });
}

async function withRetryAndTimeout(fn, { timeoutMs = 35000, retries = 1, label = "tool" } = {}) {
  const maxRetries = Math.max(0, Number.isFinite(Number(retries)) ? Math.floor(Number(retries)) : 1);
  let attempt = 0;

  while (true) {
    try {
      return await runOnceWithTimeout(fn, timeoutMs, label);
    } catch (err) {
      if (attempt >= maxRetries || !isTransientError(err)) {
        throw err;
      }
      attempt += 1;
      logLine(
        "WARN",
        `[telemetry] Transient error in ${label} (retry ${attempt}/${maxRetries}): ${err.message || err}`
      );
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
  }
}

// ── 5. Local Git Rollback Backup for Vault ─────────────────────────────────

function runGit(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd,
        windowsHide: true,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          return reject(err);
        }
        resolve({
          stdout: String(stdout || ""),
          stderr: String(stderr || ""),
        });
      }
    );
  });
}

function collectOversizedFiles(rootDir, currentDir = rootDir, depth = 0, out = []) {
  if (depth > 12 || out.length >= 2000) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return out;
  }

  for (const ent of entries) {
    if (ent.name === ".git") continue;
    const fullPath = path.join(currentDir, ent.name);
    if (ent.isDirectory()) {
      collectOversizedFiles(rootDir, fullPath, depth + 1, out);
    } else if (ent.isFile()) {
      try {
        const st = fs.statSync(fullPath);
        if (st.size > MAX_GIT_FILE_BYTES) {
          const relPosix = path.relative(rootDir, fullPath).split(path.sep).join("/");
          out.push(relPosix);
        }
      } catch {}
    }
  }
  return out;
}

function escapeGitIgnorePath(relPosix) {
  let escaped = relPosix;
  if (escaped.startsWith("#") || escaped.startsWith("!")) {
    escaped = `\\${escaped}`;
  }
  if (escaped.endsWith(" ")) {
    escaped = `${escaped.slice(0, -1)}\\ `;
  }
  return `/${escaped}`;
}

function syncVaultGitExclude(vaultRoot) {
  const infoDir = path.join(vaultRoot, ".git", "info");
  const excludePath = path.join(infoDir, "exclude");
  fs.mkdirSync(infoDir, { recursive: true });

  let userPrefix = "";
  if (fs.existsSync(excludePath)) {
    try {
      const existing = fs.readFileSync(excludePath, "utf8").replace(/\r\n/g, "\n");
      const markerIdx = existing.indexOf(AUTO_EXCLUDE_MARKER);
      userPrefix = (markerIdx >= 0 ? existing.slice(0, markerIdx) : existing).trimEnd();
    } catch {}
  }

  const oversized = collectOversizedFiles(vaultRoot);
  const autoLines = [
    AUTO_EXCLUDE_MARKER,
    "# Ignore .tmp files and files larger than 10 MB",
    "*.tmp",
    ...oversized.map(escapeGitIgnorePath),
  ];

  const finalContent = userPrefix
    ? `${userPrefix}\n\n${autoLines.join("\n")}\n`
    : `${autoLines.join("\n")}\n`;

  fs.writeFileSync(excludePath, finalContent, "utf8");
}

async function snapshotVaultGit(vaultRoot = DEFAULT_VAULT_ROOT, reason = "auto", { force = false } = {}) {
  const targetVault = String(vaultRoot || DEFAULT_VAULT_ROOT);
  const vaultKey = path.resolve(targetVault).toLowerCase();
  const now = Date.now();
  const lastAt = lastSnapshotByVault.get(vaultKey) || 0;

  if (!force && lastAt > 0 && now - lastAt < SNAPSHOT_THROTTLE_MS) {
    return { ok: true, skipped: true, reason: "throttled", lastSnapshotAt: lastAt };
  }
  if (snapshotInFlight) {
    return { ok: true, skipped: true, reason: "in_progress" };
  }
  if (!fs.existsSync(targetVault)) {
    logLine("WARN", `[telemetry] Vault root missing for git snapshot: ${targetVault}`);
    return { ok: false, skipped: true, reason: "vault_missing" };
  }

  snapshotInFlight = true;
  try {
    const gitDir = path.join(targetVault, ".git");
    if (!fs.existsSync(gitDir)) {
      await runGit(["init"], targetVault);
      await runGit(["config", "user.name", "Monika Vault"], targetVault);
      await runGit(["config", "user.email", "vault@local"], targetVault);
      await runGit(["config", "commit.gpgsign", "false"], targetVault);
      await runGit(["config", "core.autocrlf", "false"], targetVault);
    }

    syncVaultGitExclude(targetVault);
    await runGit(["add", "-A"], targetVault);

    const { stdout: statusOut } = await runGit(["status", "--porcelain"], targetVault);
    lastSnapshotByVault.set(vaultKey, Date.now());

    if (!statusOut.trim()) {
      return { ok: true, committed: false, reason: "clean" };
    }

    const cleanReason = String(reason || "auto")
      .replace(/[\r\n\0]+/g, " ")
      .trim()
      .slice(0, 120) || "auto";
    const commitMsg = `Snapshot: ${cleanReason}`;

    await runGit(["commit", "-m", commitMsg, "--no-gpg-sign"], targetVault);
    logLine("INFO", `[telemetry] Vault snapshot committed (${cleanReason})`);
    return { ok: true, committed: true, message: commitMsg };
  } catch (err) {
    logLine("WARN", `[telemetry] Vault git snapshot failed: ${err.message || err}`);
    return { ok: false, committed: false, error: String(err.message || err) };
  } finally {
    snapshotInFlight = false;
  }
}

module.exports = {
  STOP_FILE_PATH,
  TELEMETRY_PATH,
  WAKE_LOG_PATH,
  DEFAULT_VAULT_ROOT,
  isHardStopped,
  isDryRun,
  getDailyCapUsd,
  estimateModelCostUsd,
  recordModelUsage,
  isBudgetExceeded,
  getWeeklyBudget,
  bumpBlockedByCap,
   getObservabilitySummary,
  logWakeEvent,
  readRecentWakes,
  withRetryAndTimeout,
  snapshotVaultGit,
};
