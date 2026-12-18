# ES Trading Journal

A futures trading journal for /ES and /MES. Built solo. Production: https://es-trading-journal.vercel.app

## Stack

- **Next.js 14** (App Router)
- **TypeScript**, **Tailwind**
- **Supabase** — Postgres + Auth
- **Vercel** — hosting (auto-deploys `main`)
- **Anthropic API** — Claude Sonnet 4.6 for AI narratives and weekly review; Claude Opus 5.5 for the pre-market brief (weighs the CLI report against `TESTED_FINDINGS` in `lib/trading-system.ts`)
- **Polygon** — news (SPY + Mag 7, one market-wide request; 5 req/min limit)
- **Finnhub** — earnings calendar
- **Tradovate** — broker fill sync

## Directory shape

```
app/(app)/        Authed UI pages: dashboard, journal, pre-market, playbook, weekly-review, apex
app/(auth)/       Login/signup
app/api/          Server routes (claude/*, trades/*, tradovate/*, news, earnings, brief, market-state)
components/       React UI (journal/, apex/, ui/, layout/, providers/)
lib/              Shared utils. Notable: polygon-news.ts, finnhub-earnings.ts, tradovate-parser.ts, tradovate-api.ts
supabase/         SQL migrations (run manually — see Migration workflow)
types/            TS types (index.ts is the main one)
```

## Trading system

The journal scaffolds a 3-setup playbook (ORB Break, Supply/Demand, ATR Strategy; everything else is a confluence tag — see `SYSTEM_SETUPS`, `CONFLUENCE_TAGS`, `RETIRED_SETUPS` in `lib/trading-system.ts`) grounded in:

- **1H bias** (above/below 21 EMA) → **15m structure** → **5m execution**
- **Time windows**: Opening Drive · Discovery · Midday Drift · Lunch Lull · Closing Drive (all CT)
- **Apex evaluation rules**: trailing drawdown + daily loss limit, enforced per account
- **Multi-account model**: `apex_accounts` table holds each broker account; `trades.account_id` FK ties every fill back to one. `broker_account_id` maps Tradovate's account label to your apex_accounts row.

## Instrument multipliers (CRITICAL)

P&L is computed via Postgres generated columns based on `trades.instrument`:

| Instrument | $/pt |
|---|---|
| ES | 50 |
| NQ | 20 |
| MES | 5 |
| MNQ | 2 |

`add_instrument.sql` (which adds `instrument` + the generated P&L columns) is applied in prod. If you ever see a MES trade reporting 10× the expected P&L, treat it as a regression — run `npm run check:schema` to confirm the columns are still live (see Migration workflow).

## Conventions

- **useMemo-first** for derived state in client components. Don't recompute on every render.
- **Silent-when-clean cards** — components return `null` when there's nothing meaningful to show, rather than rendering an empty state placeholder.
- **Add features as tabs** in existing pages where possible, instead of creating new pages.
- **No trailing summaries** in chat or commit bodies — keep it tight.
- **Atomic commits**. One concern per commit. Title format: `<Area>: <imperative phrase>`. Body explains *why*, not *what*. Trailer: `Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>`.
- **No tests yet** — manual UI verification in the dev browser is the current QA model. **`npm run build` is the gating check before any push** — it runs lint + type-check + compile, exactly what Vercel runs. `npx tsc --noEmit` alone is *not* sufficient: it skips ESLint, so lint-only failures (`no-unused-vars`, `no-explicit-any`, hook deps) pass locally and then break the production deploy.

## Common commands

```bash
npm run dev                # start dev server (kill stale procs first if port 3000 hangs)
npx tsc --noEmit           # type-check (gating check)
npm run lint               # next lint
npm run build              # production build sanity check
vercel --prod              # manual production deploy
git push origin main       # triggers Vercel auto-deploy
```

## Env vars (9 required)

- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- `ANTHROPIC_API_KEY` — Claude API
- `POLYGON_API_KEY` — news
- `FINNHUB_API_KEY` — earnings calendar
- `TRADOVATE_ENCRYPTION_KEY` — encrypts broker creds at rest
- `JOURNAL_AUTO_SECRET` — auth gate for `/api/brief/auto-import`
- `CRON_SECRET` — guards the cron routes (`/api/cron/weekly-review`, `/api/tradovate/cron`) and the weekly-review route's cron path

Missing keys typically return empty arrays rather than 500s (e.g., `/api/news`, `/api/earnings/upcoming`). Silent fail.

## ⚠️ NEVER run `vercel env pull` against `.env.local`

It has wiped working configs before. Sensitive vars return empty and silently overwrite the real values. To add a new env var locally: append the line by hand. (See the PreToolUse hook in `.claude/settings.json` — it now blocks this.)

## Cron jobs

- `/api/cron/weekly-review` — fires `0 21 * * 5` (Fri 21:00 UTC = 15:00 CT). Generates the week's review if none exists yet.
- `/api/tradovate/cron` — **deliberately unscheduled** (removed from `vercel.json` 2026-11-22). The accounts are prop-firm accounts that can't link via the API, trades arrive by CSV import, and API fill ids may not match CSV fill ids — so a scheduled sync risked double-importing every trade. The route still exists.

Both cron routes authenticate with `CRON_SECRET` (set in Vercel production) and **fail closed** (500) in production if it is unset. They are on the middleware's explicit `SECRET_AUTH_API_PREFIXES` allowlist — Vercel cron sends a Bearer header and no session cookie, so without that entry the middleware 307s the run to `/login` and it silently never executes (which it did, every Friday, until 2026-11-22). A new cron route must be added to that list *and* fail closed on its own.

## API integration patterns

