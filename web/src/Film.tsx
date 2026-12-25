import { useEffect, useRef, useState } from "react";
import film from "./film.mp4";
import still from "./film.jpg";

// Someone who asked for less motion or less data gets a still picture and a play button.
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches
  || (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;

// When the lamp in the video is off, in seconds. If film.mp4 changes, these change too.
const lampIsOff = (t: number, before: boolean) => {
  if (t < 0.35) return before;   // the first moment is dark too: stay dark after a repeat, do not flash on the first play
  return (t >= 15.99 && t < 19.99) || t >= 35.1;
};

// onDark tells the page to turn its own lights off and on together with the lamp.
export function Film({ onDark }: { onDark: (dark: boolean) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const wanted = useRef(!calm());
  const heard = useRef(false);
  const off = useRef(false);   // the lamp in the video is off
  const [poster, setPoster] = useState(!wanted.current);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);

  // Browsers may refuse to start a video, for example in a phone's low power mode. Then the play button is there.
  const play = () => { video.current?.play().catch((err: Error) => { if (err.name !== "AbortError") setPoster(true); }); };

  // Play only while it can be seen. A pause made by the visitor stays.
  useEffect(() => {
    const el = video.current!;
    let seen = false;
    const update = () => { if (seen && !document.hidden) { if (wanted.current) play(); } else el.pause(); if (!seen) onDark(off.current = false); };
    const watcher = new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; update(); }, { threshold: 0.35 });
    watcher.observe(el);
    document.addEventListener("visibilitychange", update);
    return () => { watcher.disconnect(); document.removeEventListener("visibilitychange", update); };
  }, []);

  // Follow the picture frame by frame. Paused in the dark, the page stays dark like the picture.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const look = () => {
      onDark(off.current = lampIsOff(video.current!.currentTime, off.current));
      frame = requestAnimationFrame(look);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, [playing, onDark]);
  useEffect(() => () => onDark(false), [onDark]);

  const toggle = () => {
    wanted.current = !playing;
    if (playing) video.current!.pause(); else play();
  };
  const sound = () => {
    const el = video.current!;
    el.muted = !muted;
    setMuted(!muted);
    if (!muted) return;
    // The music follows the picture, so the first time it is heard from the start.
    if (!heard.current) el.currentTime = 0;
    heard.current = true;
    wanted.current = true;
    play();
  };
  // The music plays once. After that the video repeats in silence.
  const again = () => {
    video.current!.muted = true;
    setMuted(true);
    heard.current = false;
    play();
  };

  return (
    <section className={muted ? "film" : "film loud"} aria-label="Demo video, 35 seconds">
      <div className="screen">
        <video ref={video} src={film} poster={poster ? still : undefined} width={1600} height={900} muted playsInline preload="none"
          aria-label="Four payments light up one by one. A double click sends 2 requests and makes 1 charge. The server crashes, comes back, and there is still 1 charge."
          onClick={sound} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={again} onError={() => setPoster(true)} />
      </div>
      <div className="film-buttons">
        <button onClick={toggle} aria-label={playing ? "Pause video" : "Play video"}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d={playing ? "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" : "M8 5l11 7-11 7z"} /></svg>
        </button>
        <button onClick={sound}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
            <path className="waves" d={muted ? "M15.5 9.5l5 5M20.5 9.5l-5 5" : "M15 9.2a4 4 0 0 1 0 5.6M17.6 6.6a7.6 7.6 0 0 1 0 10.8"} />
          </svg>
          {muted ? "Unmute" : "Mute"}
        </button>
      </div>
    </section>
  );
}
