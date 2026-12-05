const API_BASE = "https://graph.instagram.com/v22.0";

let config = {
  userId: "",
  accessToken: "",
  username: "",
  connected: false,
  lastError: "",
};

async function igRequest(pathWithQuery, method = "GET", bodyParams = null) {
  const url = `${API_BASE}${pathWithQuery}`;
  const opts = { method, signal: AbortSignal.timeout(30000) };
  if (bodyParams) {
    opts.headers = { "Content-Type": "application/x-www-form-urlencoded" };
    opts.body = new URLSearchParams(bodyParams).toString();
  }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const msg = data?.error?.message || `Instagram API HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

async function connect(userId, accessToken) {
  const uid = String(userId || "").trim() || "me";
  const tok = String(accessToken || "").trim();
  if (!tok) throw new Error("Instagram Access Token is required.");

  try {
    const me = await igRequest(
      `/${encodeURIComponent(uid)}?fields=id,username&access_token=${encodeURIComponent(tok)}`
    );
    config = {
      userId: me.id || uid,
      accessToken: tok,
      username: me.username || "",
      connected: true,
      lastError: "",
    };
    return getStatus();
  } catch (err) {
    config.connected = false;
    config.lastError = err.message;
    throw err;
  }
}

function disconnect() {
  config = {
    userId: "",
    accessToken: "",
    username: "",
    connected: false,
    lastError: "",
  };
  return getStatus();
}

async function publishPhoto({ imageUrl, caption = "" }) {
  if (!config.connected || !config.accessToken || !config.userId) {
    throw new Error("Instagram API is not connected. Add your IG User ID and Access Token in the Control Panel first.");
  }
  const url = String(imageUrl || "").trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Instagram Graph API requires a public https:// image_url.");
  }

  // Step 1: Create media container
  const container = await igRequest(`/${encodeURIComponent(config.userId)}/media`, "POST", {
    image_url: url,
    caption: String(caption || "").slice(0, 2200),
    access_token: config.accessToken,
  });

  const creationId = container.id;
  if (!creationId) throw new Error("Instagram did not return a media creation ID.");

  // Brief wait for Meta to fetch the image
  await new Promise((r) => setTimeout(r, 3000));

  // Step 2: Publish container
  const published = await igRequest(`/${encodeURIComponent(config.userId)}/media_publish`, "POST", {
    creation_id: creationId,
    access_token: config.accessToken,
  });

  return {
    ok: true,
    mediaId: published.id,
    creationId,
    username: config.username,
  };
}

async function listRecentMedia(limit = 8) {
  if (!config.connected || !config.accessToken || !config.userId) {
    throw new Error("Instagram API is not connected.");
  }
  const data = await igRequest(
    `/${encodeURIComponent(config.userId)}/media?fields=id,caption,media_type,media_url,permalink,timestamp,like_count,comments_count&limit=${limit}&access_token=${encodeURIComponent(config.accessToken)}`
  );
  return data.data || [];
}

function getStatus() {
  return {
    connected: config.connected,
    userId: config.userId,
    username: config.username,
    hasToken: Boolean(config.accessToken),
    lastError: config.lastError,
  };
}

module.exports = {
  connect,
  disconnect,
  publishPhoto,
  listRecentMedia,
  getStatus,
};
