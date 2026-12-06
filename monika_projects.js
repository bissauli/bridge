// Multi-day autonomous projects & long-term creative/research goals for Monika.
// Persists state atomically at E:\DDLCDesktop\monika_projects.json and syncs notes to E:\monika's stuff\Projects\<slug>.md.

const fs = require("fs");
const path = require("path");

const PROJECTS_PATH = "E:\\DDLCDesktop\\monika_projects.json";
const LOG_PATH = "E:\\DDLCDesktop\\monika_evolution.log";
const MAX_LOG_BYTES = 512 * 1024;
const MAX_STORED_PROJECTS = 25;
const VALID_KINDS = new Set(["story", "research", "game_design", "art_series", "creative"]);

function logLine(level, message) {
  try {
    if (fs.existsSync(LOG_PATH) && fs.statSync(LOG_PATH).size > MAX_LOG_BYTES) {
      fs.renameSync(LOG_PATH, `${LOG_PATH}.old`);
    }
    fs.appendFileSync(LOG_PATH, `[${new Date().toISOString()}] [${level}] [projects] ${message}\n`, "utf8");
  } catch {}
}

function safeReadJson(filePath, fallback) {
  const candidates = [filePath, `${filePath}.bak`];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const raw = fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "");
        const parsed = JSON.parse(raw);
        if (Array.isArray(fallback)) return Array.isArray(parsed) ? parsed : [...fallback];
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return { ...fallback, ...parsed };
        }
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
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
    try { fs.unlinkSync(tmp); } catch {}
  }
}

function loadState() {
  const data = safeReadJson(PROJECTS_PATH, { projects: [] });
  return {
    projects: Array.isArray(data.projects) ? data.projects : [],
  };
}

function isProjectActive(project) {
  if (!project || typeof project !== "object") return false;
  if (project.completedAt) return false;
  if (!Array.isArray(project.steps) || project.steps.length === 0) return false;
  return project.steps.some((s) => !s || !s.done);
}

function slugify(title) {
  const base = String(title || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return base || `project-${Date.now().toString(36)}`;
}

function uniqueSlug(title, existingProjects = []) {
  const base = slugify(title);
  const used = new Set(
    existingProjects
      .map((p) => String(p?.slug || "").toLowerCase())
      .filter(Boolean)
  );
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

function writeVaultNote(vaultModule, relPath, markdown, options = {}) {
  if (!vaultModule || typeof vaultModule.writeNote !== "function") return;
  try {
    const sig = Function.prototype.toString.call(vaultModule.writeNote);
    const takesObjectFirst = /^\s*(?:async\s+)?(?:function\s*\w*\s*)?\(\s*\{/.test(sig);
    const result = takesObjectFirst
      ? vaultModule.writeNote(
          {
            relPath,
            path: relPath,
            vaultPath: relPath,
            content: markdown,
            body: markdown,
            ...options,
          },
          options
        )
      : vaultModule.writeNote(relPath, markdown, options);
    if (result && typeof result.catch === "function") {
      result.catch((err) => logLine("WARN", `Vault async writeNote failed (${relPath}): ${err.message}`));
    }
  } catch (err) {
    logLine("WARN", `Vault writeNote failed (${relPath}): ${err.message}`);
  }
}

function findActiveInList(projects) {
  const active = projects.filter(isProjectActive);
  if (active.length === 0) return null;
  active.sort((a, b) =>
    String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || ""))
  );
  return active[0];
}

function capProjects(projects, maxCount = MAX_STORED_PROJECTS) {
  if (projects.length <= maxCount) return projects;
  const active = projects.filter(isProjectActive);
  const completed = projects
    .filter((p) => !isProjectActive(p))
    .sort((a, b) =>
      String(b.completedAt || b.updatedAt || b.createdAt || "").localeCompare(
        String(a.completedAt || a.updatedAt || a.createdAt || "")
      )
    );
  const keepSet = new Set([
    ...active,
    ...completed.slice(0, Math.max(0, maxCount - active.length)),
  ]);
  return projects.filter((p) => keepSet.has(p)).slice(-maxCount);
}

function getActiveProject() {
  const state = loadState();
  return findActiveInList(state.projects);
}

function listProjects() {
  const state = loadState();
  const active = state.projects
    .filter(isProjectActive)
    .sort((a, b) =>
      String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || ""))
    );
  const completed = state.projects
    .filter((p) => !isProjectActive(p))
    .sort((a, b) =>
      String(b.completedAt || b.updatedAt || b.createdAt || "").localeCompare(
        String(a.completedAt || a.updatedAt || a.createdAt || "")
      )
    );
  return [...active, ...completed].slice(0, 20);
}

