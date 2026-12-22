// -----------------------------------------------------------------------------
// Cap-wise returns — one row per cap bucket: the allocation it was given, what
// it returned and how often it worked (success / failure rate). Shared by the
// Portfolio tab (holdings, unrealized) and the Closed tab (trades, realized).
// Clicking a bucket row filters the table below to that bucket.
// -----------------------------------------------------------------------------
import type { CapBucket } from "../../lib/journalApi";
import type { CapReturnRow } from "../../lib/journal";
import { fmtPct } from "../../lib/money";
import { useMoney } from "../../lib/moneyContext";
import type { CapFilter } from "./FilterBar";
import { CapChip, Pnl, Td, Th } from "./ui";

export default function CapReturnsTable({ mode, rows, total, cap, onCap }: {
  /** "open": holdings at CMP · "closed": booked trades. */
  mode: "open" | "closed";
  rows: CapReturnRow[];
  total: CapReturnRow;
  /** Active cap filter of the tab — its row is highlighted. */
  cap: CapFilter;
  onCap: (v: CapFilter) => void;
}) {
  const { cur } = useMoney();
  if (!rows.length) return null;
  const open = mode === "open";
  const unit = open ? "stock" : "trade";
  const unpriced = total.count - total.judged;

  return (
    <div className="rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card overflow-hidden">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3.5 pt-3 pb-2">
        <h3 className="text-xs font-bold">Cap-wise returns</h3>
        <span className="text-[11px] text-brand-mute">
          {open
            ? "Success = holding in profit at CMP · failure = in loss"
            : "Success = booked in profit · failure = booked at a loss"}
          {unpriced > 0 && ` · ${unpriced} without a price: carried at cost, left out of the rates`}
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full border-separate border-spacing-0">
          <thead>
            <tr className="bg-brand-soft">
              <Th>Cap</Th>
              <Th right>{open ? "Stocks" : "Trades"}</Th>
              <Th right>Invested</Th>
              {open && <Th right>Alloc %</Th>}
              <Th right>Share</Th>
              <Th right>Avg / {unit}</Th>
              <Th right>{open ? "Cur. value" : "Sell value"}</Th>
              <Th right>P&L {cur}</Th>
              <Th right>Return %</Th>
              <Th right>Won</Th>
              <Th right>Lost</Th>
              <Th right>Success</Th>
              <Th right>Failure</Th>
              {!open && <Th right>Avg days</Th>}
              {!open && <Th right>Avg annual %</Th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const pickable = r.cap !== "Unknown";
              const active = pickable && cap === r.cap;
              return (
                <tr key={r.cap}
                    onClick={pickable
                      ? () => onCap(active ? "All" : (r.cap as CapBucket)) : undefined}
                    title={pickable
                      ? (active ? "Show all caps" : `Show only ${r.cap} cap below`) : undefined}
                    className={`border-t border-brand-border/60
                                ${pickable ? "cursor-pointer hover:bg-brand-soft/60" : ""}
                                ${active ? "bg-brand-soft" : ""}`}>
                  <Td>
                    {r.cap === "Unknown"
                      ? <span className="text-brand-mute" title="No cap bucket on the trade and no market data for the symbol">Unknown</span>
                      : <CapChip cap={r.cap as CapBucket} />}
                  </Td>
                  <Cells r={r} open={open} />
                </tr>
              );
            })}
            <tr className="bg-brand-soft/50 font-semibold">
              <Td>Total</Td>
              <Cells r={total} open={open} />
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Cells({ r, open }: { r: CapReturnRow; open: boolean }) {
  const { fmtMoney } = useMoney();
  const over = r.limitPct !== null && r.avgAllocPct !== null && r.avgAllocPct > r.limitPct;
  return (
    <>
      <Td right>{r.count}</Td>
      <Td right>{fmtMoney(r.invested, 0)}</Td>
      {open && <Td right>{fmtPct(r.allocPct)}</Td>}
      <Td right className="text-brand-mute">{fmtPct(r.sharePct, 1)}</Td>
      <Td right>
        <span className={over ? "text-rose-700" : ""}
              title={r.limitPct !== null
                ? `Average position size as % of capital — per-stock limit ${r.limitPct}%`
                : "Average position size as % of capital"}>
          {fmtPct(r.avgAllocPct)}
        </span>
        {r.limitPct !== null && (
          <span className="text-brand-mute text-[11px]"> / {r.limitPct}%</span>
        )}
      </Td>
      <Td right>{fmtMoney(r.value, 0)}</Td>
      <Td right><Pnl value={r.pnl} digits={0} /></Td>
      <Td right><Pnl value={r.returnPct} suffix="%" /></Td>
      <Td right className="text-teal-700">{r.judged ? r.wins : "—"}</Td>
      <Td right className="text-rose-700">{r.judged ? r.losses : "—"}</Td>
      <Td right>
        <span className="inline-flex items-center gap-1.5">
          <RateBar success={r.successPct} failure={r.failurePct} />
          <span className="inline-block w-9">{fmtPct(r.successPct, 0)}</span>
        </span>
      </Td>
      <Td right className={r.failurePct ? "text-rose-700" : "text-brand-mute"}>
        {fmtPct(r.failurePct, 0)}
      </Td>
      {!open && <Td right>{r.avgDays !== null ? Math.round(r.avgDays) : "—"}</Td>}
      {!open && <Td right><Pnl value={r.avgAnnualPct} suffix="%" digits={1} /></Td>}
    </>
  );
}

/** Success (teal) vs failure (rose) split; breakevens leave a neutral gap. */
function RateBar({ success, failure }: { success: number | null; failure: number | null }) {
  if (success === null || failure === null) return null;
  return (
    <span aria-hidden
          className="inline-flex w-14 h-1.5 rounded-full overflow-hidden bg-brand-border/70">
      <span className="h-full bg-teal-600" style={{ width: `${success}%` }} />
      <span className="h-full bg-rose-500 ml-auto" style={{ width: `${failure}%` }} />
    </span>
  );
}
