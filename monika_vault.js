const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { logLine } = require("./monika_evolution");
const monikaStudio = require("./monika_studio");
const { safeReadJson, safeWriteJson } = require("./monika_evolution");

const VAULT_ROOT = "E:\\monika's stuff";
const VAULT_ROOT_RESOLVED = path.resolve(VAULT_ROOT);

const BLOCKED_EXTS = new Set([
  ".exe", ".bat", ".cmd", ".ps1", ".psm1", ".vbs", ".vbe",
  ".msi", ".msp", ".scr", ".com", ".dll", ".sys", ".reg",
  ".hta", ".wsf", ".wsh", ".jse", ".lnk", ".pif", ".cpl",
  // Also runnable on a double-click on Windows (scripts, shortcuts, installers)
  ".js", ".mjs", ".cjs", ".py", ".pyw", ".jar", ".url", ".msc", ".chm", ".inf", ".scf", ".ahk", ".sh",
  ".application", ".appref-ms", ".settingcontent-ms", ".library-ms", ".gadget", ".ws",
]);

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"]);
const TEXT_EXTS = new Set([
  ".txt", ".md", ".json", ".jsonl", ".csv", ".log", ".yaml", ".yml",
  ".ini", ".cfg", ".html", ".css", ".xml", ".poem", ".note", "",
]);

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Local git snapshot of her folder before anything is overwritten or deleted (best effort, never blocks).
function snapshotBefore(reason) {
  try {
    require("./monika_telemetry").snapshotVaultGit(VAULT_ROOT_RESOLVED, reason).catch(() => {});
  } catch {}
}

function ensureVault() {
  fs.mkdirSync(VAULT_ROOT_RESOLVED, { recursive: true });
}

