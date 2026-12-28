import { Chess } from "chess.js";
import { z } from "zod";

/**
 * An interactive lesson = a normal private video + this small JSON spec.
 * The spec is data only (no code), so a coach can never put a script on the site.
 */
const time = z.number().min(0).max(24 * 3600);

export const puzzleSchema = z.object({
  pause_at: time,                         // second of the video where it stops
  resume_at: time.optional(),             // where it continues after a correct move (default: pause_at)
  fen: z.string().max(100),               // position shown on the pop-up board
  prompt: z.string().trim().min(1).max(200),
  answers: z.array(z.string().trim().min(2).max(12)).min(1).max(8), // accepted moves, SAN like "Nxe4"
  hint: z.string().trim().max(200).optional(),
  explanation: z.string().trim().max(300).optional(),
  orientation: z.enum(["white", "black"]).optional(), // which side is at the bottom for THIS puzzle (overrides the lesson-level value)
  last: z.string().regex(/^[a-h][1-8][a-h][1-8][qrbn]?$/).optional(), // the move just played (highlighted), like "f6d5"
});

export const lessonSpecSchema = z.object({
  version: z.literal(1),
  title: z.string().trim().max(120).optional(),
  // where the video itself draws its chessboard, as % of the video width (0-100). The playable board sits exactly on it.
  board: z.object({ left: z.number().min(0).max(100), top: z.number().min(0).max(100), size: z.number().min(10).max(100) }).optional(),
  orientation: z.enum(["white", "black"]).optional(), // which side is at the bottom (default: side to move)
  chapters: z.array(z.object({ t: time, name: z.string().trim().min(1).max(60) })).max(60).default([]),
  puzzles: z.array(puzzleSchema).min(1).max(60),
}).superRefine((spec, ctx) => {
  let last = -1;
  spec.puzzles.forEach((p, i) => {
    const bad = (message: string) => ctx.addIssue({ code: "custom", path: ["puzzles", i], message: `Puzzle ${i + 1}: ${message}` });
    if (p.pause_at <= last) bad("must come later in the video than the one before it.");
    last = p.pause_at;
    if (p.resume_at !== undefined && p.resume_at < p.pause_at) bad("resume_at can't be before pause_at.");
    let g: Chess;
    try { g = new Chess(p.fen); } catch { return bad("the position (FEN) isn't valid."); }
    for (const a of p.answers) {
      try { g.move(normalizeMove(a)); g.undo(); } catch { bad(`"${a}" isn't a legal move in that position.`); }
    }
  });
});

export type LessonSpec = z.infer<typeof lessonSpecSchema>;

/** "6... Nxe4+" -> "Nxe4". Same rule the student's player uses. */
export function normalizeMove(s: string): string {
  return s.trim().replace(/^\d+\s*\.+\s*/, "").replace(/[+#!?]+$/g, "").trim();
}
