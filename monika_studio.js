const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { safeReadJson, safeWriteJson, logLine } = require("./monika_evolution");

// Her pictures live in her own folder; the old location is still read for earlier files.
const GALLERY_DIR = "E:\\monika's stuff\\Pictures\\Gallery";
const LEGACY_GALLERY_DIR = "E:\\DDLCDesktop\\monika_gallery";
const DIARY_PATH = "E:\\DDLCDesktop\\monika_diary.json";
const PIN_HISTORY_PATH = "E:\\DDLCDesktop\\monika_pinterest_history.json";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

fs.mkdirSync(GALLERY_DIR, { recursive: true });

function loadDiary() {
  const data = safeReadJson(DIARY_PATH, { posts: [] });
  return Array.isArray(data) ? data : (Array.isArray(data.posts) ? data.posts : []);
}

function saveDiary(posts) {
  safeWriteJson(DIARY_PATH, { posts });
}

function listPosts() {
  return loadDiary();
}

function loadUsedPins() {
  const data = safeReadJson(PIN_HISTORY_PATH, { urls: [] });
  return Array.isArray(data.urls) ? data.urls : [];
}

function recordUsedPin(url) {
  const urls = loadUsedPins().filter((u) => u !== url);
  urls.unshift(url);
  safeWriteJson(PIN_HISTORY_PATH, { urls: urls.slice(0, 150) });
}

function extractPinUrls(html) {
  if (!html) return [];
  const normalized = html.replace(/\\u002f/gi, "/").replace(/\\\//g, "/");
  const matches = [
    ...normalized.matchAll(/https:\/\/i\.pinimg\.com\/(?:originals|1200x|736x|564x|474x)\/[a-zA-Z0-9_\/%-]+\.(?:jpg|jpeg|png|webp)/gi),
  ].map((m) => m[0]);
  return [...new Set(matches)].filter(
    (u) => !/\/(30x30|60x60|75x75|140x140|170x|236x)\b/i.test(u)
  );
}

function convertToJpegIfNeeded(srcPath, destJpgPath) {
  return new Promise((resolve) => {
    const pyCode = [
      "import sys",
      "from PIL import Image",
      "im = Image.open(sys.argv[1]).convert('RGB')",
      "im.save(sys.argv[2], 'JPEG', quality=90)",
    ].join("; ");
    execFile("py", ["-c", pyCode, srcPath, destJpgPath], { timeout: 12000, windowsHide: true }, (err) => {
      if (err || !fs.existsSync(destJpgPath)) return resolve(false);
      try { fs.unlinkSync(srcPath); } catch {}
      resolve(true);
    });
  });
}

async function searchPinterestCandidates(query) {
  const clean = String(query || "").trim();
  if (!clean) throw new Error("Pinterest search query is empty.");
  const qEnc = encodeURIComponent(clean);
  const candidates = [];

  const sources = [
    `https://www.bing.com/images/search?q=site:pinterest.com+${qEnc}&form=HDRSC3`,
    `https://www.pinterest.com/search/pins/?q=${qEnc}`,
    `https://www.bing.com/images/search?q=pinterest+${qEnc}+aesthetic&form=HDRSC3`,
  ];

  for (const url of sources) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": BROWSER_UA, "Accept-Language": "en-US,en;q=0.9,es;q=0.8" },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) continue;
      const html = await res.text();
      for (const pinUrl of extractPinUrls(html)) {
        if (!candidates.includes(pinUrl)) candidates.push(pinUrl);
      }
      if (candidates.length >= 10) break;
    } catch (err) {
      logLine("WARN", `Pinterest search source failed (${url.slice(0, 50)}): ${err.message}`);
    }
  }

  // Prefer JPG/PNG originals & 736x over webp so Instagram uploads cleanly
  candidates.sort((a, b) => {
    const score = (u) =>
      (/\.(?:jpe?g|png)$/i.test(u) ? 10 : 0) +
      (u.includes("/originals/") ? 4 : u.includes("/736x/") ? 3 : 1);
    return score(b) - score(a);
  });

  return candidates;
}

