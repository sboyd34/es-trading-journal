import { POINT_VALUES } from './instruments'

// Apex account parameters. The 25K and 50K rows are the LEGACY evaluation
// rules — the trader's live accounts — per ~/Downloads/trading_plan_apex_50k.pdf
// and Apex's legacy help-center page: intraday trailing drawdown, no Apex daily
// loss limit. 100K+ rows are the Apex 4.0 EOD figures. A 300K eval was added
// 2026-11-28 (stored as intraday, like the legacy accounts); its $7,500 drawdown
// matches the legacy 300K too, so the plan below holds either way.
//
// `dll` is Apex's 4.0 EOD daily loss limit; the tracker only shows it for EOD
// accounts. Legacy (intraday) accounts have no Apex DLL — their daily stop is
// the plan's own dailyLossHard in TRADING_PLAN.
// `maxContracts` (minis) for 50K is the plan's self-imposed 6-mini cap (Apex allows 10).
export const APEX_CONFIGS = {
  25000:  { profitTarget: 1500,  trailingDrawdown: 1500, dll: 500,  maxContracts: 4  },
  50000:  { profitTarget: 3000,  trailingDrawdown: 2500, dll: 1000, maxContracts: 6  },
  100000: { profitTarget: 6000,  trailingDrawdown: 3000, dll: 1500, maxContracts: 8  },
  150000: { profitTarget: 9000,  trailingDrawdown: 4000, dll: 2000, maxContracts: 12 },
  250000: { profitTarget: 15000, trailingDrawdown: 6500, dll: 3250, maxContracts: 27 },
  300000: { profitTarget: 20000, trailingDrawdown: 7500, dll: 3750, maxContracts: 35 },
} as const

export type AccountSize = keyof typeof APEX_CONFIGS
export const ACCOUNT_SIZES = [25000, 50000, 100000, 150000, 250000, 300000] as const satisfies readonly AccountSize[]

// (The /ES 8-tick / 12-tick bracket, set 2026-11-24, was removed once the
// backtest tools moved to ATR stops — nothing else read it.)

// The /MES bracket, both accounts (set 2026-11-24): 2 contracts, each behind a
// 16-tick stop ($20 each, $40 total); leg 1 targets +16 ticks ($20), leg 2
// +32 ticks ($40) — $60 if both fill. Risk sits BELOW the plan's per-trade
// band ($60–75 / $100–125): a deliberate, safer choice that is slower to the
// target. When leg 1 fills, leg 2's stop moves to breakeven (set 2026-11-24),
// so the outcomes are -$40 (both stopped), +$20 (leg 1 TP, leg 2 out at
// breakeven) or +$60 (both TP). The journal records which: the trade form's
// "first contract hit TP?" and, when yes, "second contract hit TP?".
export const MES_BRACKET = {
  contracts: 2,
  stopTicks: 16,
  targetTicks: [16, 32],
  breakevenAfterLeg1: true,
} as const
// MES_BRACKET is RETIRED for live trading as of ATR_PLAN.adoptedOn. It stays
// only for checking trades taken before then (lib/account-day-rules.ts); the
// backtest tools model ATR stops (lib/bracket-whatif.ts, lib/eval-samples.ts).

// The ATR plan (adopted by the trader 2026-11-29), replacing the fixed
// brackets on every account. The stop comes from the market, the size from
// the account:
//   stop      = 5m ATR (14-bar Wilder) x stopAtrMult, rounded UP to the tick
//   targets   = 1R and 2R of that stop (keeps the plan's 1:2 reward)
//   contracts = per-trade budget / (stop x $/pt), rounded DOWN; 0 = SKIP
//   breakeven = when T1 fills (1 contract: target T2, stop to BE at +1R)
//   /ES       = only when the 5m ATR is esMaxAtr OR LOWER, sized by the same
//               budget and the account's es.maxContracts. On the 25K/50K the
//               budget never fits one ES behind an ATR stop, so in practice
//               /ES is the 300K's.
// The 5m ATR is the one ES_ATR_Levels v2 prints in TOS, and the trade form's
// "ATR at entry" (points). ES_ATR_Levels keeps its own copy of the budgets.
export const ATR_PLAN = {
  adoptedOn: '2026-11-30',   // first trading day under it; earlier trades are checked against the brackets
  atrLength: 14,
  stopAtrMult: 1.0,
  targetsR: [1, 2],
  esMaxAtr: 6,
} as const

const TICK = 0.25   // ES and MES

// `mult` defaults to the plan's; the backtest tools pass others to compare.
export function atrStopPoints(atr: number, mult: number = ATR_PLAN.stopAtrMult): number {
  return Math.ceil((atr * mult) / TICK - 1e-9) * TICK
}

export interface AtrSize {
  stopPoints: number
  stopTicks: number
  t1Ticks: number
  t2Ticks: number
  mes: number      // contracts the budget allows (0 = skip)
  es: number       // 0 unless ATR <= esMaxAtr and one ES fits
  mesRisk: number  // $ per MES at this stop
  esRisk: number   // $ per ES
}

