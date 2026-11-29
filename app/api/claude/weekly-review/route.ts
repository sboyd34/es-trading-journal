export const dynamic = 'force-dynamic'
export const maxDuration = 300

import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { Trade, DailySession, ApexAccount } from '@/types'
import { RISK_PLAN_POLICY, SESSION_TIME_POLICY } from '@/lib/trading-system'
import { accountDayFacts, accountDayFactLines } from '@/lib/account-day-rules'

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY!,
})

// Structured-output schema: the API constrains decoding to this shape, so the
// reply is always parseable JSON. Mirrors WeeklyReviewContent in types/index.ts.
// Strict mode needs every property required and additionalProperties:false;
// optional fields are expressed as nullable instead.
const str = { type: 'string' }
const strList = { type: 'array', items: str }
const obj = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
const REVIEW_SCHEMA = obj({
  summary: str,
  system_compliance: obj({ score: { type: 'integer' }, wins: strList, violations: strList }),
  setup_breakdown: {
    type: 'array',
    items: obj({
      setup: str,
      trades: { type: 'integer' },
      win_rate: { type: 'number' },
      pnl: { type: 'number' },
      key_insight: str,
    }),
  },
  emotional_trends: str,
  excursion_analysis: {
    anyOf: [obj({ verdict: str, focus: { type: ['string', 'null'] } }), { type: 'null' }],
  },
  discipline_trend: obj({
    days: { type: 'array', items: obj({ date: str, score: { type: ['number', 'null'] } }) },
    narrative: str,
  }),
  top_lessons: strList,
  next_week_focus: strList,
})

function dateOnly(s: string): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1))
}

function addDays(d: Date, n: number): Date {
  const next = new Date(d)
  next.setUTCDate(next.getUTCDate() + n)
  return next
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10)
}

function weekdayLabel(date: string): string {
  const d = dateOnly(date)
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]
}

function ctTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('en-US', {
      timeZone: 'America/Chicago',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return '??:??'
  }
}

