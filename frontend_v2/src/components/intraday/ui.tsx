// Intraday tools — small shared pieces: panels, fields, pills and number formats.
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { CardStatus } from "../../lib/intraday/engine";
import type { Dir, Grade, Tri } from "../../lib/intraday/rules";

export const btn = "inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
export const btnPrimary = `${btn} bg-teal-700 text-white hover:bg-teal-800 shadow-card`;
export const btnGhost = `${btn} bg-brand-panel ring-1 ring-brand-border hover:bg-brand-soft`;
export const btnSmall = "inline-flex items-center justify-center px-2.5 py-1 rounded-lg text-xs font-semibold ring-1 ring-brand-border bg-brand-panel hover:bg-brand-soft disabled:opacity-40";

export const px = (x: number | null | undefined, d = 2): string =>
  x == null || !Number.isFinite(x) ? "—" : x.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
export const inr = (x: number | null | undefined, d = 0): string => (x == null || !Number.isFinite(x) ? "—" : `₹${px(x, d)}`);
export const pct = (x: number | null | undefined, d = 2): string => (x == null || !Number.isFinite(x) ? "—" : `${x.toFixed(d)}%`);
export const signedR = (x: number | null | undefined): string =>
  x == null || !Number.isFinite(x) ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}R`;
export const signedInr = (x: number): string => `${x > 0 ? "+" : x < 0 ? "−" : ""}₹${px(Math.abs(x), 0)}`;
export const toNum = (s: string): number => (s.trim() !== "" && Number.isFinite(Number(s)) ? Number(s) : NaN);
export const niceDate = (iso: string): string => {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
};

export function Panel({ title, kicker, right, children, className = "" }: {
  title?: ReactNode; kicker?: string; right?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section className={`rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card p-4 ${className}`}>
      {(title || right) && (
        <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
          <div className="min-w-0">
            {kicker && <div className="text-[10px] font-bold uppercase tracking-widest text-brand-mute">{kicker}</div>}
            {title && <h3 className="font-display font-semibold text-lg leading-tight">{title}</h3>}
          </div>
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function Field({ label, value, onChange, suffix, type = "number", placeholder, hint, className = "" }: {
  label: string; value: string; onChange: (v: string) => void; suffix?: string;
  type?: "number" | "text" | "date" | "time"; placeholder?: string; hint?: string; className?: string;
}) {
  return (
    <label className={`block text-xs ${className}`}>
      <span className="text-brand-mute font-medium">{label}</span>
      <span className="mt-1 flex items-center rounded-lg ring-1 ring-brand-border bg-brand-soft focus-within:ring-2 focus-within:ring-teal-600/50">
        <input type={type} inputMode={type === "number" ? "decimal" : undefined} step="any" value={value}
               placeholder={placeholder} onChange={(e) => onChange(e.target.value)}
               className="w-full min-w-0 bg-transparent px-2.5 py-1.5 text-sm tabular-nums focus:outline-none" />
        {suffix && <span className="pr-2 text-brand-mute whitespace-nowrap">{suffix}</span>}
      </span>
      {hint && <span className="mt-1 block text-[11px] text-brand-mute">{hint}</span>}
    </label>
  );
}

export function Stat({ label, value, tone = "", sub }: { label: string; value: ReactNode; tone?: string; sub?: ReactNode }) {
  return (
    <div className="rounded-xl bg-brand-soft ring-1 ring-brand-border px-3 py-2 min-w-0">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-brand-mute">{label}</div>
      <div className={`mt-0.5 text-base font-semibold tabular-nums break-words ${tone}`}>{value}</div>
      {sub && <div className="text-[11px] text-brand-mute mt-0.5">{sub}</div>}
    </div>
  );
}

const STATUS_STYLE: Record<CardStatus | Grade, string> = {
  A: "bg-teal-700 text-white", B: "bg-amber-500 text-white",
  skip: "bg-brand-soft text-brand-mute ring-1 ring-brand-border", C: "bg-brand-soft text-brand-mute ring-1 ring-brand-border",
};

/** The best grade a card or a side can still reach. */
export function StatusPill({ status, prefix = "" }: { status: CardStatus; prefix?: string }) {
  const text = status === "A" ? "A possible" : status === "B" ? "B at best" : "C · skip";
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold whitespace-nowrap ${STATUS_STYLE[status]}`}>
      {prefix}{text}
    </span>
  );
}

export function GradePill({ grade }: { grade: Grade }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold ${STATUS_STYLE[grade]}`}>
      Grade {grade}
    </span>
  );
}

export function DirTag({ dir }: { dir: Dir }) {
  return (
    <span className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${dir > 0 ? "bg-teal-700/10 text-teal-800" : "bg-rose-600/10 text-rose-700"}`}>
      {dir > 0 ? "Long" : "Short"}
    </span>
  );
}

/** Yes / No / not looked at yet. */
export function TriToggle({ value, onChange, yes = "Yes", no = "No" }: {
  value: Tri; onChange: (v: Tri) => void; yes?: string; no?: string;
}) {
  const opt = (v: Tri, label: string, on: string) => (
    <button type="button" onClick={() => onChange(value === v ? null : v)}
            className={`px-2.5 py-1 text-xs font-semibold ${value === v ? on : "bg-brand-soft text-brand-mute hover:text-brand-text"}`}>
      {label}
    </button>
  );
  return (
    <span className="inline-flex rounded-lg ring-1 ring-brand-border overflow-hidden">
      {opt(true, yes, "bg-teal-700 text-white")}
      {opt(false, no, "bg-rose-600 text-white")}
    </span>
  );
}

export function TriMark({ value }: { value: Tri }) {
  if (value === true) return <span className="text-teal-700 font-bold" aria-label="passes">✓</span>;
  if (value === false) return <span className="text-rose-600 font-bold" aria-label="fails">✗</span>;
  return <span className="text-amber-600 font-bold" aria-label="not known yet">?</span>;
}

export function LessonLink({ id }: { id: string }) {
  return <Link to={`/learn/l/${id}`} className="text-[11px] text-brand-mute underline underline-offset-2 whitespace-nowrap">Lesson {id}</Link>;
}

const TONE: Record<"good" | "warn" | "info" | "bad", string> = {
  good: "bg-teal-700/5 ring-teal-700/20", warn: "bg-amber-500/10 ring-amber-500/30",
  info: "bg-brand-soft ring-brand-border", bad: "bg-rose-600/5 ring-rose-600/25",
};

export function Callout({ tone = "info", title, children }: {
  tone?: "good" | "warn" | "info" | "bad"; title?: ReactNode; children?: ReactNode;
}) {
  return (
    <div className={`rounded-xl ring-1 px-3 py-2 text-sm ${TONE[tone]}`}>
      {title && <div className="font-semibold">{title}</div>}
      {children && <div className={`text-brand-text/85 leading-relaxed ${title ? "mt-0.5 text-[13px]" : ""}`}>{children}</div>}
    </div>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-2 py-1.5 text-sm border-t border-brand-border/60 first:border-t-0">
      <dt className="text-brand-mute text-xs pt-0.5">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}
