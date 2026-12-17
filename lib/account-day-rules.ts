import { ATR_PLAN, MES_BRACKET, TRADING_PLAN, atrStopPoints, type PlanSize } from './apex-config'
import { POINT_VALUES } from './instruments'

// One account's trading day checked against its own TRADING_PLAN, computed in
// code so AI reviews cite facts instead of doing the arithmetic. The weekly
// review once summed two accounts' trades against a single -$250 stop and
// called a green 50K day a daily-stop breach while missing the 25K's four
// losers. Dependency-free so scripts/test-account-day-rules.mts can run it.

export interface DayTrade {
  no: number            // the trade's chronological number within the whole day
  instrument: string | null
  quantity: number
  net_pnl: number
  date: string          // trading date, YYYY-MM-DD — picks bracket vs ATR rules
  entry_price: number
  stop_loss: number | null
  atr_at_entry: number | null
}

export interface AccountForRules {
  account_size: number
  mode: 'evaluation' | 'pa'
}

export interface SizeBreach {
  no: number
  detail: string
}

export interface AccountDayFacts {
  net: number
  losers: number
  // Trade number that hit the hard stop (the plan's Nth loser, or the running
  // net reaching -dailyLossHard, whichever came first), and trades after it.
  hardStopAt: number | null
  hardStopReason: string | null
  tradesAfterHardStop: number[]
  // Trade number whose close put the day at the profit target.
  profitTarget: number
  profitTargetAt: number | null
  tradesAfterProfitTarget: number[]
  // The plan's trades-a-day limit: the trade that used the last one, and trades after it.
  maxTrades: number
  tradeLimitAt: number | null
  tradesAfterTradeLimit: number[]
  sizeBreaches: SizeBreach[]
  // ATR-plan trades whose stop or ATR wasn't recorded, so a check couldn't
  // run on them (unverified, not a violation).
  unverified: SizeBreach[]
}

type Plan = (typeof TRADING_PLAN)[PlanSize]

export function planForAccount(account: AccountForRules) {
  return TRADING_PLAN[account.account_size as PlanSize] ?? null
}

// One trade's size/risk check. Trades from ATR_PLAN.adoptedOn on are held to
// the ATR plan; earlier ones to the bracket rules they were taken under.
// Shared with Plan Replay so the two never disagree.
export function tradeSizeIssues(
  t: Omit<DayTrade, 'no' | 'net_pnl'>,
  plan: Plan,
  mode: AccountForRules['mode'],
): { breaches: string[]; unverified: string[] } {
  const breaches: string[] = []
  const unverified: string[] = []
  const inst = (t.instrument || 'ES').toUpperCase()

  if (inst === 'ES') {
    if (plan.es.allowed !== 'yes' && mode === 'evaluation') {
      breaches.push(`/ES is not allowed on this account in the eval (${t.quantity}x ES)`)
    } else if (t.quantity > plan.es.maxContracts) {
      breaches.push(`${t.quantity}x ES — plan max is ${plan.es.maxContracts}`)
    }
  }

  if (t.date < ATR_PLAN.adoptedOn) {
    if (inst === 'MES' && t.quantity > MES_BRACKET.contracts) {
      breaches.push(`${t.quantity}x MES — the bracket is ${MES_BRACKET.contracts} contracts`)
    }
    return { breaches, unverified }
  }

  // ATR plan: /ES only under the ATR gate.
  if (inst === 'ES') {
    if (t.atr_at_entry === null) {
      unverified.push(`ES with no ATR recorded — the ATR-${ATR_PLAN.esMaxAtr}-or-lower rule can't be checked`)
    } else if (t.atr_at_entry > ATR_PLAN.esMaxAtr) {
      breaches.push(`ES at ATR ${t.atr_at_entry} — /ES needs ATR ${ATR_PLAN.esMaxAtr} or lower`)
    }
  }

  // ATR plan: the stop's dollar risk fits the per-trade max, and the stop is
  // the ATR stop (10% slack, min 1 tick, for a hand-read ATR).
  const pv = POINT_VALUES[inst]
  if (t.stop_loss === null || !pv) {
    unverified.push("no stop recorded — risk vs the per-trade max can't be checked")
    return { breaches, unverified }
  }
  const stopPts = Math.abs(t.entry_price - t.stop_loss)
  const risk = stopPts * pv * t.quantity
  if (risk > plan.riskPerTrade.max + 0.01) {
    breaches.push(`risked $${risk.toFixed(0)} (${t.quantity}x ${inst}, ${stopPts} pt stop) — plan max is $${plan.riskPerTrade.max}`)
  }
  if (t.atr_at_entry === null) {
    unverified.push("no ATR recorded — stop vs the ATR stop can't be checked")
  } else {
    const planStop = atrStopPoints(t.atr_at_entry)
    if (Math.abs(stopPts - planStop) > Math.max(0.25, planStop * 0.1) + 1e-9) {
      breaches.push(`${stopPts} pt stop vs the plan's ${planStop} pt (${ATR_PLAN.stopAtrMult}x ATR ${t.atr_at_entry})`)
    }
  }
  return { breaches, unverified }
}