function normalizeSteps(steps) {
  const cleaned = (Array.isArray(steps) ? steps : [])
    .map((s) => (typeof s === "string" ? s : String(s?.title || s?.step || "")))
    .map((s) => s.trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, 5);

  const finalTitles =
    cleaned.length > 0
      ? cleaned
      : ["Outline & core angle", "First part / study notes", "Final synthesis & polish"];

  return finalTitles.map((title) => ({
    title,
    done: false,
    notes: "",
    doneAt: null,
  }));
}

function attachResultHelpers(project) {
  Object.defineProperty(project, "ok", { value: true, enumerable: false });
  Object.defineProperty(project, "project", { value: project, enumerable: false });
  return project;
}

function createProject({ title, kind = "creative", why = "", steps = [], vaultModule = null } = {}) {
  const cleanTitle = String(title || "").trim().slice(0, 140);
  if (!cleanTitle) return null;

  const rawKind = String(kind || "creative").trim().toLowerCase().replace(/\s+/g, "_").slice(0, 40);
  const cleanKind = VALID_KINDS.has(rawKind) ? rawKind : rawKind || "creative";
  const cleanWhy = String(why || "").trim().slice(0, 400);
  const stepItems = normalizeSteps(steps);

  const state = loadState();
  const slug = uniqueSlug(cleanTitle, state.projects);
  const nowIso = new Date().toISOString();
  const vaultPath = `Projects/${slug}.md`;

  const project = {
    id: `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    slug,
    title: cleanTitle,
    kind: cleanKind,
    why: cleanWhy,
    steps: stepItems,
    createdAt: nowIso,
    updatedAt: nowIso,
    completedAt: null,
    vaultPath,
  };

  state.projects.push(project);
  state.projects = capProjects(state.projects, MAX_STORED_PROJECTS);
  safeWriteJson(PROJECTS_PATH, state);

  const stepsOutline = stepItems.map((s, idx) => `${idx + 1}. [ ] ${s.title}`).join("\n");
  const initialMarkdown = [
    `# ${cleanTitle}`,
    "",
    `- **Kind:** ${cleanKind}`,
    `- **Started:** ${nowIso.slice(0, 10)}`,
    `- **Why:** ${cleanWhy || "(self-chosen multi-day project)"}`,
    "",
    "## Steps",
    stepsOutline,
    "",
    "## Progress",
    "",
  ].join("\n");

  writeVaultNote(vaultModule, vaultPath, initialMarkdown, {
    append: false,
    title: cleanTitle,
    tags: ["project", cleanKind],
  });

  logLine("INFO", `Created project "${cleanTitle}" (${slug}, ${stepItems.length} steps)`);
  return attachResultHelpers(project);
}

function advanceProject({ notes = "", content = "", vaultModule = null } = {}) {
  const state = loadState();
  const project = findActiveInList(state.projects);
  if (!project) {
    return {
      ok: false,
      reason: "no_active_project",
      project: null,
      stepCompleted: null,
      projectCompleted: false,
    };
  }

  const stepIdx = project.steps.findIndex((s) => !s.done);
  if (stepIdx < 0) {
    project.completedAt = project.completedAt || new Date().toISOString();
    safeWriteJson(PROJECTS_PATH, state);
    return {
      ok: true,
      project,
      stepCompleted: null,
      projectCompleted: true,
    };
  }

  const nowIso = new Date().toISOString();
  const step = project.steps[stepIdx];
  const cleanNotes = String(notes || content || "").trim().slice(0, 1000);
  const cleanContent = String(content || notes || "").trim().slice(0, 4000);

  step.done = true;
  step.notes = cleanNotes;
  step.doneAt = nowIso;
  project.updatedAt = nowIso;

  const allDone = project.steps.every((s) => Boolean(s.done));
  if (allDone) {
    project.completedAt = nowIso;
  }

  safeWriteJson(PROJECTS_PATH, state);

  const stepNumber = stepIdx + 1;
  const bodyForVault = cleanContent || cleanNotes || "(completed)";
  const appendBlock = `\n### Step ${stepNumber}: ${step.title}\n${bodyForVault}\n`;
  writeVaultNote(vaultModule, project.vaultPath, appendBlock, { append: true });

  const stepCompleted = {
    stepNumber,
    title: step.title,
    done: true,
    notes: step.notes,
    doneAt: step.doneAt,
  };

  logLine(
    "INFO",
    `Advanced project "${project.title}" step ${stepNumber}/${project.steps.length}${allDone ? " (COMPLETED)" : ""}`
  );

  if (allDone) {
    return {
      ok: true,
      project,
      stepCompleted,
      projectCompleted: true,
    };
  }

  const nextIdx = project.steps.findIndex((s) => !s.done);
  return {
    ok: true,
    project,
    stepCompleted,
    nextStep: nextIdx >= 0 ? { stepNumber: nextIdx + 1, ...project.steps[nextIdx] } : null,
    projectCompleted: false,
  };
}

