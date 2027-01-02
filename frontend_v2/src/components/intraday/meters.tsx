// Intraday tools — small pictures that stand in for sentences: a score meter,
// checklist progress, and a trade drawn as a bar from stop to target.
import type { Card } from "../../lib/intraday/engine";
import {
  CHECKS, CHECK_ORDER, GRADE_RULES, ruleProgress, type CheckId, type Checks, type Tri,
} from "../../lib/intraday/rules";
import type { CardScore, FactorHit } from "../../lib/intraday/shortlist";
import { LessonLink, TriMark, px } from "./ui";

// ---- the shortlist score --------------------------------------------------------------

const scoreTone = (score: number, max: number) => {
  const f = score / max;
  return f >= 0.8 ? { bar: "bg-teal-600", text: "text-teal-800" } : f >= 0.6 ? { bar: "bg-amber-500", text: "text-amber-700" }
    : { bar: "bg-slate-400", text: "text-brand-mute" };
};

/** Ten small blocks, filled up to the score. */
export function ScoreMeter({ score, max, compact = false, label = true }: { score: number; max: number; compact?: boolean; label?: boolean }) {
  const tone = scoreTone(score, max);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" title={`Shortlist score ${score} out of ${max}`}>
      <span className="inline-flex gap-[2px]" aria-hidden>
        {Array.from({ length: max }, (_, i) => (
          <span key={i} className={`${compact ? "w-1 h-2.5" : "w-1.5 h-3.5"} rounded-[2px] ${i < score ? tone.bar : "bg-brand-border"}`} />
        ))}
      </span>
      {label && <span className={`tabular-nums font-bold ${compact ? "text-xs" : "text-sm"} ${tone.text}`}>{score}<span className="font-medium text-brand-mute">/{max}</span></span>}
    </span>
  );
}

/** The points a card earned, as chips. Earned ones first; missed ones greyed. */
export function FactorChips({ score, missed = true }: { score: CardScore; missed?: boolean }) {
  const earned = score.hits.filter((h) => h.got > 0);
  const lost = score.hits.filter((h) => h.got < 0);
  const not = score.hits.filter((h) => h.points > 0 && h.state === false);
  const unknown = score.hits.filter((h) => h.points > 0 && h.state == null);
  const chip = "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap";
  return (
    <div className="flex flex-wrap gap-1">
      {earned.map((h) => <span key={h.id} title={h.label} className={`${chip} bg-teal-700/10 text-teal-800`}>✓ {h.short}</span>)}
      {lost.map((h) => <span key={h.id} title={h.label} className={`${chip} bg-rose-600/10 text-rose-700`}>− {h.short}</span>)}
      {unknown.map((h) => <span key={h.id} title={`Not known yet: ${h.label}`} className={`${chip} bg-amber-500/10 text-amber-700`}>? {h.short}</span>)}
      {missed && not.map((h) => <span key={h.id} title={`Not earned: ${h.label}`} className={`${chip} bg-brand-soft text-brand-mute line-through decoration-brand-mute/40`}>{h.short}</span>)}
    </div>
  );
}

const pts = (h: FactorHit) => (h.points > 0 ? `+${h.points}` : `−${Math.abs(h.points)}`);

/** Every factor of the score, with what it earned. */
export function FactorList({ score }: { score: CardScore }) {
  return (
    <ul className="divide-y divide-brand-border/60">
      {score.hits.map((h) => (
        <li key={h.id} className="flex items-start gap-2 py-1.5 text-[13px]">
          <span className="w-4 text-center shrink-0">
            {h.points < 0 ? (h.state === true ? <span className="text-rose-600 font-bold">−</span> : <span className="text-brand-mute">·</span>) : <TriMark value={h.state} />}
          </span>
          <span className="min-w-0 flex-1">
            {h.label}
            <span className="ml-1.5 text-[10px] uppercase tracking-wide text-brand-mute">{h.basis === "course" ? "course-tested" : "practical"}</span>
          </span>
          <span className={`tabular-nums text-xs font-semibold w-7 text-right ${h.got > 0 ? "text-teal-700" : h.got < 0 ? "text-rose-600" : "text-brand-mute"}`}>
            {h.got !== 0 ? pts(h) : h.points < 0 ? "0" : h.state == null ? "?" : "0"}
          </span>
          <LessonLink id={h.lesson} />
        </li>
      ))}
    </ul>
  );
}

// ---- checklist progress ---------------------------------------------------------------

const SEG: Record<"pass" | "open" | "fail", string> = { pass: "bg-teal-600", open: "bg-amber-400", fail: "bg-rose-500" };
const segOf = (t: Tri) => (t === true ? "pass" : t === false ? "fail" : "open");