export async function POST(request: NextRequest) {
  try {
    // Parse body first — needed for both auth paths.
    const body = await request.json()
    const { weekStartDate, userId: cronUserId } = body

    if (!weekStartDate || typeof weekStartDate !== 'string') {
      return NextResponse.json({ error: 'weekStartDate is required (YYYY-MM-DD, Monday)' }, { status: 400 })
    }

    // Auth: cron path uses CRON_SECRET header + userId in body.
    // Browser path uses cookie session.
    let userId: string
    let supabase: SupabaseClient

    const cronSecret = process.env.CRON_SECRET
    const authHeader = request.headers.get('authorization')

    if (cronSecret && authHeader === `Bearer ${cronSecret}` && typeof cronUserId === 'string') {
      userId = cronUserId
      supabase = createServiceClient()
    } else {
      const cookieClient = await createClient()
      const { data: { user } } = await cookieClient.auth.getUser()
      if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      userId = user.id
      supabase = cookieClient
    }

    const startDate = dateOnly(weekStartDate)
    const endDate = addDays(startDate, 6)
    const weekEndDate = isoDate(endDate)

    const [{ data: tradesData }, { data: sessionsData }, { data: accountsData }] = await Promise.all([
      supabase
        .from('trades')
        .select('*')
        .eq('user_id', userId)
        .gte('date', weekStartDate)
        .lte('date', weekEndDate)
        .order('entry_time', { ascending: true }),
      supabase
        .from('daily_sessions')
        .select('*')
        .eq('user_id', userId)
        .gte('date', weekStartDate)
        .lte('date', weekEndDate),
      supabase
        .from('apex_accounts')
        .select('*')
        .eq('user_id', userId),
    ])

    const trades = (tradesData as Trade[]) || []
    const sessions = (sessionsData as DailySession[]) || []
    const accounts = (accountsData as ApexAccount[]) || []
    const accountById = new Map(accounts.map((a) => [a.id, a]))
    const accountKey = (t: Trade) => (t.account_id && accountById.has(t.account_id) ? t.account_id : 'unlinked')

    if (trades.length === 0) {
      return NextResponse.json({ error: 'No trades found for this week' }, { status: 404 })
    }

    const totalPnL = trades.reduce((s, t) => s + t.net_pnl, 0)
    const winners = trades.filter((t) => t.net_pnl > 0)
    const losers = trades.filter((t) => t.net_pnl <= 0)
    const winRate = (winners.length / trades.length) * 100

    const byDate: Record<string, Trade[]> = {}
    for (const t of trades) {
      byDate[t.date] = byDate[t.date] || []
      byDate[t.date].push(t)
    }

    const dailySummary = Object.entries(byDate)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, dayTrades]) => {
        const dayPnL = dayTrades.reduce((s, t) => s + t.net_pnl, 0)
        const dayWins = dayTrades.filter((t) => t.net_pnl > 0).length
        // Number trades across the whole day so "Trade 15" matches the journal's
        // order, then list them under their own account with that account's
        // plan facts — each account's limits apply only to its own trades.
        const numbered = dayTrades.map((t, i) => ({ t, no: i + 1 }))
        const groups = new Map<string, typeof numbered>()
        for (const n of numbered) {
          const key = accountKey(n.t)
          groups.set(key, [...(groups.get(key) ?? []), n])
        }
        const blocks = Array.from(groups.entries()).map(([key, rows]) => {
          const tradeLines = rows.map(({ t, no }) =>
            `    Trade ${no}: ${t.direction.toUpperCase()} ${t.quantity}x ${t.instrument || 'ES'} @ ${ctTime(t.entry_time)} CT | ` +
            `Entry ${t.entry_price} → Exit ${t.exit_price} | P&L $${t.net_pnl.toFixed(2)} | ` +
            `Setup: ${t.setup_tag || 'untagged'} | Bias: ${t.trade_bias || '?'} | Loc: ${t.trade_location || '?'} | ` +
            `Mood: ${t.mood || '?'} | Grade: ${t.grade || '?'}`,
          ).join('\n')
          const account = accountById.get(key)
          if (!account) return `  Unlinked trades (no account — no plan limits apply):\n${tradeLines}`
          const facts = accountDayFacts(
            rows.map(({ t, no }) => ({ no, instrument: t.instrument, quantity: t.quantity, net_pnl: t.net_pnl, date: t.date, entry_price: t.entry_price, stop_loss: t.stop_loss, atr_at_entry: t.atr_at_entry })),
            account,
          )
          const header = `  Account "${account.name}" (${account.account_size / 1000}K ${account.mode === 'pa' ? 'PA' : 'eval'})`
          const factLines = facts
            ? accountDayFactLines(facts).map((l) => `    Rule facts: ${l}`).join('\n')
            : '    Rule facts: no written plan for this account size — plan limits not checked'
          return `${header}:\n${tradeLines}\n${factLines}`
        })
        return `${weekdayLabel(date)} ${date} — ${dayTrades.length} trade(s), ${dayWins}W / ${dayTrades.length - dayWins}L, Net $${dayPnL.toFixed(2)} (all accounts)\n${blocks.join('\n')}`
      })
      .join('\n\n')

    const accountWeekLines = Array.from(new Set(trades.map(accountKey)))
      .map((key) => {
        const rows = trades.filter((t) => accountKey(t) === key)
        const net = rows.reduce((s, t) => s + t.net_pnl, 0)
        const label = accountById.get(key)?.name ?? 'Unlinked'
        return `- ${label}: ${rows.length} trade(s), Net $${net.toFixed(2)}`
      })
      .join('\n')

    const sessionContext = sessions
      .filter((s) => s.end_of_day_summary || s.pre_market_brief)
      .map((s) => {
        const parts: string[] = [`${weekdayLabel(s.date)} ${s.date}:`]
        if (s.pre_market_brief) parts.push(`  Pre-market plan: ${JSON.stringify(s.pre_market_brief)}`)
        if (s.end_of_day_summary) parts.push(`  EOD summary: ${JSON.stringify(s.end_of_day_summary)}`)
        return parts.join('\n')
      })
      .join('\n\n')

    // Build discipline score section for the prompt.
    const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']
    const disciplineLines = DAY_LABELS.map((label, i) => {
      const dayDate = isoDate(addDays(startDate, i))
      const session = sessions.find((s) => s.date === dayDate)
      const score = session?.discipline_score ?? null
      const bd = session?.discipline_breakdown
      if (score === null) return `${label} ${dayDate.slice(5).replace('-', '/')}: null`
      const bdStr = bd
        ? `  (setup ${bd.setup}, emotion ${bd.emotion}, prep ${bd.prep}, grade ${bd.grade})`
        : ''
      return `${label} ${dayDate.slice(5).replace('-', '/')}: ${score}${bdStr}`
    })
    const scoredSessions = sessions.filter((s) => s.discipline_score !== null)
    const weekAvgScore = scoredSessions.length > 0
      ? (scoredSessions.reduce((sum, s) => sum + (s.discipline_score ?? 0), 0) / scoredSessions.length).toFixed(1)
      : null
    const disciplineSection = [
      'Discipline scores this week (0-100, null = no trades or score not recorded):',
      ...disciplineLines,
      weekAvgScore ? `Weekly avg: ${weekAvgScore}` : 'Weekly avg: N/A (no scores recorded)',
    ].join('\n')

    // Excursion / loss-autopsy stats — only trades with completed MAE/MFE enrichment.
    // Excursions are stored in TICKS (ES/MES tick = 0.25 pt). These separate "bad
    // entry" losses (high MAE, never went green) from "bad exit" losses (ran far
    // in favor, then reversed). "Winners that died" = losers whose MFE crossed the
    // WINNER_DIED_TICKS threshold before failing.
    const WINNER_DIED_TICKS = 24
    const excursionTrades = trades.filter((t) => t.excursion_status === 'complete')
    const excursionExcluded = trades.length - excursionTrades.length
    const avgTicks = (rows: Trade[], key: 'mae_ticks' | 'mfe_ticks'): number | null => {
      const vals = rows.map((t) => t[key]).filter((v): v is number => v !== null)
      return vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : null
    }
    const exWinners = excursionTrades.filter((t) => t.net_pnl > 0)
    const exLosers = excursionTrades.filter((t) => t.net_pnl <= 0)
    const avgMaeWinners = avgTicks(exWinners, 'mae_ticks')
    const avgMaeLosers = avgTicks(exLosers, 'mae_ticks')
    const avgMfeLosers = avgTicks(exLosers, 'mfe_ticks')
    const straightLosses = excursionTrades.filter((t) => t.loss_type === 'straight_loss').length
    const reversalLosses = excursionTrades.filter((t) => t.loss_type === 'reversal_loss').length
    const winnersThatDied = exLosers.filter((t) => (t.mfe_ticks ?? 0) > WINNER_DIED_TICKS).length

    const fmtTicks = (v: number | null) => (v === null ? 'n/a' : `${v.toFixed(1)} ticks`)
    const excursionSection = excursionTrades.length === 0
      ? `Excursion / loss-autopsy: no trades this week have completed MAE/MFE enrichment (${excursionExcluded} excluded). Set excursion_analysis to null — do not speculate.`
      : [
          `Excursion / loss-autopsy stats (ticks; ES/MES tick = 0.25 pt; based on ${excursionTrades.length} of ${trades.length} trades with complete enrichment, ${excursionExcluded} excluded — respect the sample size):`,
          `- Avg MAE of winners: ${fmtTicks(avgMaeWinners)} (heat taken before winners worked)`,
          `- Avg MAE of losers: ${fmtTicks(avgMaeLosers)} (heat taken before losers failed)`,
          `- Avg MFE of losers: ${fmtTicks(avgMfeLosers)} (how far losers ran in favor before reversing)`,
          `- Loss types: ${straightLosses} straight loss (never went green — likely bad entry/location), ${reversalLosses} reversal loss (went green then failed — likely bad exit/management)`,
          `- "Winners that died": ${winnersThatDied} losing trade(s) whose MFE exceeded ${WINNER_DIED_TICKS} ticks (${WINNER_DIED_TICKS * 0.25} pts) before reversing to a loss`,
        ].join('\n')

    const systemPrompt = `You are an expert ES futures trading coach reviewing a trader's week. This trader uses a strict rules-based system. Be specific — name exact rules, give percentages and dollar amounts. Avoid generic platitudes.

TRADING SYSTEM RULES:
Core Model: 1H Bias → 15m Setup → 5m Trigger
- Bull bias → longs only; Bear bias → shorts only; Neutral → retests only or no trade

${SESSION_TIME_POLICY}

Setup Priority: (1) ORB Break (2) TTM Squeeze (3) AVWAP Bounce (4) FVG Bounce (5) Divergence/Trendline Break.

Entry Rule: Break → Retest → Confirm → Enter. NEVER anticipate, blind-touch, chase, or enter on bubble/fire alone.

Approved Locations: ORH/ORL, VWAP/AVWAP, VAH/VAL, PDH/PDL, overnight high/low, prior swing extremes, fresh supply/demand.
BANNED Locations: POC, mid-value, overlapping candles, obvious chop.

Hard Rule: Bias.Setup.Trigger.Location.Risk — all five before every trade.
Grade: A=all criteria met; B=one minor deviation; C=any rule violation.
${RISK_PLAN_POLICY}

ACCOUNTS: The trader runs separate Apex accounts, and each has its own plan above. Each day's trades are listed under the account they were placed on. Apply an account's limits ONLY to that account's trades — never add accounts together against one daily stop or loser count. The "Rule facts" lines are computed from the data and are authoritative: cite them (which account, which trade numbers) rather than recomputing stops, loser counts or size limits yourself. Name the account whenever you cite a risk or sizing violation.

Return ONLY valid JSON with this exact structure:
{
  "summary": "2-3 sentence narrative of the week — outcome, dominant theme, what stood out",
  "system_compliance": {
    "score": <0-100 integer — % of trades that respected the full rules framework>,
    "wins": ["Specific rules followed consistently with %"],
    "violations": ["Specific rules broken with frequency and impact"]
  },
  "setup_breakdown": [
    {
      "setup": "Setup name",
      "trades": <int>,
      "win_rate": <0-100>,
      "pnl": <signed number>,
      "key_insight": "What this setup told us this week — be specific"
    }
  ],
  "emotional_trends": "Mood patterns across the week, revenge/FOMO clusters, how state evolved",
  "excursion_analysis": {
    "verdict": "1-2 sentences citing the tick numbers: are losses coming from bad ENTRIES (high MAE, straight losses that never went green) or bad EXITS (high MFE, reversal losses, winners that died)? Name which dominates. If no excursion data was provided, set this whole object to null.",
    "focus": "The single most actionable excursion-driven fix (e.g. 'tighten entries at location' vs 'take partials at +X ticks'), or null"
  },
  "discipline_trend": {
    "days": [
      {"date": "YYYY-MM-DD", "score": <number or null>}
    ],
    "narrative": "2-3 sentences on what the trend shows, what drove any dips, whether discipline is improving or slipping"
  },
  "top_lessons": ["The 2-3 most important specific lessons from this week"],
  "next_week_focus": ["1-3 concrete rule-based behaviors to enforce next week"]
}`

    const userMessage = `Week: ${weekStartDate} → ${weekEndDate}
Total trades: ${trades.length} (${winners.length}W / ${losers.length}L), Win rate ${winRate.toFixed(1)}%, Net P&L $${totalPnL.toFixed(2)}

By account:
${accountWeekLines}

Trades by day, grouped by account:
${dailySummary}

${disciplineSection}

${excursionSection}

${sessionContext ? `Daily journal context:\n${sessionContext}\n` : ''}
Generate the weekly review.`

    const message = await anthropic.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 16000,
      system: systemPrompt,
      messages: [{ role: 'user', content: userMessage }],
      output_config: { format: { type: 'json_schema', schema: REVIEW_SCHEMA } },
    })

    // The schema guarantees valid JSON only for a reply that finished. A cut-off
    // or refused reply is still partial text, so name the cause instead of
    // letting JSON.parse surface it as a generic parse error.
    if (message.stop_reason === 'max_tokens' || message.stop_reason === 'refusal') {
      console.error('Weekly review stopped early:', message.stop_reason, message.usage)
      return NextResponse.json({ error: `AI response incomplete (${message.stop_reason})` }, { status: 500 })
    }

    const responseText = message.content[0].type === 'text' ? message.content[0].text : ''
    let review
    try {
      review = JSON.parse(responseText)
    } catch {
      console.error('Failed to parse weekly review response:', responseText)
      return NextResponse.json({ error: 'Invalid JSON in AI response' }, { status: 500 })
    }

    const { data: existing } = await supabase
      .from('weekly_reviews')
      .select('id')
      .eq('user_id', userId)
      .eq('week_start_date', weekStartDate)
      .maybeSingle()

    if (existing) {
      await supabase
        .from('weekly_reviews')
        .update({
          week_end_date: weekEndDate,
          review,
          trade_count: trades.length,
          total_pnl: totalPnL,
        })
        .eq('id', existing.id)
    } else {
      await supabase.from('weekly_reviews').insert({
        user_id: userId,
        week_start_date: weekStartDate,
        week_end_date: weekEndDate,
        review,
        trade_count: trades.length,
        total_pnl: totalPnL,
      })
    }

    return NextResponse.json({
      review,
      tradeCount: trades.length,
      totalPnL,
      weekStartDate,
      weekEndDate,
    })
  } catch (err) {
    console.error('Weekly review error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
