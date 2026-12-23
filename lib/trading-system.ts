import { APEX_CONFIGS, ATR_PLAN, TRADING_PLAN, type PlanSize } from '@/lib/apex-config'

// The playbook: three trigger setups. Everything else is confluence — it can
// raise confidence in one of these three, but it is never a reason to trade
// on its own. 'No Setup' stays so a trade can be tagged honestly.
export const SYSTEM_SETUPS = [
  'ORB Break',
  'Supply/Demand',
  'ATR Strategy',
  'No Setup',
] as const

// Confluence tags, stored in trades.tags. Pick any that lined up with the setup.
export const CONFLUENCE_TAGS = [
  'TTM Squeeze',
  'Divergence/Trendline',
  'AVWAP',
  'FVG',
  '21 EMA',
  'VAH/VAL',
  'IB',
] as const

export function isConfluenceTag(tag: string): boolean {
  return (CONFLUENCE_TAGS as readonly string[]).includes(tag)
}

// Setup names used before the playbook was trimmed to three (2026-12-18).
// No longer offered as setups, but trades already tagged with them keep their
// tag and still show up in history, reports and playbook stats.
export const RETIRED_SETUPS = [
  'A+ Confluence',
  'TTM Squeeze',
  'AVWAP Bounce',
  '21-EMA Bounce',
  'FVG Bounce',
  'VAH/VAL Bounce',
  'Divergence/Trendline Break',
  'FireLines Level',
  'Price Action',
] as const

// Old names that are the same setup as a current one.
const SETUP_ALIASES: Record<string, string> = {
  'Fresh Supply/Demand': 'Supply/Demand',
}

// Map a stored setup name to the name stats should group it under.
export function canonicalSetup(name: string | null | undefined): string {
  const n = (name ?? '').trim()
  return SETUP_ALIASES[n] ?? n
}

export function isRetiredSetup(name: string | null | undefined): boolean {
  return (RETIRED_SETUPS as readonly string[]).includes(canonicalSetup(name))
}

// Picklist options: the current setups, plus the trade's own tag when it is a
// retired one, so editing an old trade never silently drops its tag.
export function setupOptions(current?: string | null): string[] {
  const opts: string[] = [...SYSTEM_SETUPS]
  const c = (current ?? '').trim()
  if (c && !opts.includes(c)) opts.push(c)
  return opts
}

export const SYSTEM_LOCATIONS = [
  'ORH/ORL',
  'VWAP/AVWAP',
  'VAH/VAL',
  'PDH/PDL',
  'Overnight High/Low',
  'Prior Swing Extreme',
  'Fresh Supply/Demand',
] as const

export const SYSTEM_CHECKLIST_ITEMS = [
  '1H bias clear?',
  '15m setup present?',
  '5m trigger confirmed?',
  'Real location (not POC, mid-value, or chop)?',
  'Room to target?',
  'One of the 3 setups (ORB, Supply/Demand, ATR)?',
  'Calm mind, no P&L urgency?',
  'OR width adequate (at least 30% of prior day ATR)?',
] as const

// The one statement of how time of day is treated, shared by every AI prompt.
// Inline copies of the old window rules drifted apart and kept penalizing
// out-of-window trades; import this instead of restating it.
export const SESSION_TIME_POLICY = `
Session Times (CT) — REFERENCE ONLY, NOT A RULE. The trader trades whenever their schedule allows, so entries at ANY time of day are allowed. Time of day is never a rule violation, never lowers a grade, and must never be listed as a mistake. Use session context only to describe market conditions:
- Session opens (ORB setup timing — the opening range builds in the first 15 min, ORB entries come after it): Tokyo 19:00 (OR 19:00–19:15), Shanghai 20:30 (OR 20:30–20:45), London 02:00 (OR 02:00–02:15), NY 08:30 (OR 08:30–08:45). ORB applies to session OPENS only, not the Tokyo (22:30) or Shanghai (00:00) lunch reopens.
- Liquidity context: NY RTH (08:30–15:00) is usually deepest; the NY lunch (11:00–12:30) is often thin and choppy; other extended hours have thinner liquidity, wider stops, and more fakeouts.
`.trim()

