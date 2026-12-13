import { ScrollText, AlertTriangle, Lightbulb, ShieldCheck } from 'lucide-react'
import { ATR_PLAN, atrSizing, planFor } from '@/lib/apex-config'

// Static reference page — the Apex Trader Funding Unified Trading Framework.
// Single source of truth for 25K, 50K and 300K account rules (Eval & PA identical).
// Risk numbers follow trading_plan_apex_50k.pdf (Apex LEGACY evals) and mirror
// TRADING_PLAN in lib/apex-config.ts — change both together. The bracket is
// ATR_PLAN (adopted 2026-11-29); AtrBracket computes its rows from it.

// One account's ATR bracket at sample 5m ATRs, computed from ATR_PLAN.
function AtrBracket({ size }: { size: number }) {
  const max = planFor(size).riskPerTrade.max
  return (
    <>
      <BracketTable
        cols={['Stop', 'T1 / T2', 'Contracts']}
        rows={[4, 6, 8, 12, 18].map((atr) => {
          const s = atrSizing(size, atr)
          return {
            label: `5m ATR ${atr}`,
            values: [
              `-${s.stopTicks}t`,
              `+${s.t1Ticks}t / +${s.t2Ticks}t`,
              s.mes === 0 ? 'SKIP' : `${s.mes} MES${s.es > 0 ? ` or ${s.es} ES` : ''}`,
            ],
          }
        })}
      />
      <p className="text-xs text-gray-500 dark:text-gray-400 mt-3 leading-relaxed">
        Stop = {ATR_PLAN.stopAtrMult}× the 5m ATR ({ATR_PLAN.atrLength}-bar Wilder), rounded up to the tick. Contracts =
        ${max} ÷ (stop × $/pt), rounded down; 0 = SKIP. 2+ contracts: half at T1, the rest at T2, stop to breakeven
        when T1 fills. 1 contract: target T2, breakeven at +1R.
      </p>
      <div className="mt-4">
        <Callout icon={Lightbulb} tone="tip">
          Read the size off ES_ATR_Levels (or the Position Sizer) before entry. The ticks change with ATR — set the
          bracket from the label, never from memory.
        </Callout>
      </div>
    </>
  )
}

function SectionCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 overflow-hidden">
      <div className="px-5 py-3 border-b border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800/50">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white">{title}</h3>
      </div>
      <div className="p-5">{children}</div>
    </div>
  )
}

