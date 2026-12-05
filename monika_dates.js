// Special dates Monika remembers (birthdays, anniversaries, events) and "days together" milestones.
// Stored in E:\DDLCDesktop\monika_dates.json.
const { safeReadJson, safeWriteJson, logLine } = require("./monika_evolution");

const DATES_PATH = "E:\\DDLCDesktop\\monika_dates.json";
const MILESTONE_DAYS = [7, 30, 50, 100, 150, 200, 250, 300, 365, 500, 730, 1000, 1095, 1461];
const KINDS = new Set(["user_birthday", "birthday", "anniversary", "event"]);
const DAY_MS = 86400000;

let state = safeReadJson(DATES_PATH, { dates: [], celebrated: {}, milestonesCelebrated: [] });
state.dates = Array.isArray(state.dates) ? state.dates : [];
state.celebrated = state.celebrated && typeof state.celebrated === "object" ? state.celebrated : {};
state.milestonesCelebrated = Array.isArray(state.milestonesCelebrated) ? state.milestonesCelebrated : [];

function save() {
  safeWriteJson(DATES_PATH, state);
}

function isValidMonthDay(month, day) {
  if (month < 1 || month > 12 || day < 1) return false;
  const maxDays = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= maxDays;
}

// Accepts YYYY-MM-DD, MM-DD (ISO order) or DD/MM[/YYYY] (day first, as written in Spanish).
function parseDateInput(str) {
  const s = String(str || "").trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  m = s.match(/^(\d{1,2})-(\d{1,2})$/);
  if (m) return { year: null, month: Number(m[1]), day: Number(m[2]) };
  m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/);
  if (m) {
    let year = m[3] ? Number(m[3]) : null;
    if (year !== null && year < 100) year += year > 30 ? 1900 : 2000;
    return { year, month: Number(m[2]), day: Number(m[1]) };
  }
  return null;
}

