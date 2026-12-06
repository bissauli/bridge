// Offline "tools": when Monika answers with the local model (Ollama has no function calling here), simple
// requests in Spanish or English are recognised by pattern and run directly, then she just confirms them.
// Returns { tool, args, label } or null. Pure function, no side effects.

// Media commands must START the message (after "monika,", "che", "porfa"...), so chatting about music never triggers them.
const MEDIA = [
  [/^(paus[aá](?:la|lo)?|pause|par[aá] (la|el) (m[uú]sica|tema|canci[oó]n)|stop (the )?music)(?=$|[\s,.!?])/i, "play_pause", "pausar la música"],
  [/^(dale play|pon[eé] play|play|reanud[aá]|resume)(?=$|[\s,.!?])/i, "play_pause", "reanudar la música"],
  [/^((pas[aá]|salte[aá]|siguiente)( (la|de|el))? (canci[oó]n|tema)|siguiente|next( song| track)?|skip( (this|the) song)?)(?=$|[\s,.!?])/i, "next", "siguiente canción"],
  [/^((pon[eé] |volv[eé] a )?(la |el )?(canci[oó]n|tema) anterior|anterior|previous( song| track)?)(?=$|[\s,.!?])/i, "prev", "canción anterior"],
  [/^(sub[ií](?:le)?( el| un poco el)? volumen|m[aá]s volumen|turn (it )?up|volume up)(?=$|[\s,.!?])/i, "vol_up", "subir el volumen"],
  [/^(baj[aá](?:le)?( el| un poco el)? volumen|menos volumen|turn (it )?down|volume down)(?=$|[\s,.!?])/i, "vol_down", "bajar el volumen"],
  [/^(silenci[aá](?:lo|la)?|mute[aá]?( the| el)?( sound| audio| sonido| pc| compu)?)\s*[.!]?\s*$/i, "mute", "silenciar"],
];

function cleanMessage(s) {
  return String(s || "")
    .replace(/^[\s,:;-]*(que|de|para|to|about|me)\s+/i, "")
    .replace(/^(que|de|to)\s+/i, "")
    .replace(/[\s,.!?¿¡]+$/g, "")
    .trim()
    .slice(0, 160);
}

