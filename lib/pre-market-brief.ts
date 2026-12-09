import Anthropic from '@anthropic-ai/sdk'
import { fetchPolygonNews } from '@/lib/polygon-news'
import { fetchUpcomingEarnings } from '@/lib/finnhub-earnings'
import { getMacroEventsForDate, hasSecondaryWindowConflict } from '@/lib/econ-calendar'
import { formatEdgeStatsSection, type EdgeStat } from '@/lib/edge-stats'
import { fetchMarketContext, formatMarketContextSection } from '@/lib/market-context'
import { formatPriorSessionSection, type PriorSession } from '@/lib/prior-session'
import { getTodayChicagoDateString } from '@/lib/eod-gate'
import { TESTED_FINDINGS, TRADING_SYSTEM_PROMPT } from '@/lib/trading-system'
import type { PreMarketBriefV2 } from '@/types'

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY!,
})

type Headline = { impact: string; title: string; source: string }

const SYSTEM_PROMPT = `You write a /ES trader's morning brief from his pre-market report. The report is computed by his own CLI: its ES and SPY levels, lean, FireLines, CPR, value area, ATR and calendar are exact numbers — use them as given and never invent a level that is not in the input.

${TRADING_SYSTEM_PROMPT}

${TESTED_FINDINGS}

How to write the brief:
- setup: 2–3 sentences. Where ES is right now against the nearest levels, what yesterday and the overnight session did, and whether price is in balance (inside value / CPR) or out of it.
- lean_check: start with what the report's lean says for ES and SPY and whether they agree. Then judge it against the tested findings: name which of its reasons carry no tested edge (CPR/IP side, gap) and which are left (e.g. NQ vs its AVWAP, price vs the overnight AVWAP). State plainly how much weight the lean deserves today. Never call a lean reliable because the report says HIGH.
- levels_above / levels_below: the ES levels that matter today, nearest first, at most 6 each. When two or three levels sit within about 3 points of each other, merge them into one row with a combined label (e.g. "ONL / VAL / PDL") — those clusters are the day's best locations. Mark the lean's invalidation level in its label. Price as text exactly as in the report (a zone may be "7290–7323").
- watch: 3–5 short items, each a plain sentence or two. Cover: the best location of the day and what a sweep/reclaim or rejection there means; the zone where the lean's side would come from; what acceptance through the key edge means; sizing (daily ATR and VIX, and the plan rule that /ES needs a 5m ATR under the plan limit — check the size label, otherwise MES); the calendar (RTH-impact events by CT time, earnings). Use exact levels.
- not_reasons: 2–5 items from the tested findings that appear in today's report and must not be used to take or skip a trade (e.g. "CPR side", "the gap", "IB position / IB mid").
- guardrails: 1–4 items. Banned locations or behaviors that apply today (POC, mid-value chop between the edges, chasing). If a "Last trading session" block is given, follow its guidance: after a RED session the FIRST item is an explicit revenge-trade guardrail; after GREEN, warn against sizing up; after a scratch, against boredom trades. If a personal edge table is given, fold in the rows matching today's lean (thin samples in directional words only).
- spy: the confirming read from the report's SPY section, or null if the report has none. ES stays the main brief — he trades /ES — so keep this short and don't repeat the calendar or sizing. read: 2–3 sentences on SPY's own lean and conviction, whether it agrees with ES (the report's CROSS-INSTRUMENT line), and any level where SPY tells a different story (a SPY cluster ES lacks, or SPY already through a level ES is still under). Leans that share inputs (the gap, NQ) are not two independent signals — say so when they agree. levels_above / levels_below: SPY's levels, nearest first, at most 4 each, merged into clusters the same way as ES (within about 0.36 — 0.05% of price, the same tolerance the EOD grader uses for SPY).
- one_line: one sentence a trader can read in five seconds: the lean (or "no real lean"), the level that decides the side, and the invalidation.

Plain, direct sentences. No hype, no hedging boilerplate, no time-of-day rules (time of day is context only).`