function KVTable({ rows }: { rows: [string, string][] }) {
  return (
    <table className="w-full text-sm">
      <tbody>
        {rows.map(([k, v], i) => (
          <tr key={i} className="border-b border-gray-100 dark:border-gray-800 last:border-0">
            <td className="py-2 pr-4 text-gray-600 dark:text-gray-400">{k}</td>
            <td className="py-2 text-right font-medium text-gray-900 dark:text-white tabular-nums">{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Callout({
  icon: Icon,
  tone,
  children,
}: {
  icon: typeof AlertTriangle
  tone: 'warn' | 'tip'
  children: React.ReactNode
}) {
  const styles =
    tone === 'warn'
      ? 'border-amber-300 dark:border-amber-700/50 bg-amber-50 dark:bg-amber-500/10 text-amber-800 dark:text-amber-300'
      : 'border-blue-300 dark:border-blue-700/50 bg-blue-50 dark:bg-blue-500/10 text-blue-800 dark:text-blue-300'
  return (
    <div className={`flex items-start gap-3 rounded-lg border px-4 py-3 text-sm ${styles}`}>
      <Icon className="h-4 w-4 flex-shrink-0 mt-0.5" />
      <span>{children}</span>
    </div>
  )
}

function BracketTable({
  rows,
  cols,
}: {
  cols: string[]
  rows: { label: string; values: string[]; muted?: boolean }[]
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-gray-200 dark:border-gray-700">
            <th className="py-2 pr-4 text-left font-medium text-gray-500 dark:text-gray-400"></th>
            {cols.map((c) => (
              <th key={c} className="py-2 px-3 text-right font-medium text-gray-500 dark:text-gray-400">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-gray-100 dark:border-gray-800 last:border-0">
              <td className="py-2 pr-4 text-gray-600 dark:text-gray-400">{r.label}</td>
              {r.values.map((v, j) => (
                <td
                  key={j}
                  className={`py-2 px-3 text-right tabular-nums ${
                    r.muted ? 'text-gray-400 dark:text-gray-500' : 'font-medium text-gray-900 dark:text-white'
                  }`}
                >
                  {v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function KillSwitch({ rules }: { rules: string[] }) {
  return (
    <ul className="space-y-2">
      {rules.map((rule, i) => (
        <li key={i} className="flex items-start gap-2.5 text-sm text-gray-700 dark:text-gray-300">
          <ShieldCheck className="h-4 w-4 flex-shrink-0 mt-0.5 text-emerald-500" />
          <span>{rule}</span>
        </li>
      ))}
    </ul>
  )
}

const KILL_SWITCH_BASE = (target: string, loss: string) => [
  `Hit ${target} profit → stop trading, day is done`,
  `Hit ${loss} loss → stop trading, day is done`,
  'Three losers or the hard dollar stop → stop trading, day is done (that is the daily max)',
  'No re-entries after a max-loss morning — walk away',
  'Never increase size to catch up after a red day',
  'Take profit at T1 / T2 — no runners (the trail counts open profit)',
  'Stop = the ATR stop, set before entry. Never tighter, never widened. SKIP when 1 contract doesn’t fit',
  '10-minute mandatory cooldown after every loss',
  'No trades during FOMC, CPI, NFP or any major scheduled news events',
  'Never widen a stop loss — ever',
  'Never add to a losing position',
  'Avoid midday chop (12:00 PM – 2:00 PM CT) unless setup is crystal clear',
  '/ES only when every /ES authorization condition is met — missing any one = /MES only',
]

export default function FrameworkPage() {
  return (
    <div className="space-y-6 max-w-5xl">
      {/* Header */}
      <div className="flex items-start gap-3">
        <div className="rounded-lg bg-yellow-500/10 p-2.5">
          <ScrollText className="h-6 w-6 text-yellow-500" />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Trading Framework</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Apex Trader Funding — Unified Rules · ES / MES · Eval &amp; PA identical
          </p>
        </div>
      </div>

      <p className="text-sm text-gray-600 dark:text-gray-400 leading-relaxed">
        The single source of truth for all trading rules across the 25K, 50K and 300K Apex accounts. Rules apply
        identically to Evaluation and Performance Accounts. Print, laminate, and keep at your station.
      </p>

      {/* ── SECTION 1: 25K ── */}
      <div className="pt-2">
        <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-1">Section 1 — 25K Account</h2>
        <div className="h-0.5 w-12 bg-yellow-500 rounded-full mb-4" />
        <div className="grid gap-4 md:grid-cols-2">
          <SectionCard title="Account Parameters">
            <KVTable
              rows={[
                ['Account Size', '$25,000'],
                ['Trailing Drawdown (legacy, intraday — counts open profit)', '$1,500'],
                ['Eval Profit Target', '$1,500'],
                ['Eval Minimum Trading Days', '7'],
                ['Apex Daily Loss Limit', 'None — yours is the only one'],
                ['PA Trail Locks At (start + $100)', '$25,100'],
                ['PA Min Balance to Request Payout', '$26,600'],
                ['PA Profit Needed Before First Payout', '$1,600'],
                ['PA Qualifying Days', '5 days @ $100 min (non-consecutive ok)'],
                ['30% Consistency Rule (legacy PA)', 'No single day ≥ 30% of profit since last payout'],
                ['Max Payouts Per PA', '6'],
                ['Min Payout Amount', '$500'],
                ['Max Payout Per Request', '$1,000'],
              ]}
            />
          </SectionCard>

          <div className="space-y-4">
            <SectionCard title="Position Structure">
              <KVTable
                rows={[
                  ['Per-Trade Risk (1:2 reward)', '$60–$75'],
                  ['Default (always)', '/MES — sized from ATR'],
                  ['Breakeven Trigger', 'When T1 (+1R) fills'],
                  ['/ES (authorized only)', 'ATR 6 or lower and 1 ES fits $75 — rarely'],
                ]}
              />
              <div className="mt-4">
                <Callout icon={AlertTriangle} tone="warn">
                  Never trade /MES and /ES simultaneously. You are always in ONE bracket at a time.
                </Callout>
              </div>
            </SectionCard>

            <SectionCard title="/ES Authorization">
              <KVTable
                rows={[
                  ['Account Status', 'Eval OR PA — available in both'],
                  ['5m ATR', '6 or lower'],
                ]}
              />
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-3 leading-relaxed">
                /ES uses the same ATR stop and the same $75 budget, so 1 ES fits only when the stop is 1.5 pts or
                less (ATR ≤ 1.5). In practice the 25K trades MES.
              </p>
            </SectionCard>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2 mt-4">
          <SectionCard title="ATR Bracket Specifications">
            <AtrBracket size={25000} />
          </SectionCard>

          <div className="space-y-4">
            <SectionCard title="Daily Limits">
              <KVTable
                rows={[
                  ['Daily Profit Target — STOP when hit', '+$225'],
                  ['Daily Max Loss (HARD) — STOP when hit', '-$150'],
                  ['Enforced in Tradovate', 'Both limits above — three losers is on you'],
                  ['Loss Limit', 'Three losers = done'],
                  ['Mandatory Cooldown After Any Loss', '10 minutes'],
                ]}
              />
            </SectionCard>
            <SectionCard title="Session Structure">
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-3 leading-relaxed">
                Daily max loss and profit target cover BOTH sessions. Hitting -$150 at 2AM ends your entire trading
                day — RTH does not reset it.
              </p>
            </SectionCard>
          </div>
        </div>

        <div className="mt-4">
          <SectionCard title="Kill Switch Rules — No Exceptions">
            <KillSwitch rules={KILL_SWITCH_BASE('+$225', '-$150')} />
          </SectionCard>
        </div>

        <div className="mt-4">
          <SectionCard title="25K Payout Caps by Cycle">
            <KVTable
              rows={[
                ['Payouts 1–6', '$1,000 each (min balance $26,600)'],
                ['Account closes after', '6th payout'],
                ['Max total extractable from one 25K PA', '$6,000'],
              ]}
            />
          </SectionCard>
        </div>
      </div>

      {/* ── SECTION 2: 50K ── */}
      <div className="pt-4">
        <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-1">Section 2 — 50K Account</h2>
        <div className="h-0.5 w-12 bg-yellow-500 rounded-full mb-4" />
        <div className="grid gap-4 md:grid-cols-2">
          <SectionCard title="Account Parameters">
            <KVTable
              rows={[
                ['Account Size', '$50,000'],
                ['Trailing Drawdown (legacy, intraday — counts open profit)', '$2,500'],
                ['Eval Profit Target', '$3,000'],
                ['Eval Minimum Trading Days', 'None'],
                ['Apex Daily Loss Limit', 'None — yours is the only one'],
                ['PA Trail Locks At (start + $100)', '$50,100'],
                ['PA Min Balance to Request Payout', '$52,600'],
                ['PA Profit Needed Before First Payout', '$2,600'],
                ['PA Qualifying Days', '5 days @ $200 min (non-consecutive ok)'],
                ['30% Consistency Rule (legacy PA)', 'No single day ≥ 30% of profit since last payout'],
                ['Max Payouts Per PA', '6'],
                ['Min Payout Amount', '$500'],
              ]}
            />
          </SectionCard>

          <div className="space-y-4">
            <SectionCard title="Position Structure">
              <KVTable
                rows={[
                  ['Per-Trade Risk (1:2 reward)', '$100–$125'],
                  ['Default (always)', '/MES — sized from ATR'],
                  ['Breakeven Trigger', 'When T1 (+1R) fills'],
                  ['/ES (authorized only)', 'ATR 6 or lower and 1 ES fits $125 — rarely'],
                ]}
              />
              <div className="mt-4">
                <Callout icon={AlertTriangle} tone="warn">
                  Never trade /MES and /ES simultaneously. You are always in ONE bracket at a time.
                </Callout>
              </div>
            </SectionCard>

            <SectionCard title="/ES Authorization">
              <KVTable
                rows={[
                  ['Account Status', 'Eval OR PA — available in both'],
                  ['5m ATR', '6 or lower'],
                ]}
              />
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-3 leading-relaxed">
                /ES uses the same ATR stop and the same $125 budget, so 1 ES fits only when the stop is 2.5 pts or
                less (ATR ≤ 2.5). In practice the 50K trades MES.
              </p>
            </SectionCard>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2 mt-4">
          <SectionCard title="ATR Bracket Specifications">
            <AtrBracket size={50000} />
          </SectionCard>

          <div className="space-y-4">
            <SectionCard title="Daily Limits">
              <KVTable
                rows={[
                  ['Daily Profit Target — STOP when hit', '+$375'],
                  ['Daily Max Loss (HARD) — STOP when hit', '-$250'],
                  ['Enforced in Tradovate', 'Both limits above — three losers is on you'],
                  ['Loss Limit', 'Three losers = done'],
                  ['Mandatory Cooldown After Any Loss', '10 minutes'],
                ]}
              />
            </SectionCard>
            <SectionCard title="Session Structure">
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-3 leading-relaxed">
                Daily max loss and profit target cover BOTH sessions. Hitting -$250 at 2AM ends your entire trading
                day — RTH does not reset it.
              </p>
            </SectionCard>
          </div>
        </div>

        <div className="mt-4">
          <SectionCard title="Kill Switch Rules — No Exceptions">
            <KillSwitch rules={KILL_SWITCH_BASE('+$375', '-$250')} />
          </SectionCard>
        </div>

        <div className="mt-4">
          <SectionCard title="50K Payout Caps by Cycle">
            <BracketTable
              cols={['Cap']}
              rows={[
                { label: 'Payout 1 (min balance $52,600)', values: ['$1,500'] },
                { label: 'Payout 2', values: ['$2,000'] },
                { label: 'Payout 3', values: ['$2,500'] },
                { label: 'Payout 4', values: ['$2,500'] },
                { label: 'Payout 5', values: ['$3,000'] },
                { label: 'Payout 6 (account closes after)', values: ['$3,000'] },
                { label: 'Max total extractable from one 50K PA', values: ['$15,500'] },
              ]}
            />
          </SectionCard>
        </div>
      </div>

      {/* ── SECTION 3: 300K ── */}
      <div className="pt-4">
        <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-1">Section 3 — 300K Account</h2>
        <div className="h-0.5 w-12 bg-yellow-500 rounded-full mb-4" />
        <div className="mb-4">
          <Callout icon={AlertTriangle} tone="warn">
            Added 2026-11-28. No written plan covers this size: risk, stop and target use the same ratios as the
            25K and 50K (5% / 10% / 15% of the trailing drawdown). Payout terms and minimum days are not confirmed.
          </Callout>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <SectionCard title="Account Parameters">
            <KVTable
              rows={[
                ['Account Size', '$300,000'],
                ['Trailing Drawdown', '$7,500'],
                ['Eval Profit Target', '$20,000'],
                ['Max Contracts (Apex)', '35 minis'],
                ['PA Trail Locks At (start + $100)', '$300,100'],
              ]}
            />
          </SectionCard>

          <div className="space-y-4">
            <SectionCard title="Position Structure">
              <KVTable
                rows={[
                  ['Per-Trade Risk (1:2 reward)', '$300–$375'],
                  ['/MES', 'Sized from ATR up to $375'],
                  ['/ES', 'ATR 6 or lower: 1 ES (2 at ATR ≤ 3.75)'],
                  ['Breakeven Trigger', 'When T1 (+1R) fills'],
                ]}
              />
              <div className="mt-4">
                <Callout icon={AlertTriangle} tone="warn">
                  Never trade /MES and /ES simultaneously. You are always in ONE bracket at a time.
                </Callout>
              </div>
            </SectionCard>

            <SectionCard title="Daily Limits">
              <KVTable
                rows={[
                  ['Daily Profit Target — STOP when hit', '+$1,125'],
                  ['Daily Max Loss (HARD) — STOP when hit', '-$750'],
                  ['Loss Limit', 'Three losers = done'],
                  ['Mandatory Cooldown After Any Loss', '10 minutes'],
                ]}
              />
            </SectionCard>
          </div>
        </div>

        <div className="mt-4">
          <SectionCard title="ATR Bracket Specifications">
            <AtrBracket size={300000} />
          </SectionCard>
        </div>

        <div className="mt-4">
          <SectionCard title="Kill Switch Rules — No Exceptions">
            <KillSwitch rules={KILL_SWITCH_BASE('+$1,125', '-$750')} />
          </SectionCard>
        </div>
      </div>

      {/* ── SECTION 4: QUICK REFERENCE ── */}
      <div className="pt-4">
        <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-1">Section 4 — Side-by-Side Quick Reference</h2>
        <div className="h-0.5 w-12 bg-yellow-500 rounded-full mb-4" />
        <SectionCard title="25K vs 50K vs 300K">
          <BracketTable
            cols={['25K', '50K', '300K']}
            rows={[
              { label: 'Trailing Drawdown', values: ['$1,500', '$2,500', '$7,500'] },
              { label: 'Eval Profit Target', values: ['$1,500', '$3,000', '$20,000'] },
              { label: 'Eval Minimum Trading Days', values: ['7', 'None', '—'] },
              { label: 'Per-Trade Risk (1:2)', values: ['$60–$75', '$100–$125', '$300–$375'] },
              { label: 'Breakeven Trigger', values: ['T1 fill (+1R)', 'T1 fill (+1R)', 'T1 fill (+1R)'] },
              { label: 'PA Trail Locks At', values: ['$25,100', '$50,100', '$300,100'] },
              { label: 'Min Balance for Payout', values: ['$26,600', '$52,600', '—'] },
              { label: 'Profit Before First Payout', values: ['$1,600', '$2,600', '—'] },
              { label: 'Qualifying Days', values: ['5 @ $100', '5 @ $200', '—'] },
              { label: 'Daily Profit Target', values: ['$225', '$375', '$1,125'] },
              { label: 'Daily Max Loss (HARD)', values: ['-$150', '-$250', '-$750'] },
              { label: 'Default Instrument', values: ['/MES', '/MES', '/MES; /ES under ATR 6'] },
              { label: 'Stop / Targets (all)', values: ['1× 5m ATR · 1R / 2R', '1× 5m ATR · 1R / 2R', '1× 5m ATR · 1R / 2R'] },
              { label: 'MES at 5m ATR 8 (8-pt stop)', values: ['1 ($40)', '3 ($120)', '9 ($360)'] },
              { label: '1 ES Fits the Budget Up To', values: ['ATR 1.50', 'ATR 2.50', 'ATR 7.50 (gate: 6 or lower)'] },
              { label: '/ES Available During Eval?', values: ['YES — ATR 6 or lower', 'YES — ATR 6 or lower', 'YES — ATR 6 or lower'] },
              { label: 'Loss Limit', values: ['3 losers = done', '3 losers = done', '3 losers = done'] },
              { label: 'Cooldown After Loss', values: ['10 min', '10 min', '10 min'] },
              { label: 'Max Payouts Per PA', values: ['6', '6', '—'] },
              { label: 'Max Per Payout (Cycle 1)', values: ['$1,000', '$1,500', '—'] },
              { label: 'Max Total From One PA', values: ['$6,000', '$15,500', '—'] },
              { label: '30% Consistency Rule (legacy PA)', values: ['Yes', 'Yes', '—'] },
            ]}
          />
        </SectionCard>
      </div>

      {/* THE GOLDEN RULE */}
      <div className="rounded-xl border-2 border-yellow-500/40 bg-yellow-500/5 p-6 text-center">
        <p className="text-xs font-bold uppercase tracking-widest text-yellow-600 dark:text-yellow-500 mb-2">
          The Golden Rule
        </p>
        <p className="text-base font-semibold text-gray-900 dark:text-white">
          This is a business. Every rule above is a business policy.
        </p>
        <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
          Policies are not negotiated in the moment. They are followed every time.
        </p>
      </div>
    </div>
  )
}
