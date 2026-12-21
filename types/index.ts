export interface TradeNewsArticle {
  title: string
  source: string
  url: string
  publishedAt: string
  impact: 'HIGH' | 'MED' | 'STD'
}

export interface TradeAiNarrative {
  narrative: string
  what_went_right: string[]
  what_went_wrong: string[]
  key_lesson: string
  generated_at: string
}

export interface Trade {
  id: string
  user_id: string
  date: string
  entry_time: string
  exit_time: string
  direction: 'long' | 'short'
  quantity: number
  entry_price: number
  exit_price: number
  gross_pnl: number
  commission: number
  net_pnl: number
  mood: 'calm' | 'confident' | 'anxious' | 'FOMO' | 'revenge' | 'hesitant' | 'bored' | 'overconfident' | null
  grade: 'A' | 'B' | 'C' | 'F' | null
  setup_tag: string | null
  mae: number | null
  mfe: number | null
  mae_ticks: number | null
  mfe_ticks: number | null
  excursion_source: 'polygon_1min' | 'polygon_1min_edgebar' | null
  loss_type: 'straight_loss' | 'reversal_loss' | null
  excursion_status: 'pending' | 'complete' | 'failed' | 'no_data'
  stop_loss: number | null
  target: number | null
  atr_at_entry: number | null
  first_target_hit: boolean | null
  second_target_hit: boolean | null
  notes: string | null
  reflection: string | null
  tags: string[]
  instrument: string
  tradovate_order_id: string | null
  account_id: string | null
  news_articles: TradeNewsArticle[] | null
  entry_chart_url: string | null
  exit_chart_url: string | null
  trade_bias: 'Bull' | 'Bear' | 'Neutral' | null
  trade_setup: string | null
  trade_trigger: string | null
  trade_location: string | null
  trade_risk: string | null
  ai_narrative: TradeAiNarrative | null
  created_at: string
}

export interface DisciplineBreakdown {
  setup: number
  emotion: number
  prep: number
  grade: number
}

export interface DailySession {
  id: string
  user_id: string
  date: string
  pre_market_brief: PreMarketBrief | null
  end_of_day_summary: EndOfDaySummary | null
  pre_open_check: PreOpenCheck | null
  checklist_passed: boolean | null
  emotion_score: number | null
  notes: string | null
  created_at: string
  discipline_score: number | null
  discipline_breakdown: DisciplineBreakdown | null
}

export interface PreOpenCheck {
  rules_read: boolean
  bracket_loaded: boolean
  targets_written: boolean
  not_revenge_trading: boolean
  /** ISO 8601 timestamp; present only when all 4 boxes are true AND user clicked Save */
  saved_at?: string
}

// Briefs saved before 2026-12-08: seven prose fields. Still read for history.
export interface LegacyPreMarketBrief {
  market_condition: string
  location: string
  day_type_expectation: string
  key_levels: string
  if_then_plan: string
  what_not_to_do: string
  risk_level: string
}

export interface BriefLevel {
  price: string
  label: string
}

// Briefs from 2026-12-08 on: setup, a check of the lean against what has
// tested as edge, a level ladder, what to watch, and a one-line plan.
export interface PreMarketBriefV2 {
  version: 2
  setup: string
  lean_check: string
  levels_above: BriefLevel[]
  levels_below: BriefLevel[]
  watch: string[]
  not_reasons: string[]
  guardrails: string[]
  one_line: string
  // Confirming read on SPY. Optional: briefs saved before 2026-12-09 have none,
  // and the model sets it null when the report has no SPY section.
  spy?: BriefSpy | null
}

export interface BriefSpy {
  read: string
  levels_above: BriefLevel[]
  levels_below: BriefLevel[]
}

export type PreMarketBrief = LegacyPreMarketBrief | PreMarketBriefV2

export function isBriefV2(b: PreMarketBrief): b is PreMarketBriefV2 {
  return (b as PreMarketBriefV2).version === 2
}

export interface EndOfDaySummary {
  what_happened: string
  trades_review: string
  emotional_state: string
  mistakes: string
  wins: string
  lesson: string
  tomorrow_focus: string
}

export interface RiskRules {
  id: string
  user_id: string
  max_daily_loss: number
  max_trades: number
  max_consecutive_losses: number
  default_risk: number
}

