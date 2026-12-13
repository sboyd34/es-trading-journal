import { ATR_PLAN, atrStopPoints } from '@/lib/apex-config'
import { POINT_VALUES } from '@/lib/instruments'

// ATR bracket what-if: replay every trade under the ATR plan — stop = k × its
// own 5m ATR at entry, target = R × that stop, sized in MES by the account's
// per-trade budget — and say honestly how much of the answer is known.
//
// A trade's outcome under a bracket depends on its PATH — did price reach the
// target before the stop? The journal knows the path only partly:
//   - definite: hand-entered MFE/MAE shows exactly one level was reached
//   - likely:   no MFE/MAE, but the exit itself proves a level was reached
//               (closed ≥ target pts → target hit; closed ≤ -stop pts → stop
//               hit); which came first is unknown
//   - unknown:  both levels touched (order unknown), or the trade was closed
//               before reaching either, so the bracket would still be running
//
// So the result is a RANGE: unknowns all lost, all won, or at the known win
// rate. The known sample leans toward losses, and more so for wide targets — a
// loss is proven by any close past the stop, a win only by evidence of the
// full target — so the known win rate understates the truth as targets widen.
//
// The stop differs per trade, so it needs that trade's ATR (atr_at_entry).
// Trades without one are counted as `noAtr` and left out — never given a
// guessed ATR. A trade whose stop is too wide for even 1 MES is the plan's
// SKIP: counted as `skipped`, worth $0. Sizing is MES only; the 300K's /ES
// option (ATR 6 or lower) changes dollars slightly, not the R result.
//
// MFE/MAE are hand-entered; a value smaller than the trade's own exit is a
// typo (nothing closes beyond its best price) and is raised to the exit.

export interface BracketTrade {
  direction: string
  entry_price: number
  exit_price: number
  mfe: number | null // points, per contract
  mae: number | null // points, per contract (sign ignored)
  atr_at_entry: number | null // points, 5m ATR
}

export interface BracketWhatIf {
  stopAtrMult: number
  targetR: number
  budget: number
  breakevenRate: number // %, before fees
  definiteWin: number
  definiteLoss: number
  likelyWin: number
  likelyLoss: number
  orderUnknown: number
  exitedEarly: number
  typoFixes: number
  noAtr: number // no ATR at entry: not replayed
  skipped: number // stop too wide for 1 MES: the plan's SKIP, $0
  resolved: number
  wins: number
  losses: number
  winRate: number | null // % over resolved trades
  resolvedNet: number
  expectancyR: number | null // per trade in R, before fees
  expectancy: number | null // $ per replayed trade, at the resolved win rate
  estimateAll: number | null // all replayed trades, unknowns at the resolved win rate
  worstAll: number // unknowns all lost
  bestAll: number // unknowns all won
  total: number // trades replayed (had an ATR, not skipped)
  actualNet: number // the same trades, same sizing, at their actual exits
}

const TICK = 0.25
const roundTick = (pts: number) => Math.round(pts / TICK) * TICK

// Bracket Sweep grid around the plan (1× ATR stop, 2R target). Shared by the
// sweep route and page (route files may only export handlers, so the
// constants live here).
export const SWEEP_STOP_MULTS = [0.5, 0.75, 1, 1.25, 1.5]
export const SWEEP_TARGET_RS = [1, 1.5, 2, 2.5, 3]
export const PLAN_STOP_MULT = ATR_PLAN.stopAtrMult
export const PLAN_TARGET_R = ATR_PLAN.targetsR[1]
// "Best combo" needs this many known outcomes, so a cell resting on a handful
// of trades cannot win on noise...
export const SWEEP_MIN_RESOLVED = 10
// ...AND at least this share of replayed trades known. The bias runs both
// ways: a wide target makes wins hard to prove (known win rate too LOW), and a
// wide stop makes losses hard to prove (too HIGH). Without this guard a
// 16-tick stop / 12-tick target cell once "won" at +$73/trade with 34 of 53
// unknown.
export const SWEEP_MIN_RESOLVED_SHARE = 0.5

