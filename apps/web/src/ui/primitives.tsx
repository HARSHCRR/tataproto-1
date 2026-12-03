// Small accessible UI primitives. All styling via design tokens (src/styles/tokens.css).
import * as RTooltip from "@radix-ui/react-tooltip";
import * as RDialog from "@radix-ui/react-dialog";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { UnitSpec } from "@/domain/units";

export const cx = (...c: unknown[]) => c.filter((x) => typeof x === "string" && x).join(" ");

export function Tip({ content, children, side = "top" }: { content: ReactNode; children: ReactNode; side?: "top" | "bottom" | "left" | "right" }) {
  if (!content) return <>{children}</>;
  return (
    <RTooltip.Root delayDuration={350}>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content side={side} sideOffset={6}
          className="z-50 max-w-xs rounded-[var(--radius-ctl)] border border-line-strong bg-bg-2 px-2.5 py-1.5 text-[11.5px] leading-snug text-fg shadow-xl">
          {content}
          <RTooltip.Arrow className="fill-bg-2" />
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  );
}

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "default" | "primary" | "ghost" | "danger"; size?: "sm" | "md"; tip?: ReactNode; active?: boolean };
export function Button({ variant = "default", size = "sm", tip, active, className, children, ...rest }: BtnProps) {
  const b = (
    <button {...rest}
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-ctl)] border transition-colors disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap",
        size === "sm" ? "h-7 px-2 text-[12px]" : "h-8 px-3 text-[12.5px]",
        variant === "primary" && "border-accent bg-accent text-[#06121f] font-medium hover:brightness-110",
        variant === "default" && "border-line bg-bg-2 hover:bg-bg-3 text-fg",
        variant === "ghost" && "border-transparent bg-transparent hover:bg-bg-3 text-fg-muted hover:text-fg",
        variant === "danger" && "border-err/60 bg-err/10 text-err hover:bg-err/20",
        active && "border-accent bg-accent-soft text-fg",
        className)}>
      {children}
    </button>
  );
  return tip ? <Tip content={tip}>{b}</Tip> : b;
}

export function IconButton({ label, children, active, className, ...rest }: Omit<BtnProps, "tip"> & { label: ReactNode }) {
  return (
    <Tip content={label}>
      <button aria-label={typeof label === "string" ? label : undefined} {...rest}
        className={cx("inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-ctl)] border transition-colors disabled:opacity-35",
          active ? "border-accent bg-accent-soft text-fg" : "border-transparent text-fg-muted hover:bg-bg-3 hover:text-fg", className)}>
        {children}
      </button>
    </Tip>
  );
}

/** Numeric input that stores SI and displays in a chosen unit. Commits on Enter/blur; Esc reverts. */
export function NumberField({ value, onChange, unit, min, max, disabled, label, tip, width = "w-[92px]", testId, allowNull }: {
  value: number | null | undefined; onChange: (si: number | null) => void; unit?: UnitSpec; min?: number; max?: number;
  disabled?: boolean; label?: ReactNode; tip?: ReactNode; width?: string; testId?: string; allowNull?: boolean;
}) {
  const toD = unit?.toDisplay ?? ((v: number) => v);
  const fromD = unit?.fromDisplay ?? ((v: number) => v);
  const digits = unit?.digits ?? 4;
  const show = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "" : String(+toD(v).toFixed(digits)));
  const [text, setText] = useState(show(value));
  const [err, setErr] = useState(false);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(show(value)); }, [value]);
  const commit = () => {
    if (text.trim() === "") {
      if (allowNull) { setErr(false); onChange(null); return; }
      setText(show(value)); return;
    }
    const d = Number(text);
    if (!Number.isFinite(d)) { setErr(true); return; }
    const si = fromD(d);
    if ((min !== undefined && si < min) || (max !== undefined && si > max)) { setErr(true); return; }
    setErr(false);
    if (si !== value) onChange(si);
  };
  const input = (
    <span className={cx("inline-flex items-center rounded-[var(--radius-ctl)] border bg-bg-0 focus-within:border-accent", err ? "border-err" : "border-line", disabled && "opacity-50")}>
      <input data-testid={testId} aria-label={typeof label === "string" ? label : undefined} disabled={disabled} value={text} inputMode="decimal"
        onFocus={() => (focused.current = true)}
        onBlur={() => { focused.current = false; commit(); }}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") { setText(show(value)); setErr(false); (e.target as HTMLInputElement).blur(); }
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const step = (unit?.step ?? 1) * (e.shiftKey ? 10 : 1) * (e.key === "ArrowUp" ? 1 : -1);
            const d = (Number(text) || 0) + step;
            setText(String(+d.toFixed(digits)));
          }
        }}
        className={cx("num h-6 min-w-0 bg-transparent px-1.5 text-right outline-none", width)} />
      {unit?.unit && <span className="pr-1.5 text-[10.5px] text-fg-dim">{unit.unit}</span>}
    </span>
  );
  return tip ? <Tip content={tip}>{input}</Tip> : input;
}

