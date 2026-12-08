/**
 * "2-Minute Verification Card" — oral learning check.
 *
 * Generates four short questions (vocabulary, paraphrase, process, transfer) a teacher
 * can ask at the student's desk to check understanding of a submitted text. Framed
 * around mastery, never around "catching" anyone.
 *
 * Drop-in usage:
 *   <VerificationCard text={studentText} flaggedParagraphs={topFlaggedParagraphs(analysis)} />
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import {
  GRADE_LEVELS,
  type AnalyzeResult,
  type Category,
  type GradeLevel,
  type Lang,
  type LlmInfo,
  type VerificationCardData,
  type VerificationQuestion,
} from "../api/types";
import {
  CheckIcon,
  ChevronIcon,
  ClockIcon,
  CloudIcon,
  CopyIcon,
  HalfIcon,
  LockIcon,
  PrinterIcon,
  QuestionIcon,
  SparkIcon,
  SpinnerIcon,
} from "./icons";

// ---------------------------------------------------------------------------
// Text

type Status = "mastered" | "partial" | "unclear";

const STRINGS = {
  fr: {
    title: "Carte de vérification — 2 minutes",
    intro:
      "Quatre questions courtes pour un échange au bureau de l'élève : elles permettent de vérifier " +
      "que l'élève maîtrise le contenu de son texte.",
    grade: "Niveau de l'élève",
    generate: "Générer la vérification (2 min)",
    regenerate: "Générer de nouvelles questions",
    generating: "Préparation des questions…",
    slowHint: "Avec un modèle local, cela peut prendre une à deux minutes.",
    cues: "Indices attendus / Signaux à surveiller",
    expected: "Une réponse qui s'approprie le contenu",
    warning: "À approfondir si…",
    status: { mastered: "Maîtrisé", partial: "Partiel", unclear: "À clarifier" } as Record<Status, string>,
    statusGroup: "Note de l'enseignant pour cette question",
    copy: "Copier",
    copied: "Copié",
    copyFailed: "Le navigateur a refusé l'accès au presse-papiers.",
    print: "Imprimer la carte",
    local: "Traitement local : le texte ne quitte pas cet ordinateur",
    cloud: (p: string) => `Le texte sera envoyé à un service externe (${p})`,
    cloudDone: (p: string) => `Texte traité par un service externe (${p})`,
    unavailable: "Générateur de questions indisponible",
    notFound: "Extrait reformulé : introuvable tel quel dans le texte",
    summary: (m: number, p: number, u: number, n: number) =>
      `${m} maîtrisé${m > 1 ? "s" : ""} · ${p} partiel${p > 1 ? "s" : ""} · ${u} à clarifier · ${n} sans note`,
    tooShort: "Le texte doit compter au moins 60 mots.",
    errorPrefix: "Impossible de générer la carte",
  },
  en: {
    title: "2-Minute Verification Card",
    intro:
      "Four short questions for a desk-side conversation, to check that the student has mastered " +
      "the content of their own text.",
    grade: "Student level",
    generate: "Generate 2-Min Check",
    regenerate: "Generate new questions",
    generating: "Preparing questions…",
    slowHint: "With a local model this can take one to two minutes.",
    cues: "Expected answer cues / Red flags",
    expected: "An answer that owns the content",
    warning: "Dig deeper if…",
    status: { mastered: "Mastered", partial: "Partial", unclear: "Unclear" } as Record<Status, string>,
    statusGroup: "Teacher note for this question",
    copy: "Copy",
    copied: "Copied",
    copyFailed: "The browser refused clipboard access.",
    print: "Print card",
    local: "Local processing: the text stays on this computer",
    cloud: (p: string) => `The text will be sent to an external service (${p})`,
    cloudDone: (p: string) => `Text processed by an external service (${p})`,
    unavailable: "Question generator unavailable",
    notFound: "Paraphrased excerpt: not found verbatim in the text",
    summary: (m: number, p: number, u: number, n: number) =>
      `${m} mastered · ${p} partial · ${u} unclear · ${n} not rated`,
    tooShort: "The text needs at least 60 words.",
    errorPrefix: "Could not generate the card",
  },
} as const;

const CATEGORY_LABELS: Record<Lang, Record<Category, string>> = {
  fr: { vocabulary: "Vocabulaire", paraphrase: "Reformulation", process: "Démarche", transfer: "Transfert" },
  en: { vocabulary: "Vocabulary", paraphrase: "Paraphrase", process: "Process", transfer: "Transfer" },
};

const CATEGORY_HINTS: Record<Lang, Record<Category, string>> = {
  fr: {
    vocabulary: "Expliquer un mot ou une expression sans la feuille",
    paraphrase: "Redire l'idée centrale simplement",
    process: "Justifier un choix",
    transfer: "Adapter la conclusion à une autre situation",
  },
  en: {
    vocabulary: "Explain a word or phrase without the paper",
    paraphrase: "Restate the core idea simply",
    process: "Explain a choice",
    transfer: "Adapt the conclusion to a new situation",
  },
};

const GRADE_LABELS: Record<Lang, Record<GradeLevel, string>> = {
  fr: {
    "Secondary 1-2": "Secondaire 1-2",
    "Secondary 3-4": "Secondaire 3-4",
    "Secondary 5": "Secondaire 5",
    "CEGEP / College": "Cégep / collégial",
  },
  en: {
    "Secondary 1-2": "Secondary 1-2",
    "Secondary 3-4": "Secondary 3-4",
    "Secondary 5": "Secondary 5",
    "CEGEP / College": "CEGEP / College",
  },
};

const CATEGORY_STYLE: Record<Category, string> = {
  vocabulary: "bg-sky-50 text-sky-800 ring-sky-200",
  paraphrase: "bg-violet-50 text-violet-800 ring-violet-200",
  process: "bg-amber-50 text-amber-800 ring-amber-200",
  transfer: "bg-teal-50 text-teal-800 ring-teal-200",
};

// Neutral palette on purpose: "unclear" is slate, not red. It means "follow up", not "guilty".
const STATUS_STYLE: Record<Status, { on: string; icon: typeof CheckIcon }> = {
  mastered: { on: "bg-emerald-600 text-white ring-emerald-600", icon: CheckIcon },
  partial: { on: "bg-amber-400 text-amber-950 ring-amber-400", icon: HalfIcon },
  unclear: { on: "bg-slate-600 text-white ring-slate-600", icon: QuestionIcon },
};

// ---------------------------------------------------------------------------
// Helpers (exported for the app shell)

/** Paragraphs the detector scored highest (heatmap level "paragraph"), most suspicious first. */
export function topFlaggedParagraphs(analysis: AnalyzeResult | null, max = 2, minScore = 55): string[] {
  if (!analysis) return [];
  return analysis.heatmap
    .filter((s) => s.level === "paragraph" && s.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((s) => analysis.analyzed_text.slice(s.start, s.end));
}

/** French typography: narrow no-break space before ? ! : ; and inside guillemets, so they never wrap alone. */
function typo(text: string, lang: Lang): string {
  if (lang !== "fr") return text;
  return text
    .replace(/\s+([?!:;»])/g, "\u202f$1")
    .replace(/«\s+/g, "«\u202f");
}

function countWords(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function cardAsText(card: VerificationCardData, statuses: Partial<Record<number, Status>>): string {
  const lang = card.language;
  const t = STRINGS[lang];
  const [open, close] = lang === "fr" ? ["« ", " »"] : ['"', '"'];
  const lines = [t.title.toUpperCase(), GRADE_LABELS[lang][card.grade_level], "", card.fairness_note, ""];
  card.questions.forEach((q, i) => {
    const s = statuses[i];
    const statusLine = s ? `[x] ${t.status[s]}` : `[ ] ${t.status.mastered}  [ ] ${t.status.partial}  [ ] ${t.status.unclear}`;
    lines.push(
      `${i + 1}. ${CATEGORY_LABELS[lang][q.category]}`,
      `   ${open}${q.quoted_excerpt}${close}`,
      `   ${q.question}`,
      `   + ${t.expected} : ${q.expected_cues}`,
      `   - ${t.warning} ${q.warning_signs}`,
      `   ${statusLine}`,
      "",
    );
  });
  return lines.join("\n").trim();
}

function cardAsPrintHtml(card: VerificationCardData, statuses: Partial<Record<number, Status>>): string {
  const t = STRINGS[card.language];
  const box = (label: string, checked: boolean) =>
    `<span class="box">${checked ? "&#10003;" : "&nbsp;"}</span> ${escapeHtml(label)}`;
  const items = card.questions
    .map((q, i) => {
      const s = statuses[i];
      return `<section>
        <h2>${i + 1}. ${escapeHtml(CATEGORY_LABELS[card.language][q.category])}</h2>
        <blockquote>${escapeHtml(q.quoted_excerpt)}</blockquote>
        <p class="q">${escapeHtml(q.question)}</p>
        <p class="cue"><b>${escapeHtml(t.expected)} :</b> ${escapeHtml(q.expected_cues)}</p>
        <p class="cue"><b>${escapeHtml(t.warning)}</b> ${escapeHtml(q.warning_signs)}</p>
        <p class="status">${(["mastered", "partial", "unclear"] as Status[]).map((k) => box(t.status[k], s === k)).join("&emsp;")}</p>
      </section>`;
    })
    .join("");
  return `<!doctype html><html lang="${card.language}"><head><meta charset="utf-8"><title>${escapeHtml(t.title)}</title>
  <style>
    @page { size: letter; margin: 14mm; }
    body { font: 11pt/1.4 system-ui, "Segoe UI", sans-serif; color: #111; }
    header { display:flex; justify-content:space-between; align-items:baseline; border-bottom:1.5px solid #111; padding-bottom:4px; }
    h1 { font-size: 14pt; margin: 0; } .meta { font-size: 9pt; color:#444; }
    .note { font-size: 9pt; color:#333; border-left: 3px solid #999; padding: 2px 8px; margin: 8px 0 10px; }
    section { break-inside: avoid; border-bottom: 1px dashed #bbb; padding: 6px 0 8px; }
    h2 { font-size: 10pt; text-transform: uppercase; letter-spacing: .04em; margin: 0 0 3px; color:#333; }
    blockquote { margin: 0 0 4px; padding: 2px 8px; background:#f3f3f3; font-style: italic; }
    .q { font-weight: 700; font-size: 12pt; margin: 4px 0; }
    .cue { font-size: 9pt; margin: 2px 0; color:#333; }
    .status { font-size: 9.5pt; margin-top: 4px; }
    .box { display:inline-block; width: 11px; height: 11px; border: 1px solid #333; text-align:center; line-height: 11px; font-size: 9pt; }
  </style></head><body>
  <header><h1>${escapeHtml(t.title)}</h1><span class="meta">${escapeHtml(GRADE_LABELS[card.language][card.grade_level])}</span></header>
  <p class="note">${escapeHtml(card.fairness_note)}</p>
  ${items}
  </body></html>`;
}

function printHtml(html: string) {
  // Hidden iframe: avoids popup blockers and keeps the app page untouched.
  const frame = document.createElement("iframe");
  frame.style.position = "fixed";
  frame.style.width = "0";
  frame.style.height = "0";
  frame.style.border = "0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  frame.onload = () => {
    frame.contentWindow!.focus();
    frame.contentWindow!.print();
    setTimeout(() => frame.remove(), 1000);
  };
}

// ---------------------------------------------------------------------------
// Components

function QuestionCard({
  q,
  index,
  lang,
  status,
  onStatus,
}: {
  q: VerificationQuestion;
  index: number;
  lang: Lang;
  status: Status | undefined;
  onStatus: (s: Status | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const t = STRINGS[lang];

  return (
    <article className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
      <header className="flex flex-wrap items-center gap-2">
        <span className="flex size-7 items-center justify-center rounded-full bg-stone-900 text-sm font-semibold text-white">
          {index + 1}
        </span>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wide ring-1 ${CATEGORY_STYLE[q.category]}`}>
          {CATEGORY_LABELS[lang][q.category]}
        </span>
        <span className="text-xs text-stone-500">{CATEGORY_HINTS[lang][q.category]}</span>
      </header>

      <blockquote className="mt-3 border-l-4 border-yellow-300 pl-3 text-[0.95rem] leading-relaxed text-stone-700">
        <mark className="rounded bg-yellow-100 box-decoration-clone px-1 py-0.5 text-stone-800">{q.quoted_excerpt}</mark>
        {!q.excerpt_found && <span className="mt-1 block text-xs text-stone-500">{t.notFound}</span>}
      </blockquote>

      <p className="mt-4 text-xl leading-snug font-bold text-stone-900 md:text-2xl">{typo(q.question, lang)}</p>

      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={panelId}
        className="mt-4 inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-medium text-stone-600 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-stone-400"
      >
        <ChevronIcon size={16} className={`transition-transform ${open ? "rotate-180" : ""}`} />
        {t.cues}
      </button>
      {open && (
        <div id={panelId} className="mt-2 grid gap-3 text-sm md:grid-cols-2">
          <div className="rounded-xl bg-emerald-50 p-3 text-emerald-950">
            <p className="mb-1 font-semibold">{t.expected}</p>
            <p className="leading-relaxed">{typo(q.expected_cues, lang)}</p>
          </div>
          <div className="rounded-xl bg-stone-100 p-3 text-stone-800">
            <p className="mb-1 font-semibold">{t.warning}</p>
            <p className="leading-relaxed">{typo(q.warning_signs, lang)}</p>
          </div>
        </div>
      )}

      <div role="group" aria-label={t.statusGroup} className="mt-4 flex flex-wrap gap-2">
        {(Object.keys(STATUS_STYLE) as Status[]).map((s) => {
          const active = status === s;
          const { on, icon: StatusIcon } = STATUS_STYLE[s];
          return (
            <button
              key={s}
              type="button"
              aria-pressed={active}
              onClick={() => onStatus(active ? undefined : s)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium ring-1 transition-colors ${
                active ? on : "bg-white text-stone-700 ring-stone-300 hover:bg-stone-50"
              }`}
            >
              <StatusIcon size={16} />
              {STRINGS[lang].status[s]}
            </button>
          );
        })}
      </div>
    </article>
  );
}

