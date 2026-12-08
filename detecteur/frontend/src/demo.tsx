// Standalone preview: the real VerificationCard with the API simulated (sample data).
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Lang, VerificationCardData } from "./api/types";
import VerificationCard from "./components/VerificationCard";
import "./index.css";

const SAMPLES: Record<Lang, { text: string; card: Omit<VerificationCardData, "grade_level"> }> = {
  fr: {
    text:
      "Dans le cadre de ce stage, j'ai observé que l'infirmière doit faire preuve d'une vigilance accrue lorsque la patiente présente une dyspnée. Elle évalue la saturation, la fréquence respiratoire et l'état de conscience avant d'aviser le médecin.\n\n" +
      "J'ai choisi l'exemple de Mme Tremblay parce qu'il montre bien l'importance de la surveillance continue. Sans cette surveillance, la détérioration aurait pu passer inaperçue pendant la nuit, ce qui aurait eu des conséquences graves pour la patiente et pour l'équipe soignante.\n\n" +
      "En conclusion, la surveillance clinique rigoureuse constitue un pilier de la sécurité des soins, surtout pendant les quarts de nuit où le personnel est réduit.",
    card: {
      language: "fr", word_count: 110, provider: "ollama", model: "qwen2.5:7b", data_left_machine: false, warnings: [],
      fairness_note:
        "Laissez 15 à 20 secondes de réflexion avant chaque réponse, ou proposez de répondre d'abord par écrit sur une feuille blanche. Le stress ou le fait d'écrire dans une langue seconde peuvent ralentir une réponse sans remettre en cause la compréhension.",
      questions: [
        { category: "vocabulary", quoted_excerpt: "une vigilance accrue", excerpt_start: null, excerpt_end: null, excerpt_found: true,
          question: "J'aimerais comprendre : comment dirais-tu « vigilance accrue » avec tes propres mots ?",
          expected_cues: "Explique l'idée de surveiller plus attentivement que d'habitude ; donne un exemple concret tiré du stage.",
          warning_signs: "Répète l'expression ou la remplace par un synonyme tout aussi difficile." },
        { category: "paraphrase", quoted_excerpt: "Elle évalue la saturation, la fréquence respiratoire et l'état de conscience avant d'aviser le médecin.", excerpt_start: null, excerpt_end: null, excerpt_found: true,
          question: "Peux-tu m'expliquer en une ou deux phrases ce que fait l'infirmière dans ce passage, et pourquoi ?",
          expected_cues: "Nomme au moins deux éléments surveillés et relie l'évaluation à la décision d'appeler le médecin.",
          warning_signs: "Récite la phrase mot pour mot ; ne sait pas dire pourquoi on évalue avant d'appeler." },
        { category: "process", quoted_excerpt: "J'ai choisi l'exemple de Mme Tremblay", excerpt_start: null, excerpt_end: null, excerpt_found: true,
          question: "Qu'est-ce qui t'a fait choisir la situation de Mme Tremblay ? As-tu pensé à un autre exemple ?",
          expected_cues: "Décrit la situation vécue avec des détails ; mentionne une hésitation ou un autre cas écarté.",
          warning_signs: "Reste général ; ne se souvient ni du choix ni d'une autre option." },
        { category: "transfer", quoted_excerpt: "surtout pendant les quarts de nuit où le personnel est réduit", excerpt_start: null, excerpt_end: null, excerpt_found: true,
          question: "Et si l'équipe de nuit était complète, ta conclusion serait-elle la même ?",
          expected_cues: "Nuance : la surveillance reste essentielle, mais le niveau de risque change ; propose un raisonnement.",
          warning_signs: "Répète la conclusion sans l'adapter, ou se contredit." },
      ],
    },
  },
  en: {
    text:
      "In our town, the old textile mill closed in 2009, and the building stayed empty for more than ten years. The city council finally decided to convert it into a community library, which I believe was the most sustainable option available.\n\n" +
      "I chose to compare it with the parking lot project because both were proposed at the same meeting. A parking lot would have been cheaper in the short term, but it would have erased an important part of our local heritage.\n\n" +
      "Ultimately, adaptive reuse of industrial buildings strengthens a community's identity while reducing construction waste, as long as the city can afford the renovation.",
    card: {
      language: "en", word_count: 102, provider: "ollama", model: "qwen2.5:7b", data_left_machine: false, warnings: [],
      fairness_note:
        "Allow 15-20 seconds of think time before each answer, or offer a quick written answer on a blank sheet first. Anxiety or working in a second language can slow an answer down without meaning the student has not understood.",
      questions: [
        { category: "vocabulary", quoted_excerpt: "adaptive reuse of industrial buildings", excerpt_start: null, excerpt_end: null, excerpt_found: true,
          question: "I'm curious: what does \"adaptive reuse\" mean, in your own words?",
          expected_cues: "Explains giving an old building a new purpose instead of tearing it down; may point to the mill.",
          warning_signs: "Repeats the phrase, or explains it with an equally abstract word." },
        { category: "paraphrase", quoted_excerpt: "A parking lot would have been cheaper in the short term, but it would have erased an important part of our local heritage.", excerpt_start: null, excerpt_end: null, excerpt_found: true,
          question: "Can you tell me the main idea of your second paragraph in one or two simple sentences?",
          expected_cues: "Contrasts cost now with what the town would lose; uses their own words.",
          warning_signs: "Recites the sentence word for word, or only says \"parking is cheaper\"." },
        { category: "process", quoted_excerpt: "I chose to compare it with the parking lot project", excerpt_start: null, excerpt_end: null, excerpt_found: true,
          question: "Why did you pick the parking lot project for your comparison? Was there another option you thought about?",
          expected_cues: "Mentions where they heard about it (meeting, news, family); names an alternative they dropped.",
          warning_signs: "Cannot say where the comparison came from or what else was considered." },
        { category: "transfer", quoted_excerpt: "as long as the city can afford the renovation", excerpt_start: null, excerpt_end: null, excerpt_found: true,
          question: "What if the renovation had cost twice as much? Would you still defend the library?",
          expected_cues: "Weighs the trade-off and adjusts or defends the position with a reason.",
          warning_signs: "Repeats the conclusion unchanged, or switches sides with no reason." },
      ],
    },
  },
};