/** One block per check: green passes, amber is still open, red has failed. */
export function CheckBar({ checks, ids = CHECK_ORDER }: { checks: Checks; ids?: CheckId[] }) {
  return (
    <span className="inline-flex gap-[2px] align-middle" aria-hidden>
      {ids.map((id) => (
        <span key={id} title={`${CHECKS[id].label}: ${checks[id] === true ? "passes" : checks[id] === false ? "fails" : "not known yet"}`}
              className={`w-2.5 h-2.5 rounded-[2px] ${SEG[segOf(checks[id])]}`} />
      ))}
    </span>
  );
}

/** "7 pass · 6 at the candle · 0 fail" for the whole checklist. */
export function CheckCount({ checks }: { checks: Checks }) {
  const n = (t: Tri) => CHECK_ORDER.filter((id) => checks[id] === t).length;
  const pass = n(true), fail = n(false), open = CHECK_ORDER.length - pass - fail;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums">
      <CheckBar checks={checks} />
      <span className="text-teal-700 font-semibold">{pass} pass</span>
      {open > 0 && <span className="text-amber-700 font-semibold">{open} to confirm</span>}
      {fail > 0 && <span className="text-rose-600 font-semibold">{fail} fail</span>}
    </span>
  );
}

/** How far the checks are towards an A and towards a B, as two bars. */
export function GradeProgress({ checks }: { checks: Checks }) {
  return (
    <div className="space-y-2">
      {GRADE_RULES.map((rule) => {
        const p = ruleProgress(rule, checks);
        const w = (n: number) => `${(n / p.total) * 100}%`;
        return (
          <div key={rule.grade}>
            <div className="flex items-baseline justify-between text-xs">
              <span className="font-semibold">For {rule.grade === "A" ? "an A" : "a B"}</span>
              <span className="tabular-nums text-brand-mute">
                {p.state === "fail" ? <span className="text-rose-600 font-semibold">out of reach · {p.fail} failed</span>
                  : p.state === "pass" ? <span className="text-teal-700 font-semibold">all {p.total} done</span>
                    : <>{p.pass} of {p.total} done · <span className="text-amber-700 font-semibold">{p.open} to confirm</span></>}
              </span>
            </div>
            <div className="mt-1 flex h-2 rounded-full overflow-hidden bg-brand-border">
              <span className={SEG.pass} style={{ width: w(p.pass) }} />
              <span className={SEG.open} style={{ width: w(p.open) }} />
              <span className={SEG.fail} style={{ width: w(p.fail) }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---- a trade as a bar -------------------------------------------------------------------

/**
 * Stop to target, left to right in price. Red is what is risked, green is what
 * is aimed for, the dark band is where the entry candle may close.
 */
export function TradeBar({ card, mark }: { card: Card; mark?: number | null }) {
  const w = card.window;
  if (!w) return null;
  const lo = Math.min(card.stop, card.target), hi = Math.max(card.stop, card.target);
  const at = (p: number) => `${Math.min(100, Math.max(0, ((p - lo) / (hi - lo)) * 100))}%`;
  const span = (a: number, b: number) => ({ left: at(Math.min(a, b)), width: `${(Math.abs(b - a) / (hi - lo)) * 100}%` });
  const long = card.dir > 0;
  const stopLabel = <span className="text-rose-600 font-semibold">Stop {px(card.stop)}</span>;
  const targetLabel = <span className="text-teal-700 font-semibold">Target {px(card.target)}</span>;
  return (
    <div>
      <div className="relative h-3 rounded-full bg-brand-border overflow-hidden" aria-hidden>
        <span className="absolute inset-y-0 bg-rose-400/80" style={span(card.stop, w.near)} />
        <span className="absolute inset-y-0 bg-teal-500/70" style={span(w.near, card.target)} />
        <span className="absolute inset-y-0 bg-slate-800/80" style={span(w.near, w.far)} />
        {mark != null && Number.isFinite(mark) && <span className="absolute inset-y-0 w-[3px] -ml-[1.5px] bg-white ring-1 ring-slate-900" style={{ left: at(mark) }} />}
      </div>
      <div className="mt-1 flex justify-between gap-2 text-[11px] tabular-nums">
        {long ? stopLabel : targetLabel}
        <span className="text-brand-mute">enter {px(w.near)}{w.far !== w.near ? ` to ${px(w.far)}` : ""}</span>
        {long ? targetLabel : stopLabel}
      </div>
    </div>
  );
}
