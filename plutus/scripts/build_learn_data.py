"""
Build the Learn portal's real-data files (frontend_v2/public/learn).

    python -m plutus.scripts.build_learn_data --raw <cache dir> --fetch
    python -m plutus.scripts.build_learn_data --raw <cache dir>
    python -m plutus.scripts.build_learn_data --raw <cache dir> --fetch-practice

``--fetch`` downloads 60 days of 5-minute candles and 2 years of daily candles
per symbol, and for the Nifty 50, into the cache dir (skipping files already there). Yahoo only keeps
about 60 days of 5-minute history, so the cache — and the generated JSON, which
is committed — is what keeps the course's examples stable.

``--fetch-practice`` downloads the same two files for the other F&O stocks into
<cache dir>/practice. They add practice scenarios and replay sessions only; the
build leaves them out when that folder is missing, and nothing the lessons
quote is computed from them.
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

# Practice pool: the other stocks in NSE's F&O list (fo_mktlots.csv, JAN-27 contracts), leaving
# out the two being dropped from it. These feed ONLY the extra practice scenarios and replay
# sessions. The course's study tables and examples stay on SYMBOLS, so no figure quoted in a
# lesson moves when this list changes.
PRACTICE_SYMBOLS = """360ONE ABB ABCAPITAL ACUTAAS ADANIENSOL ADANIGREEN ADANIPOWER ALKEM AMBER AMBUJACEM ANANDRATHI
ANGELONE APARINDS APLAPOLLO APOLLOHOSP ASHOKLEY ASTRAL ATHERENERG AUBANK AUROPHARMA BAJAJFINSV
BANDHANBNK BANKBARODA BANKINDIA BDL BHARATFORG BHEL BIOCON BLUESTARCO BOSCHLTD BRITANNIA BSE
CAMS CANBK CDSL CGPOWER CHOLAFIN COCHINSHIP COFORGE COLPAL CONCOR COROMANDEL CROMPTON CUB
CUMMINSIND CUPID DABUR DATAPATTNS DELHIVERY DIVISLAB DMART ENRIN FEDERALBNK FORCEMOT FORTIS GAIL
GLENMARK GMRAIRPORT GODREJCP GODREJPROP GROWW GVT&D HAVELLS HBLENGINE HDFCAMC HDFCLIFE HINDPETRO
HINDZINC HYUNDAI ICICIGI ICICILIFE IDEA IDFCFIRSTB INDHOTEL INDIANB INDUSTOWER IOC IRFC
JINDALSTEL JIOFIN JSWENERGY JUBLFOOD KALYANKJIL KARURVYSYA KAYNES KEI KFINTECH KPITTECH
LAURUSLABS LENSKART LICHSGFIN LICI LLOYDSME LODHA LTF LTM LUPIN MAHABANK MANAPPURAM MANKIND
MARICO MAXHEALTH MAZDOCK MCX MFSL MOTHERSON MOTILALOFS MPHASIS MUTHOOTFIN NAM-INDIA NATIONALUM
NAUKRI NAVINFLUOR NESTLEIND NHPC NMDC NYKAA OBEROIRLTY OFSS OIL PAGEIND PATANJALI PAYTM
PERSISTENT PETRONET PFC PGEL PHOENIXLTD PIDILITIND PIIND PNB PNBHOUSING POLICYBZR POLYCAB
POWERINDIA PREMIERENE PRESTIGE RADICO RBLBANK RECLTD RVNL SAGILITY SAIL SBICARD SBILIFE SHREECEM
SHRIRAMFIN SIEMENS SOLARINDS SONACOMS SRF SUPREMEIND SUZLON SYRMA TATACONSUM TATAELXSI
TDPOWERSYS TIINDIA TMPV TORNTPHARM UJJIVANSFB UNIONBANK UNITDSPR UNOMINDA UPL VBL VMM VOLTAS
WAAREEENER WOCKPHARMA YESBANK ZYDUSLIFE""".split()


PRACTICE_DIR = "practice"
# (scenarios in all, replay sessions in all) after each round of topping up from
# the practice pool. To add more, APPEND a tier. Never edit an earlier one: each
# round only adds, which is what keeps every published scenario and session (and
# a learner's saved progress on them) where it was.
PRACTICE_TIERS = [(200, 200), (300, 300)]
DEFAULT_OUT = Path(__file__).resolve().parents[2] / "frontend_v2" / "public" / "learn"


def _fetch_symbols(raw: Path, symbols) -> None:
    from plutus.adapters.yf_client import fetch_history

    raw.mkdir(parents=True, exist_ok=True)
    for sym in symbols:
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


def fetch_practice(raw: Path) -> None:
    """Candles for the practice pool, kept in <raw>/practice so the course's own files stay apart."""
    _fetch_symbols(raw / PRACTICE_DIR, PRACTICE_SYMBOLS)


def fetch(raw: Path) -> None:
    from plutus.adapters.yf_client import fetch_history

    _fetch_symbols(raw, SYMBOLS)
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
    ap.add_argument("--fetch-practice", action="store_true",
                    help="download missing candle files for the practice pool (other F&O stocks)")
    ap.add_argument("--scenarios", type=int, default=72)
    ap.add_argument("--replays", type=int, default=48)
    args = ap.parse_args(argv)
    if args.fetch:
        fetch(args.raw)
    if args.fetch_practice:
        fetch_practice(args.raw)
    from plutus.learn.build import build

    practice_raw = args.raw / PRACTICE_DIR
    index = build(args.raw, args.out, SYMBOLS, scenarios=args.scenarios, replays=args.replays,
                  practice_raw=practice_raw if practice_raw.is_dir() else None,
                  practice_symbols=PRACTICE_SYMBOLS,
                  practice_tiers=PRACTICE_TIERS)
    summary = {k: index[k] for k in ("source", "study", "backtest", "patterns")}
    summary["practice"] = index.get("practice")
    summary["scenarios"] = len(index["scenarios"])
    summary["replays"] = len(index["replays"])
    summary["examples"] = sorted(index["examples"])
    summary["multi"] = index["multi"]
    print(json.dumps(summary, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
