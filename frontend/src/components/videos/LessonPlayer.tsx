import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Chess, type Square } from "chess.js";
import { Maximize2, Check, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { judge, loadSolved, saveSolved, type LessonSpec } from "@/lib/lesson";

const FILES = "abcdefgh";
const GLYPH: Record<string, string> = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

/**
 * Plays a video and stops it at each puzzle's time. The student must find the move
 * on a pop-up board before the video continues. Data-only: everything comes from `spec`.
 */
export default function LessonPlayer({ src, spec, lessonId, onExpired }: { src: string; spec: LessonSpec; lessonId: string; onExpired: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const typed = useRef<HTMLInputElement>(null);
  const [solved, setSolved] = useState<number[]>(() => loadSolved(lessonId));
  const [active, setActive] = useState<number | null>(null);
  const [selected, setSelected] = useState<Square | null>(null);
  const [misses, setMisses] = useState(0);
  const [message, setMessage] = useState("");
  const [good, setGood] = useState(false);
  const [text, setText] = useState("");

  const puzzles = spec.puzzles;
  const next = puzzles.findIndex((_, i) => !solved.includes(i)); // first puzzle not solved yet; -1 = lesson finished
  const done = next === -1;

  const open = useCallback((i: number) => {
    const v = video.current; if (!v) return;
    v.pause();
    if (Math.abs(v.currentTime - puzzles[i].pause_at) > 0.05) v.currentTime = puzzles[i].pause_at;
    setActive(i); setSelected(null); setMisses(0); setMessage(""); setGood(false); setText("");
  }, [puzzles]);

  // Stop at the next unsolved puzzle; pull back anyone who skips past it
  const onTime = () => {
    const v = video.current; if (!v || active !== null || next === -1) return;
    const p = puzzles[next];
    if (v.currentTime >= p.pause_at - 0.05) open(next);
  };
  const onSeeking = () => {
    const v = video.current; if (!v || next === -1) return;
    if (v.currentTime > puzzles[next].pause_at + 0.3) open(next);
  };
  // A paused overlay must not be able to resume by keyboard / controls
  const onPlay = () => { if (active !== null) video.current?.pause(); };

  const game = useMemo(() => (active === null ? null : new Chess(puzzles[active].fen)), [active, puzzles]);
  const turn = game?.turn() ?? "w";
  const flipped = turn === "b"; // the student's side is at the bottom

  const finishPuzzle = (i: number) => {
    setGood(true);
    const p = puzzles[i];
    setMessage(p.explanation ? `Yes! ${p.explanation}` : "Yes! That's the move.");
    window.setTimeout(() => {
      const ns = solved.includes(i) ? solved : [...solved, i];
      setSolved(ns); saveSolved(lessonId, ns);
      setActive(null);
      const v = video.current;
      if (v) { v.currentTime = p.resume_at ?? p.pause_at; if (ns.length < puzzles.length) void v.play().catch(() => undefined); }
    }, 1400);
  };

  const attempt = (input: { san?: string; from?: string; to?: string }) => {
    if (active === null || good) return;
    const r = judge(puzzles[active], input);
    if (!r) { setMessage(input.san ? "That isn't a legal move here. Try again." : ""); setSelected(null); return; }
    if (r.correct) { finishPuzzle(active); return; }
    setMisses((m) => m + 1); setSelected(null);
    setMessage(`${r.san} isn't it. Look again!`);
  };

  const squareClick = (sq: Square) => {
    if (!game || good) return;
    const piece = game.get(sq);
    if (selected && selected !== sq) {
      if (piece && piece.color === turn) { setSelected(sq); return; }
      attempt({ from: selected, to: sq }); return;
    }
    setSelected(piece && piece.color === turn ? sq : null);
  };

  const submitText = (e: FormEvent) => { e.preventDefault(); if (text.trim()) { attempt({ san: text }); setText(""); } };

  useEffect(() => { if (active !== null) typed.current?.focus({ preventScroll: true }); }, [active]);

  const goFullscreen = () => { const el = wrap.current; if (!el) return; if (document.fullscreenElement) void document.exitFullscreen(); else void el.requestFullscreen?.(); };

  const jump = (t: number) => { const v = video.current; if (!v) return; const limit = done ? Infinity : puzzles[next].pause_at; v.currentTime = Math.min(t, limit); };

  const board = useMemo(() => {
    if (!game) return [];
    const rows = [] as { sq: Square; piece: { type: string; color: string } | null; dark: boolean }[][];
    for (let r = 0; r < 8; r++) {
      const row = [];
      for (let c = 0; c < 8; c++) {
        const file = flipped ? 7 - c : c, rank = flipped ? r : 7 - r;
        const sq = `${FILES[file]}${rank + 1}` as Square;
        row.push({ sq, piece: game.get(sq) ?? null, dark: (file + rank) % 2 === 0 });
      }
      rows.push(row);
    }
    return rows;
  }, [game, flipped]);

  const p = active !== null ? puzzles[active] : null;

  return (
    <div>
      <div ref={wrap} className="relative bg-black">
        <video
          ref={video} src={src} controls controlsList="nofullscreen" playsInline preload="auto"
          onTimeUpdate={onTime} onSeeking={onSeeking} onPlay={onPlay} onError={onExpired}
          className="block w-full aspect-video bg-black"
        />
        <button type="button" onClick={goFullscreen} aria-label="Full screen" className="absolute right-2 top-2 rounded bg-black/60 p-2 text-white hover:bg-black/80">
          <Maximize2 className="h-4 w-4" aria-hidden />
        </button>

        {p && game && (
          <div role="dialog" aria-label={`Puzzle ${active! + 1} of ${puzzles.length}`} className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-900/90 p-2 text-white">
            <p className="text-center text-sm sm:text-base font-semibold" aria-live="polite">{p.prompt}</p>
            <div className="grid aspect-square h-[58%] max-h-[420px] min-h-[150px] grid-cols-8 overflow-hidden rounded border-2 border-amber-200/60" role="group" aria-label="Chess board">
              {board.flat().map(({ sq, piece, dark }) => (
                <button
                  key={sq} type="button" onClick={() => squareClick(sq)}
                  aria-label={`${sq}${piece ? ` ${piece.color === "w" ? "white" : "black"} ${({ k: "king", q: "queen", r: "rook", b: "bishop", n: "knight", p: "pawn" } as Record<string, string>)[piece.type]}` : ""}`}
                  aria-pressed={selected === sq}
                  className={`flex items-center justify-center leading-none ${dark ? "bg-emerald-700" : "bg-amber-100"} ${selected === sq ? "ring-4 ring-inset ring-yellow-400" : ""}`}
                  style={{ fontSize: "min(5.2vw, 30px)" }}
                >
                  {piece && (
                    <span style={{ color: piece.color === "w" ? "#fff" : "#111", textShadow: piece.color === "w" ? "0 0 2px #000,0 0 2px #000,0 0 2px #000" : "0 0 1px #fff" }}>{GLYPH[piece.type]}</span>
                  )}
                </button>
              ))}
            </div>
            <form onSubmit={submitText} className="flex w-full max-w-sm items-center gap-2">
              <label htmlFor={`mv-${lessonId}`} className="sr-only">Type your move, for example Nxe4</label>
              <Input id={`mv-${lessonId}`} ref={typed} value={text} onChange={(e) => setText(e.target.value)} placeholder="Or type it: Nxe4" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={12} className="h-9 bg-white text-slate-900" disabled={good} />
              <Button type="submit" size="sm" disabled={good || !text.trim()} className="bg-amber-500 text-slate-900 hover:bg-amber-400">Go</Button>
            </form>
            <p role="status" aria-live="polite" className={`min-h-5 text-center text-sm ${good ? "text-green-300" : "text-amber-200"}`}>
              {message || (misses >= 2 && p.hint ? `Hint: ${p.hint}` : "")}
            </p>
            {misses >= 4 && !good && <p className="text-xs text-slate-300">Stuck? One accepted answer is {p.answers[0]}.</p>}
          </div>
        )}
      </div>

      <div className="space-y-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-1" aria-label={`Puzzle stars: ${solved.length} of ${puzzles.length}`}>
          <Star className="h-4 w-4 text-amber-500" aria-hidden />
          {puzzles.map((pz, i) => (
            <button
              key={i} type="button" disabled={!solved.includes(i)} onClick={() => jump(pz.pause_at)}
              aria-label={`Puzzle ${i + 1}, ${fmt(pz.pause_at)}${solved.includes(i) ? ", solved" : ", locked"}`}
              className={`h-6 min-w-6 rounded px-1 text-xs ${solved.includes(i) ? "bg-amber-400 text-slate-900" : "bg-gray-200 text-gray-500"}`}
            >{i + 1}</button>
          ))}
          <span className="ml-2 text-xs text-gray-600">{solved.length}/{puzzles.length}</span>
        </div>
        {done && <p role="status" className="flex items-center gap-1 text-sm text-green-700"><Check className="h-4 w-4" aria-hidden /> Lesson complete! You can jump anywhere now.</p>}
        {spec.chapters.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {spec.chapters.map((c) => {
              const locked = !done && next !== -1 && c.t > puzzles[next].pause_at;
              return (
                <li key={c.t}>
                  <button type="button" disabled={locked} onClick={() => jump(c.t)} className="rounded border border-gray-300 px-2 py-1 text-xs text-blue-900 hover:bg-gray-50 disabled:opacity-40">
                    {fmt(c.t)} {c.name}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {solved.length > 0 && !done && <button type="button" className="text-xs text-gray-500 underline" onClick={() => { setSolved([]); saveSolved(lessonId, []); const v = video.current; if (v) v.currentTime = 0; }}>Start over</button>}
      </div>
    </div>
  );
}
