import type { AnalyzeResult, LlmInfo, VerificationCardData, VerificationRequest } from "./types";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(res.status, detail);
  }
  return res.json() as Promise<T>;
}

export const api = {
  llmInfo: (signal?: AbortSignal) => request<LlmInfo>("/api/llm", { signal }),
  verificationQuestions: (body: VerificationRequest, signal?: AbortSignal) =>
    request<VerificationCardData>("/api/verification-questions", {
      method: "POST",
      body: JSON.stringify(body),
      signal,
    }),
  analyze: (text: string, genre_profile = "general", signal?: AbortSignal) =>
    request<AnalyzeResult>("/api/analyze", {
      method: "POST",
      body: JSON.stringify({ text, genre_profile }),
      signal,
    }),
};
