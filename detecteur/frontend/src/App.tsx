// Minimal app shell: text input, analysis summary, and the verification card tab.
// The full analysis view (heatmap, cleaning diff, forensics) is the next step.
import { useState } from "react";
import { api, ApiError } from "./api/client";
import type { AnalyzeResult } from "./api/types";
import VerificationCard, { topFlaggedParagraphs } from "./components/VerificationCard";
import { SpinnerIcon } from "./components/icons";

type Tab = "analysis" | "verification";

const VERDICTS: Record<string, string> = {
  human: "Humain",
  uncertain: "Incertain / mixte",
  likely_ai: "Probablement IA",
  high_confidence_ai: "IA, confiance élevée",
  insufficient_text: "Texte trop court",
  unavailable: "Aucun juré disponible",
};

export default function App() {
  const [text, setText] = useState("");
  const [analysis, setAnalysis] = useState<AnalyzeResult | null>(null);
  const [tab, setTab] = useState<Tab>("analysis");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function analyze() {
    setLoading(true);
    setError(null);
    try {
      setAnalysis(await api.analyze(text));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  // The card works on the cleaned text when an analysis exists (PDF artefacts fixed).
  const cardText = analysis?.analyzed_text ?? text;

  return (
    <main className="mx-auto max-w-4xl space-y-6 px-4 py-8">
      <header>
        <h1 className="text-2xl font-bold">Jury IA</h1>
        <p className="text-sm text-stone-600">Analyse locale d'un texte en français ou en anglais.</p>
      </header>

      <div className="space-y-3">
        <textarea
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setAnalysis(null);
          }}
          rows={10}
          placeholder="Collez le texte de l'élève ici…"
          className="w-full rounded-2xl border border-stone-300 bg-white p-4 text-[0.95rem] leading-relaxed shadow-sm focus-visible:outline-2 focus-visible:outline-stone-400"
        />
        <button
          type="button"
          onClick={analyze}
          disabled={!text.trim() || loading}
          className="inline-flex items-center gap-2 rounded-lg bg-stone-900 px-4 py-2 text-sm font-semibold text-white disabled:bg-stone-300"
        >
          {loading && <SpinnerIcon size={16} />} Analyser
        </button>
        {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
      </div>

      <nav role="tablist" className="flex gap-1 border-b border-stone-200">
        {(
          [
            ["analysis", "Analyse"],
            ["verification", "Carte de vérification"],
          ] as [Tab, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${
              tab === id ? "border-stone-900 text-stone-900" : "border-transparent text-stone-500 hover:text-stone-800"
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === "analysis" &&
        (analysis ? (
          <section className="space-y-3 rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
            <p className="text-lg font-semibold">
              {VERDICTS[analysis.verdict] ?? analysis.verdict}
              {analysis.overall_score !== null && <span className="text-stone-500"> · {analysis.overall_score}/100</span>}
            </p>
            <ul className="space-y-1 text-sm">
              {analysis.jurors.map((j) => (
                <li key={j.id}>
                  <b>{j.name}</b> — {j.calibrated ?? "–"} : {j.explanation}
                </li>
              ))}
            </ul>
            <ul className="list-disc pl-5 text-xs text-stone-600">
              {analysis.caveats.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </section>
        ) : (
          <p className="text-sm text-stone-500">Lancez une analyse pour voir le verdict du jury.</p>
        ))}

      {tab === "verification" && (
        <VerificationCard text={cardText} flaggedParagraphs={topFlaggedParagraphs(analysis)} uiLang="fr" />
      )}
    </main>
  );
}