function PrivacyBadge({ lang, info, card }: { lang: Lang; info: LlmInfo | null; card: VerificationCardData | null }) {
  const t = STRINGS[lang];
  if (card) {
    return card.data_left_machine ? (
      <span className="inline-flex items-center gap-1.5 text-xs text-amber-800">
        <CloudIcon size={15} /> {t.cloudDone(card.provider)}
      </span>
    ) : (
      <span className="inline-flex items-center gap-1.5 text-xs text-emerald-800">
        <LockIcon size={15} /> {t.local}
      </span>
    );
  }
  if (!info) return null;
  if (!info.available)
    return <span className="text-xs text-stone-600">{t.unavailable} — {info.detail}</span>;
  return info.local ? (
    <span className="inline-flex items-center gap-1.5 text-xs text-emerald-800">
      <LockIcon size={15} /> {t.local}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800">
      <CloudIcon size={15} /> {t.cloud(info.provider ?? "?")}
    </span>
  );
}

export interface VerificationCardProps {
  /** The student's submitted text (the cleaned text from /api/analyze is ideal). */
  text: string;
  /** Highest-scoring paragraphs from the detector, used as hints. */
  flaggedParagraphs?: string[];
  /** Language of the controls; the questions always follow the student's text. */
  uiLang?: Lang;
  defaultGrade?: GradeLevel;
}

