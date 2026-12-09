/**
 * Détecteur de texte IA : Worker Cloudflare.
 *
 *  - Sert l'interface React (fichiers statiques).
 *  - Relaie les appels /api/* autorisés au conteneur Python (backend FastAPI).
 *  - Vérifie le jeton Cloudflare Access sur chaque appel public à l'API.
 *  - Expose DetecteurAPI, un point d'entrée interne (RPC) que le Worker de
 *    Brûle la pile pourra appeler par « service binding », sans passer par Internet.
 *  - Relais Gemini : le conteneur n'a pas d'accès Internet ; ses appels à
 *    http://gemini.internal sont interceptés ici, la clé est ajoutée ici et
 *    n'entre jamais dans le conteneur.
 *
 * Aucun texte d'élève n'est journalisé.
 */
import { Container, getContainer } from "@cloudflare/containers";
import { WorkerEntrypoint } from "cloudflare:workers";
import { createRemoteJWKSet, jwtVerify } from "jose";

// Obligatoire pour l'interception des requêtes sortantes du conteneur.
export { ContainerProxy } from "@cloudflare/containers";

/** Secrets (wrangler secret put …) : absents de wrangler.jsonc, donc typés ici. */
type AppEnv = Env & { GEMINI_API_KEY?: string };

const GEMINI_RELAY_HOST = "gemini.internal";
const GEMINI_ORIGIN = "https://generativelanguage.googleapis.com";

/** Routes de l'API accessibles depuis l'interface ; tout le reste est refusé. */
const PUBLIC_ROUTES: Record<string, "GET" | "POST"> = {
  "/api/health": "GET",
  "/api/profiles": "GET",
  "/api/jurors": "GET",
  "/api/llm": "GET",
  "/api/extract": "POST",
  "/api/clean": "POST",
  "/api/analyze": "POST",
  "/api/verification-questions": "POST",
};

const MAX_UPLOAD_BYTES = 16 * 1024 * 1024; // le backend refuse au-delà de 15 Mo
const MAX_JSON_BYTES = 1024 * 1024;

// ---------------------------------------------------------------------------
// Conteneur
// ---------------------------------------------------------------------------

export class DetecteurContainer extends Container<AppEnv> {
  defaultPort = 8080;
  sleepAfter = "10m";
  // Aucun accès Internet : le seul appel sortant possible passe par le relais Gemini.
  enableInternet = false;

  constructor(ctx: ConstructorParameters<typeof Container>[0], env: AppEnv) {
    super(ctx, env);
    const model = (env.LLM_MODEL ?? "").trim();
    const geminiOn = Boolean(env.GEMINI_API_KEY && model);
    this.envVars = {
      LLM_PROVIDER: geminiOn ? "gemini" : "none",
      LLM_MODEL: model,
      GEMINI_BASE_URL: `http://${GEMINI_RELAY_HOST}`,
      PRELOAD_MODELS: "1",
    };
  }
}

// Affectation via le « setter » de la classe parente (registre par nom de classe).
DetecteurContainer.outboundByHost = {
  [GEMINI_RELAY_HOST]: (req: Request, env: AppEnv) => relayGemini(req, env),
};

/** Transmet à Gemini uniquement l'appel generateContent du modèle configuré. */
async function relayGemini(req: Request, env: AppEnv): Promise<Response> {
  const url = new URL(req.url);
  const model = (env.LLM_MODEL ?? "").trim();
  const expected = `/v1beta/models/${model}:generateContent`;
  if (req.method !== "POST" || !model || url.pathname !== expected) {
    return new Response("Relais Gemini : appel refusé.", { status: 403 });
  }
  if (!env.GEMINI_API_KEY) {
    return new Response("Relais Gemini : GEMINI_API_KEY absent.", { status: 503 });
  }
  return fetch(GEMINI_ORIGIN + expected, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: req.body,
  });
}

function container(env: AppEnv) {
  // Phase de test : une seule instance partagée.
  return getContainer(env.DETECTEUR);
}

/** Appel au backend ; une erreur de démarrage devient une 503 lisible par l'interface. */
async function callBackend(env: AppEnv, path: string, init: RequestInit): Promise<Response> {
  try {
    return await container(env).fetch(new Request(`http://backend${path}`, init));
  } catch (err) {
    console.error("Conteneur indisponible :", err instanceof Error ? err.message : String(err));
    return json(
      { detail: "Le service démarre ou est momentanément indisponible. Réessayez dans une minute." },
      503,
      { "Retry-After": "30" },
    );
  }
}