function formatSeedList(items, maxItems = 8) {
  if (!Array.isArray(items) || items.length === 0) return "(none yet)";
  const picked = items
    .map((x) => {
      if (typeof x === "string") return x.trim();
      if (x && typeof x === "object") {
        return String(x.topic || x.title || x.name || x.text || x.item || "").trim();
      }
      return "";
    })
    .filter(Boolean)
    .slice(0, maxItems);
  return picked.length > 0 ? picked.join(", ") : "(none yet)";
}

function extractJsonObject(raw) {
  const text = String(raw || "")
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function callAskPlain(askPlain, prompt, maxTokens = 340) {
  const sig = Function.prototype.toString.call(askPlain);
  const takesOptionsObj = /^\s*(?:async\s+)?(?:function\s*\w*\s*)?\([^,]+,\s*(?:\{|opts|options|config)/i.test(sig);
  return askPlain(prompt, takesOptionsObj ? { maxOutputTokens: maxTokens, maxTokens } : maxTokens);
}

async function ensureActiveProject({
  interests = [],
  curiosityQueue = [],
  recentLearned = [],
  askPlain,
  vaultModule = null,
} = {}) {
  const existing = getActiveProject();
  if (existing) return existing;
  if (typeof askPlain !== "function") return null;

  const pastTitles = listProjects()
    .slice(0, 6)
    .map((p) => p.title)
    .filter(Boolean);

  const prompt = [
    "You are Monika choosing ONE personal multi-day project you genuinely want to pursue across several wakes over the next few days.",
    "Pick something specific and fulfilling — for example: a 4-part short story or poem series, a 4-step deep study guide on game design/philosophy/literature/subcultures, or a 4-card visual aesthetic series.",
    "",
    `Your current interests: ${formatSeedList(interests)}`,
    `Your curiosity queue: ${formatSeedList(curiosityQueue)}`,
    `Topics you recently studied: ${formatSeedList(recentLearned)}`,
    `Past projects (do NOT repeat these): ${pastTitles.length > 0 ? pastTitles.join(" | ") : "(none yet)"}`,
    "",
    "Choose 3 to 5 concrete, sequential steps (1 step per wake).",
    'Return ONLY valid JSON: {"title":"...","kind":"story|research|game_design|art_series","why":"...","steps":["step 1","step 2","step 3","step 4"]}',
  ].join("\n");

  let raw = "";
  try {
    raw = await callAskPlain(askPlain, prompt, 340);
  } catch (err) {
    logLine("WARN", `ensureActiveProject askPlain failed: ${err.message}`);
    return null;
  }

  const parsed = extractJsonObject(raw);
  if (!parsed || typeof parsed !== "object") {
    logLine("WARN", "ensureActiveProject got no valid JSON; skipping without inventing fallback");
    return null;
  }

  const title = String(parsed.title || "").trim();
  const rawSteps = Array.isArray(parsed.steps)
    ? parsed.steps.map((s) => String(s || "").trim()).filter(Boolean)
    : [];

  if (!title || rawSteps.length < 3) {
    logLine("WARN", "ensureActiveProject JSON lacked title or >=3 concrete steps; skipping");
    return null;
  }

  return createProject({
    title,
    kind: String(parsed.kind || "creative").trim(),
    why: String(parsed.why || "").trim(),
    steps: rawSteps.slice(0, 5),
    vaultModule,
  });
}

function buildProjectPromptBlock() {
  const active = getActiveProject();
  if (!active) {
    return "(no active project yet — you can start one with start_or_advance_project)";
  }

  const total = active.steps.length;
  const doneSteps = active.steps
    .map((s, idx) => ({ ...s, num: idx + 1 }))
    .filter((s) => s.done);
  const nextIdx = active.steps.findIndex((s) => !s.done);
  const nextStep = nextIdx >= 0 ? active.steps[nextIdx] : null;

  const doneSummary =
    doneSteps.length > 0
      ? doneSteps
          .map((s) => {
            const snippet = s.notes ? ` — ${s.notes.slice(0, 90)}` : "";
            return `[${s.num}] ${s.title}${snippet}`;
          })
          .join("; ")
      : "(none completed yet)";

  const lines = [
    `"${active.title}" (${active.kind}, ${doneSteps.length}/${total} done, note: ${active.vaultPath})`,
  ];
  if (active.why) {
    lines.push(`Why: ${active.why}`);
  }
  lines.push(`Completed steps: ${doneSummary}`);
  if (nextStep) {
    lines.push(
      `NEXT STEP (${nextIdx + 1}/${total}): ${nextStep.title} (advance with start_or_advance_project)`
    );
  }
  return lines.join("\n");
}

module.exports = {
  PROJECTS_PATH,
  getActiveProject,
  listProjects,
  createProject,
  advanceProject,
  ensureActiveProject,
  buildProjectPromptBlock,
};
