# Pont — Claude + Gemini

Single-page app: Claude leads, Gemini does the cheap heavy lifting.

- Claude (Anthropic API) understands the request, plans, judges and writes the final answer.
- Through an `ask_gemini` tool, Claude hands Gemini (Google AI Studio API) the reading of attached files (PDF, images, audio, video, long text), Google-grounded web searches, and bulk summarising or extraction.
- Every hand-off is shown with its tokens and cost; the footer tracks Claude cost, Gemini cost and the estimated savings versus Claude reading the same input itself.

## Run

Open `index.html` through any static server (ES modules don't load from `file://`):

```bash
cd pont && python3 -m http.server 8000
```

Then open http://localhost:8000, click Settings, and paste an Anthropic API key and a Gemini API key. Keys stay in the browser (session storage, or local storage if "Remember" is ticked) and are sent only to Anthropic and Google.

Enter the Gemini model's per-million-token prices in Settings to get Gemini cost and savings figures.

## Files

- `index.html`: the whole app (UI, FR/EN text, Claude tool loop, Gemini calls).
- `vendor/anthropic.js`, `vendor/genai.js`: `@anthropic-ai/sdk` 1.16.0 and `@google/genai` 3.6.1 bundled for the browser with esbuild, so the app needs no CDN.
