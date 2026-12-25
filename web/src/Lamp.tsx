import { useEffect, useId, useRef, type ReactNode } from "react";
import { calm } from "./motion.ts";

export type Quarter = "off" | "on" | "late" | "gone";

// Every lamp has a shade cut into 4 bands. One band lights up for each payment, bottom to top.
interface Shape { shade: ReactNode; top: number; height: number; body: ReactNode }
const SHAPES: Record<string, Shape> = {
  mushroom: {
    top: 40, height: 84, shade: <path d="M18 124C18 12 182 12 182 124Z" />,
    body: <path className="metal" d="M84 124h32l12 84H72zM60 208h80a8 8 0 0 1 8 8v4H52v-4a8 8 0 0 1 8-8z" />,
  },
  globe: {
    top: 26, height: 144, shade: <circle cx="100" cy="98" r="72" />,
    body: <path className="metal" d="M70 168h60l10 20H60zM52 188h96v32H52z" />,
  },
  arc: {
    top: 74, height: 56, shade: <path d="M116 74h52l26 56H90z" />,
    body: <><path className="wire" d="M44 212V96C44 6 142 6 142 74" /><path className="metal" d="M12 208h64v12H12z" /></>,
  },
  cone: {
    top: 30, height: 96, shade: <path d="M84 30h32l62 96H22z" />,
    body: <><path className="wire" d="M100 126v84" /><path className="metal" d="M50 206h100v14H50z" /></>,
  },
  stack: {
    top: 20, height: 176,
    shade: <><rect x="62" y="20" width="76" height="43" rx="20" /><rect x="30" y="65" width="140" height="42" rx="20" />
      <rect x="54" y="109" width="92" height="42" rx="20" /><rect x="22" y="153" width="156" height="43" rx="20" /></>,
    body: <path className="metal" d="M58 198h84v22H58z" />,
  },
};

export function Lamp({ kind, quarters, title }: { kind: string; quarters: Quarter[]; title?: string }) {
  const id = useId();
  const { shade, top, height, body } = SHAPES[kind] ?? SHAPES.mushroom;
  const band = height / 4;
  const bands = useRef<SVGGElement>(null);
  const before = useRef(quarters);
  // A band that was just paid flickers once, like a bulb. Bands that were already lit when the page opened do not.
  useEffect(() => {
    const fresh = quarters.flatMap((q, i) => (q === "on" && before.current[i] !== "on" ? [i] : []));
    before.current = quarters;
    if (calm()) return;
    fresh.forEach((i, n) => bands.current?.children[i].animate({ opacity: [0.2, 1, 0.35, 1, 1] }, { duration: 550, delay: n * 110, fill: "backwards" }));
  });
  return (
    <svg className={quarters.every((q) => q === "on") ? "lamp full" : "lamp"} viewBox="0 0 200 224" role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <clipPath id={id}>{shade}</clipPath>
      {body}
      <g ref={bands} clipPath={`url(#${id})`}>
        {quarters.map((q, i) => (
          <rect key={i} className={`quarter ${q}`} x="0" width="200" y={top + height - band * (i + 1)} height={band - (i > 0 ? 2 : 0)} />
        ))}
      </g>
    </svg>
  );
}