// ---------------------------------------------------------------------------
// Cloudflare Access
// ---------------------------------------------------------------------------

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;
let jwksTeam = "";

function teamOrigin(team: string): string {
  const t = team.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return `https://${t.includes(".") ? t : `${t}.cloudflareaccess.com`}`;
}

/** Vrai si la requête porte un jeton Access valide pour cette application. */
async function accessAllowed(req: Request, env: AppEnv): Promise<boolean> {
  const host = new URL(req.url).hostname;
  if (host === "localhost" || host === "127.0.0.1") return true; // wrangler dev uniquement

  const team = (env.ACCESS_TEAM ?? "").trim();
  const aud = (env.ACCESS_AUD ?? "").trim();
  const token = req.headers.get("Cf-Access-Jwt-Assertion");
  if (!team || !aud || !token) return false; // configuration incomplète : on refuse

  const issuer = teamOrigin(team);
  if (!jwks || jwksTeam !== issuer) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
    jwksTeam = issuer;
  }
  try {
    await jwtVerify(token, jwks, { issuer, audience: aud });
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Requêtes publiques (interface web)
// ---------------------------------------------------------------------------

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

async function handleApi(req: Request, env: AppEnv): Promise<Response> {
  const { pathname } = new URL(req.url);
  const method = PUBLIC_ROUTES[pathname];
  if (!method) return json({ detail: "Route inconnue." }, 404);
  if (req.method !== method) return json({ detail: "Méthode non autorisée." }, 405, { Allow: method });

  if (!(await accessAllowed(req, env))) {
    return json({ detail: "Accès refusé : connexion Cloudflare Access requise." }, 403);
  }

  const init: RequestInit = { method, headers: {} };
  if (method === "POST") {
    const limit = pathname === "/api/extract" ? MAX_UPLOAD_BYTES : MAX_JSON_BYTES;
    const declared = Number(req.headers.get("Content-Length") ?? "0");
    if (declared > limit) return json({ detail: "Contenu trop volumineux." }, 413);
    const body = await req.arrayBuffer();
    if (body.byteLength > limit) return json({ detail: "Contenu trop volumineux." }, 413);
    init.body = body;
    // Seul l'en-tête utile est transmis : ni cookies ni jeton Access ne vont au conteneur.
    const type = req.headers.get("Content-Type");
    if (type) init.headers = { "Content-Type": type };
  }

  const res = await callBackend(env, pathname, init);
  const out = new Response(res.body, res);
  out.headers.set("Cache-Control", "no-store");
  return out;
}

export default {
  async fetch(req: Request, env: AppEnv): Promise<Response> {
    // Avec run_worker_first: ["/api/*"], seules les routes de l'API arrivent ici ;
    // les fichiers de l'interface sont servis directement par Cloudflare.
    return handleApi(req, env);
  },
} satisfies ExportedHandler<AppEnv>;

// ---------------------------------------------------------------------------
// Point d'entrée interne pour Brûle la pile (service binding, appels RPC)
// ---------------------------------------------------------------------------
//
// Dans le wrangler.jsonc de Brûle la pile :
//   "services": [{ "binding": "DETECTEUR", "service": "detecteur", "entrypoint": "DetecteurAPI" }]
// puis :  const r = await env.DETECTEUR.analyze({ text, genre: "academic" });
//
// Ces appels ne passent pas par Internet ni par Access : seul un Worker du même
// compte, explicitement lié, peut les faire. La facturation et les quotas restent
// gérés par Brûle la pile.

type Json = Record<string, unknown>;

export class DetecteurAPI extends WorkerEntrypoint<AppEnv> {
  private async post(path: string, input: Json): Promise<Json> {
    const res = await callBackend(this.env, path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const data = (await res.json().catch(() => ({ detail: res.statusText }))) as Json;
    if (!res.ok) {
      const detail = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail);
      throw new Error(`detecteur ${res.status}: ${detail}`);
    }
    return data;
  }

  /** Corps identique à POST /api/analyze (text, genre, language, …). */
  analyze(input: Json): Promise<Json> {
    return this.post("/api/analyze", input);
  }

  /** Corps identique à POST /api/verification-questions. */
  verificationQuestions(input: Json): Promise<Json> {
    return this.post("/api/verification-questions", input);
  }

  /** Corps identique à POST /api/clean. */
  clean(input: Json): Promise<Json> {
    return this.post("/api/clean", input);
  }

  async health(): Promise<Json> {
    const res = await callBackend(this.env, "/api/health", { method: "GET" });
    return (await res.json()) as Json;
  }
}