// Structured-output schema, mirroring PreMarketBriefV2 in types/index.ts minus
// the version tag (stamped in code). Every key required, no extras.
const LEVELS = {
  type: 'array',
  items: {
    type: 'object',
    properties: { price: { type: 'string' }, label: { type: 'string' } },
    required: ['price', 'label'],
    additionalProperties: false,
  },
}
const STRINGS = { type: 'array', items: { type: 'string' } }
const BRIEF_SCHEMA = {
  type: 'object',
  properties: {
    setup: { type: 'string' },
    lean_check: { type: 'string' },
    levels_above: LEVELS,
    levels_below: LEVELS,
    watch: STRINGS,
    not_reasons: STRINGS,
    guardrails: STRINGS,
    one_line: { type: 'string' },
    spy: {
      anyOf: [
        {
          type: 'object',
          properties: { read: { type: 'string' }, levels_above: LEVELS, levels_below: LEVELS },
          required: ['read', 'levels_above', 'levels_below'],
          additionalProperties: false,
        },
        { type: 'null' },
      ],
    },
  },
  required: ['setup', 'lean_check', 'levels_above', 'levels_below', 'watch', 'not_reasons', 'guardrails', 'one_line', 'spy'],
  additionalProperties: false,
}

function formatHeadlines(headlines: Headline[]): string {
  return (
    '\n\nRecent news headlines (last 12 hours — account for news-driven risk in your plan):\n' +
    headlines.map((h, i) => `${i + 1}. [${h.impact}] ${h.title} — ${h.source}`).join('\n')
  )
}

// Server-side news fetch: 3 s timeout, API key guard, fully non-fatal.
// Falls back to client-supplied headlines when the live fetch fails or no key is set.
async function buildNewsSection(clientHeadlines?: Headline[]): Promise<string> {
  const polygonKey = process.env.POLYGON_API_KEY
  if (polygonKey) {
    try {
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Polygon news timeout')), 3000)
      )
      const articles = await Promise.race([
        fetchPolygonNews({ apiKey: polygonKey, hours: 12, limit: 3 }),
        timeout,
      ])
      if (articles.length > 0) {
        return formatHeadlines(
          articles.map((a) => ({ impact: a.impact, title: a.title, source: a.source }))
        )
      }
    } catch (newsErr) {
      console.error(
        'Pre-market news fetch error (non-fatal):',
        newsErr instanceof Error ? newsErr.message : newsErr
      )
      if (Array.isArray(clientHeadlines) && clientHeadlines.length > 0) {
        return formatHeadlines(clientHeadlines)
      }
    }
  } else if (Array.isArray(clientHeadlines) && clientHeadlines.length > 0) {
    return formatHeadlines(clientHeadlines)
  }
  return ''
}

// Today's scheduled high-impact federal macro events, formatted for the prompt.
// Always emitted (even when empty) so Claude knows the calendar was checked and
// can state "no scheduled macro" rather than guessing.
function formatMacroSection(today: string): string {
  const events = getMacroEventsForDate(today)
  if (events.length === 0) {
    return '\n\nScheduled US macro events today: none on the federal calendar.'
  }
  const lines = events
    .map((e) => `- ${e.ctTime} CT [${e.impact}] ${e.name}`)
    .join('\n')
  const gate = hasSecondaryWindowConflict(today)
    ? '\nA macro event falls in 12:00–14:30 CT — afternoon news risk today.'
    : ''
  return `\n\nScheduled US macro events today (America/Chicago):\n${lines}${gate}`
}

