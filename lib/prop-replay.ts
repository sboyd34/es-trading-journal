// Prop-account mode for Blind Replay: an Apex evaluation played on replayed
// days. Rules come from APEX_CONFIGS (target, trailing drawdown) and
// TRADING_PLAN (per-trade budget, daily stop/target, trades and losers per
// day) — the same numbers the sizer and dashboard use. MES only: the replay
// is SPY ×10, and the 25K/50K plans trade MES.

import { APEX_CONFIGS, TRADING_PLAN } from './apex-config'

export const PROP_SIZES = [25000, 50000] as const
export type PropSize = (typeof PROP_SIZES)[number]

// $ per SPY point for one MES, ES-equivalent (SPY ×10 × $5).
export const MES_PER_SPY_POINT = 50

export interface PropDay {
  trades: number
  losers: number
  pnl: number
}

export interface PropAccount {
  size: PropSize
  balance: number
  // Highest equity seen, open profit included: the legacy 25K/50K evals
  // trail the drawdown intraday, so a winner that gives back raises the floor.
  peak: number
  day: PropDay
  daysTraded: number
  status: 'active' | 'passed' | 'failed'
}

export function newPropAccount(size: PropSize): PropAccount {
  return { size, balance: size, peak: size, day: { trades: 0, losers: 0, pnl: 0 }, daysTraded: 0, status: 'active' }
}

export function propRules(size: PropSize) {
  const a = APEX_CONFIGS[size]
  const p = TRADING_PLAN[size]
  return {
    target: size + a.profitTarget,
    trailingDrawdown: a.trailingDrawdown,
    maxMes: a.maxContracts * 10,
    budget: p.riskPerTrade.max,
    dailyStop: p.dailyLossHard,
    dailyTarget: p.dailyProfitTarget,
    maxTrades: p.maxTrades,
    maxLosers: p.maxLosers,
    minDays: p.minTradingDays,
  }
}

export function drawdownFloor(acct: PropAccount): number {
  return acct.peak - propRules(acct.size).trailingDrawdown
}

// Contracts = budget ÷ risk per MES, rounded down; 0 means skip the trade.
export function propContracts(size: PropSize, stopSpyPts: number): { contracts: number; riskPerMes: number } {
  const r = propRules(size)
  const riskPerMes = Math.abs(stopSpyPts) * MES_PER_SPY_POINT
  if (!(riskPerMes > 0)) return { contracts: 0, riskPerMes: 0 }
  return { contracts: Math.min(r.maxMes, Math.floor(r.budget / riskPerMes)), riskPerMes }
}

// Apply one closed trade. pnl is the sized total; mfe/mae are SPY points per
// contract. The adverse move is checked against the floor first (worst case:
// the dip came before the run-up), then the run-up lifts the peak.
export function applyPropTrade(
  acct: PropAccount,
  t: { pnl: number; mfePts: number; maePts: number; contracts: number; outcome: 'WIN' | 'LOSS' | 'SCRATCH' },
): PropAccount {
  const perPt = MES_PER_SPY_POINT * t.contracts
  const floorBefore = drawdownFloor(acct)
  const low = acct.balance - t.maePts * perPt
  const balance = acct.balance + t.pnl
  // A filled target closes the trade, so a winner's open profit never ran past
  // its result (a 5m bar's high beyond the target is not equity).
  const runUp = t.outcome === 'WIN' ? Math.min(t.mfePts * perPt, t.pnl) : t.mfePts * perPt
  const peak = Math.max(acct.peak, acct.balance + runUp, balance)
  const next: PropAccount = {
    ...acct,
    balance,
    peak,
    day: { trades: acct.day.trades + 1, losers: acct.day.losers + (t.outcome === 'LOSS' ? 1 : 0), pnl: acct.day.pnl + t.pnl },
  }
  if (low <= floorBefore || balance <= drawdownFloor(next)) return { ...next, status: 'failed' }
  return next
}

// Why the day is over, or null to keep trading the same day.
export function propDayOver(acct: PropAccount): string | null {
  const r = propRules(acct.size)
  if (acct.status !== 'active') return acct.status === 'failed' ? 'drawdown breached' : 'eval passed'
  if (acct.balance >= r.target) return 'profit target reached'
  if (acct.day.pnl <= -r.dailyStop) return `daily stop (−$${r.dailyStop}) hit`
  if (acct.day.pnl >= r.dailyTarget) return `daily target (+$${r.dailyTarget}) reached`
  if (acct.day.losers >= r.maxLosers) return `${r.maxLosers} losers`
  if (acct.day.trades >= r.maxTrades) return `${r.maxTrades} trades taken`
  return null
}

// Close the day and start a fresh one. A day counts toward the minimum only if
// a trade was taken; the eval passes at the target once the minimum is met.
export function propNewDay(acct: PropAccount): PropAccount {
  const r = propRules(acct.size)
  const daysTraded = acct.daysTraded + (acct.day.trades > 0 ? 1 : 0)
  const passed = acct.status === 'active' && acct.balance >= r.target && daysTraded >= r.minDays
  return { ...acct, daysTraded, day: { trades: 0, losers: 0, pnl: 0 }, status: passed ? 'passed' : acct.status }
}
