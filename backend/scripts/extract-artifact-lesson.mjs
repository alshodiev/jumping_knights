#!/usr/bin/env node
/**
 * Turns a lesson author's timings file into the two things the site needs:
 *   <out>/lesson.mp4   copied from the mp4 named in the json (it must sit next to the json)
 *   <out>/lesson.json  the lesson spec, in the format the server validates
 *
 * Usage:  node scripts/extract-artifact-lesson.mjs <lesson-timings.json> [out-folder] [--board=left,top,size] [--orientation=black]
 *  --board = where the video draws its chessboard, as % of the video width (so the playable board sits on it)
 * Reads plain JSON only; nothing from the file is executed.
 */
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const opt = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split("=")[1];
const [input, outDir = "./lesson-out"] = args;
if (!input) { console.error("Usage: node scripts/extract-artifact-lesson.mjs <lesson-timings.json> [out-folder]"); process.exit(2); }
const D = JSON.parse(fs.readFileSync(input, "utf8"));
fs.mkdirSync(outDir, { recursive: true });

const video = String(D.video ?? "");
const mp4 = path.join(path.dirname(input), path.basename(video));
if (video && fs.existsSync(mp4)) { fs.copyFileSync(mp4, path.join(outDir, "lesson.mp4")); console.log(`video: ${video} -> ${outDir}/lesson.mp4`); }
else console.warn(`warning: ${video || "(no video named)"} not found next to the json; upload the mp4 yourself.`);

const main = (D.moves ?? []).filter((m) => !m.side_line);
// the position BEFORE a move is the position stored on the entry just before it (entry 0 is the start position)
const fenBefore = (idx) => main[idx - 1]?.fen;
const clean = (a) => String(a ?? "").trim().replace(/^\d+\s*\.+\s*/, "").replace(/[+#!?]+$/g, "").trim();

const warn = [];
const puzzles = (D.puzzles ?? []).map((p, i) => {
  let fen = p.fen, last = p.last;
  if (!fen) {
    let idx = -1, best = Infinity;
    main.forEach((m, k) => { if (m.uci === p.answer_uci && Math.abs(m.t - p.pause_at) < best) { best = Math.abs(m.t - p.pause_at); idx = k; } });
    fen = idx > 0 ? fenBefore(idx) : undefined;
    last = idx > 0 ? main[idx - 1]?.uci : undefined;
  }
  if (!fen) { warn.push(`puzzle ${i + 1}: couldn't work out the position`); return null; }
  return {
    pause_at: p.pause_at,
    ...(p.resume_at != null ? { resume_at: p.resume_at } : {}),
    fen,
    ...(last ? { last } : {}),
    prompt: String(p.question ?? "Find the best move!").slice(0, 200),
    answers: [clean(p.answer)],
  };
}).filter(Boolean);

const chapters = [];
const seen = new Set();
for (const m of main) if (m.chapter != null && !seen.has(m.chapter)) { seen.add(m.chapter); chapters.push({ t: m.t, name: String(m.chapter_name ?? `Part ${m.chapter}`).slice(0, 60) }); }

fs.writeFileSync(path.join(outDir, "lesson.json"), JSON.stringify({ version: 1, title: D.title, ...(opt("board") ? { board: (([left, top, size]) => ({ left, top, size }))(opt("board").split(",").map(Number)) } : {}), ...(opt("orientation") ? { orientation: opt("orientation") } : {}), chapters, puzzles }, null, 2));
console.log(`spec: ${puzzles.length} puzzles, ${chapters.length} chapters -> ${outDir}/lesson.json`);
for (const w of warn) console.warn("warning:", w);
puzzles.forEach((p, i) => console.log(`  ${String(i + 1).padStart(2)}. @${p.pause_at}s  "${p.prompt}"  answer ${p.answers[0]}`));