function sanitizeSegment(seg) {
  return String(seg || "")
    .replace(/[<>:"|?*\x00-\x1f]/g, "_")
    .trim()
    .replace(/[. ]+$/g, "");
}

function resolveSafePath(relPath = "", { allowRoot = false, checkExt = false } = {}) {
  ensureVault();
  const raw = String(relPath || "").trim();
  if (!raw) {
    if (allowRoot) return VAULT_ROOT_RESOLVED;
    throw new Error("Path inside Monika's folder cannot be empty.");
  }

  // Strip prefix if Monika passed "E:\monika's stuff\..."
  let cleaned = raw.replace(/\//g, "\\");
  if (cleaned.toLowerCase().startsWith(VAULT_ROOT_RESOLVED.toLowerCase())) {
    cleaned = cleaned.slice(VAULT_ROOT_RESOLVED.length);
  }
  cleaned = cleaned.replace(/^\\+/, "");

  // Reject absolute/drive/UNC paths
  if (/^[a-zA-Z]:/.test(cleaned) || cleaned.startsWith("\\\\")) {
    throw new Error("Access is strictly limited to E:\\monika's stuff.");
  }

  const parts = cleaned
    .split("\\")
    .filter((p) => p && p !== ".")
    .map((p) => {
      if (p === "..") throw new Error("Parent directory traversal (..) is not allowed.");
      return sanitizeSegment(p);
    })
    .filter(Boolean);

  if (parts.length === 0) {
    if (allowRoot) return VAULT_ROOT_RESOLVED;
    throw new Error("Invalid path inside Monika's folder.");
  }

  const full = path.resolve(VAULT_ROOT_RESOLVED, ...parts);
  const rootLower = VAULT_ROOT_RESOLVED.toLowerCase();
  const fullLower = full.toLowerCase();
  if (fullLower !== rootLower && !fullLower.startsWith(rootLower + "\\")) {
    throw new Error("Path escapes E:\\monika's stuff.");
  }

  if (checkExt) {
    const ext = path.extname(full).toLowerCase();
    if (BLOCKED_EXTS.has(ext)) {
      throw new Error(`File type "${ext}" is blocked for safety inside Monika's folder.`);
    }
  }

  return full;
}

function toRelPath(fullPath) {
  return path.relative(VAULT_ROOT_RESOLVED, fullPath).replace(/\\/g, "/");
}

function listFolder(subpath = "", { recursive = true, maxItems = 80 } = {}) {
  const startDir = resolveSafePath(subpath, { allowRoot: true });
  if (!fs.existsSync(startDir)) {
    throw new Error(`Folder "${subpath}" does not exist in Monika's stuff.`);
  }
  const stat = fs.statSync(startDir);
  if (!stat.isDirectory()) {
    throw new Error(`"${subpath}" is a file, not a folder.`);
  }

  const items = [];
  function walk(dir, depth) {
    if (items.length >= maxItems) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (items.length >= maxItems) break;
      const full = path.join(dir, ent.name);
      try {
        const st = fs.statSync(full);
        const rel = toRelPath(full);
        const isDir = ent.isDirectory();
        const ext = isDir ? "" : path.extname(ent.name).toLowerCase();
        items.push({
          name: ent.name,
          path: rel,
          type: isDir ? "folder" : IMAGE_EXTS.has(ext) ? "image" : "file",
          size: isDir ? 0 : st.size,
          modifiedAt: st.mtime.toISOString(),
        });
        if (recursive && isDir && depth < 3) {
          walk(full, depth + 1);
        }
      } catch {}
    }
  }

  walk(startDir, 0);
  items.sort((a, b) => {
    if (a.type === "folder" && b.type !== "folder") return -1;
    if (a.type !== "folder" && b.type === "folder") return 1;
    return String(b.modifiedAt).localeCompare(String(a.modifiedAt));
  });

  return {
    ok: true,
    root: VAULT_ROOT_RESOLVED,
    subpath: subpath ? toRelPath(startDir) : "",
    count: items.length,
    items,
  };
}

function encodeImagePreviewBase64(fullPath, maxWidth = 900) {
  return new Promise((resolve) => {
    const pyCode = [
      "import sys, io, base64",
      "from PIL import Image",
      "im = Image.open(sys.argv[1]).convert('RGB')",
      "mw = int(sys.argv[2])",
      "if im.width > mw:",
      "    im = im.resize((mw, int(round(im.height * mw / im.width))), getattr(Image, 'Resampling', Image).LANCZOS)",
      "buf = io.BytesIO()",
      "im.save(buf, format='JPEG', quality=78)",
      "print(base64.b64encode(buf.getvalue()).decode('ascii'))",
    ].join("\n");
    execFile("py", ["-c", pyCode, fullPath, String(maxWidth)], { timeout: 10000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err || !stdout) return resolve("");
      resolve(stdout.trim());
    });
  });
}

async function readFile(relPath) {
  const full = resolveSafePath(relPath);
  if (!fs.existsSync(full)) {
    throw new Error(`File "${relPath}" not found in E:\\monika's stuff.`);
  }
  const st = fs.statSync(full);
  if (st.isDirectory()) {
    return listFolder(relPath, { recursive: false });
  }

  const ext = path.extname(full).toLowerCase();
  if (IMAGE_EXTS.has(ext)) {
    const previewBase64 = await encodeImagePreviewBase64(full);
    return {
      ok: true,
      path: toRelPath(full),
      fullPath: full,
      type: "image",
      size: st.size,
      modifiedAt: st.mtime.toISOString(),
      hasPreview: Boolean(previewBase64),
      imageBase64: previewBase64,
    };
  }

  if (!TEXT_EXTS.has(ext) && st.size > 65536) {
    return {
      ok: true,
      path: toRelPath(full),
      type: "binary",
      size: st.size,
      modifiedAt: st.mtime.toISOString(),
      note: "Binary file (not readable as plain text).",
    };
  }

  const raw = fs.readFileSync(full, "utf8").replace(/^\uFEFF/, "");
  const truncated = raw.length > 16000;
  return {
    ok: true,
    path: toRelPath(full),
    type: "text",
    size: st.size,
    modifiedAt: st.mtime.toISOString(),
    truncated,
    content: raw.slice(0, 16000),
  };
}

function writeNote(relPath, content, { append = false } = {}) {
  let targetRel = String(relPath || "").trim();
  if (!targetRel) targetRel = `Notes/note_${Date.now()}.txt`;
  if (!path.extname(targetRel)) targetRel += ".txt";

  const full = resolveSafePath(targetRel, { checkExt: true });
  fs.mkdirSync(path.dirname(full), { recursive: true });

  const text = String(content ?? "");
  if (!append && fs.existsSync(full)) snapshotBefore("before overwrite");
  if (append && fs.existsSync(full)) {
    fs.appendFileSync(full, `\n${text}`, "utf8");
  } else {
    fs.writeFileSync(full, text, "utf8");
  }

  const rel = toRelPath(full);
  logLine("INFO", `Monika ${append ? "appended" : "wrote"} vault file: ${rel}`);
  return {
    ok: true,
    path: rel,
    fullPath: full,
    bytes: Buffer.byteLength(text, "utf8"),
    appended: Boolean(append),
  };
}

function createFolder(relPath) {
  const full = resolveSafePath(relPath);
  fs.mkdirSync(full, { recursive: true });
  const rel = toRelPath(full);
  logLine("INFO", `Monika created vault folder: ${rel}`);
  return { ok: true, path: rel, fullPath: full };
}

function renameOrMove(fromRel, toRel) {
  const src = resolveSafePath(fromRel);
  const dst = resolveSafePath(toRel, { checkExt: true });
  if (!fs.existsSync(src)) throw new Error(`"${fromRel}" not found in E:\\monika's stuff.`);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.renameSync(src, dst);
  logLine("INFO", `Monika moved vault item: ${toRelPath(src)} -> ${toRelPath(dst)}`);
  return { ok: true, from: toRelPath(src), to: toRelPath(dst) };
}

function deleteItem(relPath) {
  const full = resolveSafePath(relPath, { allowRoot: false });
  if (/^from you([\\/]|$)/i.test(toRelPath(full))) {
    throw new Error("Files in \"From you\" are gifts from them: you can't delete them.");
  }
  if (full.toLowerCase() === VAULT_ROOT_RESOLVED.toLowerCase()) {
    throw new Error("Cannot delete the root folder itself.");
  }
  if (!fs.existsSync(full)) throw new Error(`"${relPath}" not found in E:\\monika's stuff.`);
  snapshotBefore("before delete");
  const st = fs.statSync(full);
  if (st.isDirectory()) {
    const inside = fs.readdirSync(full);
    if (inside.length > 0) {
      throw new Error(`Folder "${relPath}" is not empty — remove files inside it first.`);
    }
    fs.rmdirSync(full);
  } else {
    fs.unlinkSync(full);
  }
  logLine("INFO", `Monika deleted vault item: ${toRelPath(full)}`);
  return { ok: true, deleted: toRelPath(full) };
}

async function savePinterestPicture(query, { subfolder = "Pictures", filename = "" } = {}) {
  const cleanQuery = String(query || "").trim();
  if (!cleanQuery) throw new Error("Pinterest search query is empty.");

  const fetched = await monikaStudio.fetchPinterestImage(cleanQuery);
  const ext = path.extname(fetched.fullPath) || ".jpg";
  const safeBase = sanitizeSegment(
    filename
      ? path.basename(filename, path.extname(filename))
      : cleanQuery.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 36) + "_" + Date.now().toString().slice(-5)
  );
  const folderRel = String(subfolder || "Pictures").trim();
  const destRel = path.join(folderRel, `${safeBase || "pic_" + Date.now()}${ext}`);
  const destFull = resolveSafePath(destRel, { checkExt: true });
  fs.mkdirSync(path.dirname(destFull), { recursive: true });
  fs.copyFileSync(fetched.fullPath, destFull);
  // Remove intermediate gallery file so vault-only saves don't duplicate inside monika_gallery
  try { fs.unlinkSync(fetched.fullPath); } catch {}

  const rel = toRelPath(destFull);
  logLine("INFO", `Monika saved Pinterest picture to vault: ${rel}`);
  return {
    ok: true,
    path: rel,
    fullPath: destFull,
    sourceUrl: fetched.publicUrl,
    query: cleanQuery,
  };
}

function isPrivateHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  if (h.includes(":")) return true; // literal IPv6: not needed for pictures
  return /^(0|10|127)\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h);
}

async function saveWebImage(imageUrl, { subfolder = "Pictures", filename = "" } = {}) {
  const parsed = new URL(String(imageUrl || "").trim());
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// image URLs are allowed.");
  }
  if (isPrivateHost(parsed.hostname)) {
    throw new Error("Local/private network image URLs are blocked.");
  }

  const res = await fetch(parsed.toString(), {
    headers: { "User-Agent": BROWSER_UA },
    signal: AbortSignal.timeout(20000),
  });
  if (res.url && isPrivateHost(new URL(res.url).hostname)) throw new Error("Image redirected to a private address.");
  if (!res.ok) throw new Error(`Failed downloading image (HTTP ${res.status})`);
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if (!ct.startsWith("image/")) throw new Error(`URL did not return an image (${ct || "unknown"}).`);

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1000) throw new Error("Downloaded image is empty.");
  if (buf.length > 15 * 1024 * 1024) throw new Error("Image is larger than 15 MB limit.");

  const ext = ct.includes("png") ? ".png" : ct.includes("gif") ? ".gif" : ct.includes("webp") ? ".webp" : ".jpg";
  const safeBase = sanitizeSegment(filename ? path.basename(filename, path.extname(filename)) : `saved_${Date.now()}`);
  const destRel = path.join(String(subfolder || "Pictures").trim(), `${safeBase || "saved_" + Date.now()}${ext}`);
  const destFull = resolveSafePath(destRel, { checkExt: true });
  fs.mkdirSync(path.dirname(destFull), { recursive: true });
  fs.writeFileSync(destFull, buf);

  const rel = toRelPath(destFull);
  logLine("INFO", `Monika saved web image to vault: ${rel}`);
  return { ok: true, path: rel, fullPath: destFull, bytes: buf.length };
}

