import { Chess } from "chess.js";

export interface LessonPuzzle {
  pause_at: number;
  resume_at?: number;
  fen: string;
  prompt: string;
  answers: string[];
  hint?: string;
  explanation?: string;
  orientation?: "white" | "black"; // overrides the lesson-level value for this puzzle
  last?: string;
}
export interface LessonSpec {
  version: 1;
  title?: string;
  board?: { left: number; top: number; size: number };
  orientation?: "white" | "black";
  chapters: { t: number; name: string }[];
  puzzles: LessonPuzzle[];
}

/** "6... Nxe4+" -> "Nxe4". Must match backend/src/lessonSpec.ts. */
export const normalizeMove = (s: string) => s.trim().replace(/^\d+\s*\.+\s*/, "").replace(/[+#!?]+$/g, "").trim();

/** Plays `input` (SAN or typed) on the puzzle position. Returns the SAN and whether it is an accepted answer, or null if illegal. */
export function judge(puzzle: LessonPuzzle, input: { san?: string; from?: string; to?: string }): { san: string; correct: boolean } | null {
  const g = new Chess(puzzle.fen);
  try {
    const m = input.san ? g.move(normalizeMove(input.san)) : g.move({ from: input.from!, to: input.to!, promotion: "q" });
    const san = normalizeMove(m.san);
    return { san, correct: puzzle.answers.some((a) => normalizeMove(a) === san) };
  } catch {
    return null;
  }
}

const KEY = (id: string) => `jk-lesson-${id}`;
export function loadSolved(id: string): number[] {
  try { const v = JSON.parse(localStorage.getItem(KEY(id)) ?? "[]"); return Array.isArray(v) ? v.filter((n) => Number.isInteger(n)) : []; } catch { return []; }
}
export const nameKey = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, "").trim().replace(/\s+/g, " ").toLowerCase().slice(0, 40);
const POS = (id: string) => `jk-lesson-pos-${id}`;
export function loadPos(id: string): number { try { const n = Number(localStorage.getItem(POS(id))); return Number.isFinite(n) && n > 0 ? n : 0; } catch { return 0; } }
export function savePos(id: string, t: number) { try { localStorage.setItem(POS(id), String(Math.floor(t * 10) / 10)); } catch { /* ok */ } }
const LAST = "jk-student-name";
export const lastName = () => { try { return localStorage.getItem(LAST) ?? ""; } catch { return ""; } };
export const rememberName = (n: string) => { try { localStorage.setItem(LAST, n); } catch { /* ok */ } };
export function saveSolved(id: string, solved: number[]) {
  try { localStorage.setItem(KEY(id), JSON.stringify(solved)); } catch { /* private mode: progress just isn't remembered */ }
}

/** Validates a lesson file the coach picked, before it is sent (the server checks again). */
export function parseSpecFile(text: string): LessonSpec {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("That file isn't valid JSON."); }
  const s = raw as Partial<LessonSpec>;
  if (!s || s.version !== 1 || !Array.isArray(s.puzzles) || s.puzzles.length === 0) throw new Error("That doesn't look like a lesson file (needs version 1 and a list of puzzles).");
  return { chapters: [], ...s } as LessonSpec;
}