// Trades must be in chronological order.
export function accountDayFacts(trades: DayTrade[], account: AccountForRules): AccountDayFacts | null {
  const plan = planForAccount(account)
  if (!plan) return null

  let net = 0
  let losers = 0
  let hardStopAt: number | null = null
  let hardStopReason: string | null = null
  let profitTargetAt: number | null = null
  let tradeLimitAt: number | null = null
  let count = 0
  const sizeBreaches: SizeBreach[] = []
  const unverified: SizeBreach[] = []

  for (const t of trades) {
    net += t.net_pnl
    count++
    if (t.net_pnl < 0) losers++
    if (tradeLimitAt === null && count >= plan.maxTrades) tradeLimitAt = t.no

    if (hardStopAt === null) {
      if (losers >= plan.maxLosers) {
        hardStopAt = t.no
        hardStopReason = `loser #${losers} of the day (plan: ${plan.maxLosers} losers, done)`
      } else if (net <= -plan.dailyLossHard) {
        hardStopAt = t.no
        hardStopReason = `day net reached -$${plan.dailyLossHard} hard stop`
      }
    }
    if (profitTargetAt === null && net >= plan.dailyProfitTarget) profitTargetAt = t.no

    const issues = tradeSizeIssues(t, plan, account.mode)
    for (const detail of issues.breaches) sizeBreaches.push({ no: t.no, detail })
    for (const detail of issues.unverified) unverified.push({ no: t.no, detail })
  }

  return {
    net,
    losers,
    hardStopAt,
    hardStopReason,
    tradesAfterHardStop: hardStopAt === null ? [] : trades.filter((t) => t.no > hardStopAt!).map((t) => t.no),
    profitTarget: plan.dailyProfitTarget,
    profitTargetAt,
    tradesAfterProfitTarget: profitTargetAt === null ? [] : trades.filter((t) => t.no > profitTargetAt!).map((t) => t.no),
    maxTrades: plan.maxTrades,
    tradeLimitAt,
    tradesAfterTradeLimit: tradeLimitAt === null ? [] : trades.filter((t) => t.no > tradeLimitAt!).map((t) => t.no),
    sizeBreaches,
    unverified,
  }
}

// The fact lines as the review prompt sees them.
export function accountDayFactLines(f: AccountDayFacts): string[] {
  const nos = (ns: number[]) => ns.map((n) => `#${n}`).join(', ')
  const lines = [`Day net $${f.net.toFixed(2)}, ${f.losers} loser(s)`]
  lines.push(f.hardStopAt === null
    ? 'Hard stop: not reached'
    : `Hard stop hit at trade #${f.hardStopAt} (${f.hardStopReason}); ` +
      (f.tradesAfterHardStop.length ? `traded after it: ${nos(f.tradesAfterHardStop)} — VIOLATION` : 'no trades after it — respected'))
  if (f.profitTargetAt !== null) {
    lines.push(`Daily profit target (+$${f.profitTarget}) reached at trade #${f.profitTargetAt}; ` +
      (f.tradesAfterProfitTarget.length ? `traded after it: ${nos(f.tradesAfterProfitTarget)} (plan: "then stop")` : 'stopped — respected'))
  }
  if (f.tradesAfterTradeLimit.length) {
    lines.push(`Trade limit (${f.maxTrades} a day) used at trade #${f.tradeLimitAt}; traded after it: ${nos(f.tradesAfterTradeLimit)} — VIOLATION`)
  }
  lines.push(f.sizeBreaches.length
    ? `Size / risk breaches: ${f.sizeBreaches.map((b) => `#${b.no} ${b.detail}`).join('; ')}`
    : 'Size / risk breaches: none')
  if (f.unverified.length) {
    lines.push(`Unverified (missing data, NOT a violation): ${f.unverified.map((b) => `#${b.no} ${b.detail}`).join('; ')}`)
  }
  return lines
}