function parseTimer(t) {
  if (!/\b(record[aá]me|recu[eé]rdame|avis[aá]me|av[ií]same|remind me|pon[eé](?:me)? (un |una )?(timer|alarma|recordatorio)|set (a )?(timer|reminder|alarm)|timer|alarma)\b/i.test(t)) return null;
  const rel = t.match(/\b(?:en|in|dentro de|within)\s+(\d+(?:[.,]\d+)?|un|una|media|half an?|an?)\s*(minutos?|mins?|m|horas?|hours?|hs?|h)\b/i);
  const abs = t.match(/\b(?:a las|at|para las)\s+(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|hs)?\b/i);
  let minutes = null;
  let atTime = "";
  let cut = "";
  if (rel) {
    let n = rel[1].toLowerCase();
    n = n === "un" || n === "una" || n === "a" || n === "an" ? 1 : n === "media" || n.startsWith("half") ? 0.5 : Number(n.replace(",", "."));
    const unit = rel[2].toLowerCase();
    minutes = /^h/.test(unit) ? n * 60 : n;
    if (/^media$/i.test(rel[1]) && /^h/.test(unit)) minutes = 30;
    cut = rel[0];
  } else if (abs) {
    let h = Number(abs[1]);
    const mi = Number(abs[2] || 0);
    const ap = (abs[3] || "").toLowerCase();
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    if (h > 23 || mi > 59) return null;
    atTime = `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
    cut = abs[0];
  } else return null;
  if (minutes !== null && (!Number.isFinite(minutes) || minutes <= 0)) return null;
  const rest = t
    .replace(cut, " ")
    .replace(/^.*?\b(record[aá]me|recu[eé]rdame|avis[aá]me|av[ií]same|remind me|timer|alarma|recordatorio|reminder|alarm)\b/i, "")
    .replace(/\s+/g, " ");
  const message = cleanMessage(rest) || "¡Tiempo!";
  return {
    tool: "monika_set_timer",
    args: atTime ? { minutes: 1, message, at_time: atTime } : { minutes, message },
    label: atTime ? `recordatorio a las ${atTime}: "${message}"` : `recordatorio en ${minutes} min: "${message}"`,
  };
}

function parseLocalIntent(text, { appNames = [] } = {}) {
  const t = String(text || "").trim();
  if (!t || t.length > 300 || t.startsWith("/")) return null;
  const cmd = t.replace(/^(?:\s*(?:monika|moni|che|hey|oye|porfa|por favor|please|plis|pls)\b[,!.\s]*)+/i, "").trim();

  const timer = parseTimer(t);
  if (timer) return timer;

  const cancel = t.match(/\b(cancel[aá]|sac[aá]|borr[aá]|cancel|remove)\s+(el |la |the |my )?(recordatorio|timer|alarma|reminder|alarm)\s*(de|del|for|about)?\s*(.*)$/i);
  if (cancel) {
    const query = cleanMessage(cancel[5]);
    if (query) return { tool: "monika_cancel_timer", args: { query }, label: `cancelar el recordatorio "${query}"` };
  }

  const todo =
    t.match(/\b(?:agreg[aá]|anot[aá]|sum[aá]|pon[eé])\s+(.+?)\s+(?:a|en)\s+(?:mis|la lista de|la lista|mi lista de)?\s*(?:tareas|pendientes|deberes|to-?dos?)\b/i) ||
    t.match(/\badd\s+(.+?)\s+to\s+(?:my\s+)?(?:to-?do(?:\s+list)?|tasks?|list)\b/i) ||
    t.match(/\b(?:anot[aá]me|agreg[aá] (?:una )?tarea|nueva tarea|add (?:a )?(?:todo|task))[:\s]+(.+)$/i);
  if (todo) {
    const title = cleanMessage(todo[1]);
    if (title) return { tool: "monika_add_todo", args: { title, category: "general" }, label: `agregar la tarea "${title}"` };
  }

  const remember = t.match(/^\s*(?:acordate|record[aá]|remember)\s+(?:que|that)\s+(.{4,})$/i);
  if (remember) {
    const fact = cleanMessage(remember[1]);
    if (fact) return { tool: "monika_remember", args: { fact, category: "personal" }, label: `recordar que ${fact}` };
  }

  const wiki =
    cmd.match(/^(?:estudi[aá](?:te)?|investig[aá](?:te)?|le[eé](?:te)?|busc[aá](?:te)?)\s+(?:en\s+wikipedia\s+)?(?:sobre|acerca de|algo de)?\s*(.+?)(?:\s+en\s+wikipedia)?$/i) ||
    cmd.match(/^(?:study|read|look up|search)\s+(?:on\s+wikipedia\s+)?(?:wikipedia\s+(?:for|about)\s+|about\s+)?(.+?)(?:\s+on\s+wikipedia)?$/i);
  if (wiki && /\bwikipedia\b|^(?:estudi[aá]|investig[aá]|study)\b/i.test(cmd)) {
    const topic = cleanMessage(wiki[1]);
    if (topic && topic.length >= 2) {
      return { tool: "monika_study_topic", args: { topic, source: "wikipedia" }, label: `estudiar "${topic}" en Wikipedia` };
    }
  }

  const social =
    cmd.match(/^(?:scroll(?:e[aá])?(?:r)?|mir[aá](?:te)?|scroll through)\s+(?:un rato\s+)?(?:en |por )?(instagram|insta|ig|tiktok|pinterest|reddit|youtube shorts|twitter)\b/i) ||
    cmd.match(/^(?:abr[ií](?:te|me)?|abre|open|entr[aá] (?:a|en))\s+(instagram|insta|ig|tiktok|reddit|twitter)\b/i);
  if (social) {
    const site = social[1].toLowerCase().replace(/\s+/g, "");
    const scroll = /^(scroll|mir)/i.test(cmd);
    return { tool: "monika_social_browse", args: { site, scroll }, label: `${scroll ? "scrollear" : "abrir"} ${site} en tu ventana` };
  }

  const open = cmd.match(/^(?:abr[ií](?:me)?|abre|open|lanz[aá]|launch)\s+(?:el |la |los |las |un |una |the |my |mi )?([a-z0-9 ]{2,24})/i);
  if (open) {
    const words = open[1].toLowerCase().trim().split(/\s+/);
    for (let n = Math.min(3, words.length); n >= 1; n--) {
      const key = words.slice(0, n).join("");
      if (appNames.includes(key) || ["ddlc", "monika", "ddlcdesktop"].includes(key)) {
        return { tool: "monika_open_app", args: { app: key }, label: `abrir ${words.slice(0, n).join(" ")}` };
      }
    }
  }

  for (const [re, action, label] of MEDIA) if (re.test(cmd)) return { tool: "monika_media_control", args: { action }, label };
  return null;
}

module.exports = { parseLocalIntent };