**Polygon news** (`lib/polygon-news.ts`):
- **One market-wide request**, filtered to the watchlist (SPY + AAPL/MSFT/NVDA/GOOGL/AMZN/META/TSLA) in code. The key allows **5 requests a minute**; the old 8-call per-ticker fan-out had 3 tickers 429'd into silent `[]` on every refresh. ~500 market-wide articles/day fit one 1000-row page; one extra page is followed if a day overflows.
- Dedup by article id, sort newest-first
- Classifier: HIGH keyword list (Fed/CPI/earnings/etc) → all else is STD. HIGH is broad (it matches "market", "stocks") — it is not an event signal.
- **Events** (`lib/news-events.ts`, patterns in `lib/news-events.json`): market-moving corporate events — leadership change, M&A, halt, guidance, regulatory, bankruptcy, split. `/api/news` returns them grouped one-per-story (`groupEventStories`) from the whole 24h window, pinned in the dashboard feed. **`news-events.json` is shared:** `~/claude-trading-assistant`'s `news-alerts` poller reads it by path to push the same events to the phone via ntfy. Change patterns there, not in code, and keep them in the JS/Python-common regex subset.
- Per-trade match window: ±15 min of `entry_time` for HIGH-impact articles

**Finnhub earnings** (`lib/finnhub-earnings.ts`):
- 7-day default lookahead
- Watchlist: Mag 7 + JPM/BAC/WMT/HD
- `hourLabel`: BMO / AMC / DMH / TBD
- Exposed at `/api/earnings/upcoming?days=7`, rendered on `/pre-market`

**Tradovate sync** (`app/api/tradovate/sync/route.ts`):
- Groups raw fills by `(accountId, contractName, date)` → completed trades
- Resolves `broker_account_id` → `apex_accounts.id` per-trade
- Past data has had direction / commission bugs — re-import suspect periods after schema fixes

**AI narratives** (`app/api/trades/[id]/narrative/route.ts`):
- Reads trade facts (timing, MFE/MAE, stop/target, news ±15min, mood, criteria)
- ~150-word coach review + what-went-right/wrong/lesson
- Cached on `trades.ai_narrative` column

**Claude routes that return JSON** (`daily-summary`, `weekly-review`, `patterns` are the reference implementations):
- **Structured outputs, not prompt-only JSON.** Pass `output_config: { format: { type: 'json_schema', schema } }` with a schema mirroring the consuming TS type — every property `required`, `additionalProperties: false`, optional fields as nullable. Prompt-only JSON broke ~1 in 6 weekly reviews even when the reply finished. Then plain `JSON.parse` — no fence-stripping or `\{[\s\S]*\}` regex.
- **Generous `max_tokens` (16000).** Output grows with trade count, so a cap that fits today silently fails later — all three routes truncated this way (patterns at 2048, weekly at 2800, daily at 1500 on a 10-trade day). The cap is a ceiling, not a cost.
- **Check `stop_reason` before parsing.** The schema only guarantees valid JSON for a reply that *finished*; on `max_tokens` or `refusal` return `AI response incomplete (<reason>)` rather than letting `JSON.parse` surface a generic 500.
- **Mind `maxDuration`.** Long replies take 60–90s; an explicit `maxDuration = 60` kills the function first (weekly review did, so the Friday cron never saved a review). Omit it (default 300s) or set 300.
- **Use `messages.create`, not `messages.parse`.** `.parse()` throws on a truncated reply before you can read `stop_reason`.
- **Time-of-day rules come from `SESSION_TIME_POLICY`** in `lib/trading-system.ts` — interpolate it, never restate window rules inline. Inline copies drifted and kept penalizing out-of-window trades after the policy changed. Time of day is context only, never a violation.

## Migration workflow

SQL files live in `supabase/`. No automated tracker yet — runs are manual:

1. Write the migration as `supabase/<verb>_<subject>.sql`
2. Open the Supabase dashboard → SQL editor → paste & run
3. Run `npm run check:schema` to confirm the new column(s) are live, then note in session carryover that it's been applied

`npm run check:schema` auto-parses every `ADD COLUMN` **and every `CREATE INDEX`** in `supabase/*.sql`, then probes the live DB — a committed-but-unapplied migration shows up as a named missing column or index with the exact `.sql` file to run. Run it before any deploy that depends on a recent migration.

Columns are probed one request each (a missing one answers for itself with `42703`). Indexes can't be: they change the query plan, never the shape of a response, so they route through the `public.schema_index_names()` helper from `add_schema_index_introspection.sql`. If that helper isn't applied the check **fails rather than skipping** — unverified is not verified, which is the whole point of the tool.

Outstanding migrations: none. Verified live as of 2026-11-24 — 36 migration-added columns, 8 indexes, no drift.

Two deploy-order rules worth remembering, both learned the hard way:

- **Code that upserts needs its unique index applied first.** `app/api/trades/import` and `app/api/tradovate/sync` both use `onConflict: 'user_id,tradovate_order_id'`. Postgres resolves that against a real unique index — without `trades_user_tradovate_order_id_key` it raises `42P10` and *every* import fails. Loud, not silent.
- **Commented-out SQL stays commented out.** `restamp_commissions.sql` holds a disproven `UPDATE` kept only as a record. The drift checker strips `--` comments before parsing, so defusing a statement that way won't make it start demanding the change.

## Memory artifacts the user maintains

The user has session-level memory at `~/.claude/projects/-Users-shawndeeboyd/memory/`. Three relevant files:

- `feedback_trading_journal_style.md` — codifies useMemo-first, silent-when-clean, tab additions
- `feedback_vercel_env_pull.md` — the .env.local disaster lore
- `project_es_trading_journal.md` — stack + features snapshot

Read these for context if behavior seems opinionated and there's no obvious reason in the code.
