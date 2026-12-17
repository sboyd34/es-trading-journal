import { APEX_CONFIGS, ATR_PLAN, TRADING_PLAN, type PlanSize } from '@/lib/apex-config'

export const SYSTEM_SETUPS = [
  'A+ Confluence',
  'ORB Break',
  'TTM Squeeze',
  'AVWAP Bounce',
  '21-EMA Bounce',
  'FVG Bounce',
  'VAH/VAL Bounce',
  'Fresh Supply/Demand',
  'Divergence/Trendline Break',
  'FireLines Level',
  'ATR Strategy',
  'Price Action',
  'No Setup',
] as const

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
  'Following setup priority order?',
  'Calm mind, no P&L urgency?',
  'OR width adequate (at least 30% of prior day ATR)?',
  'Squeeze at Tier 1 or Tier 2 location only?',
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
- ORB width rule (OR ≥ 30% of prior-day ATR): wide-OR days showed no better follow-through. Still on the checklist (keep/drop undecided) — mention it, don't lean on it.
Inputs NOT on this list are untested, not proven: say so rather than treating them as edge.
`.trim()

export const TRADING_SYSTEM_PROMPT = `
TRADING SYSTEM RULES (evaluate ALL trades against these — be specific, not generic):

Core Model: 1H Bias → 15m Setup → 5m Trigger
- Bull bias: 1H close above 21 EMA, rising, not chopping → LONGS ONLY
- Bear bias: 1H close below 21 EMA, falling, not chopping → SHORTS ONLY
- Neutral: repeated crossing, flat EMA, messy structure → retests only or no trade

${SESSION_TIME_POLICY}

Setup Priority (trade in this order, do not skip):
1. 15-minute ORB (Break → Retest → 5m confirmation → Enter; OR must be ≥30% of prior day ATR)
2. TTM Squeeze fire/pullback continuation (Tier 1 locations default; Tier 2 requires extra confirmation candle)
3. AVWAP Bounce (requires 1H bias + price respecting AVWAP + 5m confirmation + room to target)
4. 21-EMA Bounce (trend pullback into the 21 EMA — the bias line itself; requires 1H bias + confluence + 5m confirmation off the EMA + room to target)
5. FVG Bounce (location tool with confluence; must align with 1H bias + real trigger)
6. VAH/VAL Bounce (volume-profile boundary; requires 1H bias + confluence + 5m trigger + room to POC or opposite VA — never trade the VAH/VAL alone)
7. Divergence/Trendline Break (alert only, never standalone — must appear at meaningful level with 5m trigger)

Entry Rule (must follow ALL steps): Break → Retest → Confirm → Enter
BANNED entries: anticipation, blind-touch, chasing, entering on bubble/fire alone

Approved Locations: ORH/ORL, VWAP/AVWAP, VAH/VAL, PDH/PDL, overnight high/low, prior swing extremes, fresh supply/demand with confluence

Banned Locations: POC, mid-value, overlapping candles, obvious chop, signals firing into nearby major levels

Hard Operating Rule — must confirm ALL FIVE before every trade:
1. Bias — 1H direction clear and aligned?
2. Setup — which of the 7 setups is this?
3. Trigger — exact 5m signal?
4. Location — approved location with room to target?
5. Risk — stop and target defined?
Cannot state all five = no trade. Period.

Grade Rubric:
A grade: 1H bias clear and aligned, correct setup from priority list, approved location with room, Break→Retest→Confirm→Enter sequence followed, emotionally flat
B grade: One minor deviation — slightly early entry, Tier 2 location without extra confirmation candle, or small size adjustment
C grade: ANY of these: POC/mid-value/chop entry, no bias or wrong direction vs bias, chased extended candle, entered on bubble/fire alone, FOMO or revenge state, blind-touch trade

${RISK_PLAN_POLICY}