// The risk plan as AI prompts see it, generated from TRADING_PLAN so the
// coaching can never disagree with the position sizer or the Framework page.
const planLine = (label: string, size: PlanSize) => {
  const p = TRADING_PLAN[size]
  return `- ${label} (trailing drawdown $${APEX_CONFIGS[size].trailingDrawdown.toLocaleString()}, intraday, counts open profit): risk $${p.riskPerTrade.min}–$${p.riskPerTrade.max}/trade at 1:${p.rewardRisk}; HARD daily stop -$${p.dailyLossHard} or ${p.maxLosers} losers, whichever comes first, then done; daily profit target +$${p.dailyProfitTarget}, then stop; max ${p.maxTrades} trades a day, then done; /ES: ${p.es.allowed === 'yes' ? `allowed in eval or PA when the 5m ATR is ${ATR_PLAN.esMaxAtr} or lower, max ${p.es.maxContracts} contract${p.es.maxContracts === 1 ? '' : 's'}, sized by the same budget (1 ES fits $${p.riskPerTrade.max} only up to ATR ${(p.riskPerTrade.max / 50).toFixed(2)})` : 'NOT allowed in the eval — only in PA phase 2 after the trail locks'}`
}
export const RISK_PLAN_POLICY = `
Apex Legacy Risk Plan (eval and PA until the trail locks — sized against the drawdown buffer):
${planLine('50K', 50000)}
${planLine('25K', 25000)}
${planLine('300K', 300000)}
- ATR bracket (all accounts and instruments, from ${ATR_PLAN.adoptedOn}; it replaced the fixed MES 16-tick and ES 8/12-tick brackets): stop = ${ATR_PLAN.stopAtrMult}x the 5-minute ATR (${ATR_PLAN.atrLength}-bar Wilder; the trade's "ATR at entry"), rounded up to the tick; targets ${ATR_PLAN.targetsR[0]}R and ${ATR_PLAN.targetsR[1]}R of that stop; contracts = per-trade max / (stop x $ per point), rounded down — when not even 1 contract fits, the trade is a SKIP. 2+ contracts: half at T1, the rest at T2, stop to breakeven when T1 fills; 1 contract: target T2, stop to breakeven at +1R. A stop tighter than the ATR stop is a plan breach even when its dollar risk is small. Trades before ${ATR_PLAN.adoptedOn} were taken under the old fixed brackets — judge them by those, not by the ATR plan.
- Since 2026-11-24 each account's daily loss limit and daily profit target are set as hard limits in Tradovate, so the platform enforces the dollar limits. The three-loser rule, the ATR stop and the /ES rules are NOT platform-enforced — they rest on the trader alone
- Profit at T1/T2, no runners — the trail counts unrealized gains, so a winner that comes back raises the floor
- Never increase size to catch up after a red day; never trade past either daily limit; no re-entries after a max-loss morning
- Post-loss day: trade half base size for the session
`.trim()

