import { ARCHETYPE_NAMES } from "../facts.js";
import { identifyRecap } from "./cache.js";
import { NOTE_SCENES } from "./notes.js";

const PLACEHOLDER = /(?<![\p{L}\p{N}])\{([a-z][\w.-]*)\}(?![\p{L}\p{N}])/giu;
const SYMBOL_QUANTITY = /[\p{N}\p{Cf}%×‰‱⁄{}]/u;
const NON_ASCII_LETTER = /(?![A-Za-z])\p{L}/u;
const ROMAN_NUMERAL = /\b[IVXLCDM]{2,}\b/;
const SEPARATOR = "[\\s\\p{Pd}]*";
const spelled = (words) => words.split(" ").map((word) => [...word].join(SEPARATOR)).join("|");
const ONES = spelled("one two three four five six seven eight nine");
const TENS = spelled("twenty thirty forty fifty sixty seventy eighty ninety");
const ORDINALS = spelled("first second third fourth fifth sixth seventh eighth ninth");
const ENGLISH_NUMBERS = new RegExp(`\\b(?:${TENS})(?:${SEPARATOR}(?:${ONES}|${ORDINALS}))?s?\\b|\\b(?:${ONES}|${ORDINALS}|${spelled(
  "zero ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen hundred thousand million billion trillion dozen score tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth ninetieth",
)})s?\\b`, "iu");
const OTHER_NUMBERS = [
  "un une deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize dixsept dixhuit dixneuf vingt cent cents mille million millions",
  "ein eins eine zwei drei vier funf sechs sieben acht neun zehn elf zwolf dreizehn vierzehn funfzehn sechzehn siebzehn achtzehn neunzehn zwanzig hundert tausend million millionen",
  "un uno una dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciseis diecisiete dieciocho diecinueve veinte cien ciento mil millon millones",
  "un uno una due tre quattro cinque sei sette otto nove dieci undici dodici tredici quattordici quindici sedici diciassette diciotto diciannove venti cento mille mila milione milioni",
  "um uma dois duas tres quatro cinco seis sete oito nove dez onze doze treze catorze quatorze quinze dezasseis dezesseis dezassete dezessete dezoito dezanove dezenove vinte cem cento mil milhao milhoes",
];
const TRANSLATED_NUMBERS = new RegExp(`\\b(?:${spelled(OTHER_NUMBERS.join(" "))})\\b`, "iu");
const PERIOD = "(?:years?|months?|weeks?|days?|nights?|evenings?|hours?|minutes?|seconds?)";
const DURATION = new RegExp(`\\b(?:(?:an?|full|whole|entire|solid|long)[\\s\\p{Pd}]+${PERIOD}|long\\s+time|${PERIOD}[\\s\\p{Pd}]+(?:long|on\\s+end))\\b`, "iu");
const SEASONAL_FALL = /\b(?:the|this|last|next|early|late|since|during|through(?:out)?|into|until|by|after|before|in|over|come|from|for)\s+fall\b(?!\s+(?:in|of|from|to|by)\b)|\bfall\s+(?:season|months?|weather|brought|saw|was)\b/i;
const QUANTITY_WORDS = [
  ENGLISH_NUMBERS,
  TRANSLATED_NUMBERS,
  /\b(?:hundred|thousand|million|billion|trillion|dozen|score)ths?\b/i,
  /\b(?:quarters?|hal(?:f|ves)|percent(?:age)?|ratios?|fractions?|once|twice|thrice|doubl\w*|tripl\w*|quadrupl\w*|\w*fold|multipl(?:e|es|ied))\b/i,
  /\b(?:couples?|handfuls?|gross|pairs?|trios?|bunch(?:es)?|tons?|myriads?|single[-\s]+digits?|umpteen|countless|zillions?|few|many|several)\b/i,
  /\b(?:all|every|none|majority|most(?:ly)?|bulk|nearly|almost|each|other|daily|weekly|monthly|yearly|annually|nightly|weekends?)\b/i,
  /\b(?:midnight|noon|christmas|halloween|thanksgiving|easter|hanukkah|diwali|ramadan|holidays?|new year(?:'s)?|independence day|boxing day|valentine(?:'s)?)\b/i,
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i,
  /\b(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)s?\b/i,
  /\b(?:a\.?m|p\.?m|fortnights?|straight|in a row)\b/i,
  DURATION,
  /\b(?:around\s+the\s+clock|year[\s\p{Pd}]+round|(?:spring|summer|autumn|winter)(?:s|time)?)\b/iu,
  SEASONAL_FALL,
  /\b(?:hat[\s\p{Pd}]*tricks?|lone|solo|(?:army|fleet)\s+of)\b/iu,
];
const APPROXIMATION = "over|under|more\\s+than|fewer\\s+than|less\\s+than|at\\s+least|roughly|about|around";
const FACT_PREFIX = new RegExp(`\\b(?:${APPROXIMATION})[\\s\\p{P}]*$`, "iu");
const FACT_SUFFIX = new RegExp(`^[\\s\\p{P}]*(?:${APPROXIMATION}|or\\s+so|and\\s+counting|per|every|each|a|an|faster|slower|more|less|longer|shorter|higher|lower|prompts?|agents?|sessions?|${PERIOD}|percent(?:age)?|times|fold|commits?|tests?|files?|calls?|levels?|tokens?|points?|models?|messages?)\\b`, "iu");
const CORRECTION_CLAIM = /\bcorrect(?:ed|ing|ions?|s)\b|\b(?:to|you|they|we|would|could|should|must|did|had\s+to|have\s+to|needed\s+to)\s+correct\b|\bcorrect\s+(?:them|it|us|me|him|her|claude|codex|your\s+agents?|the\s+agents?)\b|\bpush(?:ed|es|ing)?[\s-]*back\b/i;
const UNSAFE_TEXT = /--|[*`#]|\p{Cc}|\bWYWO\b|https?:\/\/|(?:^|\s)(?:~?\/|[a-z]:\\)\S/u;

export function emptyInsights(tier, recap) {
  return { schema: 1, tier, recap, tagline: null, scenes: Object.fromEntries(NOTE_SCENES.map((id) => [id, null])), projectSummaries: [], insights: [], voices: null };
}

export function groundInsights(raw, pack, recap, identity = identifyRecap(recap)) {
  const projects = recap.projects ?? [];
  const names = new Set([...projects.map(({ label }) => label), recap.agentWork?.longestRun?.projectLabel].filter(Boolean));
  const shown = new Set((pack.projects ?? []).map(({ label }) => label));
  const shownRun = pack.agentWork.longestRun?.projectLabel;
  const withheld = [...names].filter((name) => name !== shownRun && !shown.has(name)).map(phrase);
  const projectLabels = [...names].map(phrase);
  const privateLabels = [...new Set([...names, ...projects.flatMap((p) => p.stack ?? [])])].map(phrase);
  function line(raw, max, scene = false) {
    const template = typeof raw === "string" ? raw : raw?.text;
    if (typeof template !== "string" || template.length > 512) return null;
    const literal = template.replace(PLACEHOLDER, " ");
    if (projectLabels.some((label) => label.test(literal))) return null;
    if (SYMBOL_QUANTITY.test(literal) || NON_ASCII_LETTER.test(literal)) return null;
    const normalized = literal.normalize("NFKC");
    if (SYMBOL_QUANTITY.test(normalized) || ROMAN_NUMERAL.test(normalized)
        || QUANTITY_WORDS.some((pattern) => pattern.test(normalized))) return null;
    const factKeys = new Set();
    let valid = true;
    let personal = raw?.personal === true;
    const text = template.replace(PLACEHOLDER, (_, id, offset) => {
      const value = Object.hasOwn(pack.facts, id) ? pack.facts[id] : undefined;
      const before = template.slice(0, offset).normalize("NFKC");
      const after = template.slice(offset + id.length + 2).normalize("NFKC");
      if (!value || FACT_PREFIX.test(before) || FACT_SUFFIX.test(after)) valid = false;
      if (id.startsWith("projects.") && !id.endsWith(".label") || id.startsWith("compare.projects.")) personal = true;
      factKeys.add(id);
      return value ?? "";
    }).trim();
    if (!valid || !text || text.length > max || UNSAFE_TEXT.test(text) || contradicts(text, pack)) return null;
    if (withheld.some((name) => name.test(text))) return null;
    personal ||= privateLabels.some((label) => label.test(text));
    if (personal && pack.tier === 0) return null;
    return { text, personal, ...(scene && factKeys.size > 0 && { factKeys: [...factKeys] }) };
  }

  const result = emptyInsights(pack.tier, identity);
  const tagline = line(raw?.tagline, 110);
  if (tagline && !Object.entries(ARCHETYPE_NAMES).some(([id, name]) =>
    id !== pack.archetype.id && phrase(name.replace(/^The /, "")).test(tagline.text))) result.tagline = tagline;
  for (const id of NOTE_SCENES) result.scenes[id] = line(raw?.scenes?.[id], 110, true);
  if (pack.tier === 1 && Array.isArray(raw?.projectSummaries)) {
    const labels = new Set([...shown].filter((label) => names.has(label)));
    for (const item of raw.projectSummaries.slice(0, 5)) {
      const label = item?.label;
      if (typeof label !== "string" || label.length > 120 || !labels.has(label)) continue;
      const summary = line(item.summary, 90);
      if (!summary) continue;
      labels.delete(label);
      result.projectSummaries.push({ label, summary: summary.text });
    }
  }
  if (Array.isArray(raw?.insights)) {
    for (const item of raw.insights.slice(0, 3)) {
      const title = line({ text: item?.title, personal: item?.personal }, 42);
      const body = line(item?.body, 145);
      if (title && body) result.insights.push({ title: title.text, body: body.text, personal: title.personal || body.personal });
    }
  }
  return result;
}

function phrase(text) {
  return new RegExp(`(?<![\\p{L}\\p{N}])${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu");
}

function contradicts(text, pack) {
  const work = pack.agentWork;
  return (work.minutesWorked === 0 && /\b(hours? (?:worked|alone)|overnight|at once|parallel|fleet|subagents?|shipped|commits?)\b/i.test(text))
    || (work.minutesAlone === 0 && /\b(without you|worked alone|ran alone|time alone|while you slept|overnight)\b/i.test(text))
    || (work.minutesAloneOvernight === 0 && /\b(while you slept|overnight|midnight to 6|after midnight|small hours|night shift)\b/i.test(text))
    || (pack.fleet.peakParallel <= 1 && /\b(at once|in parallel|simultaneous|concurrent|fleet of|juggling multiple agents)\b/i.test(text))
    || CORRECTION_CLAIM.test(text)
    || (/\b(never|no|zero|without)\b/i.test(text) && /\b(interrupted|interruptions|stepped in)\b/i.test(text))
    || (pack.trust.interruptions === 0 && /\b(interrupted|interruptions|stepped in)\b/i.test(text))
    || (pack.coverage.partial && /\b(all year|whole year|entire year|full year)\b/i.test(text)
      && /\b(agent work|agents worked|alone|overnight|parallel|fleet|shipped|commits|subagents)\b/i.test(text));
}