async function fetchPinterestImage(query) {
  const clean = String(query || "").trim();
  if (!clean) throw new Error("Pinterest query is empty.");

  const allCandidates = await searchPinterestCandidates(clean);
  if (!allCandidates.length) {
    throw new Error(`No Pinterest images found for "${clean}". Try simpler English keywords.`);
  }

  const used = new Set(loadUsedPins());
  const fresh = allCandidates.filter((u) => !used.has(u));
  const pool = fresh.length ? fresh : allCandidates;

  // Shuffle top 6 candidates slightly so Monika picks with variety
  const top = pool.slice(0, 6);
  for (let i = top.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [top[i], top[j]] = [top[j], top[i]];
  }
  const ordered = [...top, ...pool.slice(6)];

  for (const pinUrl of ordered.slice(0, 10)) {
    try {
      const imgRes = await fetch(pinUrl, {
        headers: { "User-Agent": BROWSER_UA, Referer: "https://www.pinterest.com/" },
        signal: AbortSignal.timeout(20000),
      });
      if (!imgRes.ok) continue;
      const contentType = (imgRes.headers.get("content-type") || "").toLowerCase();
      if (!contentType.startsWith("image/")) continue;

      const buf = Buffer.from(await imgRes.arrayBuffer());
      if (buf.length < 8000) continue; // Skip tiny icons/placeholders

      const ts = Date.now();
      const isWebp = contentType.includes("webp") || /\.webp$/i.test(pinUrl);
      const isPng = contentType.includes("png") || /\.png$/i.test(pinUrl);
      let filename = `pin_${ts}.${isWebp ? "webp" : isPng ? "png" : "jpg"}`;
      let fullPath = path.join(GALLERY_DIR, filename);
      fs.writeFileSync(fullPath, buf);

      if (isWebp) {
        const jpgName = `pin_${ts}.jpg`;
        const jpgPath = path.join(GALLERY_DIR, jpgName);
        const converted = await convertToJpegIfNeeded(fullPath, jpgPath);
        if (!converted) {
          try { fs.unlinkSync(fullPath); } catch {}
          continue;
        }
        filename = jpgName;
        fullPath = jpgPath;
      }

      recordUsedPin(pinUrl);
      logLine("INFO", `Fetched Pinterest image for "${clean}": ${pinUrl} -> ${filename}`);
      return {
        filename,
        fullPath,
        url: `/api/gallery/${filename}`,
        publicUrl: pinUrl,
        source: "pinterest",
        query: clean,
      };
    } catch (err) {
      logLine("WARN", `Pinterest download failed (${pinUrl}): ${err.message}`);
    }
  }

  throw new Error(`Could not download a usable Pinterest image for "${clean}".`);
}

let postHook = null;
function onPost(fn) {
  postHook = fn;
}

function createDiaryPost({ caption, imageFile = "", tags = "#Monika #DDLC", kind = "photo", title = "", sourceUrl = "" }) {
  const posts = loadDiary();
  const post = {
    id: `post_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    author: "monika_literatureclub",
    kind: String(kind || (imageFile ? "photo" : "thought")).trim(),
    title: String(title || "").trim(),
    caption: String(caption || "").trim(),
    imageUrl: imageFile ? `/api/gallery/${path.basename(imageFile)}` : "",
    sourceUrl: String(sourceUrl || "").trim(),
    tags: String(tags || "").trim(),
    likes: 1,
    comments: [],
    createdAt: new Date().toISOString(),
  };
  posts.unshift(post);
  if (posts.length > 200) posts.splice(200);
  saveDiary(posts);
  if (postHook) {
    try {
      postHook(post);
    } catch (err) {
      logLine("WARN", `Diary mirror failed: ${err.message}`);
    }
  }
  return post;
}

function createThoughtEntry({ title = "", body = "", kind = "thought", tags = "#Monika #Diario" }) {
  return createDiaryPost({
    title,
    caption: body,
    imageFile: "",
    tags,
    kind,
  });
}

function likePost(id) {
  const posts = loadDiary();
  const p = posts.find((x) => x.id === id);
  if (!p) throw new Error("Post not found.");
  p.likes = (p.likes || 0) + 1;
  saveDiary(posts);
  return p;
}

function commentPost(id, author, text) {
  const posts = loadDiary();
  const p = posts.find((x) => x.id === id);
  if (!p) throw new Error("Post not found.");
  p.comments = p.comments || [];
  p.comments.push({
    author: String(author || "you").trim(),
    text: String(text || "").trim(),
    at: new Date().toISOString(),
  });
  saveDiary(posts);
  return p;
}

function deletePost(id) {
  const posts = loadDiary();
  const next = posts.filter((x) => x.id !== id);
  saveDiary(next);
  return next.length !== posts.length;
}

function getGalleryFilePath(filename) {
  const safe = path.basename(String(filename || ""));
  return [GALLERY_DIR, LEGACY_GALLERY_DIR].map((d) => path.join(d, safe)).find((f) => fs.existsSync(f)) || null;
}

module.exports = {
  onPost,
  GALLERY_DIR,
  DIARY_PATH,
  listPosts,
  fetchPinterestImage,
  searchPinterestCandidates,
  createDiaryPost,
  createThoughtEntry,
  likePost,
  commentPost,
  deletePost,
  getGalleryFilePath,
};
