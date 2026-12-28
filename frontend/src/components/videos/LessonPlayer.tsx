import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent as RPointerEvent } from "react";
import { Chess, type PieceSymbol, type Square } from "chess.js";
import { Check, Maximize2, Star } from "lucide-react";
import { judge, lastName, loadPos, loadSolved, nameKey, rememberName, savePos, saveSolved, type LessonPuzzle, type LessonSpec } from "@/lib/lesson";
import { getProgress, putProgress } from "@/lib/videosApi";

// The 12 piece pictures (same ones the original lesson used)
const PIECE_URLS = Object.fromEntries(
  Object.entries(import.meta.glob("@/assets/pieces/*.svg", { eager: true, query: "?url", import: "default" }) as Record<string, string>)
    .map(([path, url]) => [path.split("/").pop()!.replace(".svg", ""), url]),
) as Record<string, string>;
const pieceKey = (p: { color: string; type: string }) => p.color + p.type.toUpperCase();

const FILES = "abcdefgh";
const LT = "#fff6dc", DK = "#56a0e8", ORANGE = "#ff8a1e";
const NARROW_BELOW = 520; // px of video width
const DEFAULT_BOARD = { left: 27.083, top: 5.833, size: 45.833 }; // centred on a 16:9 frame
const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const PN: Record<string, string> = { n: "knight", b: "bishop", r: "rook", q: "queen", k: "king", p: "pawn" };
const cleanTyped = (s: string) => s.toLowerCase().replace(/[\s\-+#!?.,:]/g, "").replace(/0/g, "o").replace(/takes|captures|to/g, "");

let ac: AudioContext | null = null;
function beep(ok: boolean) {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ac = ac ?? new Ctx();
    (ok ? [523, 659, 784, 1047] : [300, 220]).forEach((f, n) => {
      const o = ac!.createOscillator(), g = ac!.createGain();
      o.frequency.value = f; o.type = ok ? "sine" : "square";
      const t0 = ac!.currentTime + n * (ok ? 0.09 : 0.14);
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(ok ? 0.22 : 0.08, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.3);
      o.connect(g).connect(ac!.destination); o.start(t0); o.stop(t0 + 0.32);
    });
  } catch { /* no sound is fine */ }
}

/** from/to of a puzzle's first accepted answer (used for the hint glow and arrow) */
function answerSquares(p: LessonPuzzle): { from: Square; to: Square } | null {
  try { const m = new Chess(p.fen).move(p.answers[0].replace(/^\d+\s*\.+\s*/, "").replace(/[+#!?]+$/g, "")); return { from: m.from, to: m.to }; } catch { return null; }
}

interface DragState { id: number; from: Square; x0: number; y0: number; x: number; y: number; moved: boolean; size: number; key: string }

/**
 * Plays the lesson video and stops it at each puzzle. The playable board sits exactly on the
 * chessboard the video itself shows, so the child moves the pieces on the board they see.
 * Drag, tap-then-tap and typed moves all work. Everything comes from `spec` (data only).
 */
export default function LessonPlayer({ src, spec, lessonId, onExpired, preview = false }: { src: string; spec: LessonSpec; lessonId: string; onExpired: () => void; preview?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const boardEl = useRef<HTMLDivElement>(null);
  const puzzles = spec.puzzles;

  // A student must give a name before the video plays; progress is saved per name (on this device and in the cloud).
  const [student, setStudent] = useState<string | null>(preview ? "Preview" : null);
  const [nameInput, setNameInput] = useState(() => lastName());
  const [joining, setJoining] = useState(false);
  const [joinNote, setJoinNote] = useState("");
  const [solved, setSolved] = useState<number[]>(() => (preview ? loadSolved(lessonId) : []));
  const progressKey = preview || !student ? lessonId : `${lessonId}::${nameKey(student)}`;
  const [active, setActive] = useState<number | null>(null);
  const [fen, setFen] = useState<string>(puzzles[0].fen);
  const [sel, setSel] = useState<Square | null>(null);
  const [wrong, setWrong] = useState<[Square, Square] | null>(null);
  const [good, setGood] = useState<[Square, Square] | null>(null);
  const [tries, setTries] = useState(0);
  const [say, setSay] = useState<{ text: string; kind: "ask" | "ok" | "bad" | "" }>({ text: "", kind: "" });
  const [drag, setDrag] = useState<DragState | null>(null);
  const [typed, setTyped] = useState("");
  const [narrow, setNarrow] = useState(false);
  const [fs, setFs] = useState(false);
  const [shake, setShake] = useState(0);
  const dragRef = useRef<DragState | null>(null);
  dragRef.current = drag;

  const next = puzzles.findIndex((_, i) => !solved.includes(i));
  const done = next === -1;
  const p = active !== null ? puzzles[active] : null;
  const isSolved = active !== null && solved.includes(active);
  const board = spec.board ?? DEFAULT_BOARD;
  const turn = useMemo(() => new Chess(p?.fen ?? puzzles[0].fen).turn(), [p, puzzles]);
  // The board is always seen from the side to move, read from the puzzle's FEN (Black's turn = from Black's side).
  // Neither `orientation` field is used, so lesson files and the Coach page need no changes.
  const bottom = (p?.fen ?? puzzles[0].fen).split(" ")[1] === "b" ? "black" : "white";

  // ---- the unit: 1% of the video width, so everything scales with the video ----
  useEffect(() => {
    const el = box.current; if (!el) return;
    // Only phones get the big board that fills the video (easy to tap). Laptops and tablets use the board the video draws.
    const measure = () => setNarrow(el.getBoundingClientRect().width < NARROW_BELOW);
    measure();
    const ro = new ResizeObserver(measure); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const on = () => setFs(document.fullscreenElement === wrap.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);

  // ---- saving where the student stopped ----
  const solvedRef = useRef(solved); solvedRef.current = solved;
  const persist = useCallback((ns: number[], opts: { reset?: boolean; keepalive?: boolean } = {}) => {
    saveSolved(progressKey, ns);
    const t = video.current?.currentTime ?? 0;
    savePos(progressKey, t);
    if (preview || !student) return;
    void putProgress(lessonId, { name: student, solved: ns, position: t, reset: opts.reset }, opts.keepalive).catch(() => undefined); // the device copy still works offline
  }, [progressKey, preview, student, lessonId]);

  useEffect(() => {
    const v = video.current; if (!v || preview || !student) return;
    const save = () => persist(solvedRef.current);
    const id = window.setInterval(() => { if (!v.paused) save(); }, 15000);
    const hide = () => persist(solvedRef.current, { keepalive: true });
    v.addEventListener("pause", save); window.addEventListener("pagehide", hide);
    return () => { window.clearInterval(id); v.removeEventListener("pause", save); window.removeEventListener("pagehide", hide); };
  }, [persist, preview, student]);

  const join = async (e: FormEvent) => {
    e.preventDefault();
    const name = nameInput.replace(/\s+/g, " ").trim();
    if (!name || joining) return;
    setJoining(true); setJoinNote("");
    const key = `${lessonId}::${nameKey(name)}`;
    let sv: number[] = loadSolved(key), pos = loadPos(key);
    try {
      const r = await getProgress(lessonId, name);
      if (r.found) { sv = [...new Set([...sv, ...r.solved])].sort((a, b) => a - b); pos = Math.max(pos, r.position); }
    } catch { setJoinNote("Couldn't reach the server, so we're using what this device remembers."); }
    sv = sv.filter((n) => n >= 0 && n < puzzles.length);
    rememberName(name);
    setSolved(sv); saveSolved(key, sv);
    const firstOpen = puzzles.findIndex((_, i) => !sv.includes(i));
    const v = video.current;
    if (v) { const t = firstOpen === -1 ? pos : Math.min(pos, puzzles[firstOpen].pause_at); if (t > 1) v.currentTime = t; }
    setStudent(name); setJoining(false);
  };
  const switchStudent = () => { video.current?.pause(); persist(solved); setActive(null); setSolved([]); setStudent(null); };

  // ---- puzzle flow ----
  const clearDrag = useCallback(() => setDrag(null), []);
  const startPuzzle = useCallback((i: number) => {
    const pz = puzzles[i];
    setActive(i); setFen(pz.fen); setSel(null); setWrong(null); setGood(null); setTries(0); setTyped(""); setDrag(null);
    setSay({ text: `Puzzle ${i + 1}: ${pz.prompt}`, kind: "ask" });
  }, [puzzles]);

  const guard = useCallback(() => {
    const v = video.current; if (!v) return;
    const i = puzzles.findIndex((pz, k) => !solved.includes(k) && pz.pause_at <= v.currentTime + 0.04);
    if (i < 0) return;
    if (!v.paused) v.pause();
    if (v.currentTime > puzzles[i].pause_at + 0.3) v.currentTime = puzzles[i].pause_at;
    if (active !== i) startPuzzle(i);
  }, [puzzles, solved, active, startPuzzle]);

  useEffect(() => {
    const v = video.current; if (!v) return;
    let raf = 0;
    const tick = () => { guard(); if (!v.paused) raf = requestAnimationFrame(tick); };
    const onPlayEv = () => { if (!student || (active !== null && !isSolved)) { v.pause(); return; } raf = requestAnimationFrame(tick); };
    const onSeek = () => {
      if (active !== null && !isSolved && v.currentTime < puzzles[active].pause_at - 0.15) { setActive(null); setDrag(null); }
      guard();
    };
    v.addEventListener("play", onPlayEv); v.addEventListener("seeking", onSeek); v.addEventListener("timeupdate", guard);
    return () => { cancelAnimationFrame(raf); v.removeEventListener("play", onPlayEv); v.removeEventListener("seeking", onSeek); v.removeEventListener("timeupdate", guard); };
  }, [guard, active, isSolved, puzzles, student]);

  const tryMove = (from: Square, to: Square) => {
    if (active === null || p === null || isSolved || wrong) return;
    setDrag(null); setSel(null);
    const r = judge(p, { from, to });
    if (!r) { setShake((n) => n + 1); setSay({ text: "That piece can't go there. Try another move!", kind: "bad" }); return; }
    const g = new Chess(p.fen); g.move({ from, to, promotion: "q" }); setFen(g.fen());
    if (r.correct) {
      const ns = solved.includes(active) ? solved : [...solved, active];
      setSolved(ns); persist(ns);
      setGood([from, to]);
      setSay({ text: `Yes! ${p.answers[0]} is right. ${p.explanation ?? "Super job!"}`, kind: "ok" });
      beep(true);
    } else {
      const t = tries + 1;
      setTries(t); setWrong([from, to]); beep(false);
      setSay({ text: t >= 4 ? "Not quite. Take it back and follow the green arrow!" : t >= 2 ? "Not quite. Take it back. Hint: the glowing piece moves!" : "Not quite! Take it back and try again.", kind: "bad" });
    }
  };
  const takeBack = () => {
    if (!wrong || !p || active === null) return;
    setWrong(null); setFen(p.fen);
    setSay({ text: `Puzzle ${active + 1}: ${p.prompt}`, kind: "ask" });
  };
  const keepWatching = () => {
    const v = video.current; const i = active;
    setActive(null); setGood(null); setWrong(null); setSel(null);
    setSay({ text: "Great! Keep watching. I'll stop again at the next puzzle.", kind: "" });
    if (v && i !== null) {
      const t = puzzles[i].resume_at;
      if (t !== undefined && v.currentTime < t) v.currentTime = t;
      if (!(solved.length >= puzzles.length)) void v.play().catch(() => undefined);
    }
  };

  // ---- typed moves ----
  const submitTyped = (e: FormEvent) => {
    e.preventDefault();
    if (active === null || p === null || isSolved) return;
    if (wrong) { setSay({ text: 'Press "Take back" first, then try again.', kind: "bad" }); return; }
    const raw = typed.trim(); if (!raw) return;
    const want = cleanTyped(raw);
    const hits = new Chess(p.fen).moves({ verbose: true }).filter((m) => {
      const forms = [m.san, m.san.replace("x", ""), m.from + m.to, PN[m.piece] + m.to, PN[m.piece] + m.from + m.to];
      if (m.flags.includes("k")) forms.push("castle", "castles", "castlekingside", "oo", "shortcastle");
      if (m.flags.includes("q")) forms.push("castlequeenside", "ooo", "longcastle");
      return forms.some((f) => cleanTyped(f) === want);
    });
    if (!hits.length) { setSay({ text: `I don't know the move "${raw}" here. Try like Nxe4 or Bc5.`, kind: "bad" }); return; }
    if (hits.length > 1) { setSay({ text: "Two pieces can do that. Write it like Nxe4, or drag the piece.", kind: "bad" }); return; }
    setTyped(""); tryMove(hits[0].from, hits[0].to);
  };

  // ---- drag and tap on the board ----
  const squareAt = (x: number, y: number): Square | null => {
    const el = document.elementFromPoint(x, y)?.closest("[data-sq]") as HTMLElement | null;
    return (el?.dataset.sq as Square) ?? null;
  };
  const mine = (sq: Square) => { const pc = new Chess(fen).get(sq); return pc && pc.color === turn ? pc : null; };

  const onDown = (ev: RPointerEvent) => {
    const d0 = dragRef.current;
    if (d0 && ev.pointerId !== d0.id) { ev.preventDefault(); return; } // a second finger while the first is moving
    if (active === null || isSolved || wrong) return;
    const sq = squareAt(ev.clientX, ev.clientY); if (!sq) return;
    if (sel && sel !== sq && !mine(sq)) { tryMove(sel, sq); return; }
    const pc = mine(sq);
    if (!pc) { setSel(null); return; }
    ev.preventDefault();
    setSel(sq);
    const size = (document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-sq]") as HTMLElement).getBoundingClientRect().width;
    setDrag({ id: ev.pointerId, from: sq, x0: ev.clientX, y0: ev.clientY, x: ev.clientX, y: ev.clientY, moved: false, size, key: pieceKey(pc) });
    try { boardEl.current?.setPointerCapture(ev.pointerId); } catch { /* ok */ }
  };
  useEffect(() => {
    if (!drag) return;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== drag.id) return;
      setDrag((d) => d && (d.moved || Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) >= 6 ? { ...d, x: ev.clientX, y: ev.clientY, moved: true } : { ...d, x: ev.clientX, y: ev.clientY }));
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== drag.id) return;
      const d = drag; setDrag(null);
      if (!d.moved) return;
      const to = squareAt(ev.type === "pointercancel" ? d.x : ev.clientX, ev.type === "pointercancel" ? d.y : ev.clientY);
      if (to && to !== d.from) tryMove(d.from, to); else setSel(null);
    };
    const bail = () => setDrag(null);
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
    window.addEventListener("blur", bail);
    const stale = window.setTimeout(bail, 6000); // a drag left hanging is dropped
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); window.removeEventListener("blur", bail); window.clearTimeout(stale); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag?.id, drag?.moved]);

  // ---- board model ----
  const pos = useMemo(() => new Chess(fen), [fen]);
  const squares: Square[] = useMemo(() => {
    const out: Square[] = [];
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      const file = bottom === "white" ? c : 7 - c, rank = bottom === "white" ? 7 - r : r;
      out.push(`${FILES[file]}${rank + 1}` as Square);
    }
    return out;
  }, [bottom]);
  const dots = useMemo(() => (sel && !wrong ? new Set(pos.moves({ square: sel, verbose: true }).map((m) => m.to)) : new Set<string>()), [sel, pos, wrong]);
  const hl = p?.last && !wrong && !good ? [p.last.slice(0, 2), p.last.slice(2, 4)] : [];
  const ans = p ? answerSquares(p) : null;
  const hint = tries >= 2 && wrong === null && ans && !isSolved ? ans.from : null;
  const arrow = tries >= 4 && wrong === null && ans && !isSolved ? ans : null;
  const center = (s: Square) => { const i = squares.indexOf(s); return [(i % 8) + 0.5, Math.floor(i / 8) + 0.5]; };

  const goFullscreen = () => { const el = wrap.current; if (!el) return; if (document.fullscreenElement) void document.exitFullscreen(); else void el.requestFullscreen?.(); };
  const jump = (t: number) => { const v = video.current; if (!v) return; v.currentTime = done ? t : Math.min(t, puzzles[next].pause_at); };
  const asking = p !== null;

  const U = (n: number) => `calc(var(--u) * ${n})`;
  const boxStyle: CSSProperties = { ["--u" as string]: "1%", width: fs ? "min(100vw, 177.77vh)" : "100%" };
  // --u must be a length: 1% of the box width, measured in px by the browser through `width`
  return (
    <div>
      <div ref={wrap} className={fs ? "flex h-screen w-screen items-center justify-center bg-black" : "bg-black"}>
        <div ref={box} className="relative mx-auto" style={{ width: boxStyle.width }}>
          <Units>
            <video
              ref={video} src={src} controls={Boolean(student)} controlsList="nofullscreen" tabIndex={student ? 0 : -1} playsInline preload="auto" onError={onExpired}
              className="block w-full aspect-video bg-black"
            />
            {!student && (
              <form onSubmit={join} className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-slate-900/95 p-4 text-center text-white">
                <label htmlFor={`name-${lessonId}`} className="text-lg font-bold sm:text-2xl">What is your name?</label>
                <input
                  id={`name-${lessonId}`} value={nameInput} onChange={(e) => setNameInput(e.target.value)} maxLength={40} autoComplete="given-name" autoFocus
                  placeholder="Type your name" className="h-11 w-full max-w-xs rounded-lg border-2 border-amber-300 bg-white px-3 text-center text-lg text-slate-900"
                />
                <button type="submit" disabled={!nameInput.trim() || joining} className="h-11 rounded-full bg-amber-500 px-8 text-lg font-extrabold text-slate-900 hover:bg-amber-400 disabled:opacity-50">{joining ? "Loading…" : "Start"}</button>
                <p className="max-w-sm text-xs text-slate-300 sm:text-sm">We save your place. Next time, type the same name to continue where you stopped. A new name starts from the beginning.</p>
                {joinNote && <p role="alert" className="text-xs text-amber-200">{joinNote}</p>}
              </form>
            )}
            <button type="button" onClick={goFullscreen} aria-label="Full screen" className="absolute right-2 top-2 z-10 rounded bg-black/60 p-2 text-white hover:bg-black/80">
              <Maximize2 className="h-4 w-4" aria-hidden />
            </button>
            {asking && narrow && <div aria-hidden style={{ height: `calc(${U(43.75)} + 66px)` }} />}

            {asking && (
              <>
                {/* the question card (wide screens) */}
                {!narrow && (
                  <div className="absolute z-[6] flex flex-col justify-center text-center font-bold" style={{ left: U(1.2), top: U(5.83), width: U(24.4), height: U(45.83), background: "#fffdf5", border: `${U(0.4)} solid ${ORANGE}`, borderRadius: U(1.4), padding: U(0.9), color: "#1d2f5c", fontSize: `clamp(11px, ${U(1.6)}, 22px)` }}>
                    {p!.prompt}
                  </div>
                )}
                {!narrow && (
                  <div className="absolute z-[6] flex items-center justify-center font-extrabold text-white" style={{ left: U(board.left), top: U(0.73), width: U(board.size), height: U(3.54), borderRadius: 999, background: ORANGE, fontSize: `clamp(11px, ${U(1.9)}, 26px)`, boxShadow: `0 0 0 ${U(0.3)} #fff` }}>
                    Your turn! Move on the board
                  </div>
                )}

                {/* the playable board, exactly over the video's own board */}
                <div
                  className="jk-rise absolute z-[6]"
                  style={narrow ? { left: 0, top: 0, width: U(100), height: U(100) } : { left: U(board.left), top: U(board.top), width: U(board.size), height: U(board.size) }}
                >
                  <div
                    key={shake} ref={boardEl} role="grid" aria-label="Chessboard: make your move" onPointerDown={onDown}
                    className={`jk-halo grid h-full w-full select-none ${shake ? "jk-shake" : ""}`}
                    style={{ gridTemplateColumns: "repeat(8, 1fr)", touchAction: "none", position: "relative", ["--u" as string]: "inherit" }}
                  >
                    {squares.map((sq, i) => {
                      const dark = (FILES.indexOf(sq[0]) + Number(sq[1]) - 1) % 2 === 0;
                      const pc = pos.get(sq);
                      const overlay = wrong?.includes(sq) ? "rgba(229,56,75,.55)" : good?.includes(sq) ? "rgba(34,169,90,.55)" : sel === sq ? "rgba(255,190,40,.7)" : hl.includes(sq) ? "rgba(255,222,60,.55)" : null;
                      return (
                        <div key={sq} data-sq={sq} role="gridcell" aria-label={sq} className="relative cursor-pointer" style={{ background: dark ? DK : LT }}>
                          {overlay && <div className="absolute inset-0" style={{ background: overlay }} />}
                          {hint === sq && <div className="jk-glow absolute" style={{ inset: "6%", borderRadius: "50%", boxShadow: "0 0 0 3px #22a95a, 0 0 14px 4px rgba(34,169,90,.85)", zIndex: 2 }} />}
                          {dots.has(sq) && <div className="absolute" style={{ left: "36%", top: "36%", width: "28%", height: "28%", borderRadius: "50%", background: "rgba(20,40,80,.3)", zIndex: 2 }} />}
                          {pc && <img src={PIECE_URLS[pieceKey(pc)]} alt="" draggable={false} className="absolute inset-0 h-full w-full" style={{ zIndex: 1, opacity: drag?.moved && drag.from === sq ? 0.25 : 1 }} />}
                          {i % 8 === 0 && <span className="pointer-events-none absolute z-[3] font-bold" style={{ left: "4%", top: "1%", fontSize: "clamp(7px, 1.1vw, 13px)", color: dark ? LT : DK }}>{sq[1]}</span>}
                          {i >= 56 && <span className="pointer-events-none absolute z-[3] font-bold" style={{ right: "4%", bottom: 0, fontSize: "clamp(7px, 1.1vw, 13px)", color: dark ? LT : DK }}>{sq[0]}</span>}
                        </div>
                      );
                    })}
                    {arrow && (
                      <svg className="pointer-events-none absolute inset-0 z-[4]" viewBox="0 0 8 8" aria-hidden>
                        <defs><marker id="jk-ah" markerWidth="3" markerHeight="3" refX="1.6" refY="1.5" orient="auto"><path d="M0,0 L3,1.5 L0,3z" fill="#22a95a" /></marker></defs>
                        <line x1={center(arrow.from)[0]} y1={center(arrow.from)[1]} x2={center(arrow.to)[0]} y2={center(arrow.to)[1]} stroke="#22a95a" strokeWidth=".22" strokeLinecap="round" markerEnd="url(#jk-ah)" opacity=".9" />
                      </svg>
                    )}
                  </div>
                </div>

                {/* message and buttons */}
                <div
                  role="status" aria-live="polite"
                  className="absolute z-[6] flex font-bold"
                  style={narrow
                    ? { left: 0, top: U(100), width: "100%", height: 66, flexDirection: "row", alignItems: "center", gap: 8, background: "#fff", borderTop: `3px solid ${ORANGE}`, padding: "8px 10px", color: "#1d2f5c" }
                    : { left: U(75.8), top: U(32), width: U(22.1), flexDirection: "column", gap: U(0.6), background: "#fff", border: `${U(0.4)} solid ${ORANGE}`, borderRadius: U(1.4), padding: U(1), color: "#1d2f5c" }}
                >
                  <p style={{ margin: 0, flex: narrow ? 1 : undefined, fontSize: narrow ? 13 : `clamp(10px, ${U(1.25)}, 18px)`, lineHeight: 1.25, color: say.kind === "bad" ? "#c4243a" : say.kind === "ok" ? "#14803f" : undefined }}>{say.text}</p>
                  {wrong && <PuzzleButton narrow={narrow} onClick={takeBack}>Take back</PuzzleButton>}
                  {isSolved && <PuzzleButton narrow={narrow} onClick={keepWatching}>Keep watching</PuzzleButton>}
                </div>
              </>
            )}
          </Units>

          {drag?.moved && (
            <img src={PIECE_URLS[drag.key]} alt="" draggable={false} className="pointer-events-none fixed z-[99]"
              style={{ left: drag.x - drag.size * 0.57, top: drag.y - drag.size * 0.57, width: drag.size * 1.15, height: drag.size * 1.15, filter: "drop-shadow(0 6px 8px rgba(0,0,0,.35))" }} />
          )}
        </div>
      </div>

      <style>{`
        .jk-rise{animation:jkrise .45s cubic-bezier(.2,1.4,.4,1)}
        @keyframes jkrise{from{transform:scale(.85);opacity:0}to{transform:scale(1);opacity:1}}
        .jk-halo{box-shadow:0 0 0 4px ${ORANGE},0 0 24px 6px rgba(255,138,30,.75);animation:jkhalo 1.1s ease-in-out infinite alternate}
        @keyframes jkhalo{from{box-shadow:0 0 0 4px ${ORANGE},0 0 12px 2px rgba(255,138,30,.5)}to{box-shadow:0 0 0 4px ${ORANGE},0 0 30px 10px rgba(255,138,30,.85)}}
        .jk-glow{animation:jkglow 1s ease-in-out infinite alternate}@keyframes jkglow{from{opacity:.5}to{opacity:1}}
        .jk-shake{animation:jkshake .35s}@keyframes jkshake{25%{transform:translateX(-6px)}75%{transform:translateX(6px)}}
        @media (prefers-reduced-motion:reduce){.jk-rise,.jk-halo,.jk-glow,.jk-shake{animation:none}}
      `}</style>

      <div className="space-y-3 px-4 py-3">
        {!preview && student && <p className="text-sm text-gray-700">Hi, <strong>{student}</strong>! <button type="button" className="text-blue-900 underline" onClick={switchStudent}>Not you? Switch name</button></p>}
        <form onSubmit={submitTyped} className="flex items-center gap-2">
          <label htmlFor={`mv-${lessonId}`} className="text-sm text-gray-600 whitespace-nowrap">Or type your move:</label>
          <input
            id={`mv-${lessonId}`} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Nxe4, Bc5, O-O" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={30}
            disabled={!asking || isSolved} className="h-9 min-w-0 flex-1 rounded border border-gray-300 px-2 text-sm disabled:bg-gray-100"
          />
          <button type="submit" disabled={!asking || isSolved || !typed.trim()} className="h-9 rounded bg-blue-900 px-4 text-sm font-semibold text-white disabled:opacity-40">Go</button>
        </form>

        <div className="flex flex-wrap items-center gap-1" aria-label={`Puzzle stars: ${solved.length} of ${puzzles.length}`}>
          <Star className="h-4 w-4 text-amber-500" aria-hidden />
          {puzzles.map((pz, i) => (
            <button key={i} type="button" disabled={!solved.includes(i)} onClick={() => jump(pz.pause_at)}
              aria-label={`Puzzle ${i + 1}, ${fmt(pz.pause_at)}${solved.includes(i) ? ", solved" : ", locked"}`}
              className={`h-6 min-w-6 rounded px-1 text-xs ${solved.includes(i) ? "bg-amber-400 text-slate-900" : "bg-gray-200 text-gray-500"}`}>{i + 1}</button>
          ))}
          <span className="ml-2 text-xs text-gray-600">{solved.length}/{puzzles.length}</span>
        </div>
        {done && <p role="status" className="flex items-center gap-1 text-sm text-green-700"><Check className="h-4 w-4" aria-hidden /> You finished the whole lesson! Now you can watch any chapter again.</p>}
        {spec.chapters.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {spec.chapters.map((c) => {
              const locked = !done && next !== -1 && c.t > puzzles[next].pause_at;
              return (
                <li key={c.t}><button type="button" disabled={locked} onClick={() => jump(c.t)} className="rounded border border-gray-300 px-2 py-1 text-xs text-blue-900 hover:bg-gray-50 disabled:opacity-40">{fmt(c.t)} {c.name}</button></li>
              );
            })}
          </ul>
        )}
        {solved.length > 0 && !done && <button type="button" className="text-xs text-gray-500 underline" onClick={() => { setSolved([]); clearDrag(); setActive(null); const v = video.current; if (v) v.currentTime = 0; persist([], { reset: true }); }}>Start over</button>}
      </div>
    </div>
  );
}

/** Sets --u to 1% of the box's width in pixels, so sizes written as `calc(var(--u) * N)` scale with the video. */
function Units({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const set = () => el.style.setProperty("--u", `${el.getBoundingClientRect().width / 100}px`);
    set();
    const ro = new ResizeObserver(set); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <div ref={ref} className="relative" style={{ ["--u" as string]: "9.6px" }}>{children}</div>;
}

function PuzzleButton({ narrow, onClick, children }: { narrow: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="rounded-full font-extrabold text-white" style={{ background: ORANGE, padding: narrow ? "6px 12px" : "calc(var(--u) * .5) calc(var(--u) * .8)", minHeight: narrow ? 44 : 0, fontSize: narrow ? 14 : "clamp(10px, calc(var(--u) * 1.2), 17px)" }}>
      {children}
    </button>
  );
}