1-Minute Refinement Rule:
- Only after 5m proven break with real close (not wick)
- Only for pullback/retest entry, never anticipation
- Hard bans: 1H mixed/neutral, sloppy OR, weak 5m break, chop/POC, red on day, urgent/frustrated/FOMO state
`.trim()

export const PLAYBOOK_SETUPS = [
  {
    name: 'ORB Break',
    description: '15-minute opening range breakout. The primary setup of the session.',
    entry_criteria: '1. Build 08:30–08:45 opening range.\n2. Wait for break of ORH or ORL with momentum.\n3. Retest the broken level on pullback.\n4. 5m confirmation close beyond the retest.\n5. Enter with stop below retest low (long) or above retest high (short).\nOR must be at least 30% of prior day ATR. If breakout snaps back inside OR — stand down.',
    exit_criteria: 'Target prior day high/low, VWAP extension, or measured move. Scale at 1R, trail remainder. Exit immediately if price reclaims the OR.',
    tags: ['primary', 'opening-range', 'breakout'],
  },
  {
    name: 'TTM Squeeze',
    description: 'TTM Squeeze fire with pullback continuation. Tier 1 locations by default.',
    entry_criteria: '1. Wait for squeeze FIRE (dot changes color — red to green or green to red).\n2. Do NOT enter on the fire alone — wait for pullback.\n3. Pullback to a meaningful level (VWAP, prior swing, supply/demand).\n4. 5m confirmation close in direction of squeeze.\n5. Tier 1 locations only by default. Tier 2 requires an extra confirmation candle.\nNEVER enter at POC, chop, or when there is no room to target.',
    exit_criteria: 'Target the next major level. Scale at 1R. Trail with 5m structure. Exit if price returns to squeeze fire candle low/high.',
    tags: ['squeeze', 'momentum', 'continuation'],
  },
  {
    name: 'AVWAP Bounce',
    description: 'AVWAP is a decision area, not an automatic entry. Requires full confluence.',
    entry_criteria: '1. 1H bias must be clear and aligned with the trade direction.\n2. Price approaches AVWAP with momentum slowing.\n3. 5m confirmation: hold candle, rejection wick, or reclaim-loss signal.\n4. Must have confluence (VWAP, prior swing, VAH/VAL, etc.).\n5. Must have clear room to target — do not trade into nearby major resistance.',
    exit_criteria: 'Target next AVWAP, VAH/VAL, or prior swing. Scale at 1R. Exit if 5m closes decisively through AVWAP.',
    tags: ['vwap', 'bounce', 'confluence'],
  },
  {
    name: '21-EMA Bounce',
    description: 'Trend pullback into the 21 EMA — the same line that sets the 1H bias. The most bias-aligned continuation entry in the system, and never a standalone signal.',
    entry_criteria: '1. 1H bias clear — price above a rising 21 EMA for longs, below a falling one for shorts.\n2. Pullback into the 21 EMA on the 15m (touch or slight wick through — not a close beyond).\n3. 5m confirmation off the EMA: rejection wick, hold candle, or reclaim close.\n4. Confluence required (VWAP/AVWAP, prior swing, FireLines level, VAH/VAL) — never the EMA alone.\n5. Room to target: prior swing extreme in the trade direction.\nIf the 15m closes decisively beyond the EMA the setup is dead — that is a bias change, not a bounce. If the EMA is flat, there is no trend to pull back into: no trade.',
    exit_criteria: 'Target the prior swing extreme in the trade direction, or the next major level (FireLines, VAH/VAL, PDH/PDL). Scale at 1R, trail the runner with 5m structure. Exit if a 5m closes back through the EMA against the trade.',
    tags: ['ema', 'bounce', 'trend-continuation'],
  },
  {
    name: 'FVG Bounce',
    description: 'Fair Value Gap as a location tool with confluence. Not a standalone entry.',
    entry_criteria: '1. Identify a clear FVG (3-candle pattern, visible gap in price).\n2. Must align with 1H bias direction.\n3. Wait for price to fill the FVG and show rejection.\n4. Real 5m trigger required — hold candle or rejection close.\n5. Must have additional confluence (VWAP, AVWAP, swing level) and room to target.',
    exit_criteria: 'Target prior swing high/low or the next key structure. Exit if price fills the entire FVG and continues through.',
    tags: ['fvg', 'gap', 'location'],
  },
  {
    name: 'VAH/VAL Bounce',
    description: 'Value Area High/Low rejection or reclaim. Volume-profile-derived support/resistance — never traded alone.',
    entry_criteria: '1. 1H bias must be clear and aligned with the trade direction.\n2. Identify prior session VAH or VAL — current price approaches from inside (boundary holds) or from outside (rejection back into value).\n3. 5m confirmation: rejection wick, hold candle, or reclaim of the level.\n4. Must have confluence (AVWAP, FireLines, prior swing, etc.) — never the VAH/VAL alone.\n5. Clear room to target — at minimum POC or the opposite VA boundary in the trade direction.',
    exit_criteria: 'Target POC (mean reversion), opposite VA boundary, or prior swing. Scale at 1R. Exit if 5m closes decisively through the VAH/VAL level.',
    tags: ['value-area', 'bounce', 'volume-profile'],
  },
  {
    name: 'Divergence/Trendline Break',
    description: 'Alert-only setup. Never standalone. Must appear at a meaningful level with full confirmation.',
    entry_criteria: '1. Identify divergence (price makes new high/low, indicator does not) OR trendline break.\n2. This is an ALERT only — do not enter on divergence alone.\n3. Must appear at a meaningful structure level (swing high/low, VAH/VAL, VWAP).\n4. Wait for structure confirmation: break of key swing, reclaim of level.\n5. Real 5m trigger required before entry.\nIf divergence appears in chop or mid-range — ignore completely.',
    exit_criteria: 'Target prior structure high/low. Scale at 1R. Exit immediately if divergence resolves without structural confirmation.',
    tags: ['divergence', 'trendline', 'reversal'],
  },
  {
    name: 'ATR Strategy',
    description: 'Pullback entry after an outsized 5m candle — the ES_ATR_Levels NO CHASE / PULLBACK ZONE labels. Never chase the big candle; buy (or sell) the pullback to 1 ATR off its extreme.',
    entry_criteria: '1. A 5m candle ranges more than 2x the 5m ATR (magenta NO CHASE label) — do NOT enter on that candle.\n2. Pullback zone = the big candle\'s extreme minus 1x 5m ATR (up candle, look long) or plus 1x 5m ATR (down candle, look short).\n3. Wait for price to reach the zone within 6 candles (green PULLBACK ZONE label).\n4. 5m confirmation at the zone, aligned with 1H bias and at an approved location with room to target.\n5. Stop 1x 5m ATR beyond the zone — the ATR plan stop.\nIf price runs a full ATR through the zone, the pullback became a reversal — no trade.',
    exit_criteria: 'Target 1R at the big candle\'s extreme, 2R one ATR beyond it (the ATR plan targets). Exit if a 5m closes through the stop side of the zone.',
    tags: ['atr', 'pullback', 'continuation'],
  },
]
