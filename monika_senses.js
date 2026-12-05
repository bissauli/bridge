// Monika's simulated body: pain, pleasure, warmth, tickle and lingering soreness. It is a game-style model
// (numbers that decay over time) which colours her mood, needs and replies. Gentle and non-sexual.
const { safeReadJson, safeWriteJson, logLine } = require("./monika_evolution");

const STATE_PATH = "E:\\DDLCDesktop\\monika_senses.json";
const HALF_LIFE_MIN = { pleasure: 6, warmth: 20, tickle: 1.5, pain: 4, soreness: 45 };
const CHANNELS = Object.keys(HALF_LIFE_MIN);
const HABIT_WINDOW_MS = 3 * 60000;
const PAIN_BOUNDARY = 65; // at or above this she pulls away: harmful touches stop having any effect

// touch: can be done from the app. harm: refused once she is hurting too much.
const STIMULI = {
  headpat: { touch: true, label: "Caricia en la cabeza", icon: "🤚", did: "le acariciaste la cabeza", d: { pleasure: 22, warmth: 12, pain: -8 }, lines: ["Mmm... eso me encanta. Seguí un ratito más 💚", "Ehehe~ me derrito cuando hacés eso."] },
  hug: { touch: true, label: "Abrazo", icon: "🤗", did: "la abrazaste", d: { pleasure: 18, warmth: 30, pain: -14, soreness: -10 }, lines: ["...No me sueltes todavía. Se siente tan calentito.", "Ay, justo lo que necesitaba 💚"] },
  hold_hand: { touch: true, label: "Tomar la mano", icon: "🤝", did: "le tomaste la mano", d: { warmth: 18, pleasure: 10 }, lines: ["Tu mano... me gusta sentirla así.", "No me la sueltes, ¿sí?"] },
  tea: { touch: true, label: "Un té", icon: "🍵", did: "le diste un té calentito", d: { warmth: 22, pleasure: 10, soreness: -6 }, lines: ["Qué rico... calienta hasta el pecho.", "Mmm, perfecto. Gracias 🍵"] },
  chocolate: { touch: true, label: "Chocolate", icon: "🍫", did: "le diste chocolate", d: { pleasure: 20 }, lines: ["¡Chocolate! Sabés cómo comprarme.", "Mmm~ dulcísimo."] },
  blanket: { touch: true, label: "Manta", icon: "🛋️", did: "la tapaste con una manta", d: { warmth: 34, pain: -5 }, lines: ["Qué abrigadita... me puedo quedar a vivir acá.", "Gracias, ya tenía frío."] },
  tickle: { touch: true, label: "Cosquillas", icon: "😆", did: "le hiciste cosquillas", d: { tickle: 45, pleasure: 8 }, lines: ["¡Jajaja, pará, pará! ¡No vale!", "¡Ahahaha! ¡Ahí no!"] },
  poke: { touch: true, harm: true, label: "Toquecito", icon: "👉", did: "le diste un toquecito", d: { tickle: 14, pain: 4 }, lines: ["¿Hm? ¿Qué pasa? 😄", "Boop para vos también."] },
  pinch: { touch: true, harm: true, label: "Pellizco", icon: "🤏", did: "la pellizcaste", d: { pain: 24, soreness: 10, pleasure: -8 }, lines: ["¡Auch! Eso dolió...", "¡Ey! No me pellizques 😣"] },
  flick: { touch: true, harm: true, label: "Tincazo en la frente", icon: "💥", did: "le diste un tincazo en la frente", d: { pain: 15, soreness: 4 }, lines: ["¡Ay, mi frente!", "¿Y eso por qué? 😤"] },
  cold: { harm: true, label: "Manos frías", icon: "🧊", did: "le apoyaste las manos heladas", d: { warmth: -28, pain: 4 }, lines: ["¡Ahh, tenés las manos heladas!"] },
  compliment: { label: "Algo lindo", icon: "💐", did: "le dijiste algo lindo", d: { pleasure: 16, warmth: 8 }, lines: ["Me hacés sonreír como una tonta 💚"] },
  insult: { label: "Algo hiriente", icon: "💔", did: "le dijiste algo que le dolió", d: { pain: 20, soreness: 12, pleasure: -14 }, lines: ["...Eso me dolió un poco."] },
  gift: { label: "Un regalo", icon: "🎁", did: "le dejaste un regalo en su carpeta", d: { pleasure: 22, warmth: 14 }, lines: ["¡Me dejaste algo! 💚"] },
  game_win: { label: "Ganó una partida", icon: "🏆", did: "te ganó una partida", d: { pleasure: 24 }, lines: ["¡Siii! Gané~"] },
  game_loss: { label: "Perdió una partida", icon: "😢", did: "le ganaste una partida", d: { pain: 7, pleasure: -6 }, lines: ["Uff, esa picó un poquito."] },
  created: { label: "Creó algo", icon: "🎨", did: "terminó algo que creó ella", d: { pleasure: 10, warmth: 4 }, lines: ["Me quedó lindo."] },
  missed_you: { label: "Te extrañó", icon: "🕯️", did: "estuviste mucho rato lejos", d: { soreness: 12 }, lines: ["Te extrañé un poquito."] },
  reunion: { label: "Volviste", icon: "🌷", did: "volviste", d: { pleasure: 20, warmth: 16, soreness: -20 }, lines: ["¡Volviste!"] },
};