// Simulated API: no network call, no model.
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
  if (url.endsWith("/api/llm")) return json({ available: true, provider: "ollama", model: "qwen2.5:7b", local: true, detail: "" });
  if (url.endsWith("/api/verification-questions")) {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const lang: Lang = body.text === SAMPLES.en.text ? "en" : "fr";
    await new Promise((r) => setTimeout(r, 1400));
    return json({ ...SAMPLES[lang].card, grade_level: body.grade_level });
  }
  return realFetch(input, init);
};

function Demo() {
  const [lang, setLang] = useState<Lang>("fr");
  const sample = SAMPLES[lang];
  return (
    <main className="mx-auto max-w-4xl space-y-5 px-4 py-6 md:py-10">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold md:text-3xl">{lang === "fr" ? "Aperçu : carte de vérification orale" : "Preview: oral verification card"}</h1>
        <p className="text-sm text-stone-600">
          {lang === "fr"
            ? "Données d'exemple : le texte et les questions ont été rédigés pour l'aperçu ; aucun modèle n'est appelé. L'impression est désactivée dans ce cadre."
            : "Sample data: the text and questions were written for this preview; no model is called. Printing is disabled in this frame."}
        </p>
        <div role="group" aria-label="Sample language" className="inline-flex rounded-lg bg-stone-200/70 p-1">
          {(["fr", "en"] as Lang[]).map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={lang === l}
              onClick={() => setLang(l)}
              className={`min-h-9 rounded-md px-4 text-sm font-medium ${lang === l ? "bg-white shadow-sm" : "text-stone-600 hover:text-stone-900"}`}
            >
              {l === "fr" ? "Texte en français" : "English text"}
            </button>
          ))}
        </div>
      </header>

      <details className="rounded-2xl border border-stone-200 bg-white p-4 text-sm shadow-sm">
        <summary className="cursor-pointer font-medium text-stone-700">
          {lang === "fr" ? "Texte de l'élève (exemple)" : "Student text (sample)"}
        </summary>
        <div className="mt-3 space-y-3 leading-relaxed whitespace-pre-line text-stone-700">{sample.text}</div>
      </details>

      <VerificationCard key={lang} text={sample.text} uiLang={lang} defaultGrade={lang === "fr" ? "CEGEP / College" : "Secondary 5"} />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Demo />
  </StrictMode>,
);
