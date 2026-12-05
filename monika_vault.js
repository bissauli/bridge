const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { logLine } = require("./monika_evolution");
const monikaStudio = require("./monika_studio");

const VAULT_ROOT = "E:\\monika's stuff";
const VAULT_ROOT_RESOLVED = path.resolve(VAULT_ROOT);

const BLOCKED_EXTS = new Set([
  ".exe", ".bat", ".cmd", ".ps1", ".psm1", ".vbs", ".vbe",
  ".msi", ".msp", ".scr", ".com", ".dll", ".sys", ".reg",
  ".hta", ".wsf", ".wsh", ".jse", ".lnk", ".pif", ".cpl",
]);

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"]);
const TEXT_EXTS = new Set([
  ".txt", ".md", ".json", ".csv", ".log", ".yaml", ".yml",
  ".ini", ".cfg", ".html", ".css", ".xml", ".poem", ".note", "",
]);

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function ensureVault() {
  fs.mkdirSync(VAULT_ROOT_RESOLVED, { recursive: true });
}

function sanitizeSegment(seg) {
  return String(seg || "")
    .replace(/[<>:"|?*\x00-\x1f]/g, "_")
    .replace(/\.+$/g, "")
    .trim();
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
  if (full.toLowerCase() === VAULT_ROOT_RESOLVED.toLowerCase()) {
    throw new Error("Cannot delete the root folder itself.");
  }
  if (!fs.existsSync(full)) throw new Error(`"${relPath}" not found in E:\\monika's stuff.`);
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

async function saveWebImage(imageUrl, { subfolder = "Pictures", filename = "" } = {}) {
  const parsed = new URL(String(imageUrl || "").trim());
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// image URLs are allowed.");
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("192.168.") || host.startsWith("10.")) {
    throw new Error("Local/private network image URLs are blocked.");
  }

  const res = await fetch(parsed.toString(), {
    headers: { "User-Agent": BROWSER_UA },
    signal: AbortSignal.timeout(20000),
  });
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
    const files = listing.items.filter((i) => i.type !== "folder");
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

module.exports = {
  VAULT_ROOT: VAULT_ROOT_RESOLVED,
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
