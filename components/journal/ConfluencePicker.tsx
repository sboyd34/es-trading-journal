'use client'

import { X } from 'lucide-react'
import { CONFLUENCE_TAGS } from '@/lib/trading-system'

interface ConfluencePickerProps {
  value: string[]
  onChange: (next: string[]) => void
}

// Multi-select dropdown for confluence. A setup alone is one reason; the
// confluence is the second (and third) reason, so the journal asks for it.
export default function ConfluencePicker({ value, onChange }: ConfluencePickerProps) {
  const remaining = CONFLUENCE_TAGS.filter((c) => !value.includes(c))
  return (
    <div className="space-y-2">
      <select
        value=""
        onChange={(e) => {
          if (e.target.value) onChange([...value, e.target.value])
        }}
        disabled={remaining.length === 0}
        className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
      >
        <option value="">{remaining.length === 0 ? 'All confluence added' : 'Add confluence...'}</option>
        {remaining.map((c) => (
          <option key={c} value={c}>{c}</option>
        ))}
      </select>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((c) => (
            <span
              key={c}
              className="inline-flex items-center gap-1 rounded-md border border-blue-500/60 bg-blue-500/15 px-2 py-0.5 text-xs font-medium text-blue-300"
            >
              {c}
              <button
                type="button"
                onClick={() => onChange(value.filter((v) => v !== c))}
                className="text-blue-300/70 hover:text-white"
                aria-label={`Remove ${c}`}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
