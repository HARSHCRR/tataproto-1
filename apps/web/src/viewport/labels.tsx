// World-anchored text labels rendered as a DOM overlay (avoids nested React roots inside the canvas).
// Scene components declare <Label/>; <LabelLayer/> (outside the canvas) projects them every animation frame.
import { useEffect, useMemo, useRef } from "react";
import { createStore, useStore } from "zustand";
import { viewportApi } from "./interaction";

export interface LabelSpec { id: string; pos: [number, number, number]; text: string; className?: string; testId?: string; anchor?: "center" | "above" }
export const labelStore = createStore<{ labels: Record<string, LabelSpec> }>(() => ({ labels: {} }));
let seq = 0;

export function Label({ position, text, className, testId, anchor = "center" }: { position: readonly number[]; text: string; className?: string; testId?: string; anchor?: "center" | "above" }) {
  const id = useMemo(() => `lbl${seq++}`, []);
  const [x, y, z] = position;
  useEffect(() => {
    labelStore.setState((s) => ({ labels: { ...s.labels, [id]: { id, pos: [x, y, z], text, className, testId, anchor } } }));
  }, [id, x, y, z, text, className, testId, anchor]);
  useEffect(() => () => labelStore.setState((s) => { const l = { ...s.labels }; delete l[id]; return { labels: l }; }), [id]);
  return null;
}

export function LabelLayer() {
  const labels = useStore(labelStore, (s) => s.labels);
  const refs = useRef(new Map<string, HTMLDivElement>());
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      for (const l of Object.values(labelStore.getState().labels)) {
        const el = refs.current.get(l.id);
        if (!el) continue;
        const p = viewportApi.project(l.pos);
        if (!p) { el.style.display = "none"; continue; }
        el.style.display = "block";
        el.style.transform = `translate(${p[0]}px, ${p[1]}px) translate(-50%, ${l.anchor === "above" ? "-140%" : "-50%"})`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {Object.values(labels).map((l) => (
        <div key={l.id} data-testid={l.testId} ref={(el) => { if (el) refs.current.set(l.id, el); else refs.current.delete(l.id); }}
          className={"absolute left-0 top-0 select-none whitespace-nowrap " + (l.className ?? "text-[10px] text-fg-muted")} style={{ display: "none" }}>
          {l.text}
        </div>
      ))}
    </div>
  );
}