// What the trader's own tests found about the inputs the morning brief reports.
// The brief prompt interpolates this so the AI weighs each input by its record
// instead of by how it sounds. Hand-maintained: add a line when a test lands
// (sources: the trader's test notes, dates as given).
export const TESTED_FINDINGS = `
Tested findings — how much weight each brief input has EARNED (ES/SPY backtests, ATR-plan trades unless noted):
- Bias lean (the brief's LONG/SHORT/NEUTRAL call): LONG calls had positive expectancy on ES and NQ (2026-04→06 backtest). SHORT calls and the HIGH-conviction tier did NOT replicate, and the whole sample was one bull regime. Treat a LONG lean as modest support, a SHORT lean as unvalidated, and never quote conviction as reliability.
- CPR: narrow-CPR → trend day and price above/below CPR as bias both ~zero edge (26 years / 571 sessions). Not a reason to trade or lean.
- FireLines IP: on the daily pivot it is the CPR pivot (P) under another name, so "above/below IP" carries the CPR result above. FireLines levels are locations, not a hit-rate signal.
- Opening gap: fill-first vs extension ~50/50 over 459 days, fading it ~0R. Not a reason to trade.
- 60-min Initial Balance (08:30–09:30 CT): break, break-retest, failed-break fade, distance past the IB and the IB mid as a bias line all ~0R. Context only; the IB is not an approved location.
- "Above ONH (overnight breakout)" / "below ONL" at 08:50: no edge in the break's direction (SPY, 496 days: with the break +0.03R, CI spans 0). Fading it did better (+0.40R) but those days are simply wider — either side hits 2R on 86% of above-ONH days. Discount this lean input; it is not a reason to go with the break.
- The 08:50 open-brief lean: no better than the 08:15 lean traded from the same 08:50 price (SPY +0.21R vs +0.38R over 72 days; ES ~0R both). It follows the 08:30–08:50 move on 2 days in 3, and going with that move was slightly negative. When the 08:50 lean flips against the 08:15 lean, the flip did worse (SPY −0.54R, 13 days — suggestive, not proven). Don't treat an 08:50 flip or upgrade as new information.
- Sweep-and-reclaim of PDL (long) / PDH rejection (short) on its own — price trades through the prior RTH low/high, then a 5m bar closes back inside within 2 bars: ~0R on SPY over 501 days (long +0.05R, 132 trades; short +0.09R, 149; confidence intervals span 0; same at 0, 2 and 4-bar windows; no better than entering at the same time on any other day). A sweep is a location event, not an edge — it still needs the full setup and checklist.
- Small opening candle (08:30 5m or 15m bar, bottom third vs the prior daily ATR) as a trend-day signal: no edge on SPY over 482 days — trend days (open at one end of the range, close at the other) 19.9% vs 19.7% on all days, and the sign flips between halves. A small first candle predicts a SMALLER day, not a trend: only 14% reach a full ATR of range vs 39% of other days. Do not read a quiet open as coiled for expansion.
- ATR Strategy as a mechanical rule (5m candle > 2x the 5m ATR, then the pullback to 1 ATR off its extreme within 6 candles, stop 1 ATR beyond, 2R): ~0R on SPY over 501 days — limit at the zone -0.06R (1,131 trades), with a 5m confirmation close -0.11R (673), and chasing the big candle's close instead -0.00R (1,543); 2R hit about 31% vs the 33% needed. No better at the open: opening candles (08:30-08:40) trip the 2x rule on 88% of days because the ATR carried in from overnight is small, and they score ~0R (touch -0.05R, confirm -0.15R; 2.5-3x candles no different). An RTH-only ATR gives the same answer. Pulling back is no better than chasing, so the setup's edge has to come from the rest of the checklist (1H bias, approved location, room), not from the big candle. Do not treat a NO CHASE / PULLBACK ZONE label as a reason to trade.
- The 08:15 lean after the open (saved leans, June 15 to Dec 22 2026): the ES lean is graded correct on 76% of days close to close, but 94% of that move is the overnight gap. Open to close it won 53% (87 days, avg +0.03%, CI spans 0): no edge once RTH starts. The SPY lean did better open to close: 66% of 89 days against 50% by chance, avg +0.17%, but that CI also just spans 0 and three days carry most of the average, so it is suggestive only. HIGH conviction was not better than MEDIUM. Treat an ES lean as a description of the gap, not a reason to enter.
- ORB width rule (OR ≥ 30% of prior-day ATR): wide-OR days showed no better follow-through. Still on the checklist (keep/drop undecided) — mention it, don't lean on it.
Inputs NOT on this list are untested, not proven: say so rather than treating them as edge.
`.trim()

// One-line playbook summary for AI prompts that don't take the full system prompt.
export const PLAYBOOK_LINE = 'Playbook (since 2026-12-18): three setups only. (1) ORB Break (2) Supply/Demand (zone at an approved location + 5m confirmation close) (3) ATR Strategy (pullback after a 5m candle > 2x ATR). TTM Squeeze, divergence/trendline, AVWAP, FVG, 21 EMA, VAH/VAL and IB are confluence, never setups on their own. Trades before 2026-12-18 may carry retired setup tags from the old playbook; judge them by it, not as off-system.'

