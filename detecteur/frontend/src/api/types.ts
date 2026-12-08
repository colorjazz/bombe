// Mirrors backend/app/api/schemas.py (source of truth: GET /openapi.json).

export type Lang = "fr" | "en";

export type GradeLevel = "Secondary 1-2" | "Secondary 3-4" | "Secondary 5" | "CEGEP / College";
export const GRADE_LEVELS: GradeLevel[] = ["Secondary 1-2", "Secondary 3-4", "Secondary 5", "CEGEP / College"];

export type Category = "vocabulary" | "paraphrase" | "process" | "transfer";

export interface VerificationRequest {
  text: string;
  grade_level: GradeLevel;
  flagged_paragraphs?: string[] | null;
  language?: Lang | null;
}

export interface VerificationQuestion {
  category: Category;
  quoted_excerpt: string;
  excerpt_start: number | null;
  excerpt_end: number | null;
  excerpt_found: boolean;
  question: string;
  expected_cues: string;
  warning_signs: string;
}

export interface VerificationCardData {
  language: Lang;
  fairness_note: string;
  questions: VerificationQuestion[];
  grade_level: GradeLevel;
  word_count: number;
  provider: string;
  model: string;
  data_left_machine: boolean;
  warnings: string[];
}

export interface LlmInfo {
  available: boolean;
  provider: string | null;
  model: string | null;
  local: boolean | null;
  detail: string;
}

// Subset of POST /api/analyze used by the app shell.
export interface SegmentScore {
  start: number;
  end: number;
  level: "sentence" | "paragraph";
  score: number;
}

export interface JurorResult {
  id: string;
  name: string;
  status: "ok" | "skipped" | "unavailable" | "error";
  raw_score: number | null;
  calibrated: number | null;
  weight: number;
  explanation: string;
  calibration: string;
}

export interface AnalyzeResult {
  overall_score: number | null;
  verdict: string;
  confidence: string;
  language: { code: Lang | "unknown"; confidence: number; mixed: boolean };
  word_count: number;
  caveats: string[];
  jurors: JurorResult[];
  heatmap: SegmentScore[];
  analyzed_text: string;
}
