// uPlot wrapper: linked to playback time (cursor line), click-to-seek, resize-aware. Data are solver arrays only.
import { useEffect, useRef } from "react";
import uPlot from "uplot";
import { usePlayback } from "@/store/results";

export interface SeriesSpec { label: string; color: string; values: ArrayLike<number>; dash?: number[]; width?: number; scale?: string }
export interface AxisSpec { scale: string; label: string; side?: 1 | 3 }

export function Chart({ x, series, axes, title, height, xLabel = "time [min]", xScale = 1 / 60, testId, seek = true, syncKey = "vt" }: {
  x: ArrayLike<number>; series: SeriesSpec[]; axes: AxisSpec[]; title?: string; height?: number; xLabel?: string; xScale?: number;
  testId?: string; seek?: boolean; syncKey?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const line = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = host.current!;
    const w = el.clientWidth || 400, h = height ?? (el.clientHeight || 180);
    const xs = Array.from(x, (v) => v * xScale);
    const data: uPlot.AlignedData = [xs, ...series.map((s) => Array.from(s.values, (v) => (Number.isFinite(v) ? v : null)) as any)];
    const grid = { stroke: "#232831", width: 1 };
    const tick = { stroke: "#2b313b", width: 1 };
    const opts: uPlot.Options = {
      width: w, height: Math.max(h - 6, 80), title,
      cursor: { sync: { key: syncKey }, drag: { x: true, y: false }, points: { size: 5 } },
      legend: { show: true, live: true },
      scales: { x: { time: false }, ...Object.fromEntries(axes.map((a) => [a.scale, { auto: true }])) },
      axes: [
        { stroke: "#9aa3b0", grid, ticks: tick, label: xLabel, labelSize: 14, size: 34, font: "10.5px Inter, system-ui", labelFont: "10.5px Inter, system-ui" },
        ...axes.map((a, i) => ({ scale: a.scale, side: a.side ?? (i === 0 ? 3 : 1), stroke: "#9aa3b0", grid: i === 0 ? grid : { show: false }, ticks: tick,
          label: a.label, labelSize: 14, size: 46, font: "10.5px Inter, system-ui", labelFont: "10.5px Inter, system-ui" } as uPlot.Axis)),
      ],
      series: [{ label: "t [min]", value: (_u, v) => (v == null ? "—" : v.toFixed(2)) },
        ...series.map((s) => ({ label: s.label, stroke: s.color, width: s.width ?? 1.4, dash: s.dash, scale: s.scale ?? axes[0].scale, spanGaps: false,
          value: (_u: uPlot, v: number | null) => (v == null ? "—" : Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(3)) }))],
    };
    const u = new uPlot(opts, data, el);
    plot.current = u;
    const ln = document.createElement("div");
    ln.style.cssText = "position:absolute;top:0;bottom:0;width:1px;background:#facc15;pointer-events:none;opacity:.85";
    u.over.appendChild(ln);
    line.current = ln;
    const place = (t: number) => { const px = u.valToPos(t * xScale, "x"); ln.style.left = `${px}px`; ln.style.display = Number.isFinite(px) ? "block" : "none"; };
    place(usePlayback.getState().time);
    const unsub = usePlayback.subscribe((s, p) => { if (s.time !== p.time) place(s.time); });
    let down = { x: 0, y: 0 };
    const md = (e: MouseEvent) => (down = { x: e.clientX, y: e.clientY });
    const click = (e: MouseEvent) => {
      if (!seek || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 3) return;
      const r = u.over.getBoundingClientRect();
      const v = u.posToVal(e.clientX - r.left, "x") / xScale;
      usePlayback.getState().setTime(v);
    };
    u.over.addEventListener("mousedown", md);
    u.over.addEventListener("click", click);
    u.over.style.cursor = seek ? "pointer" : "default";
    const fit = () => {
      const nw = el.clientWidth, nh = height ?? el.clientHeight;
      const lg = (u.root.querySelector(".u-legend") as HTMLElement | null)?.offsetHeight ?? 0;
      const th = (u.root.querySelector(".u-title") as HTMLElement | null)?.offsetHeight ?? 0;
      if (nw > 50 && nh > 60) u.setSize({ width: nw, height: Math.max(nh - lg - th - 4, 60) });
      place(usePlayback.getState().time);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => { unsub(); ro.disconnect(); u.destroy(); plot.current = null; };
  }, [x, series, axes, title, height, xScale]);

  return <div ref={host} className="relative h-full min-h-[120px] w-full overflow-hidden" data-testid={testId} />;
}