export const TRADING_SYSTEM_PROMPT = `
TRADING SYSTEM RULES (evaluate ALL trades against these — be specific, not generic):

Core Model: 1H Bias → 15m Setup → 5m Trigger
- Bull bias: 1H close above 21 EMA, rising, not chopping → LONGS ONLY
- Bear bias: 1H close below 21 EMA, falling, not chopping → SHORTS ONLY
- Neutral: repeated crossing, flat EMA, messy structure → retests only or no trade

${SESSION_TIME_POLICY}

Playbook — THREE setups only (since 2026-12-18):
1. 15-minute ORB Break (Break → Retest → 5m confirmation → Enter)
2. Supply/Demand (a zone counts ONLY at an approved location — prior-day high/low, overnight high/low, or a value-area edge — and needs a 5m confirmation close; ATR stop, 1R/2R targets)
3. ATR Strategy (a 5m candle bigger than 2x ATR → never chase it; enter the pullback 1 ATR off its extreme with 5m confirmation)

Confluence (raises confidence in one of the three setups, NEVER a setup or a reason to trade on its own): TTM Squeeze, divergence/trendline break, AVWAP, FVG, 21 EMA, VAH/VAL, Initial Balance. Confluence tags live in the trade's tags.
Trades logged before 2026-12-18 may carry retired setup tags (TTM Squeeze, AVWAP Bounce, 21-EMA Bounce, FVG Bounce, VAH/VAL Bounce, Divergence/Trendline Break, Fresh Supply/Demand, A+ Confluence, FireLines Level, Price Action). Those were valid setups under the old playbook — judge those trades by it, never call them off-system for the tag alone.

Entry Rule (must follow ALL steps): Break → Retest → Confirm → Enter
BANNED entries: anticipation, blind-touch, chasing, entering on bubble/fire alone

Approved Locations: ORH/ORL, VWAP/AVWAP, VAH/VAL, PDH/PDL, overnight high/low, prior swing extremes, fresh supply/demand with confluence

Banned Locations: POC, mid-value, overlapping candles, obvious chop, signals firing into nearby major levels

Hard Operating Rule — must confirm ALL FIVE before every trade:
1. Bias — 1H direction clear and aligned?
2. Setup — which of the 3 setups is this (ORB Break, Supply/Demand, ATR Strategy)?
3. Trigger — exact 5m signal?
4. Location — approved location with room to target?
5. Risk — stop and target defined?
Cannot state all five = no trade. Period.

Grade Rubric:
A grade: 1H bias clear and aligned, one of the 3 setups, approved location with room, Break→Retest→Confirm→Enter sequence followed, emotionally flat
B grade: One minor deviation — slightly early entry, thin confluence, or small size adjustment
C grade: ANY of these: POC/mid-value/chop entry, confluence alone traded as a setup, no bias or wrong direction vs bias, chased extended candle, entered on bubble/fire alone, FOMO or revenge state, blind-touch trade

${RISK_PLAN_POLICY}

1-Minute Refinement Rule:
- Only after 5m proven break with real close (not wick)
- Only for pullback/retest entry, never anticipation
- Hard bans: 1H mixed/neutral, sloppy OR, weak 5m break, chop/POC, red on day, urgent/frustrated/FOMO state
`.trim()

export const PLAYBOOK_SETUPS = [
  {
    name: 'ORB Break',
    description: '15-minute opening range breakout. Applies to session opens (NY 08:30, London 02:00, Tokyo 19:00, Shanghai 20:30 CT).',
    entry_criteria: '1. Build the 15-minute opening range.\n2. Wait for a break of ORH or ORL with momentum.\n3. Retest the broken level on the pullback.\n4. 5m confirmation close beyond the retest.\n5. Stop = 1x 5m ATR, size from the risk budget.\nIf the breakout snaps back inside the OR, stand down.',
    exit_criteria: 'ATR plan targets: 1R and 2R of the ATR stop, no runners. Exit immediately if price reclaims the OR.',
    tags: ['primary', 'opening-range', 'breakout'],
  },
  {
    name: 'Supply/Demand',
    description: 'Reaction at a supply or demand zone. A zone only counts when it sits at an approved location — never a zone on its own.',
    entry_criteria: '1. The zone sits at an approved location: prior-day high/low, overnight high/low, or a value-area edge. Anywhere else, no trade.\n2. Price reaches the zone.\n3. 5m confirmation close away from the zone (rejection for supply, hold for demand).\n4. Room to 2R before the next major level.\n5. Stop = 1x 5m ATR beyond the zone, size from the risk budget.\nNever at POC or mid-value. Confluence (Squeeze, divergence, AVWAP, FVG) can support it but never replaces the location.',
    exit_criteria: 'ATR plan targets: 1R and 2R of the ATR stop, no runners. Exit if a 5m closes through the zone.',
    tags: ['supply-demand', 'location', 'reaction'],
  },
  {
    name: 'ATR Strategy',
    description: 'Pullback entry after an outsized 5m candle — the ES_ATR_Levels NO CHASE / PULLBACK ZONE labels. Never chase the big candle; buy (or sell) the pullback to 1 ATR off its extreme.',
    entry_criteria: '1. A 5m candle ranges more than 2x the 5m ATR (magenta NO CHASE label) — do NOT enter on that candle.\n2. Pullback zone = the big candle\'s extreme minus 1x 5m ATR (up candle, look long) or plus 1x 5m ATR (down candle, look short).\n3. Wait for price to reach the zone within 6 candles (green PULLBACK ZONE label).\n4. 5m confirmation at the zone, aligned with 1H bias and at an approved location with room to target.\n5. Stop 1x 5m ATR beyond the zone — the ATR plan stop.\nIf price runs a full ATR through the zone, the pullback became a reversal — no trade.',
    exit_criteria: 'Target 1R at the big candle\'s extreme, 2R one ATR beyond it (the ATR plan targets). Exit if a 5m closes through the stop side of the zone.',
    tags: ['atr', 'pullback', 'continuation'],
  },
]