export function TextField({ value, onChange, className, placeholder, testId }: { value: string; onChange: (v: string) => void; className?: string; placeholder?: string; testId?: string }) {
  const [t, setT] = useState(value);
  useEffect(() => setT(value), [value]);
  return (
    <input data-testid={testId} value={t} placeholder={placeholder} onChange={(e) => setT(e.target.value)}
      onBlur={() => t !== value && onChange(t)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      className={cx("h-6 rounded-[var(--radius-ctl)] border border-line bg-bg-0 px-1.5 outline-none focus:border-accent", className)} />
  );
}

export function Select<T extends string>({ value, onChange, options, disabled, className, testId, label }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: string; disabled?: boolean }[]; disabled?: boolean; className?: string; testId?: string; label?: string;
}) {
  return (
    <select data-testid={testId} aria-label={label} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value as T)}
      className={cx("h-6 rounded-[var(--radius-ctl)] border border-line bg-bg-0 px-1 outline-none focus:border-accent disabled:opacity-50", className)}>
      {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
    </select>
  );
}

export function Toggle({ checked, onChange, label, tip, disabled, testId }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; tip?: ReactNode; disabled?: boolean; testId?: string }) {
  const el = (
    <label className={cx("inline-flex cursor-pointer select-none items-center gap-1.5", disabled && "opacity-50 cursor-not-allowed")}>
      <input data-testid={testId} type="checkbox" className="peer sr-only" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="relative h-3.5 w-6 rounded-full bg-bg-3 transition-colors peer-checked:bg-accent peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-accent after:absolute after:left-0.5 after:top-0.5 after:h-2.5 after:w-2.5 after:rounded-full after:bg-fg after:transition-transform peer-checked:after:translate-x-2.5" />
      {label && <span>{label}</span>}
    </label>
  );
  return tip ? <Tip content={tip}>{el}</Tip> : el;
}

export function Row({ label, tip, children, unitNote }: { label: ReactNode; tip?: ReactNode; children: ReactNode; unitNote?: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-2 py-0.5">
      <Tip content={tip}><span className={cx("truncate text-fg-muted", tip && "cursor-help underline decoration-dotted decoration-fg-dim/60 underline-offset-2")}>{label}</span></Tip>
      <span className="flex items-center gap-1">{children}{unitNote}</span>
    </div>
  );
}

