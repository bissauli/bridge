// Official Instagram API with Instagram Login (graph.instagram.com), for HER professional account.
const API_HOST = "https://graph.instagram.com";
const API_BASE = `${API_HOST}/v27.0`;
const REFRESH_AFTER_MS = 7 * 24 * 3600 * 1000;

const blank = () => ({ userId: "", accessToken: "", username: "", accountType: "", connected: false, lastError: "" });
let config = blank();
let ownerThread = null; // { username, id }: the owner's Instagram-scoped ID

async function request(url, opts = {}) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(30000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data?.error?.message || `Instagram API HTTP ${res.status}`);
  return data;
}

function apiGet(pathname, params = {}) {
  return request(`${API_BASE}${pathname}?${new URLSearchParams({ ...params, access_token: config.accessToken })}`);
}

function apiPost(pathname, body) {
  return request(`${API_BASE}${pathname}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const normUser = (u) => String(u || "").replace(/^@/, "").trim().toLowerCase();

function requireConnected() {
  if (!config.connected) throw new Error("Instagram API is not connected. Run: node ig-connect.js");
}

// ownerUsername: the owner's handle. A token for that account is refused, so she can never post as them.
async function connect(accessToken, ownerUsername) {
  const token = String(accessToken || "").trim();
  if (!token) throw new Error("Instagram access token is required.");
  if (!normUser(ownerUsername)) throw new Error("Set your own @username in the app first (it must differ from hers).");
  config = { ...blank(), accessToken: token };
  ownerThread = null;
  try {
    const me = await apiGet("/me", { fields: "user_id,username,account_type" });
    if (normUser(me.username) === normUser(ownerUsername)) {
      throw new Error("That token belongs to your own account. Generate it for Monika's account.");
    }
    if (!me.user_id) throw new Error("Instagram did not return the account ID.");
    config = { userId: String(me.user_id), accessToken: token, username: me.username || "", accountType: me.account_type || "", connected: true, lastError: "" };
    return getStatus();
  } catch (err) {
    config = { ...blank(), lastError: err.message };
    throw err;
  }
}

function disconnect() {
  config = blank();
  ownerThread = null;
  return getStatus();
}

// Long-lived tokens last 60 days and can be refreshed once they are 24 h old.
// Returns the new token, or "" when no refresh is due.
async function refreshIfDue(refreshedAt) {
  if (!config.connected || Date.now() - (Number(refreshedAt) || 0) < REFRESH_AFTER_MS) return "";
  const params = new URLSearchParams({ grant_type: "ig_refresh_token", access_token: config.accessToken });
  const data = await request(`${API_HOST}/refresh_access_token?${params}`);
  if (!data.access_token) throw new Error("Instagram did not return a refreshed token.");
  config.accessToken = data.access_token;
  return data.access_token;
}

// Meta downloads the picture itself, and only accepts JPEG.
function canPublishUrl(url) {
  return /^https:\/\/[^?#]+\.jpe?g([?#]|$)/i.test(String(url || ""));
}

async function publishPhoto({ imageUrl, caption = "" }) {
  requireConnected();
  const url = String(imageUrl || "").trim();
  if (!canPublishUrl(url)) throw new Error("The Instagram API needs a public https:// JPEG URL.");

  const container = await apiPost(`/${config.userId}/media`, { image_url: url, caption: String(caption || "").slice(0, 2200) });
  if (!container.id) throw new Error("Instagram did not return a media container ID.");

  let status = "";
  for (let i = 0; i < 30; i++) {
    status = (await apiGet(`/${container.id}`, { fields: "status_code" })).status_code;
    if (status !== "IN_PROGRESS") break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  if (status !== "FINISHED") throw new Error(`Instagram did not finish the picture (status ${status || "unknown"}).`);

  const published = await apiPost(`/${config.userId}/media_publish`, { creation_id: container.id });
  return { ok: true, mediaId: published.id, creationId: container.id, username: config.username };
}

// The API can only answer someone who wrote to her first, within the last 24 h.
// Callers must pass the configured owner handle, never a name chosen by the model.
async function sendOwnerDm(ownerUsername, text) {
  requireConnected();
  const owner = normUser(ownerUsername);
  if (!owner) throw new Error("Owner @username is not set.");
  const message = String(text || "").trim();
  if (!message) throw new Error("Empty message.");
  if (Buffer.byteLength(message, "utf8") > 1000) throw new Error("Message is over Instagram's 1000-byte limit.");

  if (ownerThread?.username !== owner) {
    const data = await apiGet("/me/conversations", { platform: "instagram", fields: "participants" });
    const person = (data.data || [])
      .flatMap((c) => c.participants?.data || [])
      .find((p) => normUser(p.username) === owner);
    if (!person?.id) throw new Error(`No conversation with @${owner} yet. Send her a message from that account first.`);
    ownerThread = { username: owner, id: person.id };
  }
  const out = await apiPost(`/${config.userId}/messages`, { recipient: { id: ownerThread.id }, message: { text: message } });
  return { ok: true, to: owner, messageId: out.message_id };
}

function getStatus() {
  return {
    connected: config.connected,
    userId: config.userId,
    username: config.username,
    accountType: config.accountType,
    hasToken: Boolean(config.accessToken),
    lastError: config.lastError,
  };
}

module.exports = { connect, disconnect, refreshIfDue, canPublishUrl, publishPhoto, sendOwnerDm, getStatus };
