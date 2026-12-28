"""
Build the Learn portal's real-data files (frontend_v2/public/learn).

    python -m plutus.scripts.build_learn_data --raw <cache dir> --fetch
    python -m plutus.scripts.build_learn_data --raw <cache dir>

``--fetch`` downloads 60 days of 5-minute candles and 2 years of daily candles
per symbol, and for the Nifty 50, into the cache dir (skipping files already there). Yahoo only keeps
about 60 days of 5-minute history, so the cache — and the generated JSON, which
is committed — is what keeps the course's examples stable.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

SYMBOLS = """RELIANCE HDFCBANK ICICIBANK INFY TCS SBIN AXISBANK KOTAKBANK LT ITC BHARTIARTL
HINDUNILVR BAJFINANCE MARUTI M&M SUNPHARMA TITAN ASIANPAINT ULTRACEMCO NTPC POWERGRID ONGC
COALINDIA TATASTEEL JSWSTEEL HINDALCO ADANIPORTS ADANIENT WIPRO HCLTECH TECHM CIPLA DRREDDY
EICHERMOT BAJAJ-AUTO HEROMOTOCO INDUSINDBK BPCL GRASIM SWIGGY ETERNAL DLF TRENT BEL HAL VEDL
TATAPOWER DIXON INDIGO TVSMOTOR""".split()

DEFAULT_OUT = Path(__file__).resolve().parents[2] / "frontend_v2" / "public" / "learn"


def fetch(raw: Path) -> None:
    from plutus.adapters.yf_client import fetch_history

    raw.mkdir(parents=True, exist_ok=True)
    for sym in SYMBOLS:
        for period, interval in (("60d", "5m"), ("2y", "1d")):
            f = raw / f"{sym}_{interval}.csv"
            if f.exists():
                continue
            res = fetch_history(f"{sym}.NS", period=period, interval=interval)
            if not res.ok:
                print(f"FAIL {sym} {interval}: {res.error}", file=sys.stderr)
                continue
            res.value.to_csv(f)
            time.sleep(0.4)
    # The index, for the market-context studies (plutus.learn.extra).
    from plutus.learn.extra import INDEX_NAME, INDEX_TICKER

    for period, interval in (("60d", "5m"), ("2y", "1d")):
        f = raw / f"{INDEX_NAME}_{interval}.csv"
        if f.exists():
            continue
        res = fetch_history(INDEX_TICKER, period=period, interval=interval)
        if not res.ok:
            print(f"FAIL {INDEX_NAME} {interval}: {res.error}", file=sys.stderr)
            continue
        res.value.to_csv(f)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    ap.add_argument("--raw", required=True, type=Path, help="candle cache directory")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--fetch", action="store_true", help="download missing candle files first")
    ap.add_argument("--scenarios", type=int, default=72)
    ap.add_argument("--replays", type=int, default=48)
    args = ap.parse_args(argv)
    if args.fetch:
        fetch(args.raw)
    from plutus.learn.build import build

    index = build(args.raw, args.out, SYMBOLS, scenarios=args.scenarios, replays=args.replays)
    summary = {k: index[k] for k in ("source", "study", "backtest", "patterns")}
    summary["scenarios"] = len(index["scenarios"])
    summary["replays"] = len(index["replays"])
    summary["examples"] = sorted(index["examples"])
    summary["multi"] = index["multi"]
    print(json.dumps(summary, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
