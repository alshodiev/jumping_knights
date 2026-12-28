import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, Lock, Play, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import LessonPlayer from "@/components/videos/LessonPlayer";
import type { LessonSpec } from "@/lib/lesson";
import { copyText, formatPosted, watchLink } from "@/lib/format";
import { coachPlay, unlockVideo, watchPublicVideo, type PublicVideo } from "@/lib/videosApi";

/**
 * A private video in the feed. Locked it shows only a grey box and the date posted.
 * Nothing about the video is requested until the right password is entered.
 */
export default function VideoCard({ video, autoOpen = false, coach = false }: { video: PublicVideo; autoOpen?: boolean; coach?: boolean }) {
  const [open, setOpen] = useState(autoOpen);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [src, setSrc] = useState<string | null>(null);
  const [spec, setSpec] = useState<LessonSpec | null>(null);
  const [shareNote, setShareNote] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const posted = formatPosted(video.createdAt);

  useEffect(() => { if (open && !src) input.current?.focus(); }, [open, src]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true); setError("");
    try {
      const r = await unlockVideo(video.id, password);
      setSrc(r.url); setSpec(r.spec);
      setPassword("");
    } catch (err) {
      setError((err as Error).message);
      input.current?.select();
    } finally {
      setBusy(false);
    }
  };

  // Public video: no password, just load it
  const watchPublic = async () => {
    if (busy) return;
    setBusy(true); setError("");
    try { const r = await watchPublicVideo(video.id); setSrc(r.url); setSpec(r.spec); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  useEffect(() => { if (autoOpen && video.public && !src) void watchPublic(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [autoOpen, video.public]);

  // Signed-in coach: watch without typing the password
  const watchAsCoach = async () => {
    if (busy) return;
    setBusy(true); setError("");
    try { const r = await coachPlay(video.id); setSrc(r.url); setSpec(r.spec); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };

  // Copies this video's page link (never the password) so it can be pasted into a message
  const share = async () => {
    const ok = await copyText(watchLink(video.id));
    setShareNote(ok ? "Link copied" : "Couldn't copy. Please copy the address from your browser.");
    window.setTimeout(() => setShareNote(""), 2200);
  };

  // The watch link lasts a limited time. If it runs out, ask for the password again.
  const onVideoError = () => {
    setSrc(null); setSpec(null);
    if (video.public) { setError("This link has expired. Press play to keep watching."); return; }
    setOpen(true);
    setError("This link has expired. Enter the password again to keep watching.");
  };

  // A video that points at its own page on this site (e.g. a standalone lesson): the card is a link
  if (video.link) {
    const href = import.meta.env.BASE_URL.replace(/\/$/, "") + video.link;
    return (
      <article className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
        <a href={href} aria-label={`${video.title || "Lesson"}: open the lesson`} className="flex w-full aspect-video flex-col items-center justify-center gap-2 bg-blue-900 text-white hover:bg-blue-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-900">
          <Play className="h-12 w-12" aria-hidden />
          <span className="text-sm font-medium">Open the interactive lesson</span>
        </a>
        <div className="px-4 py-3">
          {video.title && <h3 className="mb-1 text-base font-semibold text-blue-900 break-words">{video.title}</h3>}
          <p className="text-sm text-gray-600">Posted {posted}</p>
        </div>
      </article>
    );
  }

  return (
    <article className={src ? "rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden" : "rounded-xl border border-gray-200 bg-gray-100 overflow-hidden"}>
      {src && spec ? (
        <LessonPlayer src={src} spec={spec} lessonId={video.id} onExpired={onVideoError} />
      ) : src ? (
        <video src={src} controls autoPlay playsInline preload="auto" onError={onVideoError} className="block w-full aspect-video bg-black" />
      ) : video.public ? (
        <button
          type="button" onClick={watchPublic} disabled={busy}
          aria-label={`Public video posted ${posted}. Press to play.`}
          className="flex w-full aspect-video flex-col items-center justify-center gap-2 bg-blue-900 text-white hover:bg-blue-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-900"
        >
          <Play className="h-12 w-12" aria-hidden />
          <span className="text-sm font-medium">{busy ? "Loading…" : video.interactive ? "Play interactive lesson" : "Play video"}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`Private video posted ${posted}. Enter the password to watch.`}
          className="flex w-full aspect-video flex-col items-center justify-center gap-2 bg-gray-200 text-gray-500 hover:bg-gray-300/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-900"
        >
          <Lock className="h-10 w-10" aria-hidden />
          <span className="text-sm font-medium">{video.interactive ? "Interactive lesson" : "Private video"}</span>
        </button>
      )}

      <div className="px-4 py-3">
        {video.title && <h3 className="mb-1 text-base font-semibold text-blue-900 break-words">{video.title}</h3>}
        <div className="flex items-center justify-between gap-3">
          <p className={src ? "text-sm text-gray-600" : "text-sm text-gray-500"}>Posted {posted}</p>
          {src && (
            <div className="flex items-center gap-2">
              <span role="status" aria-live="polite" className="text-xs text-green-700">{shareNote}</span>
              <Button type="button" size="sm" variant="outline" onClick={share} aria-label="Share: copy the link to this video">
                {shareNote === "Link copied" ? <Check className="h-4 w-4" aria-hidden /> : <Share2 className="h-4 w-4" aria-hidden />}
                <span className="ml-1.5">Share</span>
              </Button>
            </div>
          )}
        </div>

        {!src && !open && !video.public && <p className="mt-1 text-xs text-gray-400">Select to watch with a password.</p>}
        {!src && video.public && error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}

        {!src && open && !video.public && (
          <form onSubmit={submit} className="mt-3 flex flex-col gap-2 sm:flex-row" noValidate>
            <label htmlFor={`pw-${video.id}`} className="sr-only">Password for this video</label>
            <Input
              id={`pw-${video.id}`}
              ref={input}
              type="password"
              autoComplete="off"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy}
              maxLength={200}
              className="bg-white"
            />
            <Button type="submit" disabled={busy || !password} className="bg-blue-900 hover:bg-blue-800 sm:w-32">
              {busy ? "Checking…" : "Watch"}
            </Button>
          </form>
        )}
        {!src && open && !video.public && error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
        {!src && coach && !video.public && (
          <button type="button" onClick={watchAsCoach} disabled={busy} className="mt-2 text-sm text-blue-900 underline disabled:opacity-50">
            Watch without a password (coach)
          </button>
        )}
      </div>
    </article>
  );
}
