"""Learn portal — offline data builders for the CPR / intraday course.

Nothing here runs in the API or the sync worker. ``plutus.scripts.build_learn_data``
turns cached yfinance candles into the static JSON the frontend serves from
``frontend_v2/public/learn`` (real example days, practice scenarios, study tables).
"""
