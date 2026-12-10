#!/usr/bin/env node
/**
 * Turns a saved single-file HTML lesson (like "The Stafford Gambit") into the two files the site needs:
 *   <out>/lesson.mp4   the embedded video
 *   <out>/lesson.json  the lesson spec (validated the same way the server does)
 *
 * Usage:  node scripts/extract-artifact-lesson.mjs <saved-lesson.html> [out-folder]
 * The HTML is treated as DATA: nothing in it is executed. Data is read with JSON.parse only.
 */
import fs from "node:fs";
import path from "node:path";
import { Chess } from "chess.js";

const [, , input, outDir = "./lesson-out"] = process.argv;
if (!input) { console.error("Usage: node scripts/extract-artifact-lesson.mjs <saved-lesson.html> [out-folder]"); process.exit(2); }
const html = fs.readFileSync(input, "utf8");
fs.mkdirSync(outDir, { recursive: true });

// ---- 1. the video (base64 inside the page) ----
let b64 = html.match(/data:video\/mp4;base64,([A-Za-z0-9+/=]+)/)?.[1];
if (!b64) {
  const m = html.match(/["'>]((?:AAAA[A-Za-z0-9+/]{4}ZnR5cA)[A-Za-z0-9+/=]{100000,})/); // "....ftyp" start of an mp4
  b64 = m?.[1];
}
if (!b64) { console.error("No embedded mp4 found."); process.exit(1); }
const mp4 = Buffer.from(b64, "base64");
if (mp4.slice(4, 8).toString() !== "ftyp") { console.error("The embedded data is not an mp4."); process.exit(1); }
fs.writeFileSync(path.join(outDir, "lesson.mp4"), mp4);
console.log(`video: ${(mp4.length / 1048576).toFixed(1)} MB -> ${outDir}/lesson.mp4`);

// ---- 2. the lesson data object (balanced { } after "D =") ----
function balanced(src, start) {
  let depth = 0, inStr = null, esc = false;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === inStr) inStr = null; continue; }
    if (c === '"' || c === "'") inStr = c;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  return null;
}
const decl = html.match(/\b(?:const|let|var)\s+D\s*=\s*\{/);
if (!decl) { console.error("Couldn't find the lesson data object (D)."); process.exit(1); }
const objText = balanced(html, decl.index + decl[0].length - 1);
let D;
try { D = JSON.parse(objText); } catch (e) { console.error("The data object isn't plain JSON, so it was not read (nothing was executed):", e.message); process.exit(1); }

// ---- 3. positions: replay the main line to know the board before each answer ----
const names = (() => { const m = html.match(/\b(?:const|let|var)\s+NAMES\s*=\s*(\[[^\]]*\])/); try { return m ? JSON.parse(m[1]) : []; } catch { return []; } })();
const main = (D.moves ?? []).filter((m) => !m.side_line);
const g = new Chess();
const before = []; // fen before each main-line move
const played = [];
for (const m of main) {
  before.push(g.fen());
  try { played.push(g.move({ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), promotion: m.uci[4] })); } catch { played.push(null); console.warn(`warning: move "${m.san}" at ${m.t}s doesn't replay on the main line`); }
}
const warn = [];
const puzzles = (D.puzzles ?? []).map((p, i) => {
  // the answer move: same uci, at or just after the pause time
  let idx = -1, best = Infinity;
  main.forEach((m, k) => { if (m.uci === p.answer_uci && Math.abs(m.t - p.pause_at) < best) { best = Math.abs(m.t - p.pause_at); idx = k; } });
  if (idx < 0 || !played[idx]) { warn.push(`puzzle ${i + 1}: answer ${p.answer} not found on the main line`); return null; }
  const san = played[idx].san.replace(/[+#]+$/, "");
  const label = String(p.answer ?? "").trim();
  return {
    pause_at: p.pause_at,
    ...(p.resume_at != null ? { resume_at: p.resume_at } : {}),
    fen: before[idx],
    prompt: String(p.question ?? "Find the best move!").slice(0, 200),
    answers: [...new Set([san, label.replace(/^\d+\s*\.+\s*/, "").replace(/[+#]+$/, "")])].filter(Boolean),
    explanation: undefined,
    _check: label,
  };
}).filter(Boolean);
const spec = {
  version: 1,
  chapters: (() => { const seen = new Map(); main.forEach((m) => { if (m.chapter != null && !seen.has(m.chapter)) seen.set(m.chapter, m.t); }); return [...seen].map(([c, t]) => ({ t, name: String(names[c] ?? names[c - 1] ?? `Part ${c}`).slice(0, 60) })); })(),
  puzzles: puzzles.map(({ _check, explanation, ...rest }) => rest),
};
fs.writeFileSync(path.join(outDir, "lesson.json"), JSON.stringify(spec, null, 2));
console.log(`spec: ${spec.puzzles.length} puzzles, ${spec.chapters.length} chapters -> ${outDir}/lesson.json`);
for (const w of warn) console.warn("warning:", w);
console.log("\nCheck these by eye (the original's labels can disagree with the move):");
puzzles.forEach((p, i) => console.log(`  ${String(i + 1).padStart(2)}. @${p.pause_at}s  "${p.prompt}"  answer ${p.answers.join(" / ")}`));
