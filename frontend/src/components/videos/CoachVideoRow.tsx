import { useRef, useState } from "react";
import LessonPlayer from "@/components/videos/LessonPlayer";
import { parseSpecFile, type LessonSpec } from "@/lib/lesson";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { copyText, formatPosted, formatSize, watchLink } from "@/lib/format";
import { generatePassphrase } from "@/lib/passphrase";
import { coachDelete, coachPatch, coachPlay, coachRemoveStudent, coachSetSpec, coachStudents, type CoachVideo } from "@/lib/videosApi";

type Panel = null | "note" | "title" | "link" | "students" | "password" | "delete";

export default function CoachVideoRow({ video, onChanged }: { video: CoachVideo; onChanged: () => void }) {
  const [panel, setPanel] = useState<Panel>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [src, setSrc] = useState<string | null>(null);
  const [spec, setSpec] = useState<LessonSpec | null>(null);
  const lessonPicker = useRef<HTMLInputElement>(null);
  const [students, setStudents] = useState<{ key: string; name: string; solved: number; updatedAt: number }[] | null>(null);
  const [total, setTotal] = useState(0);
  const loadStudents = async () => { await run(async () => { const r = await coachStudents(video.id); setStudents(r.students); setTotal(r.total); }); };
  const removeStudent = async (key: string) => { if (await run(() => coachRemoveStudent(video.id, key))) await loadStudents(); };

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true); setError(""); setMsg("");
    try { await fn(); if (ok) setMsg(ok); return true; }
    catch (e) { setError((e as Error).message); return false; }
    finally { setBusy(false); }
  };

  const open = (p: Panel) => { setPanel(p === panel ? null : p); setValue(p === "note" ? video.note : p === "title" ? (video.title ?? "") : p === "link" ? (video.link ?? "") : ""); if (p === "students" && p !== panel) void loadStudents(); setError(""); setMsg(""); };
  const watch = () => run(async () => { const r = await coachPlay(video.id); setSrc(r.url); setSpec(r.spec); });
  const attachLesson = async (file: File | undefined) => {
    if (!file) return;
    if (await run(async () => { const n = (await coachSetSpec(video.id, parseSpecFile(await file.text()))).puzzles; setMsg(`Lesson file saved: ${n} puzzles. Press Watch to preview it as a student.`); })) onChanged();
    if (lessonPicker.current) lessonPicker.current.value = "";
  };
  const removeLesson = async () => { if (await run(() => coachSetSpec(video.id, null), "Lesson file removed. This is a plain video again.")) onChanged(); };
  const copyLink = async () => setMsg((await copyText(watchLink(video.id))) ? "Link copied." : "Couldn't copy. Select the link manually.");

  const save = async () => {
    const ok = panel === "link"
      ? await run(() => coachPatch(video.id, { link: value.trim() }), value.trim() ? "Page link saved. The feed card now opens that page." : "Page link removed.")
      : panel === "title"
      ? await run(() => coachPatch(video.id, { title: value }), value.trim() ? "Title saved." : "Title removed.")
      : panel === "note"
      ? await run(() => coachPatch(video.id, { note: value }), "Note saved.")
      : await run(() => coachPatch(video.id, { password: value }), `New password set: ${value}`);
    if (ok) { setPanel(null); onChanged(); }
  };
  const setPublic = async (on: boolean) => { if (await run(() => coachPatch(video.id, { public: on }), on ? "Now public: everyone can watch it in the feed." : "Now private: it needs its password again.")) onChanged(); };
  const remove = async () => { if (await run(() => coachDelete(video.id))) onChanged(); };

  return (
    <li className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          {video.title && <p className="font-semibold text-blue-900 break-words">{video.title}</p>}
          <p className="font-medium text-gray-900 break-words">{video.note || <span className="text-gray-400">No note</span>}</p>
          <p className="text-xs text-gray-500">
            {formatPosted(video.createdAt)} · {formatSize(video.size)}
            {video.public && <span className="ml-2 rounded bg-green-100 px-1.5 py-0.5 text-green-800">Public</span>}
            {!!video.puzzles && <span className="ml-2 rounded bg-blue-100 px-1.5 py-0.5 text-blue-900">Interactive · {video.puzzles} puzzles</span>}
            {video.status === "uploading" && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-amber-800">Unfinished upload</span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {video.status === "ready" && <Button size="sm" variant="outline" disabled={busy} onClick={watch}>Watch</Button>}
          {video.status === "ready" && <Button size="sm" variant="outline" disabled={busy} onClick={() => setPublic(!video.public)}>{video.public ? "Make private" : "Make public"}</Button>}
          {video.status === "ready" && <Button size="sm" variant="outline" onClick={copyLink}>Copy link</Button>}
          {video.status === "ready" && <Button size="sm" variant="outline" disabled={busy} onClick={() => lessonPicker.current?.click()}>{video.puzzles ? "Replace lesson file" : "Add lesson file"}</Button>}
          {video.status === "ready" && !!video.puzzles && <Button size="sm" variant="outline" disabled={busy} onClick={removeLesson}>Remove lesson</Button>}
          {video.status === "ready" && <Button size="sm" variant="outline" onClick={() => open("password")}>Change password</Button>}
          <Button size="sm" variant="outline" onClick={() => open("title")}>{video.title ? "Edit title" : "Add title"}</Button>
          <Button size="sm" variant="outline" onClick={() => open("link")}>{video.link ? "Edit page link" : "Page link"}</Button>
          {!!video.puzzles && <Button size="sm" variant="outline" onClick={() => open("students")}>Students</Button>}
          <Button size="sm" variant="outline" onClick={() => open("note")}>Edit note</Button>
          <Button size="sm" variant="outline" className="text-red-700 hover:text-red-800" onClick={() => open("delete")}>Delete</Button>
        </div>
      </div>

      <input ref={lessonPicker} type="file" accept="application/json,.json" className="sr-only" tabIndex={-1} aria-label="Lesson file (.json)" onChange={(e) => void attachLesson(e.target.files?.[0])} />
      {src && spec && (
        <div className="mt-3 max-w-xl overflow-hidden rounded border border-gray-200">
          <LessonPlayer src={src} spec={spec} lessonId={`preview-${video.id}`} preview onExpired={() => { setSrc(null); setSpec(null); setError("The watch link expired. Press Watch again."); }} />
          <button className="m-2 text-xs text-gray-500 underline" onClick={() => { setSrc(null); setSpec(null); }}>Close player</button>
        </div>
      )}
      {src && !spec && (
        <div className="mt-3">
          <video src={src} controls autoPlay playsInline className="block w-full max-w-xl aspect-video rounded bg-black" onError={() => { setSrc(null); setError("The watch link expired. Press Watch again."); }} />
          <button className="mt-1 text-xs text-gray-500 underline" onClick={() => setSrc(null)}>Close player</button>
        </div>
      )}

      {(panel === "note" || panel === "title" || panel === "link" || panel === "password") && (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <Input
            aria-label={panel === "note" ? "Private note" : panel === "title" ? "Title" : panel === "link" ? "Page link" : "New password"}
            value={value} onChange={(e) => setValue(e.target.value)} disabled={busy} autoComplete="off"
            maxLength={panel === "note" ? 200 : 100} placeholder={panel === "note" ? "Private note" : panel === "link" ? "/lessons/my-lesson/  (leave empty to remove)" : panel === "title" ? "Title shown to everyone (leave empty to remove)" : "New password (8+ characters)"}
          />
          {panel === "password" && <Button type="button" variant="outline" onClick={() => setValue(generatePassphrase())}>Generate</Button>}
          <Button disabled={busy || (panel === "password" && value.length < 8)} className="bg-blue-900 hover:bg-blue-800" onClick={save}>Save</Button>
        </div>
      )}
      {panel === "students" && (
        <div className="mt-3 rounded border border-gray-200 p-3 text-sm">
          <p className="mb-2 font-medium text-gray-800">Students who typed a name (saved in the cloud)</p>
          {students === null && <p className="text-gray-500">Loading…</p>}
          {students?.length === 0 && <p className="text-gray-500">No one yet.</p>}
          <ul className="space-y-1">
            {students?.map((s) => (
              <li key={s.key} className="flex items-center justify-between gap-2">
                <span className="min-w-0 break-words">{s.name} · {s.solved}/{total} puzzles · {formatPosted(s.updatedAt)}</span>
                <button type="button" disabled={busy} onClick={() => removeStudent(s.key)} className="text-xs text-red-700 underline disabled:opacity-50" aria-label={`Delete saved progress for ${s.name}`}>Delete</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {panel === "delete" && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded bg-red-50 p-3 text-sm">
          <span className="text-red-900">Delete this video for good? This can't be undone.</span>
          <Button size="sm" disabled={busy} className="bg-red-700 hover:bg-red-800" onClick={remove}>Yes, delete</Button>
          <Button size="sm" variant="outline" onClick={() => setPanel(null)}>Keep it</Button>
        </div>
      )}

      {msg && <p role="status" className="mt-2 text-sm text-green-800 break-all">{msg}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    </li>
  );
}
