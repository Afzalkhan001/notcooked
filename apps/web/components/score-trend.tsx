'use client';
// Score over the last scans of one branch. One series, evenly spaced by scan; the table below it holds the same numbers.
import { useEffect, useRef, useState } from 'react';

export interface TrendPoint {
  id: string;
  score: number;
  when: string;
  day: string;
  commit?: string;
}

const H = 190;
const PAD = { top: 22, right: 40, bottom: 26, left: 32 };

export function ScoreTrend({ points }: { points: TrendPoint[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  const [active, setActive] = useState<number>();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const watch = new ResizeObserver(([entry]) => entry && setWidth(Math.max(240, entry.contentRect.width)));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const inner = width - PAD.left - PAD.right;
  const x = (i: number) => PAD.left + (points.length === 1 ? inner : (i / (points.length - 1)) * inner);
  const y = (score: number) => PAD.top + (1 - score / 100) * (H - PAD.top - PAD.bottom);
  const last = points.length - 1;
  const at = active === undefined ? undefined : points[active];
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.score).toFixed(1)}`).join('');
  const move = (by: number) => setActive((a) => Math.min(last, Math.max(0, (a ?? last) + by)));

  return (
    <div className="chart" ref={box}>
      <svg
        height={H}
        viewBox={`0 0 ${width} ${H}`}
        role="img"
        aria-label={`Score over the last ${points.length} scans, now ${points[last]!.score} out of 100. The table below has every value.`}
        tabIndex={0}
        onPointerMove={(e) => {
          const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
          setActive(points.length === 1 ? 0 : Math.min(last, Math.max(0, Math.round(((px - PAD.left) / inner) * last))));
        }}
        onPointerLeave={() => setActive(undefined)}
        onFocus={() => setActive(last)}
        onBlur={() => setActive(undefined)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') move(-1);
          else if (e.key === 'ArrowRight') move(1);
        }}
      >
        {[0, 50, 100].map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke="var(--line)" />
            <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end">
              {t}
            </text>
          </g>
        ))}
        {points.length > 1 && points[0]!.day !== points[last]!.day && (
          <text x={PAD.left} y={H - 6}>
            {points[0]!.day}
          </text>
        )}
        <text x={width - PAD.right} y={H - 6} textAnchor="end">
          {points[last]!.day}
        </text>
        {at && <line x1={x(active!)} x2={x(active!)} y1={PAD.top} y2={H - PAD.bottom} stroke="var(--ink-2)" />}
        <path d={line} fill="none" stroke="var(--series)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={x(active ?? last)} cy={y((at ?? points[last]!).score)} r="5" fill="var(--series)" stroke="var(--surface)" strokeWidth="2" />
        {!at && (
          <text className="value" x={x(last) + 10} y={y(points[last]!.score) + 4}>
            {points[last]!.score}
          </text>
        )}
      </svg>
      {at && (
        <div className="tip" style={x(active!) > width / 2 ? { right: width - x(active!) + 10 } : { left: x(active!) + 10 }}>
          <b>{at.score}</b>
          {at.when}
          {at.commit && ` · ${at.commit}`}
        </div>
      )}
    </div>
  );
}