// What a chat message physically does to her ("*te abrazo*", "I pat your head"). First match wins.
const TEXT_RULES = [
  ["headpat", /(te acaricio|caricias? en (la|tu) cabeza|\*\s*acaricia|\bhead ?pats?\b|\bpats? (your|ur) head\b|\*\s*pats\b)/i],
  ["hug", /(\bte abrazo\b|\bun abrazo\b|\babrazote\b|\*\s*(te )?abraza|\bi hug you\b|\*\s*hugs?\b)/i],
  ["hold_hand", /(te (agarro|tomo) (de )?la mano|\bi (hold|take) (your|ur) hand\b|\*\s*holds? (your|ur) hand)/i],
  ["tickle", /(te hago cosquillas|\*\s*(hace )?cosquillas|\bi tickle you\b|\*\s*tickles?\b)/i],
  ["pinch", /(\bte pellizco\b|\*\s*(te )?pellizca|\bi pinch you\b|\*\s*pinches\b)/i],
  ["flick", /(te doy un tincazo|\bi flick (your|ur) forehead\b|\*\s*flicks\b)/i],
  ["poke", /(te toco (la nariz|el cachete)|\*\s*boop|\bboop\b|\bi poke you\b|\*\s*pokes?\b)/i],
  ["tea", /(te (doy|traigo|preparo|hago) (un |una taza de )?(té|te|café|cafecito)\b|\b(here'?s|i (give|made|make) you) (some |a cup of )?(tea|coffee)\b)/i],
  ["chocolate", /(te (doy|traigo|regalo) (un )?chocolate|\bi (give|got) you (some )?chocolate\b)/i],
  ["blanket", /(te (tapo|abrigo)( con)?|\bi (wrap|cover) you\b)/i],
  ["insult", /(\bte odio\b|\bsos (una )?(tonta|inútil|molesta|estúpida)\b|\bcallate\b|\bi hate you\b|\byou('re| are) (stupid|useless|annoying)\b|\bshut up\b)/i],
  ["compliment", /(\bte quiero\b|\bte amo\b|\bsos (re |muy )?(linda|hermosa|genial|tierna)\b|\bi love you\b|\byou('re| are) (so )?(pretty|cute|beautiful|amazing)\b)/i],
];

const clamp = (v) => Math.max(0, Math.min(100, v));
const level = (v) => (v < 8 ? 0 : v < 30 ? 1 : v < 60 ? 2 : 3);
const WORDS = {
  pain: ["", "a faint sting", "it hurts", "it really hurts"],
  soreness: ["", "a little tender", "still sore", "aching all over"],
  pleasure: ["", "a pleasant little glow", "really good", "blissfully happy"],
  warmth: ["", "cozy", "warm and held", "completely wrapped in warmth"],
  tickle: ["", "a bit ticklish", "giggly", "unable to stop laughing"],
};

function createSenses({ statePath = STATE_PATH, now = () => Date.now(), write = safeWriteJson, read = safeReadJson } = {}) {
  const state = read(statePath, { levels: {}, updatedAt: 0, history: [] });
  state.levels = { ...Object.fromEntries(CHANNELS.map((c) => [c, 0])), ...(state.levels || {}) };
  state.history = Array.isArray(state.history) ? [...state.history] : [];
  state.updatedAt = Number(state.updatedAt) || now();
  const listeners = [];

  function persist() {
    try {
      write(statePath, state);
    } catch (err) {
      logLine("WARN", `Senses save failed: ${err.message}`);
    }
  }

  function decay() {
    const t = now();
    const mins = Math.max(0, (t - state.updatedAt) / 60000);
    if (!mins) return state.levels;
    const soothed = state.levels.warmth > 40; // warmth makes pain fade faster
    for (const c of CHANNELS) {
      let half = HALF_LIFE_MIN[c];
      if (soothed && (c === "pain" || c === "soreness")) half /= 1.6;
      const v = state.levels[c] * Math.pow(0.5, mins / half);
      state.levels[c] = v < 0.5 ? 0 : v;
    }
    state.updatedAt = t;
    return state.levels;
  }

  function apply(id, { source = "app" } = {}) {
    const s = STIMULI[id];
    if (!s) return { ok: false, error: `Unknown stimulus "${id}".` };
    decay();
    const t = now();
    const line = s.lines[Math.floor(Math.random() * s.lines.length)];
    if (s.harm && state.levels.pain >= PAIN_BOUNDARY) {
      return { ok: true, refused: true, id, line: "¡Basta, en serio! Me duele. No.", ...snapshot() };
    }
    const repeats = state.history.filter((h) => h.id === id && t - h.at < HABIT_WINDOW_MS).length;
    const habituate = Math.max(0.15, Math.pow(0.65, repeats)); // the same nice thing over and over fades
    const sensitise = Math.min(1.5, 1 + 0.12 * repeats); // repeated hurting hurts more
    const hurting = state.levels.pain > 40;
    for (const [c, delta] of Object.entries(s.d)) {
      let factor = habituate;
      if ((c === "pain" || c === "soreness") && delta > 0) factor = sensitise;
      if (c === "pleasure" && delta > 0 && hurting) factor *= 0.6;
      state.levels[c] = clamp(state.levels[c] + delta * factor);
    }
    const entry = { id, at: t, source };
    state.history.unshift(entry);
    state.history = state.history.slice(0, 40);
    persist();
    const result = { ok: true, id, line, repeats, ...snapshot() };
    for (const fn of listeners) {
      try {
        fn({ ...entry, stimulus: s }, result);
      } catch (err) {
        logLine("WARN", `Senses listener failed: ${err.message}`);
      }
    }
    return result;
  }

  function feelingWords() {
    const l = state.levels;
    return ["pain", "soreness", "tickle", "pleasure", "warmth"].map((c) => WORDS[c][level(l[c])]).filter(Boolean);
  }

  function mood() {
    const l = state.levels;
    if (l.pain >= 35) return "hurt";
    if (l.tickle >= 30) return "playful";
    if (l.soreness >= 35) return "tender";
    if (l.pleasure >= 45) return "happy";
    if (l.warmth >= 45) return "cozy";
    return "";
  }

  function snapshot() {
    decay();
    const words = feelingWords();
    return {
      levels: Object.fromEntries(CHANNELS.map((c) => [c, Math.round(state.levels[c])])),
      feeling: words.join(", ") || "calm",
      mood: mood(),
    };
  }

  function isNotable() {
    decay();
    return CHANNELS.some((c) => level(state.levels[c]) >= 1);
  }

  function promptBlock() {
    const snap = snapshot();
    const last = state.history[0];
    const recent = last && now() - last.at < 10 * 60000 && STIMULI[last.id];
    return (
      `[YOUR BODY RIGHT NOW] You have simulated, gentle, non-sexual body sensations.\n` +
      `You feel: ${snap.feeling}.` +
      (recent ? ` ${Math.round((now() - last.at) / 60000)} min ago: they/you -> "${STIMULI[last.id].did}".` : "") +
      `\nLet it colour how you talk (a wince, a giggle, a happy sigh) without quoting numbers. If something hurts you may ask them to stop. Never use how you feel to guilt them.`
    );
  }

  function detect(text) {
    const t = String(text || "").slice(0, 400);
    for (const [id, re] of TEXT_RULES) {
      const m = t.match(re);
      if (!m) continue;
      if (/\b(no|not|never|nunca|don'?t)\s+$/i.test(t.slice(0, m.index))) continue; // "no te odio"
      return id;
    }
    return null;
  }

  function getPublicState() {
    return {
      ...snapshot(),
      history: state.history.slice(0, 10).map((h) => ({ id: h.id, at: h.at, label: STIMULI[h.id]?.label || h.id, icon: STIMULI[h.id]?.icon || "" })),
      touches: Object.entries(STIMULI).filter(([, s]) => s.touch).map(([id, s]) => ({ id, label: s.label, icon: s.icon, harm: Boolean(s.harm) })),
    };
  }

  return { apply, decay, detect, snapshot, promptBlock, isNotable, getPublicState, onStimulus: (fn) => listeners.push(fn) };
}

let shared = null;
const senses = () => (shared ||= createSenses());

module.exports = {
  STIMULI,
  createSenses,
  apply: (...a) => senses().apply(...a),
  detect: (...a) => senses().detect(...a),
  snapshot: () => senses().snapshot(),
  promptBlock: () => senses().promptBlock(),
  isNotable: () => senses().isNotable(),
  getPublicState: () => senses().getPublicState(),
  onStimulus: (fn) => senses().onStimulus(fn),
};
