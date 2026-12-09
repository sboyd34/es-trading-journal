import { Activity, AlertTriangle, Ban, Eye, MapPin, Scale, Target } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { BriefLevel, PreMarketBriefV2 } from '@/types'

// Same card chrome as the page's BriefCard, so the new brief reads as part of
// the page rather than a different widget.
function Card({ label, icon, color, children }: {
  label: string
  icon: React.ReactNode
  color: string
  children: React.ReactNode
}) {
  return (
    <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-4">
      <div className={cn('flex items-center gap-2 mb-2', color)}>
        {icon}
        <span className="text-xs font-semibold uppercase tracking-wider">{label}</span>
      </div>
      {children}
    </div>
  )
}

function Bullets({ items, tone = 'text-gray-200' }: { items: string[]; tone?: string }) {
  return (
    <ul className={cn('space-y-1.5 text-sm leading-relaxed list-disc pl-4', tone)}>
      {items.map((item, i) => <li key={i}>{item}</li>)}
    </ul>
  )
}

function LevelColumn({ title, levels, color }: { title: string; levels: BriefLevel[]; color: string }) {
  return (
    <div>
      <p className={cn('text-xs font-semibold uppercase tracking-wider mb-1.5', color)}>{title}</p>
      {levels.length === 0 ? (
        <p className="text-sm text-gray-500">—</p>
      ) : (
        <table className="w-full text-sm">
          <tbody>
            {levels.map((l, i) => (
              <tr key={i} className="border-t border-gray-700/40 first:border-t-0">
                <td className="py-1 pr-3 text-gray-300">{l.label}</td>
                <td className="py-1 text-right font-mono text-gray-100 whitespace-nowrap">{l.price}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

export default function BriefV2View({ brief }: { brief: PreMarketBriefV2 }) {
  return (
    <div className="space-y-4">
      <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-emerald-400 mb-1">One line</p>
        <p className="text-base text-white leading-relaxed">{brief.one_line}</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card label="The Setup" icon={<MapPin className="h-4 w-4" />} color="text-purple-400">
          <p className="text-sm text-gray-200 leading-relaxed whitespace-pre-line">{brief.setup}</p>
        </Card>
        <Card label="Lean Check" icon={<Scale className="h-4 w-4" />} color="text-blue-400">
          <p className="text-sm text-gray-200 leading-relaxed whitespace-pre-line">{brief.lean_check}</p>
        </Card>
      </div>

      <Card label="Levels" icon={<Target className="h-4 w-4" />} color="text-orange-400">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <LevelColumn title="Above" levels={brief.levels_above} color="text-red-400" />
          <LevelColumn title="Below" levels={brief.levels_below} color="text-emerald-400" />
        </div>
      </Card>

      <Card label="What To Watch" icon={<Eye className="h-4 w-4" />} color="text-yellow-400">
        <Bullets items={brief.watch} />
      </Card>

      {brief.spy && (
        <Card label="SPY Check" icon={<Activity className="h-4 w-4" />} color="text-sky-400">
          <p className="text-sm text-gray-200 leading-relaxed whitespace-pre-line mb-3">{brief.spy.read}</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <LevelColumn title="Above" levels={brief.spy.levels_above} color="text-red-400" />
            <LevelColumn title="Below" levels={brief.spy.levels_below} color="text-emerald-400" />
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {brief.not_reasons.length > 0 && (
          <Card label="Not Reasons To Trade" icon={<Ban className="h-4 w-4" />} color="text-gray-400">
            <Bullets items={brief.not_reasons} tone="text-gray-400" />
          </Card>
        )}
        {brief.guardrails.length > 0 && (
          <Card label="Guardrails" icon={<AlertTriangle className="h-4 w-4" />} color="text-red-400">
            <Bullets items={brief.guardrails} />
          </Card>
        )}
      </div>
    </div>
  )
}