export function Section({ title, children, defaultOpen = true, right, testId }: { title: ReactNode; children: ReactNode; defaultOpen?: boolean; right?: ReactNode; testId?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-b border-line" data-testid={testId}>
      <div className="flex h-8 items-center justify-between px-3">
        <button className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-fg-muted hover:text-fg" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{title}
        </button>
        {right}
      </div>
      {open && <div className="px-3 pb-3">{children}</div>}
    </section>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs, className }: { value: T; onChange: (v: T) => void; tabs: { value: T; label: ReactNode; disabled?: boolean; badge?: ReactNode }[]; className?: string }) {
  return (
    <div role="tablist" className={cx("flex items-stretch gap-0.5 border-b border-line px-2", className)}>
      {tabs.map((t) => (
        <button key={t.value} role="tab" aria-selected={value === t.value} disabled={t.disabled} onClick={() => onChange(t.value)}
          className={cx("relative flex h-8 items-center gap-1 px-2 text-[12px] disabled:opacity-35",
            value === t.value ? "text-fg after:absolute after:inset-x-1 after:bottom-0 after:h-0.5 after:bg-accent" : "text-fg-muted hover:text-fg")}>
          {t.label}{t.badge}
        </button>
      ))}
    </div>
  );
}

const STATUS_STYLE: Record<string, string> = {
  verified_source: "border-ok/50 text-ok",
  reference_unverified: "border-accent/50 text-accent",
  model_derived: "border-accent-2/50 text-accent-2",
  user_input: "border-fg-muted/50 text-fg-muted",
  engineering_assumption: "border-fg-muted/50 text-fg-muted",
  illustrative_demo: "border-fg-dim text-fg-dim",
  custom_unvalidated: "border-warn/60 text-warn",
  missing: "border-err/60 text-err",
};
const STATUS_LABEL: Record<string, string> = {
  verified_source: "verified source", reference_unverified: "reference (unverified)", model_derived: "model-derived",
  user_input: "user input", engineering_assumption: "assumption", illustrative_demo: "illustrative demo",
  custom_unvalidated: "custom · unvalidated", missing: "missing",
};
export function StatusBadge({ status }: { status: string }) {
  return <span className={cx("inline-flex h-[18px] items-center rounded border px-1.5 text-[10.5px]", STATUS_STYLE[status] ?? "border-line text-fg-muted")}>{STATUS_LABEL[status] ?? status}</span>;
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "ok" | "warn" | "err" | "accent" }) {
  return <span className={cx("inline-flex h-[18px] items-center gap-1 rounded border px-1.5 text-[10.5px]",
    tone === "neutral" && "border-line text-fg-muted", tone === "ok" && "border-ok/50 text-ok", tone === "warn" && "border-warn/60 text-warn",
    tone === "err" && "border-err/60 text-err", tone === "accent" && "border-accent/50 text-accent")}>{children}</span>;
}

export function Dialog({ open, onOpenChange, title, children, width = "w-[560px]", testId }: { open: boolean; onOpenChange: (o: boolean) => void; title: ReactNode; children: ReactNode; width?: string; testId?: string }) {
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <RDialog.Content data-testid={testId} aria-describedby={undefined}
          className={cx("fixed left-1/2 top-[8vh] z-50 max-h-[84vh] -translate-x-1/2 overflow-hidden rounded-lg border border-line-strong bg-bg-1 shadow-2xl flex flex-col", width)}>
          <div className="flex h-10 items-center justify-between border-b border-line px-4">
            <RDialog.Title className="text-[13px] font-semibold">{title}</RDialog.Title>
            <RDialog.Close className="rounded p-1 text-fg-muted hover:bg-bg-3 hover:text-fg" aria-label="Close"><X size={15} /></RDialog.Close>
          </div>
          <div className="scroll-thin overflow-auto">{children}</div>
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="px-3 py-6 text-center text-[12px] text-fg-dim">{children}</div>;
}

export function KV({ k, v, tip }: { k: ReactNode; v: ReactNode; tip?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-[3px]">
      <Tip content={tip}><span className={cx("text-fg-muted", tip && "cursor-help underline decoration-dotted decoration-fg-dim/60 underline-offset-2")}>{k}</span></Tip>
      <span className="num text-right text-fg">{v}</span>
    </div>
  );
}