// Today's watchlist earnings (Mag 7 + financials), formatted for the prompt.
// Self-contained server-side fetch — 3s timeout, API-key guard, fully non-fatal —
// so both brief callers inherit it without plumbing. Emits "none scheduled" only
// when the fetch succeeded and was empty; stays silent when we couldn't check.
async function buildEarningsSection(today: string): Promise<string> {
  const finnhubKey = process.env.FINNHUB_API_KEY
  if (!finnhubKey) return ''
  try {
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Finnhub earnings timeout')), 3000)
    )
    const events = await Promise.race([
      fetchUpcomingEarnings({ apiKey: finnhubKey, days: 1 }),
      timeout,
    ])
    const todays = events.filter((e) => e.date === today)
    if (todays.length === 0) {
      return '\n\nWatchlist earnings today: none scheduled.'
    }
    const lines = todays
      .map((e) => {
        const eps = e.epsEstimate !== null ? ` (EPS est ${e.epsEstimate})` : ''
        return `- ${e.symbol} [${e.hourLabel}]${eps}`
      })
      .join('\n')
    return `\n\nWatchlist earnings today (Mag 7 + financials):\n${lines}`
  } catch (earningsErr) {
    console.error(
      'Pre-market earnings fetch error (non-fatal):',
      earningsErr instanceof Error ? earningsErr.message : earningsErr
    )
    return ''
  }
}

// Today's SPY-derived market context (prior-day + premarket levels and the
// realized-volatility regime). Self-contained server-side fetch — 3s timeout,
// API-key guard, fully non-fatal — so both brief callers inherit it without
// plumbing. Stays silent when we have no key or the fetch fails.
async function buildMarketContextSection(): Promise<string> {
  const polygonKey = process.env.POLYGON_API_KEY
  if (!polygonKey) return ''
  try {
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Polygon market-context timeout')), 3000)
    )
    const ctx = await Promise.race([fetchMarketContext(polygonKey), timeout])
    return formatMarketContextSection(ctx)
  } catch (ctxErr) {
    console.error(
      'Pre-market market-context fetch error (non-fatal):',
      ctxErr instanceof Error ? ctxErr.message : ctxErr
    )
    return ''
  }
}

/**
 * Generate the structured pre-market brief from a freeform context string.
 * Shared by the manual "Generate Brief" button and the morning auto-import.
 * Returns null when the reply is unusable (cut off, refused or unparseable).
 */
export async function generatePreMarketBrief(
  context: string,
  clientHeadlines?: Headline[],
  edgeStats?: EdgeStat[],
  priorSession?: PriorSession | null
): Promise<PreMarketBriefV2 | null> {
  const today = getTodayChicagoDateString()
  const [newsSection, earningsSection, marketSection] = await Promise.all([
    buildNewsSection(clientHeadlines),
    buildEarningsSection(today),
    buildMarketContextSection(),
  ])
  const macroSection = formatMacroSection(today)
  const edgeSection = formatEdgeStatsSection(edgeStats ?? [])
  const tiltSection = formatPriorSessionSection(priorSession ?? null, today)

  const params = {
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    // Opus 5.5 defaults to medium; set it so a default change can't move cost or latency.
    output_config: {
      effort: 'medium' as const,
      format: { type: 'json_schema' as const, schema: BRIEF_SCHEMA },
    },
    system: SYSTEM_PROMPT,
    messages: [
      {
        role: 'user' as const,
        content: `Today is ${today}. Here is my pre-market report:\n\n${context}${marketSection}${newsSection}${macroSection}${earningsSection}${edgeSection}${tiltSection}\n\nWrite my brief. Where the SPY market-context block and the report disagree on a level, the report wins.`,
      },
    ],
    // Server-side fallback: on a safety decline the API re-runs the request on
    // a model chosen by refusal category. Not yet typed in SDK 0.95.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
  }
  const message = await anthropic.beta.messages.create(
    params as unknown as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming
  )

  // The schema guarantees valid JSON only for a reply that finished.
  if (message.stop_reason === 'max_tokens' || message.stop_reason === 'refusal') {
    console.error('Pre-market brief stopped early:', message.stop_reason, message.usage)
    return null
  }

  // Thinking is always on for Opus 5.5, so the text block is not content[0].
  const text = message.content.find(
    (b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text'
  )?.text ?? ''
  try {
    return { version: 2, ...JSON.parse(text) } as PreMarketBriefV2
  } catch {
    console.error('Failed to parse pre-market brief:', text)
    return null
  }
}