export interface PlaybookSetup {
  id: string
  user_id: string
  name: string
  description: string
  entry_criteria: string
  exit_criteria: string
  tags: string[]
  created_at: string
}

export interface DashboardStats {
  totalPnL: number
  totalGrossPnL: number
  winRate: number
  totalTrades: number
  avgWin: number
  avgLoss: number
  profitFactor: number
  currentStreak: number
  todayPnL: number
  todayGrossPnL: number
}

export interface BacktestSession {
  id: string
  user_id: string
  date: string
  onh: number | null
  onl: number | null
  pdh: number | null
  pdl: number | null
  vwap: number | null
  bias: 'Bull' | 'Bear' | 'Neutral' | null
  notes: string | null
  created_at: string
}

export interface BacktestTrade {
  id: string
  user_id: string
  session_id: string | null
  date: string
  entry_time: string | null
  exit_time: string | null
  direction: 'long' | 'short'
  quantity: number
  entry_price: number
  exit_price: number
  instrument: string
  gross_pnl: number
  commission: number
  net_pnl: number
  stop_loss: number | null
  target: number | null
  mae: number | null
  mfe: number | null
  mood: string | null
  grade: 'A' | 'B' | 'C' | null
  setup_tag: string | null
  notes: string | null
  reflection: string | null
  tags: string[]
  trade_bias: 'Bull' | 'Bear' | 'Neutral' | null
  trade_setup: string | null
  trade_trigger: string | null
  trade_location: string | null
  trade_risk: string | null
  created_at: string
}

export interface ChecklistItem {
  id: string
  user_id: string
  label: string
  order_index: number
  created_at: string
}

export interface ApexAccount {
  id: string
  user_id: string
  name: string
  broker_account_id: string | null
  account_size: number
  mode: 'evaluation' | 'pa'
  drawdown_type: 'eod' | 'intraday'
  starting_balance: number
  current_balance: number
  todays_starting_balance: number
  highest_balance: number
  purchase_date: string | null
  created_at: string
  updated_at: string
}

export interface WeeklyReviewContent {
  summary: string
  system_compliance: {
    score: number
    wins: string[]
    violations: string[]
  }
  setup_breakdown: Array<{
    setup: string
    trades: number
    win_rate: number
    pnl: number
    key_insight: string
  }>
  emotional_trends: string
  discipline_trend?: {
    days: Array<{ date: string; score: number | null }>
    narrative: string
  }
  excursion_analysis?: {
    verdict: string
    focus: string | null
  } | null
  top_lessons: string[]
  next_week_focus: string[]
}

export interface WeeklyReview {
  id: string
  user_id: string
  week_start_date: string
  week_end_date: string
  review: WeeklyReviewContent
  trade_count: number
  total_pnl: number
  created_at: string
}

export interface BlindBacktestSession {
  id: string
  user_id: string
  setup_filter: string
  time_window_filter: string
  total_trades_planned: number
  trade_count?: number  // saved trades, from GET /api/blind-backtest/sessions
  wins: number
  losses: number
  scratches: number
  avg_r_multiple: number | null
  ai_session_note: string | null
  completed_at: string | null
  created_at: string
}

export interface BlindBacktestTrade {
  id: string
  user_id: string
  session_id: string | null
  historical_date: string
  instrument: string
  contract_type: string
  chart_cutoff_time: string
  trade_bias: string | null
  trade_setup: string | null
  trade_trigger: string | null
  trade_location: string | null
  trade_risk: string | null
  entry_price: number
  stop_price: number
  target_price: number
  direction: string
  confidence: number | null
  outcome: 'WIN' | 'LOSS' | 'SCRATCH' | null
  gross_pnl: number | null
  r_multiple: number | null
  mfe: number | null
  mae: number | null
  ai_grade: 'A' | 'B' | 'C' | null
  ai_feedback: string | null
  self_grade: 'A' | 'B' | 'C' | null
  mood: string | null
  notes: string | null
  reflection: string | null
  mistake_type:    string | null
  mistake_other:   string | null
  bars_held:       number | null
  entry_bar_index: number | null
  playback_mode:   'A' | 'B'
  chart_url: string | null
  created_at: string
}