export function bracketWhatIf(
  trades: BracketTrade[],
  stopAtrMult: number,
  targetR: number,
  opts: { budget: number; feePerContract?: number },
): BracketWhatIf {
  const { budget } = opts
  const fee = opts.feePerContract ?? 0
  const pv = POINT_VALUES.MES

  let definiteWin = 0, definiteLoss = 0, likelyWin = 0, likelyLoss = 0
  let orderUnknown = 0, exitedEarly = 0, typoFixes = 0, noAtr = 0, skipped = 0
  let winSum = 0, lossSum = 0, actualNet = 0
  // Each unknown trade's own win and loss value, for the range and estimate.
  const unknownWin: number[] = []
  const unknownLoss: number[] = []

  for (const t of trades) {
    if (t.atr_at_entry == null || !(t.atr_at_entry > 0)) { noAtr++; continue }
    const stop = atrStopPoints(t.atr_at_entry, stopAtrMult)
    const target = roundTick(stop * targetR)
    const contracts = Math.floor(budget / (stop * pv) + 1e-9)
    if (contracts < 1) { skipped++; continue }
    const winPnl = contracts * (target * pv - fee)
    const lossPnl = -contracts * (stop * pv + fee)

    const r = (t.direction === 'long' ? 1 : -1) * (t.exit_price - t.entry_price)
    actualNet += contracts * (r * pv - fee)
    let mfe = t.mfe != null ? Math.abs(t.mfe) : null
    let mae = t.mae != null ? Math.abs(t.mae) : null
    if (mfe != null && r > mfe) { mfe = r; typoFixes++ }
    if (mae != null && -r > mae) { mae = -r; typoFixes++ }

    let outcome: 'win' | 'loss' | 'unknown'
    if (mfe != null && mae != null) {
      const hitT = mfe >= target
      const hitS = mae >= stop
      if (hitT && !hitS) { definiteWin++; outcome = 'win' }
      else if (hitS && !hitT) { definiteLoss++; outcome = 'loss' }
      else if (hitT && hitS) { orderUnknown++; outcome = 'unknown' }
      else { exitedEarly++; outcome = 'unknown' }
    } else if (r >= target) { likelyWin++; outcome = 'win' }
    else if (r <= -stop) { likelyLoss++; outcome = 'loss' }
    else { exitedEarly++; outcome = 'unknown' }

    if (outcome === 'win') winSum += winPnl
    else if (outcome === 'loss') lossSum += lossPnl
    else { unknownWin.push(winPnl); unknownLoss.push(lossPnl) }
  }

  const wins = definiteWin + likelyWin
  const losses = definiteLoss + likelyLoss
  const resolved = wins + losses
  const total = resolved + unknownWin.length
  const rate = resolved > 0 ? wins / resolved : null
  const resolvedNet = winSum + lossSum
  const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0)
  const estimateAll = rate === null
    ? null
    : resolvedNet + unknownWin.reduce((s, w, i) => s + rate * w + (1 - rate) * unknownLoss[i], 0)

  return {
    stopAtrMult,
    targetR,
    budget,
    breakevenRate: 100 / (1 + targetR),
    definiteWin,
    definiteLoss,
    likelyWin,
    likelyLoss,
    orderUnknown,
    exitedEarly,
    typoFixes,
    noAtr,
    skipped,
    resolved,
    wins,
    losses,
    winRate: rate === null ? null : rate * 100,
    resolvedNet,
    expectancyR: rate === null ? null : rate * targetR - (1 - rate),
    expectancy: estimateAll === null || total === 0 ? null : estimateAll / total,
    estimateAll,
    worstAll: resolvedNet + sum(unknownLoss),
    bestAll: resolvedNet + sum(unknownWin),
    total,
    actualNet,
  }
}
