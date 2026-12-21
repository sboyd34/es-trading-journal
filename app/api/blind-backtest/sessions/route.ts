export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

// GET /api/blind-backtest/sessions — list all sessions for user
export async function GET() {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { data, error } = await supabase
      .from('blind_backtest_sessions')
      .select('*, blind_backtest_trades(outcome, r_multiple)')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(100)

    if (error) throw error

    // Stats come from the saved trades, not the counts written when a session
    // is completed, so an unfinished session shows its real record. Sessions
    // with no saved trade are left out (begun, then abandoned before a rep).
    type Row = { blind_backtest_trades: { outcome: string | null; r_multiple: number | null }[] | null }
    const sessions = (data ?? [])
      .map((row: Row & Record<string, unknown>) => {
        const { blind_backtest_trades: trades, ...session } = row
        const list = trades ?? []
        const rs = list.map((t) => t.r_multiple).filter((r): r is number => r != null)
        return {
          ...session,
          trade_count: list.length,
          wins:      list.filter((t) => t.outcome === 'WIN').length,
          losses:    list.filter((t) => t.outcome === 'LOSS').length,
          scratches: list.filter((t) => t.outcome === 'SCRATCH').length,
          avg_r_multiple: rs.length ? rs.reduce((a, r) => a + r, 0) / rs.length : null,
        }
      })
      .filter((s) => s.trade_count > 0)
      .slice(0, 20)

    return NextResponse.json({ sessions })
  } catch (err) {
    console.error('blind sessions GET error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST /api/blind-backtest/sessions — create a new session
export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const body = await request.json()
    const { setup_filter, time_window_filter, total_trades_planned } = body

    const { data, error } = await supabase
      .from('blind_backtest_sessions')
      .insert({
        user_id: user.id,
        setup_filter: setup_filter ?? 'All',
        time_window_filter: time_window_filter ?? 'All',
        total_trades_planned: total_trades_planned ?? 10,
      })
      .select()
      .single()

    if (error) throw error
    return NextResponse.json({ session: data })
  } catch (err) {
    console.error('blind sessions POST error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
