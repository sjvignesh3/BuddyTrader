"""Learn portal — CPR levels and the cost model (plutus/learn/cpr.py).

The same numbers are pinned in the frontend (src/lib/learn.test.ts) so the
course's Python data build and the in-browser calculators cannot drift apart.
"""
from __future__ import annotations

import pytest

from plutus.learn import cpr


class TestLevels:
    lv = cpr.compute_levels(936, 918, 930)

    def test_formulas(self):
        assert (self.lv.p, self.lv.bc, self.lv.tc) == (928, 927, 929)
        assert (self.lv.r1, self.lv.r2, self.lv.r3, self.lv.r4) == (938, 946, 956, 964)
        assert (self.lv.s1, self.lv.s2, self.lv.s3, self.lv.s4) == (920, 910, 902, 892)
        assert (self.lv.h3, self.lv.l3) == (934.95, 925.05)
        assert self.lv.width == 2 and self.lv.width_pct == pytest.approx(0.2155, abs=1e-4)

    def test_tc_is_always_the_upper_line(self):
        lv = cpr.compute_levels(512, 499, 500)
        assert (lv.tc, lv.bc) == (505.5, 501.83)

    def test_width_is_two_thirds_of_close_to_midpoint(self):
        lv = cpr.compute_levels(512, 499, 511.5)
        assert lv.width == pytest.approx(2 / 3 * abs(511.5 - 505.5), abs=0.01)

    def test_bad_input(self):
        with pytest.raises(ValueError):
            cpr.compute_levels(100, 101, 100)

    def test_width_class_zone_side(self):
        assert [cpr.width_class(x) for x in (0.05, 0.15, 0.25)] == ["narrow", "medium", "wide"]
        prices = (965, 960, 950, 940, 930, 928, 925, 915, 905, 895, 880)
        assert [cpr.zone(p, self.lv) for p in prices] == [
            "above_r4", "r3_r4", "r2_r3", "r1_r2", "tc_r1", "inside",
            "bc_s1", "s1_s2", "s2_s3", "s3_s4", "below_s4"]
        assert [cpr.side(p, self.lv) for p in (929.05, 929, 927, 926.95)] == [1, 0, 0, -1]

    def test_relation(self):
        from dataclasses import replace

        def at(bc, tc):
            return replace(self.lv, bc=bc, tc=tc, p=(bc + tc) / 2)

        prev = at(100, 102)
        assert cpr.relation(at(103, 104), prev) == "ascending"
        assert cpr.relation(at(97, 99), prev) == "descending"
        assert cpr.relation(at(100.5, 101.5), prev) == "inside"
        assert cpr.relation(at(99, 103), prev) == "outside"
        assert cpr.relation(at(101, 103), prev) == "overlap_up"
        assert cpr.relation(at(99, 101), prev) == "overlap_down"


class TestCosts:
    def test_small_round_trip(self):
        assert cpr.round_trip_cost(15000, 15000) == pytest.approx(15.91, abs=0.01)

    def test_cost_is_about_a_tenth_of_a_percent(self):
        for value in (15000, 30000, 60000):
            pct = cpr.round_trip_cost(value, value) / value * 100
            assert 0.09 < pct < 0.12, (value, pct)

    def test_brokerage_cap(self):
        # Above the cap, doubling the size must not double the brokerage part.
        small, big = cpr.round_trip_cost(100000, 100000), cpr.round_trip_cost(200000, 200000)
        assert big < 2 * small