// Contracts for one account at one ATR, against the plan's per-trade max
// (or another budget, e.g. the band's base).
export function atrSizing(size: number, atr: number, budget = planFor(size).riskPerTrade.max): AtrSize {
  const plan = planFor(size)
  const stopPoints = atrStopPoints(atr)
  const stopTicks = Math.round(stopPoints / TICK)
  const mesRisk = stopPoints * POINT_VALUES.MES
  const esRisk = stopPoints * POINT_VALUES.ES
  const fit = (perContract: number) => (perContract > 0 ? Math.floor(budget / perContract + 1e-9) : 0)
  const mesCap = (APEX_CONFIGS[size as AccountSize]?.maxContracts ?? APEX_CONFIGS[50000].maxContracts) * 10
  return {
    stopPoints,
    stopTicks,
    t1Ticks: stopTicks * ATR_PLAN.targetsR[0],
    t2Ticks: stopTicks * ATR_PLAN.targetsR[1],
    mes: Math.min(mesCap, fit(mesRisk)),
    es: atr <= ATR_PLAN.esMaxAtr ? Math.min(plan.es.maxContracts, fit(esRisk)) : 0,
    mesRisk,
    esRisk,
  }
}

// Whether /ES may be traded on an account: 'yes', or only in PA phase 2 once
// the trail has locked. Both live accounts are 'yes'; the sizer, Plan Replay
// and review rules still honour 'pa-phase-2' if a size is ever restricted.
export type EsPermission = 'yes' | 'pa-phase-2'

// The trading plan (trading_plan_apex_50k.pdf), sized against the trailing
// drawdown buffer. Applies to the eval AND to PA phase 1 (until the trail
// locks at start + $100) — the plan says keep the eval plan exactly.
export const TRADING_PLAN = {
  25000: {
    riskPerTrade: { min: 60, max: 75 },
    rewardRisk: 2,
    dailyLossHard: 150,                 // = two full-risk losers; kept when 3 losers became the limit
    maxLosers: 3,                       // raised from 2 by the trader 2026-11-24
    maxTrades: 3,                        // set by the trader 2026-12-17: 3 trades a day, then done
    dailyProfitTarget: 150,             // = the daily stop; set by the trader 2026-12-17 (was $225)
    breakevenAt: 100,                   // bracket-era $ trigger; under ATR_PLAN breakeven is at T1 (+1R)
    minTradingDays: 7,
    paTrailLocksAt: 25100,
    // Under ATR_PLAN, 1 ES behind a 1-ATR stop needs ATR <= 1.5 to fit $75 —
    // effectively never, so this account trades MES (trader's choice too,
    // 2026-11-28). The max stays 1 for the rare case it fits.
    es: { allowed: 'yes' as EsPermission, maxContracts: 1 },
  },
  50000: {
    riskPerTrade: { min: 100, max: 125 },
    rewardRisk: 2,
    dailyLossHard: 250,
    maxLosers: 3,                       // raised from 2 by the trader 2026-11-24
    maxTrades: 3,                        // set by the trader 2026-12-17: 3 trades a day, then done
    dailyProfitTarget: 250,             // = the daily stop, also set as Tradovate's daily profit limit; set by the trader 2026-12-17 (was $375)
    breakevenAt: 150,
    minTradingDays: 0,
    paTrailLocksAt: 50100,
    // Under ATR_PLAN, 1 ES fits $125 only at ATR <= 2.5 — effectively MES only.
    es: { allowed: 'yes' as EsPermission, maxContracts: 1 },
  },
  // Added 2026-11-28 for the trader's new 300K eval. No PDF covers it, so it
  // applies the ratio the 25K and 50K rows share: per-trade max = 5% of the
  // trailing drawdown, daily stop = 10% (two full-risk losers), daily target =
  // 15%, breakeven ~6% — all against the $7,500 drawdown.
  300000: {
    riskPerTrade: { min: 300, max: 375 },
    rewardRisk: 2,
    dailyLossHard: 750,
    maxLosers: 3,
    maxTrades: 3,                        // set by the trader 2026-12-17: 3 trades a day, then done
    dailyProfitTarget: 1125,
    breakevenAt: 450,
    minTradingDays: 0,                  // not confirmed for this account
    paTrailLocksAt: 300100,
    // Under ATR_PLAN, 1 ES fits $375 up to ATR 7.5; the ATR-6-or-lower gate is
    // what binds, so /ES here means ATR <= 6, at 1 contract (2 at ATR <= 3.75).
    es: { allowed: 'yes' as EsPermission, maxContracts: 3 },
  },
} as const

export type PlanSize = keyof typeof TRADING_PLAN

// Sizes with no written plan fall back to the 50K plan (no live accounts there).
export function planFor(size: number) {
  return TRADING_PLAN[size as PlanSize] ?? TRADING_PLAN[50000]
}
