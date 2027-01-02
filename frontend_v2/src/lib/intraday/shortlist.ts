// -----------------------------------------------------------------------------
// Intraday tools — the shortlist score.
//
// Thirty narrow stocks cannot all be watched. This ranks them so a handful can
// be picked before the open. The score is a count of plain facts about one
// trade card, each worth a point or two, out of 10. It is a way to choose
// where to look, NOT a forecast: it says nothing about which stock will move.
//
// The factors are a table, like the checklist in rules.ts. To change how
// stocks are ranked, edit SCORE_FACTORS: add a row, change the points, or
// change a threshold. Nothing else needs to change.
//
// "course" factors rest on something the course tested. "practical" ones are
// about whether the trade can actually be placed inside the rules.
// -----------------------------------------------------------------------------
import type { Card, StockContext, StockPlan } from "./engine";
import type { Tri } from "./rules";

export type Basis = "course" | "practical";

export interface ScoreFactor {
  id: string;
  /** Said as a fact that is true when the points are earned. */
  label: string;
  /** Two or three words for a chip. */
  short: string;
  /** Points when true. Negative for a penalty. */
  points: number;
  basis: Basis;
  lesson: string;
  /** true = earned, false = not, null = cannot be known yet (no points). */
  test(card: Card, ctx: StockContext): Tri;
}

/** Width of the valid closes, as a percent of price. */
export const windowPct = (card: Card): number =>
  card.window ? (Math.abs(card.window.far - card.window.near) / card.window.near) * 100 : 0;

/** Charges as a share of the risk, averaged over the two ends of the valid closes. */
export const avgCostR = (card: Card): number | null =>
  card.atNear && card.atFar ? (card.atNear.sizing.costR + card.atFar.sizing.costR) / 2 : null;

export const WINDOW_OK_PCT = 0.10;
export const WINDOW_ROOMY_PCT = 0.25;
export const LIGHT_COST_R = 0.30;
export const REACH_ADR_PCT = 50;

export const SCORE_FACTORS: ScoreFactor[] = [
  {
    id: "grade_b", points: 1, basis: "course", lesson: "4.5", short: "B or better",
    label: "Every morning check for a B passes",
    test: (c) => c.status !== "skip",
  },
  {
    id: "grade_a", points: 2, basis: "course", lesson: "4.5", short: "A possible",
    label: "An A is still possible: narrow CPR, weekly CPR on the trade's side, monthly not against",
    test: (c) => c.status === "A",
  },
  {
    id: "monthly_with", points: 1, basis: "course", lesson: "3.6", short: "Month agrees",
    label: "The entry is on the trade's side of the monthly CPR as well",
    test: (c, ctx) => {
      if (!ctx.mo || !c.atNear) return null;
      const e = c.atNear.entry;
      return c.dir > 0 ? e > ctx.mo.tc : e < ctx.mo.bc;
    },
  },
  {
    id: "clear_path", points: 2, basis: "course", lesson: "18.2", short: "Clear path",
    label: "No major level stands between the entry and the target",
    test: (c) => (c.window ? c.inTheWay.length === 0 : false),
  },
  {
    id: "window_ok", points: 1, basis: "practical", lesson: "6.3", short: "Entry fits",
    label: `The valid closes are at least ${WINDOW_OK_PCT.toFixed(2)}% of price wide, so a 5-minute close can land inside`,
    test: (c) => windowPct(c) >= WINDOW_OK_PCT,
  },
  {
    id: "window_roomy", points: 1, basis: "practical", lesson: "6.3", short: "Roomy entry",
    label: `The valid closes are ${WINDOW_ROOMY_PCT.toFixed(2)}% of price wide or more`,
    test: (c) => windowPct(c) >= WINDOW_ROOMY_PCT,
  },
  {
    id: "light_costs", points: 1, basis: "course", lesson: "1.3", short: "Light charges",
    label: `Charges take under ${LIGHT_COST_R.toFixed(2)}R of the risk`,
    test: (c) => { const r = avgCostR(c); return r == null ? null : r < LIGHT_COST_R; },
  },
  {
    id: "in_reach", points: 1, basis: "practical", lesson: "15.1", short: "Target in reach",
    label: `The target is within ${REACH_ADR_PCT}% of an average day's range of the entry`,
    test: (c) => (c.targetAdrPct == null ? null : c.targetAdrPct <= REACH_ADR_PCT),
  },
  {
    id: "nr7", points: -1, basis: "course", lesson: "15.6", short: "After NR7",
    label: "Yesterday was an NR7: the course's setups did worse on the following day",
    test: (_c, ctx) => ctx.nr7,
  },
  {
    id: "leaving", points: -1, basis: "practical", lesson: "9.1", short: "Leaving F&O",
    label: "The stock is leaving the F&O list",
    test: (_c, ctx) => ctx.leaving,
  },
];

