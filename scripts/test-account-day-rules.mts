// Run: npx tsx scripts/test-account-day-rules.mts
import { accountDayFacts, type DayTrade } from '../lib/account-day-rules'

let failures = 0
function check(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) {
    console.log(`PASS  ${label}`)
  } else {
    failures++
    console.log(`FAIL  ${label}\n  expected ${e}\n  actual   ${a}`)
  }
}

// ── Bracket era (before ATR_PLAN.adoptedOn): daily rules + bracket size rules ──
const OLD = '2026-11-23'
const es = (no: number, net_pnl: number, quantity = 1): DayTrade =>
  ({ no, instrument: 'ES', quantity, net_pnl, date: OLD, entry_price: 6000, stop_loss: 5998, atr_at_entry: null })
const mes = (no: number, net_pnl: number, quantity = 2): DayTrade =>
  ({ no, instrument: 'MES', quantity, net_pnl, date: OLD, entry_price: 6000, stop_loss: 5996, atr_at_entry: null })

// 2026-11-23, the day the old review got wrong. Numbers are the day's
// chronological trade numbers across both accounts.
const day50k = [es(5, -103.1), es(6, 268.8, 2), es(14, 146.9), es(15, -140.6), es(16, -115.6), es(17, 293.8, 2), es(18, 193.8, 2)]
const f50 = accountDayFacts(day50k, { account_size: 50000, mode: 'evaluation' })!
check('50K: hard stop is the 3rd loser, #16 — not the -$250 net', [f50.hardStopAt, f50.hardStopReason], [16, 'loser #3 of the day (plan: 3 losers, done)'])
check('50K: #17-18 traded after the stop', f50.tradesAfterHardStop, [17, 18])
// Running 50K net: -103.1, 165.7, 312.6, 172.0, 56.4, 350.2, 544.0 — first at $250 on #14.
check('50K: profit cap ($250) reached at #14, #15-18 traded after it', [f50.profitTargetAt, f50.tradesAfterProfitTarget], [14, [15, 16, 17, 18]])
check('50K: 2x ES on #6, #17, #18', f50.sizeBreaches.map((b) => b.no), [6, 17, 18])
check('50K: day finished green', Math.round(f50.net * 100) / 100, 544)
check('bracket era: no ATR checks, nothing unverified', f50.unverified, [])

const day25k = [es(1, 146.9), es(2, -115.6), es(3, 146.9), es(4, 59.4), es(7, -115.6), es(8, 146.9), es(9, -128.1), es(10, 146.9), es(11, 146.9), es(12, -103.1), es(13, 146.9)]
const f25 = accountDayFacts(day25k, { account_size: 25000, mode: 'evaluation' })!
check('25K: stop at #9, the 3rd loser', f25.hardStopAt, 9)
check('25K: 4 losers', f25.losers, 4)
check('25K eval: 1x ES is allowed — no size breaches', f25.sizeBreaches, [])
// Running 25K net: 146.9, 31.3, 178.2, 237.6 — first at $150 on #3.
check('25K: profit cap ($150) reached at #3', f25.profitTargetAt, 3)
check('25K: 2x ES still breaches the 1-contract max', accountDayFacts([es(1, 200, 2)], { account_size: 25000, mode: 'evaluation' })!.sizeBreaches.map((b) => b.no), [1])

function run3() { return accountDayFacts([mes(1, 10), mes(2, -10), mes(3, 10)], { account_size: 50000, mode: 'evaluation' })! }

const big = accountDayFacts([mes(1, -160), mes(2, 20)], { account_size: 25000, mode: 'evaluation' })!
check('25K: -$160 single loser trips the -$150 net stop', [big.hardStopAt, big.hardStopReason, big.tradesAfterHardStop], [1, 'day net reached -$150 hard stop', [2]])
check('bracket era: 2 MES is within the bracket', big.sizeBreaches, [])
check('bracket era: 3 MES breaches the 2-contract bracket', accountDayFacts([mes(1, 30, 3)], { account_size: 50000, mode: 'evaluation' })!.sizeBreaches.map((b) => b.no), [1])

// 3 trades a day: the 50K day above used its 3rd trade on #14, so #15-18 came after it.
check('50K: 3-trade limit used at #14, #15-18 traded after it', [f50.tradeLimitAt, f50.tradesAfterTradeLimit], [14, [15, 16, 17, 18]])
check('3 trades exactly: limit used, nothing after', [run3().tradeLimitAt, run3().tradesAfterTradeLimit], [3, []])
check('2 trades: limit not reached', accountDayFacts([mes(1, 10), mes(2, 10)], { account_size: 50000, mode: 'evaluation' })!.tradeLimitAt, null)

check('no written plan (100K) returns null', accountDayFacts([es(1, 10)], { account_size: 100000, mode: 'evaluation' }), null)

// ── ATR era (from ATR_PLAN.adoptedOn) ──
const NEW = '2026-12-01'
const t = (no: number, instrument: string, quantity: number, stopPts: number | null, atr: number | null): DayTrade =>
  ({ no, instrument, quantity, net_pnl: 10, date: NEW, entry_price: 6000, stop_loss: stopPts === null ? null : 6000 - stopPts, atr_at_entry: atr })
const run = (trades: DayTrade[], size: number) => accountDayFacts(trades, { account_size: size, mode: 'evaluation' })!

// ATR 8.22 -> plan stop 8.25. 25K budget $75: 1 MES ($41.25) fits, 2 ($82.50) don't.
const a = run([t(1, 'MES', 1, 8.25, 8.22), t(2, 'MES', 2, 8.25, 8.22)], 25000)
check('ATR: 1 MES at the ATR stop is clean; 2 MES risks $83 > $75', a.sizeBreaches.map((b) => b.no), [2])
// Friday's problem: a 3-pt stop with an 18-pt ATR is cheap but off-plan.
check('ATR: 3-pt stop at ATR 18 breaches the ATR stop', run([t(1, 'MES', 1, 3, 18)], 50000).sizeBreaches.map((b) => b.detail),
  ["3 pt stop vs the plan's 18 pt (1x ATR 18)"])
// 10% slack on a hand-read ATR: plan 8.25 -> 9.0 ok (0.75 <= 0.825), 9.25 not.
check('ATR: slack is 10% of the plan stop', run([t(1, 'MES', 1, 9, 8.22), t(2, 'MES', 1, 9.25, 8.22)], 50000).sizeBreaches.map((b) => b.no), [2])
// /ES gate: ATR 6 or lower (changed from "under 6" by the trader 2026-12-11).
check('ATR: ES at ATR 6 on the 300K is clean; at 6.25 it breaches the gate', run([t(1, 'ES', 1, 6, 6), t(2, 'ES', 1, 6.25, 6.25)], 300000).sizeBreaches.map((b) => b.detail),
  ['ES at ATR 6.25 — /ES needs ATR 6 or lower'])
check('ATR: ES on the 25K at ATR 4 risks $200 > $75', run([t(1, 'ES', 1, 4, 4)], 25000).sizeBreaches.map((b) => b.no), [1])
// Missing data is unverified, never a breach.
const u = run([t(1, 'MES', 1, null, 8), t(2, 'MES', 1, 8, null), t(3, 'ES', 1, 4, null)], 300000)
check('ATR: missing stop / ATR -> no breaches', u.sizeBreaches, [])
check('ATR: missing stop / ATR -> unverified', u.unverified.map((b) => b.no), [1, 2, 3, 3])

console.log(failures ? `\n${failures} FAILED` : '\nall passed')
process.exit(failures ? 1 : 0)