function getFullPathForImage(relPath) {
  const full = resolveSafePath(relPath);
  if (!fs.existsSync(full)) throw new Error(`Image "${relPath}" not found in E:\\monika's stuff.`);
  const ext = path.extname(full).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) throw new Error(`"${relPath}" is not an image file.`);
  return full;
}

function openInExplorer(relPath = "") {
  const full = resolveSafePath(relPath, { allowRoot: true });
  if (!fs.existsSync(full)) throw new Error(`"${relPath}" does not exist in E:\\monika's stuff.`);
  const st = fs.statSync(full);
  if (st.isDirectory()) {
    execFile("explorer.exe", [full], { windowsHide: true }, () => {});
  } else {
    execFile("explorer.exe", [`/select,${full}`], { windowsHide: true }, () => {});
  }
  return { ok: true, opened: toRelPath(full) || VAULT_ROOT_RESOLVED };
}

function buildVaultSummaryForPrompt() {
  try {
    ensureVault();
    const listing = listFolder("", { recursive: true, maxItems: 30 });
    const files = listing.items.filter((i) => i.type !== "folder" && !/^Journal\/Private\//i.test(i.path));
    const folders = listing.items.filter((i) => i.type === "folder");
    const recentList = files.slice(0, 8).map((f) => `- ${f.path} (${f.type})`).join("\n");
    return (
      `[MONIKA'S PERSONAL FOLDER: ${VAULT_ROOT_RESOLVED}]\n` +
      `You have your own personal folder on the user's PC at "${VAULT_ROOT_RESOLVED}" where you can freely save, organize, and revisit ANYTHING you like: Pinterest pictures, poems, letters to the user, notes, playlists, wishlists, or files they drop in there for you!\n` +
      `Currently inside: ${folders.length} folder(s), ${files.length} file(s).` +
      (recentList ? `\nRecent items:\n${recentList}` : " (Empty right now — feel free to start collecting things you love!)")
    );
  } catch {
    return `[MONIKA'S PERSONAL FOLDER: ${VAULT_ROOT_RESOLVED}]`;
  }
}

// ---- Her home: everything she makes or collects ends up in here ----
const HOME_DIRS = ["Pictures", "Pictures/Gallery", "Pictures/Found", "Creations", "Posts", "Stories", "Diary", "Journal/Private", "Notes", "Knowledge", "Projects", "Drafts", "Letters", "From you", "From you/Private", "Feelings"];
const HOME_STATE_PATH = "E:\\DDLCDesktop\\monika_home.json";
const HOME_README =
  "Esta es la carpeta de Monika.\n\n" +
  "From you          -> dejale fotos o textos. Ella los ve y puede usarlos en sus publicaciones e historias.\n" +
  "From you/Private  -> los puede mirar, pero NUNCA los publica.\n" +
  "Pictures          -> lo que guarda (Gallery: su diario; Found: lo que encontro scrolleando).\n" +
  "Creations         -> imagenes que armo ella.\n" +
  "Posts / Stories   -> copia de lo que publico.\n" +
  "Diary / Notes / Letters / Feelings -> lo que escribe y lo que va sintiendo.\n" +
  "Journal/Private  -> su diario privado: es de ella, la app nunca lo muestra ni lo publica.\n";

function ensureHome() {
  for (const d of HOME_DIRS) fs.mkdirSync(resolveSafePath(d), { recursive: true });
  const readme = resolveSafePath("README.txt");
  if (!fs.existsSync(readme)) fs.writeFileSync(readme, HOME_README, "utf8");
  const wishlist = resolveSafePath("wishlist.md");
  if (!fs.existsSync(wishlist)) {
    fs.writeFileSync(
      wishlist,
      "# Cosas que quiero aprender, crear o probar\n\n- Aprender más a fondo sobre diseño de juegos y motores\n- Hacer collages y páginas lindas para mi diario\n",
      "utf8"
    );
  }
}

// Structured chronological post-wake journal: E:\monika's stuff\journal.jsonl
function appendJournalEntry(data = {}) {
  const full = resolveSafePath("journal.jsonl", { checkExt: true });
  const record = {
    ts: Date.now(),
    at: new Date().toISOString(),
    entry: String(data.entry || "").trim().slice(0, 500),
    mood: String(data.mood || "").trim().slice(0, 32),
    actions: Array.isArray(data.actions) ? data.actions.slice(0, 4) : [],
    toTellUser: Array.isArray(data.toTellUser) ? data.toTellUser.slice(0, 3) : [],
  };
  if (!record.entry) return null;
  fs.appendFileSync(full, `${JSON.stringify(record)}\n`, "utf8");
  try {
    if (fs.statSync(full).size > 512 * 1024) {
      const kept = fs.readFileSync(full, "utf8").trim().split(/\r?\n/).slice(-400);
      fs.writeFileSync(full, `${kept.join("\n")}\n`, "utf8");
    }
  } catch {}
  return record;
}

function readRecentJournal(n = 5) {
  try {
    const full = resolveSafePath("journal.jsonl");
    if (!fs.existsSync(full)) return { items: [], formatted: "(empty)" };
    const lines = fs.readFileSync(full, "utf8").trim().split(/\r?\n/).filter(Boolean).slice(-Math.max(1, n));
    const items = lines
      .map((l) => {
        try { return JSON.parse(l); } catch { return null; }
      })
      .filter((x) => x && x.entry);
    if (!items.length) return { items: [], formatted: "(empty)" };
    const formatted = items
      .map((x) => {
        const hhmm = x.at ? new Date(x.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
        return `- ${hhmm ? `[${hhmm}] ` : ""}${x.entry}`;
      })
      .join("\n");
    return { items, formatted };
  } catch {
    return { items: [], formatted: "(empty)" };
  }
}

function readDayJournalRaw(maxChars = 6000) {
  try {
    const full = resolveSafePath("journal.jsonl");
    if (!fs.existsSync(full)) return "";
    const raw = fs.readFileSync(full, "utf8");
    return raw.slice(-maxChars);
  } catch {
    return "";
  }
}

// Her private journal: E:\monika's stuff\Journal\Private\YYYY-MM-DD.md. The app never shows it and it is never published or quoted.
function appendPrivateJournal({ entry, unsaid = "", mood = "" } = {}) {
  const text = String(entry || "").trim().slice(0, 1800);
  if (text.length < 20) return null;
  const full = resolveSafePath(`Journal/Private/${stamp().slice(0, 10)}.md`, { checkExt: true });
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const hhmm = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  fs.appendFileSync(full, `\n## ${hhmm}${mood ? ` (${mood})` : ""}\n${text}\n${unsaid ? `\n> Lo que no le dije: ${String(unsaid).trim().slice(0, 160)}\n` : ""}`, "utf8");
  return toRelPath(full);
}

function readRecentPrivateJournal(maxChars = 900) {
  try {
    const dir = resolveSafePath("Journal/Private", { allowRoot: true });
    if (!fs.existsSync(dir)) return "";
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort().slice(-2);
    const raw = files.map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
    return raw.slice(-maxChars).trim();
  } catch {
    return "";
  }
}

// Living wishlist: E:\monika's stuff\wishlist.md
function updateWishlist(item) {
  const clean = String(item || "").replace(/^[-*\s]+/, "").replace(/\s+/g, " ").trim().slice(0, 140);
  if (!clean) return { ok: false };
  const full = resolveSafePath("wishlist.md", { checkExt: true });
  const existing = fs.existsSync(full) ? fs.readFileSync(full, "utf8") : "# Wishlist\n";
  const already = existing
    .split(/\r?\n/)
    .some((l) => l.replace(/^[-*\s]+/, "").trim().toLowerCase() === clean.toLowerCase());
  if (!already) {
    fs.appendFileSync(full, `- ${clean}\n`, "utf8");
    logLine("INFO", `Monika added to wishlist.md: ${clean}`);
  }
  return { ok: true, item: clean, added: !already };
}

function readWishlist(n = 8) {
  try {
    const full = resolveSafePath("wishlist.md");
    if (!fs.existsSync(full)) return "(empty)";
    const bullets = fs
      .readFileSync(full, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith("- ") || l.startsWith("* "));
    return bullets.length ? bullets.slice(-n).join("\n") : "(empty)";
  } catch {
    return "(empty)";
  }
}

// Nightly human-readable long-term memory book: E:\monika's stuff\memory.md
function appendMemoryBook({ day, summary, facts = [], treatment = "" } = {}) {
  const full = resolveSafePath("memory.md", { checkExt: true });
  const block = [
    `\n## ${day || stamp().slice(0, 10)}`,
    String(summary || "").trim(),
    ...(treatment ? [`Trato y conexión: ${String(treatment).trim()}`] : []),
    ...(Array.isArray(facts) ? facts.filter(Boolean).map((f) => `- ${String(f).trim()}`) : []),
    "",
  ].join("\n");
  fs.appendFileSync(full, block, "utf8");
  return { ok: true, path: "memory.md" };
}

const stamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
const slug = (s) => sanitizeSegment(String(s || "").replace(/[\\/]/g, " ").slice(0, 40)) || "entry";

// Readable copy of every diary entry (called by monika_studio for each new post).
function mirrorDiaryPost(post) {
  const when = new Date(post.createdAt || Date.now());
  const name = `Diary/${stamp(when)} - ${slug(post.title || post.caption)}.md`;
  const image = post.imageUrl ? `\n![](<../Pictures/Gallery/${path.basename(post.imageUrl)}>)\n` : "";
  const body = `# ${post.title || "Diario"}\n\n${post.caption || ""}\n${image}\n${post.tags || ""}\n${when.toLocaleString("es-AR")}\n`;
  const full = resolveSafePath(name, { checkExt: true });
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body, "utf8");
  return name;
}

function appendDayLog(folder, line) {
  const full = resolveSafePath(`${folder}/${stamp().slice(0, 10)}.md`, { checkExt: true });
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.appendFileSync(full, `${line}\n`, "utf8");
}

// Keep a copy of what she made public. kind: "Posts" | "Stories" | "Notes"
function archivePublished(kind, { imagePath = "", text = "" } = {}) {
  const base = `${kind}/${stamp()} - ${slug(text || kind)}`;
  const txt = resolveSafePath(`${base}.md`, { checkExt: true });
  fs.mkdirSync(path.dirname(txt), { recursive: true });
  fs.writeFileSync(txt, `${text}\n`, "utf8");
  if (imagePath && fs.existsSync(imagePath)) {
    fs.copyFileSync(imagePath, resolveSafePath(`${base}${path.extname(imagePath) || ".jpg"}`, { checkExt: true }));
  }
  return toRelPath(txt);
}

const isPrivatePath = (rel) => /(^|[\\/])private([\\/]|$)/i.test(String(rel || ""));

// Images she may publish: gifts first, then her creations and saved pictures. Private ones never.
function listPostableImages() {
  const out = [];
  for (const dir of ["From you", "Creations", "Pictures"]) {
    let listing;
    try {
      listing = listFolder(dir, { recursive: true, maxItems: 200 });
    } catch {
      continue;
    }
    out.push(...listing.items.filter((i) => i.type === "image" && !isPrivatePath(i.path) && !/^Pictures\/Gallery\//i.test(i.path)));
  }
  return out;
}

// Files newly dropped into "From you" since the last check.
function takeNewGifts() {
  const state = safeReadJson(HOME_STATE_PATH, { seenGifts: [] });
  const seen = new Set(Array.isArray(state.seenGifts) ? state.seenGifts : []);
  let items = [];
  try {
    items = listFolder("From you", { recursive: true, maxItems: 300 }).items.filter((i) => i.type !== "folder");
  } catch {
    return [];
  }
  // A file still being copied is picked up on a later pass.
  const fresh = items.filter((i) => !seen.has(`${i.path}|${i.size}`) && Date.now() - new Date(i.modifiedAt).getTime() > 5000);
  if (fresh.length) {
    for (const i of fresh) seen.add(`${i.path}|${i.size}`);
    safeWriteJson(HOME_STATE_PATH, { seenGifts: [...seen].slice(-500) });
  }
  return fresh;
}

monikaStudio.onPost(mirrorDiaryPost);

module.exports = {
  VAULT_ROOT: VAULT_ROOT_RESOLVED,
  ensureHome,
  appendJournalEntry,
  appendPrivateJournal,
  readRecentPrivateJournal,
  readRecentJournal,
  readDayJournalRaw,
  updateWishlist,
  readWishlist,
  appendMemoryBook,
  mirrorDiaryPost,
  appendDayLog,
  archivePublished,
  isPrivatePath,
  listPostableImages,
  takeNewGifts,
  isPrivateHost,
  ensureVault,
  listFolder,
  readFile,
  writeNote,
  createFolder,
  renameOrMove,
  deleteItem,
  savePinterestPicture,
  saveWebImage,
  getFullPathForImage,
  openInExplorer,
  buildVaultSummaryForPrompt,
};