export default function VerificationCard({
  text,
  flaggedParagraphs = [],
  uiLang = "fr",
  defaultGrade = "Secondary 3-4",
}: VerificationCardProps) {
  const [grade, setGrade] = useState<GradeLevel>(defaultGrade);
  const [card, setCard] = useState<VerificationCardData | null>(null);
  const [statuses, setStatuses] = useState<Partial<Record<number, Status>>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [info, setInfo] = useState<LlmInfo | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const selectId = useId();

  // Labels follow the card's language once generated, otherwise the app's language.
  const lang: Lang = card?.language ?? uiLang;
  const t = STRINGS[lang];
  const words = useMemo(() => countWords(text), [text]);

  useEffect(() => {
    const ctrl = new AbortController();
    api.llmInfo(ctrl.signal).then(setInfo).catch(() => {});
    return () => ctrl.abort();
  }, []);

  // A new text invalidates the card.
  useEffect(() => {
    setCard(null);
    setStatuses({});
    setError(null);
  }, [text]);

  useEffect(() => () => abortRef.current?.abort(), []);

  async function generate() {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    setError(null);
    try {
      const result = await api.verificationQuestions(
        { text, grade_level: grade, flagged_paragraphs: flaggedParagraphs.length ? flaggedParagraphs : null },
        ctrl.signal,
      );
      setCard(result);
      setStatuses({});
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      if (abortRef.current === ctrl) setLoading(false);
    }
  }

  async function copy() {
    if (!card) return;
    try {
      await navigator.clipboard.writeText(cardAsText(card, statuses));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError(t.copyFailed);
    }
  }

  const counts = useMemo(() => {
    const v = Object.values(statuses);
    return {
      m: v.filter((s) => s === "mastered").length,
      p: v.filter((s) => s === "partial").length,
      u: v.filter((s) => s === "unclear").length,
    };
  }, [statuses]);

  const canGenerate = words >= 60 && !loading && info?.available !== false;

  return (
    <section className="space-y-5" aria-labelledby={`${selectId}-title`}>
      <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
        <h2 id={`${selectId}-title`} className="text-lg font-semibold">
          {t.title}
        </h2>
        <p className="mt-1 max-w-3xl text-sm text-stone-600">{t.intro}</p>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label htmlFor={selectId} className="flex flex-col gap-1 text-sm font-medium text-stone-700">
            {t.grade}
            <select
              id={selectId}
              value={grade}
              onChange={(e) => setGrade(e.target.value as GradeLevel)}
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-stone-400"
            >
              {GRADE_LEVELS.map((g) => (
                <option key={g} value={g}>
                  {GRADE_LABELS[uiLang][g]}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={generate}
            disabled={!canGenerate}
            className="inline-flex items-center gap-2 rounded-lg bg-stone-900 px-4 py-2 text-sm font-semibold text-white hover:bg-stone-700 disabled:cursor-not-allowed disabled:bg-stone-300"
          >
            {loading ? <SpinnerIcon size={16} /> : <SparkIcon size={16} />}
            {loading ? t.generating : card ? t.regenerate : t.generate}
          </button>
          <PrivacyBadge lang={lang} info={info} card={card} />
        </div>
        {words > 0 && words < 60 && <p className="mt-2 text-sm text-stone-600">{t.tooShort}</p>}
        {loading && <p className="mt-2 text-sm text-stone-500">{t.slowHint}</p>}
        {error && (
          <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-900">
            {t.errorPrefix} : {error}
          </p>
        )}
      </div>

      {card && (
        <>
          <div className="flex items-start gap-2.5 rounded-xl border border-sky-100 bg-sky-50/60 px-4 py-3 text-sm text-sky-950">
            <ClockIcon size={18} className="mt-0.5 shrink-0 text-sky-700" />
            <p>{card.fairness_note}</p>
          </div>

          <div className="space-y-4">
            {card.questions.map((q, i) => (
              <QuestionCard
                key={`${q.category}-${i}`}
                q={q}
                index={i}
                lang={card.language}
                status={statuses[i]}
                onStatus={(s) => setStatuses((prev) => ({ ...prev, [i]: s }))}
              />
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white px-5 py-3">
            <p className="text-sm text-stone-600" aria-live="polite">
              {t.summary(counts.m, counts.p, counts.u, 4 - counts.m - counts.p - counts.u)}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={copy}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium ring-1 ring-stone-300 hover:bg-stone-50"
              >
                {copied ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
                {copied ? t.copied : t.copy}
              </button>
              <button
                type="button"
                onClick={() => printHtml(cardAsPrintHtml(card, statuses))}
                className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3 py-2 text-sm font-semibold text-white hover:bg-stone-700"
              >
                <PrinterIcon size={16} />
                {t.print}
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
