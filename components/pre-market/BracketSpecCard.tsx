'use client'

import { AlertTriangle } from 'lucide-react'
import { ATR_PLAN, atrSizing } from '@/lib/apex-config'

/**
 * ATR bracket lookup (ATR_PLAN in lib/apex-config, adopted 2026-11-29 — it
 * replaced the fixed MES 16t and ES 8/12 brackets). Every number is computed
 * from ATR_PLAN and TRADING_PLAN, so the card can't drift from the sizer, the
 * day-rule checks or the AI prompts. ES_ATR_Levels v2 in TOS shows the same
 * row live for the current 5m ATR.
 *
 * Original spec: docs/superpowers/specs/2026-05-26-bracket-spec-card-design.md
 */

const SAMPLE_ATRS = [3, 4, 5, 6, 8, 10, 12, 15, 18, 20]
const ACCOUNTS = [
  { size: 25000, label: '25K' },
  { size: 50000, label: '50K' },
  { size: 300000, label: '300K' },
] as const

function cell(size: number, atr: number) {
  const s = atrSizing(size, atr)
  if (s.mes === 0) return { text: 'SKIP', skip: true }
  return { text: `${s.mes} MES${s.es > 0 ? ` · ${s.es} ES` : ''}`, skip: false }
}

export default function BracketSpecCard() {
  return (
    <section className="rounded-xl border border-gray-700/50 bg-gray-800/30 p-6 space-y-4">
      {/* Header */}
      <div>
        <h2 className="text-lg font-semibold text-gray-100">
          ATR Bracket Specs
        </h2>
        <p className="text-sm italic text-gray-400 mt-1">
          Stop {ATR_PLAN.stopAtrMult}× the 5m ATR (rounded up to the tick) · T1 {ATR_PLAN.targetsR[0]}R · T2{' '}
          {ATR_PLAN.targetsR[1]}R · breakeven when T1 fills. Contracts at each account&apos;s per-trade max.
        </p>
      </div>

      <div className="rounded-lg border border-gray-700/50 bg-gray-900/40 p-4 overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-gray-700/50 text-gray-400">
              <th className="text-left py-1.5 font-medium">5m ATR</th>
              <th className="text-left py-1.5 font-medium">SL</th>
              <th className="text-left py-1.5 font-medium">TP1 / TP2</th>
              <th className="text-right py-1.5 font-medium">$ / MES</th>
              {ACCOUNTS.map((a) => (
                <th key={a.size} className="text-right py-1.5 font-medium">{a.label}</th>
              ))}
            </tr>
          </thead>
          <tbody className="text-gray-200">
            {SAMPLE_ATRS.map((atr) => {
              const s = atrSizing(50000, atr)
              return (
                <tr key={atr} className="border-b border-gray-700/30 last:border-0">
                  <td className="py-1.5 font-mono">{atr}</td>
                  <td className="py-1.5 font-mono">−{s.stopTicks}t ({s.stopPoints.toFixed(2)})</td>
                  <td className="py-1.5 font-mono">+{s.t1Ticks}t / +{s.t2Ticks}t</td>
                  <td className="py-1.5 text-right font-mono">${s.mesRisk.toFixed(2)}</td>
                  {ACCOUNTS.map((a) => {
                    const c = cell(a.size, atr)
                    return (
                      <td key={a.size} className={`py-1.5 text-right font-mono ${c.skip ? 'text-red-300' : 'text-emerald-300'}`}>
                        {c.text}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* ES callout */}
      <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 flex items-start gap-3">
        <AlertTriangle className="h-5 w-5 text-amber-400 flex-shrink-0 mt-0.5" />
        <p className="text-sm text-amber-200 leading-relaxed">
          <span className="font-semibold">/ES only when the 5m ATR is {ATR_PLAN.esMaxAtr} or lower.</span>{' '}
          Same ATR stop, same budget. On the 25K and 50K one ES never fits behind an ATR stop, so they trade
          MES. 2+ contracts: half at TP1, the rest at TP2. No runners: the trail counts open profit.
        </p>
      </div>
    </section>
  )
}
