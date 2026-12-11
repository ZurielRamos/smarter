import { useEffect, useReducer } from "react";
import { Pause, Play } from "lucide-react";

/**
 * Reproductor de audio de los mensajes.
 *
 * La lista del chat está virtualizada: al hacer scroll, Virtuoso desmonta las
 * burbujas que salen de pantalla. Con un <audio> dentro de la burbuja, el audio
 * se detenía. Aquí el elemento de audio vive fuera de React (un Map por id de
 * mensaje) y la burbuja solo lo muestra y lo controla, así que sigue sonando
 * aunque la burbuja se desmonte y, al volver, muestra el progreso real.
 */
interface Entry {
  audio: HTMLAudioElement;
  /** Burbujas montadas que lo muestran ahora mismo */
  subs: number;
}

const entries = new Map<string, Entry>();
let playingId: string | null = null;
const RATES = [1, 1.5, 2];

function dispose(id: string) {
  const e = entries.get(id);
  if (!e) return;
  e.audio.pause();
  e.audio.removeAttribute("src");
  e.audio.load();
  entries.delete(id);
  if (playingId === id) playingId = null;
}

function acquire(id: string, src: string): Entry {
  let e = entries.get(id);
  if (!e) {
    const audio = new Audio();
    audio.preload = "metadata";
    audio.src = src;
    e = { audio, subs: 0 };
    entries.set(id, e);
    audio.addEventListener("play", () => {
      // Un solo audio a la vez
      if (playingId && playingId !== id) entries.get(playingId)?.audio.pause();
      playingId = id;
    });
    // Terminó o se pausó sin que nadie lo esté viendo: se libera.
    const releaseIfHidden = () => {
      if ((entries.get(id)?.subs ?? 1) <= 0) dispose(id);
    };
    audio.addEventListener("pause", releaseIfHidden);
    audio.addEventListener("ended", releaseIfHidden);
  }
  e.subs++;
  return e;
}

function release(id: string) {
  const e = entries.get(id);
  if (!e) return;
  e.subs--;
  // Si sigue sonando se conserva hasta que termine o se pause.
  if (e.subs <= 0 && e.audio.paused) dispose(id);
}

const fmt = (s: number) => {
  if (!Number.isFinite(s) || s < 0) s = 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

export function AudioPlayer({ id, src }: { id: string; src: string }) {
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const { audio } = acquire(id, src);
    const events = ["play", "pause", "ended", "timeupdate", "loadedmetadata", "durationchange", "ratechange", "error"];
    events.forEach((ev) => audio.addEventListener(ev, rerender));
    rerender();
    return () => {
      events.forEach((ev) => audio.removeEventListener(ev, rerender));
      release(id);
    };
  }, [id, src]);

  const audio = entries.get(id)?.audio;
  if (audio?.error) return <p className="mb-1 text-xs opacity-70">No se pudo cargar el audio</p>;

  const duration = audio && Number.isFinite(audio.duration) ? audio.duration : 0;
  const current = audio?.currentTime ?? 0;
  const playing = !!audio && !audio.paused;
  const pct = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;
  const rate = audio?.playbackRate ?? 1;

  const toggle = () => {
    if (!audio) return;
    if (audio.paused) void audio.play().catch(() => {});
    else audio.pause();
  };
  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!audio || duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    audio.currentTime = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * duration;
  };
  const nextRate = () => {
    if (audio) audio.playbackRate = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
  };

  return (
    <div className="mb-1 flex w-full min-w-[220px] max-w-full items-center gap-2">
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? "Pausar audio" : "Reproducir audio"}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full ring-1 ring-current/40 hover:opacity-80"
      >
        {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
      </button>
      <div
        role="slider"
        aria-label="Progreso del audio"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(current)}
        onClick={seek}
        className="relative h-3 min-w-0 flex-1 cursor-pointer"
      >
        <div className="absolute left-0 right-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-current opacity-25" />
        <div className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-current" style={{ width: `${pct}%` }} />
      </div>
      <span className="shrink-0 text-[11px] tabular-nums opacity-80">
        {fmt(playing || current > 0 ? current : duration)}
      </span>
      <button
        type="button"
        onClick={nextRate}
        aria-label="Velocidad de reproducción"
        className="shrink-0 rounded px-1 text-[11px] font-medium opacity-80 ring-1 ring-current/30 hover:opacity-100"
      >
        {rate}x
      </button>
    </div>
  );
}