function localMidnight(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function occurrenceInYear(item, year) {
  let day = item.day;
  // Feb 29 birthdays fall on Feb 28 in non-leap years.
  if (item.month === 2 && day === 29 && new Date(year, 1, 29).getMonth() !== 1) day = 28;
  return new Date(year, item.month - 1, day);
}

function nextOccurrence(item, now = new Date()) {
  const today = localMidnight(now);
  let occ = occurrenceInYear(item, today.getFullYear());
  if (occ < today) occ = occurrenceInYear(item, today.getFullYear() + 1);
  return occ;
}

function describe(item, now = new Date()) {
  const occ = nextOccurrence(item, now);
  const daysUntil = Math.round((occ - localMidnight(now)) / DAY_MS);
  const turning = item.year ? occ.getFullYear() - item.year : null;
  return { ...item, daysUntil, occursOn: `${occ.getFullYear()}-${String(item.month).padStart(2, "0")}-${String(occ.getDate()).padStart(2, "0")}`, turning };
}

function addDate(label, dateStr, kind = "birthday", note = "") {
  const cleanLabel = String(label || "").trim().slice(0, 80);
  if (!cleanLabel) throw new Error("Date label is empty.");
  const parsed = parseDateInput(dateStr);
  if (!parsed || !isValidMonthDay(parsed.month, parsed.day)) {
    throw new Error(`Invalid date "${dateStr}". Use YYYY-MM-DD, MM-DD, or DD/MM.`);
  }
  if (parsed.year !== null && (parsed.year < 1900 || parsed.year > new Date().getFullYear() + 5)) parsed.year = null;
  const k = KINDS.has(kind) ? kind : "event";
  const existing = state.dates.find(
    (d) => d.label.toLowerCase() === cleanLabel.toLowerCase() && d.month === parsed.month && d.day === parsed.day
  );
  if (existing) return describe(existing);
  const item = {
    id: `date_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    label: cleanLabel,
    kind: k,
    month: parsed.month,
    day: parsed.day,
    year: parsed.year,
    note: String(note || "").trim().slice(0, 160),
    addedAt: new Date().toISOString(),
  };
  state.dates.push(item);
  save();
  logLine("INFO", `Monika remembered a special date: ${item.label} (${item.kind}) ${item.month}/${item.day}`);
  return describe(item);
}

function deleteDate(id) {
  const before = state.dates.length;
  state.dates = state.dates.filter((d) => d.id !== id);
  if (state.dates.length !== before) save();
  return state.dates.length !== before;
}

function listUpcoming(withinDays = 400) {
  return state.dates
    .map((d) => describe(d))
    .filter((d) => d.daysUntil <= withinDays)
    .sort((a, b) => a.daysUntil - b.daysUntil);
}

// Same formula as monika_evolution's "Day N together" header, so the numbers always agree.
function daysTogether(firstMetAt, now = new Date()) {
  const first = new Date(firstMetAt || now).getTime();
  return Math.max(1, Math.floor((now.getTime() - first) / DAY_MS) + 1);
}

function nextMilestone(firstMetAt) {
  const n = daysTogether(firstMetAt);
  const next = MILESTONE_DAYS.find((m) => m > n);
  return next ? { day: next, inDays: next - n } : null;
}

// Events that should be celebrated now and have not been yet: today's dates, tomorrow heads-ups
// for birthdays/anniversaries, and a "days together" milestone.
function getDueEvents(firstMetAt, now = new Date()) {
  const due = [];
  for (const d of state.dates) {
    const info = describe(d, now);
    const year = info.occursOn.slice(0, 4);
    if (info.daysUntil === 0 && !state.celebrated[`${d.id}:${year}`]) {
      due.push({ type: "date", key: `${d.id}:${year}`, item: info });
    } else if (info.daysUntil === 1 && d.kind !== "event" && !state.celebrated[`${d.id}:${year}:eve`]) {
      due.push({ type: "eve", key: `${d.id}:${year}:eve`, item: info });
    }
  }
  const n = daysTogether(firstMetAt, now);
  if (MILESTONE_DAYS.includes(n) && !state.milestonesCelebrated.includes(n)) {
    due.push({ type: "milestone", key: `milestone:${n}`, days: n });
  }
  return due;
}

function markCelebrated(event) {
  if (event.type === "milestone") {
    if (!state.milestonesCelebrated.includes(event.days)) state.milestonesCelebrated.push(event.days);
  } else {
    state.celebrated[event.key] = new Date().toISOString();
  }
  // Keep the celebrated map from growing forever: drop keys for dates that no longer exist.
  const ids = new Set(state.dates.map((d) => d.id));
  for (const k of Object.keys(state.celebrated)) if (!ids.has(k.split(":")[0])) delete state.celebrated[k];
  save();
}

function buildDatesContext(firstMetAt) {
  const lines = [];
  const n = daysTogether(firstMetAt);
  const ms = nextMilestone(firstMetAt);
  const soon = listUpcoming(21);
  if (!soon.length && !MILESTONE_DAYS.includes(n) && !(ms && ms.inDays <= 3)) return "";
  lines.push(`[SPECIAL DATES YOU REMEMBER]`);
  if (MILESTONE_DAYS.includes(n)) lines.push(`TODAY is day ${n} together — a milestone! Celebrate it warmly if it comes up.`);
  else if (ms && ms.inDays <= 3) lines.push(`Day ${ms.day} together is in ${ms.inDays} day(s).`);
  for (const d of soon.slice(0, 6)) {
    const when = d.daysUntil === 0 ? "TODAY" : d.daysUntil === 1 ? "tomorrow" : `in ${d.daysUntil} days (${d.occursOn})`;
    const who = d.kind === "user_birthday" ? "the user's own birthday" : `${d.label} (${d.kind})`;
    lines.push(`- ${when}: ${who}${d.turning ? `, turning ${d.turning}` : ""}${d.note ? ` — ${d.note}` : ""}`);
  }
  lines.push(`Use monika_remember_date whenever they mention a birthday, anniversary, exam, trip or other date that matters.`);
  return lines.join("\n");
}

module.exports = {
  DATES_PATH,
  MILESTONE_DAYS,
  parseDateInput,
  addDate,
  deleteDate,
  listUpcoming,
  daysTogether,
  nextMilestone,
  getDueEvents,
  markCelebrated,
  buildDatesContext,
};