export const SCORE_MAX = SCORE_FACTORS.reduce((s, f) => s + Math.max(0, f.points), 0);

export interface FactorHit {
  id: string;
  label: string;
  short: string;
  points: number;
  basis: Basis;
  lesson: string;
  /** What the test said. */
  state: Tri;
  /** Points this factor added to the score (0 when not earned or not known). */
  got: number;
}

export interface CardScore {
  score: number;
  max: number;
  hits: FactorHit[];
  /** Factors that could not be judged (missing weekly, monthly or ADR). */
  unknown: number;
}

export function scoreCard(card: Card, ctx: StockContext): CardScore {
  const hits: FactorHit[] = SCORE_FACTORS.map((f) => {
    const state = card.status === "skip" ? (f.points > 0 ? false : f.test(card, ctx)) : f.test(card, ctx);
    return { id: f.id, label: f.label, short: f.short, points: f.points, basis: f.basis, lesson: f.lesson,
             state, got: state === true ? f.points : 0 };
  });
  const raw = hits.reduce((s, h) => s + h.got, 0);
  return { score: Math.max(0, raw), max: SCORE_MAX, hits, unknown: hits.filter((h) => h.state == null).length };
}

export interface Pick { card: Card; score: CardScore }

/** The card to look at first: the highest score, then the roomier entry, then the better reward-to-risk. */
export function planPick(plan: StockPlan): Pick | null {
  const live = plan.cards.filter((c) => c.status !== "skip" && c.window && c.atNear);
  if (!live.length) return null;
  const scored = live.map((card) => ({ card, score: scoreCard(card, plan.ctx) }));
  scored.sort((a, b) =>
    b.score.score - a.score.score
    || windowPct(b.card) - windowPct(a.card)
    || (b.card.atNear?.rr ?? 0) - (a.card.atNear?.rr ?? 0));
  return scored[0] ?? null;
}

/** Every tradable card of a plan with its score, best first. */
export function scoredCards(plan: StockPlan): Pick[] {
  return plan.cards.map((card) => ({ card, score: scoreCard(card, plan.ctx) }))
    .sort((a, b) => b.score.score - a.score.score);
}

export interface Rankable { sym: string; width: number; pick: Pick | null; complete: boolean }

/** Order for the board: score, then the roomier entry, then the narrower CPR, then the name. */
export function byScore(a: Rankable, b: Rankable): number {
  const sa = a.pick ? a.pick.score.score : -1, sb = b.pick ? b.pick.score.score : -1;
  return sb - sa
    || (b.pick ? windowPct(b.pick.card) : 0) - (a.pick ? windowPct(a.pick.card) : 0)
    || a.width - b.width
    || (a.sym < b.sym ? -1 : 1);
}

/** The few to watch: the best-scoring stocks whose history is complete. */
export function shortlist<T extends Rankable>(rows: T[], size: number): T[] {
  return rows.filter((r) => r.pick && r.complete).sort(byScore).slice(0, Math.max(1, Math.floor(size)));
}
