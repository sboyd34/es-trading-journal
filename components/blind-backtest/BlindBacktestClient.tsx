'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import dynamic from 'next/dynamic'
import toast from 'react-hot-toast'
import { cn, formatCurrency } from '@/lib/utils'
import { createClient } from '@/lib/supabase/client'
import { SYSTEM_SETUPS } from '@/lib/trading-system'
import {
  PROP_SIZES, PropSize, PropAccount, newPropAccount, propRules, propContracts,
  applyPropTrade, propDayOver, propNewDay, drawdownFloor,
} from '@/lib/prop-replay'
import { BlindBacktestSession, BlindBacktestTrade } from '@/types'
import {
  Settings, Play, ChevronRight, Trophy, TrendingUp, TrendingDown,
  Minus, Brain, RefreshCw, Target, AlertCircle, Eye, Camera,
} from 'lucide-react'
import type { Candle } from './CandlestickChart'
import ImageUploadSlot from '@/components/ui/ImageUploadSlot'
import IndicatorToggleBar, { useIndicatorPrefs } from '@/components/charts/IndicatorToggleBar'
import PreTradeChecklist, { ChecklistValues, EMPTY_CHECKLIST } from './PreTradeChecklist'
import PlaybackControls, { PlaybackSpeed } from './PlaybackControls'
import MistakeSelector, { MistakeType } from './MistakeSelector'

const CHART_BUCKET = 'trade-charts'

const CandlestickChart = dynamic(() => import('./CandlestickChart'), { ssr: false })
const TradeReplayModal = dynamic(() => import('./TradeReplayModal'), { ssr: false })
const StatsView = dynamic(() => import('./StatsView'), { ssr: false })

// ── Types ─────────────────────────────────────────────────────────────────────

type Phase = 'home' | 'session-setup' | 'charting' | 'checklist' | 'playback' | 'reveal' | 'grading' | 'complete'
type HomeTab = 'overview' | 'stats'

interface SessionConfig {
  setupFilter: string
  timeWindowFilter: string
  tradeCount: number
  contractType: 'ES' | 'MES'
  prop: PropSize | null   // prop-account mode (an Apex eval); null = practice reps
}

interface ChartData {
  blindCandles: Candle[]
  fullCandles: Candle[]
  cutoffIndex: number
  cutoffTimeCT: string
  historicalDate: string
  ticker: string
  atr5: number | null // 5m ATR(14) at the cutoff, SPY points; null while warming up
}

interface TradeForm {
  bias: string
  setup: string
  trigger: string
  location: string
  risk: string
  entryPrice: string
  stopPrice: string
  targetPrice: string
  direction: string
  confidence: string
}

interface OutcomeData {
  outcome: 'WIN' | 'LOSS' | 'SCRATCH'
  exitPrice: number
  grossPnl: number
  rMultiple: number
  filled: boolean // false = the entry price never traded: 0R scratch
  mfe: number  // max favorable excursion, in price points (>= 0)
  mae: number  // max adverse excursion, in price points (>= 0)
}

interface AiGradeResult {
  grade: 'A' | 'B' | 'C'
  well: string
  improve: string
}

interface SessionStats {
  total: number
  wins: number
  losses: number
  scratches: number
  avgR: number | null
  bestR: number | null
  worstR: number | null
  bestTrade: BlindBacktestTrade | null
  worstTrade: BlindBacktestTrade | null
  grades: { A: number; B: number; C: number }
  selfGrades: { A: number; B: number; C: number }
  avgConfidence: number | null
}

interface AppStats {
  total: number
  wins: number
  losses: number
  scratches: number
  avgR: number | null
  bestR: number | null
  winRate: number
  grades: { A: number; B: number; C: number }
}

interface LocalSettings {
  contractType: 'ES' | 'MES'
  defaultTradeCount: number
}

const EMPTY_FORM: TradeForm = {
  bias: '', setup: '', trigger: '', location: '', risk: '',
  entryPrice: '', stopPrice: '', targetPrice: '', direction: '', confidence: '',
}

// The playbook (lib/trading-system.ts), so a playbook change reaches the replay
// too. 'No Setup' is for tagging live trades honestly; a practice rep needs one.
const SETUPS = SYSTEM_SETUPS.filter((s) => s !== 'No Setup')

// The chart is SPY (Polygon covers it; ES futures it doesn't), so prices are
// SPY points. ES trades at roughly 10x SPY, so dollars are shown ES-equivalent:
// SPY points x 10 x the contract's $/pt. An approximation (the ratio drifts
// around 10.0-10.2); R is exact and is what the stats rely on.
const SPY_TO_ES = 10
const dollarsPerSpyPoint = (contractType: string) => (contractType === 'MES' ? 5 : 50) * SPY_TO_ES

// Entry within 2 cents of the cutoff close is a market order, filled at the
// cutoff. Any other entry is a resting order: below the close it fills when a
// later bar trades down to it, above when a bar trades up to it. The fill price
// is always the entry itself (no credit for gapping through it).
const MARKET_TOLERANCE = 0.02
function findFillIndex(candles: Candle[], cutoffIdx: number, entry: number): number | null {
  const close = candles[cutoffIdx].c
  if (Math.abs(entry - close) <= MARKET_TOLERANCE) return cutoffIdx
  for (let i = cutoffIdx + 1; i < candles.length; i++) {
    if (entry < close ? candles[i].l <= entry : candles[i].h >= entry) return i
  }
  return null
}

const stopHitOn = (c: Candle, stop: number, dir: string) => (dir === 'long' ? c.l <= stop : c.h >= stop)
const targetHitOn = (c: Candle, target: number, dir: string) => (dir === 'long' ? c.h >= target : c.l <= target)

// The bar the trade resolves on: stop or target hit, else the last bar. A
// market fill starts on the bar after the cutoff. On a resting order's fill bar
// only the stop counts: which came first inside that bar is unknown, so assume
// the worse. A stop and target on the same bar is a loss (stop checked first).
function findResolveIndex(candles: Candle[], fillIdx: number | null, cutoffIdx: number,
  stop: number, target: number, dir: string): number {
  const last = candles.length - 1
  if (fillIdx === null) return last
  for (let i = fillIdx === cutoffIdx ? fillIdx + 1 : fillIdx; i <= last; i++) {
    if (stopHitOn(candles[i], stop, dir)) return i
    if (i > fillIdx && targetHitOn(candles[i], target, dir)) return i
  }
  return last
}
const TIME_WINDOWS = ['All', 'Pre-market', '8:30 open', '9:30', '10:00-11:00', '11:00-13:00', '13:00-14:30', '14:30-15:00', '15:00 close']
const MOODS = ['Calm', 'Focused', 'Hesitant', 'Impulsive', 'Anxious', 'Confident']

// ── Helpers ──────────────────────────────────────────────────────────────────

function loadSettings(): LocalSettings {
  if (typeof window === 'undefined') return { contractType: 'ES', defaultTradeCount: 10 }
  try {
    const s = localStorage.getItem('blindBacktestSettings')
    return s ? JSON.parse(s) : { contractType: 'ES', defaultTradeCount: 10 }
  } catch { return { contractType: 'ES', defaultTradeCount: 10 } }
}

function saveSettings(s: LocalSettings) {
  if (typeof window !== 'undefined') localStorage.setItem('blindBacktestSettings', JSON.stringify(s))
}

// Prop mode: the next decision point on the same day, 0-12 bars (up to an
// hour) after fromIdx and no later than 14:30 CT; null ends the day. Same
// HH:MM format the chart route matches its cutoff against.
const PROP_LAST_ENTRY_MIN = 14 * 60 + 30
function ctHHMM(tSec: number): string {
  return new Date(tSec * 1000).toLocaleTimeString('en-US', {
    timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit', hour12: false,
  })
}
function laterCutoff(candles: Candle[], fromIdx: number): string | null {
  const ok: number[] = []
  for (let i = Math.max(fromIdx, 6); i < candles.length && i <= fromIdx + 12; i++) {
    const [h, m] = ctHHMM(candles[i].t).split(':').map(Number)
    if (h * 60 + m <= PROP_LAST_ENTRY_MIN) ok.push(i)
  }
  return ok.length ? ctHHMM(candles[ok[Math.floor(Math.random() * ok.length)]].t) : null
}

function calculateOutcome(
  candles: Candle[],
  fillIdx: number | null,
  cutoffIdx: number,
  endIdx: number,
  entry: number,
  stop: number,
  target: number,
  dir: string,
  contractType: string,
): OutcomeData {
  if (fillIdx === null || fillIdx > endIdx) {
    return { outcome: 'SCRATCH', exitPrice: entry, grossPnl: 0, rMultiple: 0, mfe: 0, mae: 0, filled: false }
  }
  const pv = dollarsPerSpyPoint(contractType)
  const sign = dir === 'long' ? 1 : -1
  const riskPts = Math.abs(entry - stop)
  const result = (outcome: OutcomeData['outcome'], exitPrice: number, mfe: number, mae: number): OutcomeData => {
    const pts = sign * (exitPrice - entry)
    return { outcome, exitPrice, grossPnl: pts * pv, rMultiple: riskPts > 0 ? pts / riskPts : 0, mfe, mae, filled: true }
  }
  let mfe = 0
  let mae = 0
  for (let i = fillIdx === cutoffIdx ? fillIdx + 1 : fillIdx; i <= endIdx; i++) {
    const c = candles[i]
    mfe = Math.max(mfe, dir === 'long' ? c.h - entry : entry - c.l)
    mae = Math.max(mae, dir === 'long' ? entry - c.l : c.h - entry)
    if (stopHitOn(c, stop, dir)) return result('LOSS', stop, mfe, mae)
    if (i > fillIdx && targetHitOn(c, target, dir)) return result('WIN', target, mfe, mae)
  }
  return result('SCRATCH', candles[endIdx]?.c ?? entry, mfe, mae)
}

function gradeColor(g: string | null) {
  if (g === 'A') return 'text-emerald-400'
  if (g === 'B') return 'text-yellow-400'
  if (g === 'C') return 'text-red-400'
  return 'text-gray-500'
}

function gradeBg(g: string | null) {
  if (g === 'A') return 'bg-emerald-500/10 text-emerald-400'
  if (g === 'B') return 'bg-yellow-500/10 text-yellow-400'
  if (g === 'C') return 'bg-red-500/10 text-red-400'
  return 'bg-gray-700/50 text-gray-500'
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function BlindBacktestClient() {
  // Render only after mount — avoids hydration mismatches caused by
  // browser extensions injecting wrappers around SVG icons.
  const [mounted, setMounted] = useState(false)
  useEffect(() => { setMounted(true) }, [])

  const [indicatorPrefs, setIndicatorPrefs] = useIndicatorPrefs('blindBacktestIndicators')

  const [phase, setPhase] = useState<Phase>('home')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [localSettings, setLocalSettings] = useState<LocalSettings>(loadSettings)

  // Session management
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [config, setConfig] = useState<SessionConfig>({
    setupFilter: 'All',
    timeWindowFilter: 'All',
    tradeCount: localSettings.defaultTradeCount,
    contractType: localSettings.contractType,
    prop: null,
  })
  const [tradeIndex, setTradeIndex] = useState(0)
  const [sessionTrades, setSessionTrades] = useState<BlindBacktestTrade[]>([])
  const [savedTradeId, setSavedTradeId] = useState<string | null>(null)
  // Prop mode: the account, and the size locked in when the trade went live.
  const [propAccount, setPropAccount] = useState<PropAccount | null>(null)
  const [propTradeContracts, setPropTradeContracts] = useState(1)
  const [revealSaveFailed, setRevealSaveFailed] = useState(false)
  const revealSaveStarted = useRef(false)

  // Charting phase
  const [chartData, setChartData] = useState<ChartData | null>(null)
  const [chartLoading, setChartLoading] = useState(false)
  const [chartError, setChartError] = useState<string | null>(null)
  const [form, setForm] = useState<TradeForm>(EMPTY_FORM)

  // Reveal phase
  const [outcome, setOutcome] = useState<OutcomeData | null>(null)

  // Grading phase
  const [aiGrade, setAiGrade] = useState<AiGradeResult | null>(null)
  const [aiGrading, setAiGrading] = useState(false)
  const [aiGradeFailed, setAiGradeFailed] = useState(false)
  const [selfGrade, setSelfGrade] = useState<'A' | 'B' | 'C' | ''>('')
  const [gradeMood, setGradeMood] = useState('')
  const [gradeNotes, setGradeNotes] = useState('')
  const [gradeReflection, setGradeReflection] = useState('')
  const [gradeChartUrl, setGradeChartUrl] = useState<string | null>(null)
  const [gradeChartUploading, setGradeChartUploading] = useState(false)
  const [gradeChartRef, setGradeChartRef] = useState<string>(() =>
    typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}`
  )
  const [saving, setSaving] = useState(false)

  // Checklist phase — locked-in trade plan, source of truth from checklist forward
  const [checklist, setChecklist] = useState<ChecklistValues>(EMPTY_CHECKLIST)

  // Playback phase
  const [replayIndex, setReplayIndex] = useState(0)
  const [entryBarIndex, setEntryBarIndex] = useState(0)
  const [fillIdx, setFillIdx] = useState<number | null>(null)
  const [resolveIdx, setResolveIdx] = useState(0)
  const [playbackPlaying, setPlaybackPlaying] = useState(false)
  const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeed>(1)

  // Grading additions
  const [mistakeType, setMistakeType] = useState<MistakeType | ''>('')
  const [mistakeOther, setMistakeOther] = useState('')

  // Complete phase
  const [sessionNote, setSessionNote] = useState('')
  const [sessionNoteLoading, setSessionNoteLoading] = useState(false)

  // Home stats
  const [homeTab, setHomeTab] = useState<HomeTab>('overview')
  const [appStats, setAppStats] = useState<AppStats | null>(null)
  const [recentSessions, setRecentSessions] = useState<BlindBacktestSession[]>([])
  const [statsLoading, setStatsLoading] = useState(false)
  const [expandedSession, setExpandedSession] = useState<string | null>(null)
  const [expandedTrades, setExpandedTrades] = useState<BlindBacktestTrade[]>([])
  const [expandedLoading, setExpandedLoading] = useState(false)

  // Stats tab data (full trade list)
  const [allTrades, setAllTrades] = useState<BlindBacktestTrade[]>([])
  const [allTradesLoaded, setAllTradesLoaded] = useState(false)
  const [allTradesLoading, setAllTradesLoading] = useState(false)

  // Replay modal
  const [replayTrade, setReplayTrade] = useState<BlindBacktestTrade | null>(null)

  // ── Data loaders ─────────────────────────────────────────────────────────

  const loadHomeStats = useCallback(async () => {
    setStatsLoading(true)
    try {
      const [statsRes, sessRes] = await Promise.all([
        fetch('/api/blind-backtest/trades'),
        fetch('/api/blind-backtest/sessions'),
      ])
      const statsData = await statsRes.json()
      const sessData  = await sessRes.json()
      if (statsRes.ok) setAppStats(statsData)
      if (sessRes.ok) setRecentSessions(sessData.sessions ?? [])
    } finally {
      setStatsLoading(false)
    }
  }, [])

  useEffect(() => {
    loadHomeStats()
  }, [loadHomeStats])

  const loadAllTrades = useCallback(async () => {
    setAllTradesLoading(true)
    try {
      const res = await fetch('/api/blind-backtest/trades?detail=1')
      const data = await res.json()
      if (res.ok) {
        setAllTrades((data.trades ?? []) as BlindBacktestTrade[])
        setAllTradesLoaded(true)
      }
    } finally {
      setAllTradesLoading(false)
    }
  }, [])

  useEffect(() => {
    if (phase === 'home' && homeTab === 'stats' && !allTradesLoaded && !allTradesLoading) {
      loadAllTrades()
    }
  }, [phase, homeTab, allTradesLoaded, allTradesLoading, loadAllTrades])

  // With date + cutoff the route replays that day from that bar: prop mode
  // continues the same day after a trade instead of jumping to a new one.
  async function loadChart(at?: { date: string; cutoff: string }) {
    setChartLoading(true)
    setChartError(null)
    setChartData(null)
    try {
      const params = new URLSearchParams({ timeWindowFilter: config.timeWindowFilter })
      if (at) { params.set('date', at.date); params.set('cutoff', at.cutoff) }
      const res = await fetch(`/api/blind-backtest/chart?${params}`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to load chart')
      setChartData(data)
    } catch (err) {
      setChartError(err instanceof Error ? err.message : 'Failed to load chart')
    } finally {
      setChartLoading(false)
    }
  }

  // ── Session lifecycle ─────────────────────────────────────────────────────

  async function startSession() {
    try {
      const res = await fetch('/api/blind-backtest/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // Prop sessions are labelled in setup_filter (no schema change) and
          // have no planned count: they run until the eval passes or fails.
          setup_filter: config.prop ? `Prop ${config.prop / 1000}K` : config.setupFilter,
          time_window_filter: config.timeWindowFilter,
          total_trades_planned: config.prop ? 0 : config.tradeCount,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      setSessionId(data.session.id)
      setPropAccount(config.prop ? newPropAccount(config.prop) : null)
      setTradeIndex(0)
      setSessionTrades([])
      setSavedTradeId(null)
      setRevealSaveFailed(false)
      revealSaveStarted.current = false
      setPhase('charting')
      await loadChart()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to start session')
    }
  }

  // ── Trade submission (charting → reveal) ──────────────────────────────────

  const formValid = useMemo(() => {
    return Object.values(form).every((v) => v.trim() !== '')
  }, [form])

  // Prop mode: size from the plan budget; 0 contracts = the plan says skip.
  const propSizing = useMemo(() => {
    if (!config.prop) return null
    const stopPts = Math.abs(parseFloat(form.entryPrice) - parseFloat(form.stopPrice))
    if (!(stopPts > 0)) return null
    return { ...propContracts(config.prop, stopPts), budget: propRules(config.prop).budget }
  }, [config.prop, form.entryPrice, form.stopPrice])
  const propSkip = propSizing != null && propSizing.contracts === 0

  // ATR plan check (lib/apex-config.ts ATR_PLAN): stop 1x the 5m ATR, target
  // 2R. Same tolerance as the CLI gatekeeper (stop within 10% of the ATR).
  // Shown, not enforced — a rep off the plan is still worth recording.
  const atrPlanNotes = useMemo(() => {
    const atr = chartData?.atr5
    const entry = parseFloat(form.entryPrice), stop = parseFloat(form.stopPrice), target = parseFloat(form.targetPrice)
    const dir = form.direction
    if (!dir || [entry, stop, target].some((v) => !Number.isFinite(v))) return []
    const notes: string[] = []
    const sign = dir === 'long' ? 1 : -1
    if (sign * (entry - stop) <= 0 || sign * (target - entry) <= 0) notes.push('Stop or target is on the wrong side of the entry.')
    const risk = Math.abs(entry - stop)
    if (atr && risk > 0) {
      const k = risk / atr
      if (k < 0.9 || k > 1.1) notes.push(`Off plan: stop is ${k.toFixed(2)}x the 5m ATR (plan: 1x).`)
    }
    if (risk > 0) {
      const rr = Math.abs(target - entry) / risk
      if (rr < 1.95 || rr > 2.05) notes.push(`Off plan: target is ${rr.toFixed(2)}R (plan: 2R).`)
    }
    if (chartData) {
      const close = chartData.blindCandles[chartData.blindCandles.length - 1].c
      if (Math.abs(entry - close) > MARKET_TOLERANCE)
        notes.push(`Entry is ${Math.abs(entry - close).toFixed(2)} ${entry < close ? 'below' : 'above'} the last close (${close.toFixed(2)}): a resting order that fills only if price trades there.`)
    }
    return notes
  }, [chartData, form.entryPrice, form.stopPrice, form.targetPrice, form.direction])

  // Fill stop and target from the entry: 1x the 5m ATR rounded up to the cent, 2R.
  const fillAtrBracket = useCallback(() => {
    const atr = chartData?.atr5
    const entry = parseFloat(form.entryPrice)
    if (!atr || !Number.isFinite(entry) || (form.direction !== 'long' && form.direction !== 'short')) {
      toast.error('Set the entry price and direction first')
      return
    }
    const risk = Math.ceil(atr * 100 - 1e-9) / 100
    const sign = form.direction === 'long' ? 1 : -1
    setForm((f) => ({ ...f, stopPrice: (entry - sign * risk).toFixed(2), targetPrice: (entry + sign * 2 * risk).toFixed(2) }))
  }, [chartData, form.entryPrice, form.direction])

  // Charting → checklist (lock in plan candidate, surface explicit pillar gate)
  const goToChecklist = useCallback(() => {
    if (!formValid || propSkip) return
    setChecklist({
      bias: form.bias,
      setup: form.setup,
      trigger: form.trigger,
      location: form.location,
      entryPrice: form.entryPrice,
      stopPrice: form.stopPrice,
      targetPrice: form.targetPrice,
      direction: (form.direction === 'long' || form.direction === 'short') ? form.direction : '',
      confidence: form.confidence,
    })
    setPhase('checklist')
  }, [form, formValid, propSkip])

  // Checklist → playback (trade goes live)
  const handleStartPlayback = useCallback(() => {
    if (!chartData) return
    const startIdx = chartData.cutoffIndex
    const fill = findFillIndex(chartData.fullCandles, startIdx, parseFloat(checklist.entryPrice))
    setFillIdx(fill)
    setResolveIdx(findResolveIndex(chartData.fullCandles, fill, startIdx,
      parseFloat(checklist.stopPrice), parseFloat(checklist.targetPrice), checklist.direction))
    setEntryBarIndex(startIdx)
    setReplayIndex(startIdx)
    setPropTradeContracts(config.prop
      ? propContracts(config.prop, Math.abs(parseFloat(checklist.entryPrice) - parseFloat(checklist.stopPrice))).contracts
      : 1)
    setPlaybackPlaying(true)
    setPhase('playback')
  }, [chartData, checklist, config.prop])

  // Reveal a result. In prop mode the P&L is sized and the trade is applied
  // to the account; an entry that never filled is no trade.
  const showOutcome = useCallback((result: OutcomeData) => {
    if (config.prop && propAccount) {
      const scaled = { ...result, grossPnl: result.grossPnl * propTradeContracts }
      setOutcome(scaled)
      if (result.filled) {
        setPropAccount(applyPropTrade(propAccount, {
          pnl: scaled.grossPnl, mfePts: result.mfe, maePts: result.mae,
          contracts: propTradeContracts, outcome: result.outcome,
        }))
      }
    } else {
      setOutcome(result)
    }
    setPhase('reveal')
  }, [config.prop, propAccount, propTradeContracts])

  // Playback → reveal: compute outcome, transition (AI grade is on request)
  const resolveAndReveal = useCallback((finalBarIndex: number) => {
    if (!chartData) return
    setPlaybackPlaying(false)
    const entry  = parseFloat(checklist.entryPrice)
    const stop   = parseFloat(checklist.stopPrice)
    const target = parseFloat(checklist.targetPrice)
    const result = calculateOutcome(chartData.fullCandles, fillIdx, entryBarIndex, finalBarIndex,
      entry, stop, target, checklist.direction, config.contractType)
    showOutcome(result)
  }, [chartData, entryBarIndex, fillIdx, checklist, config.contractType, showOutcome])

  // AI grade on request only: each call is a paid Claude API request, so a
  // session of reps no longer bills one per trade whether or not it's read.
  const requestAiGrade = useCallback(() => {
    if (!outcome || aiGrading) return
    setAiGrading(true)
    setAiGradeFailed(false)
    fetch('/api/claude/blind-grade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        trade_bias: checklist.bias,
        trade_setup: checklist.setup,
        trade_trigger: checklist.trigger,
        trade_location: checklist.location,
        trade_risk: form.risk,
        entry_price: parseFloat(checklist.entryPrice),
        stop_price: parseFloat(checklist.stopPrice),
        target_price: parseFloat(checklist.targetPrice),
        direction: checklist.direction,
        confidence: parseInt(checklist.confidence),
        outcome: outcome.outcome,
      }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d.grade) setAiGrade({ grade: d.grade, well: d.well, improve: d.improve })
        else setAiGradeFailed(true)
      })
      .catch(() => setAiGradeFailed(true))
      .finally(() => setAiGrading(false))
  }, [outcome, aiGrading, checklist, form.risk])

  // Bail mid-playback — a filled trade is a SCRATCH at the current bar's close;
  // bailing before the entry fills is a 0R no-fill.
  const handleBail = useCallback(() => {
    if (!chartData) return
    setPlaybackPlaying(false)
    showOutcome(calculateOutcome(chartData.fullCandles, fillIdx, entryBarIndex, replayIndex,
      parseFloat(checklist.entryPrice), parseFloat(checklist.stopPrice), parseFloat(checklist.targetPrice),
      checklist.direction, config.contractType))
  }, [chartData, fillIdx, entryBarIndex, replayIndex, checklist, config.contractType, showOutcome])

  // Manual step — advance exactly one bar; auto-resolve if it triggers stop/target/end
  const handleStep = useCallback(() => {
    if (!chartData) return
    setReplayIndex((prev) => {
      const next = Math.min(prev + 1, chartData.fullCandles.length - 1)
      if (next >= resolveIdx) {
        window.setTimeout(() => resolveAndReveal(next), 0)
      }
      return next
    })
  }, [chartData, resolveIdx, resolveAndReveal])

  // Playback loop — advances replayIndex while playing, halts on stop/target/end
  useEffect(() => {
    if (phase !== 'playback' || !playbackPlaying || !chartData) return

    const intervalMs = 1000 / playbackSpeed
    const id = window.setInterval(() => {
      setReplayIndex((prev) => {
        const next = prev + 1
        if (next >= chartData.fullCandles.length) {
          window.setTimeout(() => resolveAndReveal(chartData.fullCandles.length - 1), 0)
          return chartData.fullCandles.length - 1
        }
        if (next >= resolveIdx) {
          window.setTimeout(() => resolveAndReveal(next), 0)
        }
        return next
      })
    }, intervalMs)

    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, playbackPlaying, playbackSpeed, chartData, resolveIdx])

  // ── Save trade + advance (grading → charting or complete) ─────────────────

  // The trade is saved the moment its result is final (the reveal), so a rep
  // survives leaving or reloading before the grade screen. Before this, the
  // only write was "Save & Next", and no practice trade was ever saved.
  const saveTradeCore = useCallback(async (): Promise<BlindBacktestTrade> => {
    if (!chartData || !outcome || !sessionId) throw new Error('Nothing to save')
    const entry = parseFloat(form.entryPrice)
    const stop  = parseFloat(form.stopPrice)
    const target = parseFloat(form.targetPrice)
    const res = await fetch('/api/blind-backtest/trades', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id:        sessionId,
        historical_date:   chartData.historicalDate,
        instrument:        config.contractType,
        contract_type:     config.contractType,
        chart_cutoff_time: chartData.cutoffTimeCT,
        trade_bias:        form.bias,
        trade_setup:       form.setup,
        trade_trigger:     form.trigger,
        trade_location:    form.location,
        trade_risk:        form.risk,
        entry_price:       entry,
        stop_price:        stop,
        target_price:      target,
        direction:         form.direction,
        confidence:        parseInt(form.confidence),
        outcome:           outcome.outcome,
        gross_pnl:         outcome.grossPnl,
        r_multiple:        outcome.rMultiple,
        mfe:               outcome.mfe,
        mae:               outcome.mae,
        bars_held:         replayIndex - entryBarIndex,
        entry_bar_index:   entryBarIndex,
        playback_mode:     'B',
      }),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error ?? 'Save failed')
    const trade = data.trade as BlindBacktestTrade
    setSavedTradeId(trade.id)
    setSessionTrades((prev) => [...prev, trade])
    return trade
  }, [chartData, outcome, sessionId, form, config.contractType, replayIndex, entryBarIndex])

  useEffect(() => {
    if (phase !== 'reveal' || !outcome || revealSaveStarted.current) return
    revealSaveStarted.current = true
    setRevealSaveFailed(false)
    saveTradeCore().catch(() => setRevealSaveFailed(true))
  }, [phase, outcome, saveTradeCore])

  // ── Grade screen: add the grading to the saved trade, then advance ────────

  async function handleSaveAndNext() {
    if (!chartData || !outcome || !sessionId) return
    setSaving(true)
    try {
      // If the save at the reveal failed, make it now.
      const id = savedTradeId ?? (await saveTradeCore()).id
      const res = await fetch(`/api/blind-backtest/trades/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ai_grade:      aiGrade?.grade ?? null,
          ai_feedback:   aiGrade ? `${aiGrade.well} ${aiGrade.improve}` : null,
          self_grade:    selfGrade || null,
          mood:          gradeMood || null,
          notes:         gradeNotes || null,
          reflection:    gradeReflection || null,
          chart_url:     gradeChartUrl ? gradeChartUrl.split('?')[0] : null,
          mistake_type:  mistakeType || null,
          mistake_other: mistakeType === 'Other' ? (mistakeOther || null) : null,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)

      const graded = data.trade as BlindBacktestTrade
      const others = sessionTrades.filter((t) => t.id !== graded.id)
      const newTrades = [...others, graded]
      setSessionTrades(newTrades)

      if (config.prop) {
        await propAdvance(newTrades, replayIndex + 1)
        return
      }

      const nextIndex = tradeIndex + 1
      if (nextIndex >= config.tradeCount) {
        // Session complete
        await finalizeSession(newTrades)
      } else {
        // Next trade
        setTradeIndex(nextIndex)
        resetForNextTrade()
        setPhase('charting')
        await loadChart()
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  // Prop mode: after a trade (fromIdx = the bar after the exit), a skip
  // (fromIdx = a few bars on) or End day (fromIdx = null). Stays on the same
  // day while the plan allows, else starts a new day; ends the session when
  // the eval passes or fails.
  async function propAdvance(trades: BlindBacktestTrade[], fromIdx: number | null) {
    if (!propAccount || !chartData) return
    if (propAccount.status !== 'active') { await finalizeSession(trades); return }
    const date = chartData.historicalDate
    const cutoff = fromIdx != null && !propDayOver(propAccount) ? laterCutoff(chartData.fullCandles, fromIdx) : null
    resetForNextTrade()
    setPhase('charting')
    if (cutoff) { await loadChart({ date, cutoff }); return }
    const next = propNewDay(propAccount)
    setPropAccount(next)
    if (next.status === 'passed') { await finalizeSession(trades); return }
    await loadChart()
  }

  function resetForNextTrade() {
    setForm(EMPTY_FORM)
    setSavedTradeId(null)
    setRevealSaveFailed(false)
    revealSaveStarted.current = false
    setOutcome(null)
    setAiGrade(null)
    setAiGradeFailed(false)
    setAiGrading(false)
    setSelfGrade('')
    setGradeMood('')
    setGradeNotes('')
    setGradeReflection('')
    setGradeChartUrl(null)
    setGradeChartUploading(false)
    setGradeChartRef(
      typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}`
    )
    setChartData(null)
    setChecklist(EMPTY_CHECKLIST)
    setReplayIndex(0)
    setEntryBarIndex(0)
    setPlaybackPlaying(false)
    setPlaybackSpeed(1)
    setMistakeType('')
    setMistakeOther('')
  }

  // ── Grading chart upload ─────────────────────────────────────────────────

  async function handleGradeChartUpload(file: File) {
    if (file.size > 10 * 1024 * 1024) {
      toast.error('Image must be under 10 MB')
      return
    }
    setGradeChartUploading(true)
    try {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) {
        toast.error('Not signed in')
        return
      }
      const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg'
      const path = `${user.id}/blind/${gradeChartRef}/chart.${ext}`
      const { error: upErr } = await supabase.storage
        .from(CHART_BUCKET)
        .upload(path, file, { upsert: true, contentType: file.type })
      if (upErr) throw upErr
      const { data } = supabase.storage.from(CHART_BUCKET).getPublicUrl(path)
      setGradeChartUrl(`${data.publicUrl}?t=${Date.now()}`)
      toast.success('Chart uploaded')
    } catch (err) {
      toast.error('Upload failed: ' + (err instanceof Error ? err.message : 'Unknown error'))
    } finally {
      setGradeChartUploading(false)
    }
  }

  async function handleGradeChartRemove() {
    if (!gradeChartUrl) return
    const supabase = createClient()
    const storagePath = gradeChartUrl.split(`/${CHART_BUCKET}/`)[1]?.split('?')[0]
    if (storagePath) {
      await supabase.storage.from(CHART_BUCKET).remove([storagePath])
    }
    setGradeChartUrl(null)
    toast.success('Chart removed')
  }

  async function finalizeSession(trades: BlindBacktestTrade[]) {
    // Compute summary stats
    const wins = trades.filter((t) => t.outcome === 'WIN').length
    const losses = trades.filter((t) => t.outcome === 'LOSS').length
    const scratches = trades.filter((t) => t.outcome === 'SCRATCH').length
    const rVals = trades.map((t) => t.r_multiple).filter((r): r is number => r != null)
    const avgR = rVals.length ? rVals.reduce((s, r) => s + r, 0) / rVals.length : null

    // Get AI session note
    setSessionNoteLoading(true)
    try {
      const noteRes = await fetch('/api/claude/blind-session-note', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trades: trades.map((t) => ({
            trade_setup: t.trade_setup,
            trade_trigger: t.trade_trigger,
            trade_risk: t.trade_risk,
            outcome: t.outcome,
            r_multiple: t.r_multiple,
            ai_grade: t.ai_grade,
            self_grade: t.self_grade,
            confidence: t.confidence,
          })),
        }),
      })
      const noteData = await noteRes.json()
      if (noteData.note) setSessionNote(noteData.note)

      // Update session record
      await fetch(`/api/blind-backtest/sessions/${sessionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          wins, losses, scratches,
          avg_r_multiple: avgR,
          ai_session_note: noteData.note ?? null,
        }),
      })
    } finally {
      setSessionNoteLoading(false)
    }

    setPhase('complete')
  }

  // ── Session stats (for complete screen) ──────────────────────────────────

  const sessionStats = useMemo<SessionStats>(() => {
    const total = sessionTrades.length
    const wins  = sessionTrades.filter((t) => t.outcome === 'WIN').length
    const losses = sessionTrades.filter((t) => t.outcome === 'LOSS').length
    const scratches = sessionTrades.filter((t) => t.outcome === 'SCRATCH').length
    const rVals = sessionTrades.map((t) => t.r_multiple).filter((r): r is number => r != null)
    const avgR  = rVals.length ? rVals.reduce((s, r) => s + r, 0) / rVals.length : null
    const bestR = rVals.length ? Math.max(...rVals) : null
    const worstR = rVals.length ? Math.min(...rVals) : null
    const sorted = [...sessionTrades].sort((a, b) => (b.r_multiple ?? 0) - (a.r_multiple ?? 0))
    const grades = { A: 0, B: 0, C: 0 }
    const selfGrades = { A: 0, B: 0, C: 0 }
    const confVals: number[] = []
    for (const t of sessionTrades) {
      if (t.ai_grade === 'A') grades.A++
      else if (t.ai_grade === 'B') grades.B++
      else if (t.ai_grade === 'C') grades.C++
      if (t.self_grade === 'A') selfGrades.A++
      else if (t.self_grade === 'B') selfGrades.B++
      else if (t.self_grade === 'C') selfGrades.C++
      if (t.confidence) confVals.push(t.confidence)
    }
    const avgConfidence = confVals.length ? confVals.reduce((s, c) => s + c, 0) / confVals.length : null
    return {
      total, wins, losses, scratches, avgR, bestR, worstR,
      bestTrade: sorted[0] ?? null,
      worstTrade: sorted[sorted.length - 1] ?? null,
      grades, selfGrades, avgConfidence,
    }
  }, [sessionTrades])

  // ── Expand session detail on home ─────────────────────────────────────────

  async function toggleSessionExpand(id: string) {
    if (expandedSession === id) {
      setExpandedSession(null)
      return
    }
    setExpandedSession(id)
    setExpandedLoading(true)
    try {
      const res = await fetch(`/api/blind-backtest/sessions/${id}`)
      const data = await res.json()
      setExpandedTrades(data.trades ?? [])
    } finally {
      setExpandedLoading(false)
    }
  }

  // ── Settings update ───────────────────────────────────────────────────────

  function updateSettings(updates: Partial<LocalSettings>) {
    const next = { ...localSettings, ...updates }
    setLocalSettings(next)
    saveSettings(next)
    setConfig((c) => ({
      ...c,
      contractType:    next.contractType,
      tradeCount:      next.defaultTradeCount,
    }))
  }

  // ── Render helpers ────────────────────────────────────────────────────────

  function ProgressBar() {
    if (config.prop && propAccount && (phase === 'charting' || phase === 'reveal' || phase === 'grading')) {
      const r = propRules(propAccount.size)
      const a = propAccount
      return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-400 bg-gray-800/50 border border-gray-700/50 rounded-lg px-3 py-2">
          <span className="font-semibold text-white">{a.size / 1000}K eval</span>
          <span>Balance <span className={cn('font-mono font-semibold', a.balance >= a.size ? 'text-emerald-400' : 'text-red-400')}>{formatCurrency(a.balance)}</span></span>
          <span>Drawdown floor <span className="font-mono text-gray-200">{formatCurrency(drawdownFloor(a))}</span></span>
          <span>Target <span className="font-mono text-gray-200">{formatCurrency(r.target)}</span></span>
          <span>Day {a.daysTraded + 1}{r.minDays > 0 && ` (min ${r.minDays})`}: <span className={cn('font-mono', a.day.pnl >= 0 ? 'text-emerald-400' : 'text-red-400')}>{formatCurrency(a.day.pnl)}</span> · {a.day.trades}/{r.maxTrades} trades · {a.day.losers} losers</span>
        </div>
      )
    }
    if (phase === 'charting' || phase === 'reveal' || phase === 'grading') {
      return (
        <div className="flex items-center gap-2 text-sm text-gray-400">
          <span className="font-semibold text-white">Trade {tradeIndex + 1}</span>
          <span>of {config.tradeCount}</span>
          <div className="flex-1 h-1.5 bg-gray-700 rounded-full ml-2">
            <div
              className="h-full bg-blue-500 rounded-full transition-all"
              style={{ width: `${((tradeIndex + 1) / config.tradeCount) * 100}%` }}
            />
          </div>
        </div>
      )
    }
    return null
  }

  // Block render until mounted (prevents extension-induced hydration mismatch)
  if (!mounted) {
    return <div className="bg-gray-800/30 border border-gray-700/30 rounded-xl p-8 text-center text-sm text-gray-500">Loading…</div>
  }

  // ── PHASE: home ───────────────────────────────────────────────────────────

  if (phase === 'home') {
    return (
      <div className="space-y-6">
        {/* Header row */}
        <div className="flex items-start justify-between">
          <div>
            <p className="text-xs font-medium text-blue-400 tracking-widest uppercase mb-1">Blind Backtest Engine</p>
            <p className="text-sm text-gray-400 italic">
              &ldquo;Slow Is Steady; Steady Is Fast&rdquo;
            </p>
          </div>
          <button
            onClick={() => setSettingsOpen((o) => !o)}
            className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-gray-700/50 transition"
            title="Settings"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>

        {/* Settings panel */}
        {settingsOpen && (
          <div className="bg-gray-800/60 border border-gray-700/50 rounded-xl p-4 space-y-3">
            <h3 className="text-sm font-semibold text-gray-200">Settings</h3>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-gray-400 mb-1">Contract Type</label>
                <select
                  value={localSettings.contractType}
                  onChange={(e) => updateSettings({ contractType: e.target.value as 'ES' | 'MES' })}
                  className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white"
                >
                  <option value="ES">ES ($50/point)</option>
                  <option value="MES">MES ($5/point)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-gray-400 mb-1">Default trades/session</label>
                <select
                  value={localSettings.defaultTradeCount}
                  onChange={(e) => updateSettings({ defaultTradeCount: parseInt(e.target.value) })}
                  className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white"
                >
                  {[5, 10, 15, 20].map((n) => <option key={n} value={n}>{n} trades</option>)}
                </select>
              </div>
            </div>
          </div>
        )}

        {/* Overview / Stats tabs */}
        <div className="flex gap-1 bg-gray-800/50 border border-gray-700/50 rounded-xl p-1 w-fit">
          <button onClick={() => setHomeTab('overview')}
            className={cn('px-4 py-1.5 rounded-lg text-xs font-semibold transition',
              homeTab === 'overview' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white')}>
            Overview
          </button>
          <button onClick={() => setHomeTab('stats')}
            className={cn('px-4 py-1.5 rounded-lg text-xs font-semibold transition',
              homeTab === 'stats' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white')}>
            Stats
          </button>
        </div>

        {homeTab === 'stats' ? (
          <StatsView trades={allTrades} loading={allTradesLoading && !allTradesLoaded} />
        ) : (
        <>
        {/* Stats strip */}
        {statsLoading ? (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-4 animate-pulse h-16" />
            ))}
          </div>
        ) : appStats && appStats.total > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {[
              { label: 'Total Trades', value: appStats.total.toString(), color: 'text-white' },
              { label: 'Win Rate', value: `${appStats.winRate.toFixed(1)}%`, color: appStats.winRate >= 50 ? 'text-emerald-400' : 'text-yellow-400' },
              { label: 'Avg R', value: appStats.avgR != null ? `${appStats.avgR > 0 ? '+' : ''}${appStats.avgR.toFixed(2)}R` : '—', color: appStats.avgR != null && appStats.avgR >= 0 ? 'text-emerald-400' : 'text-red-400' },
              { label: 'Best R', value: appStats.bestR != null ? `+${appStats.bestR.toFixed(2)}R` : '—', color: 'text-emerald-400' },
              { label: 'AI Grades', value: `${appStats.grades.A}A · ${appStats.grades.B}B · ${appStats.grades.C}C`, color: 'text-gray-300' },
            ].map(({ label, value, color }) => (
              <div key={label} className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-4">
                <p className="text-xs text-gray-500 mb-1">{label}</p>
                <p className={cn('text-lg font-bold', color)}>{value}</p>
              </div>
            ))}
          </div>
        ) : (
          <div className="bg-gray-800/30 border border-gray-700/30 rounded-xl p-4 text-center text-sm text-gray-500">
            No backtest history yet. Start your first session below.
          </div>
        )}

        {/* Start button */}
        <button
          onClick={() => setPhase('session-setup')}
          className="w-full py-4 bg-blue-600 hover:bg-blue-500 text-white font-bold text-lg rounded-xl transition flex items-center justify-center gap-3 shadow-lg shadow-blue-900/30"
        >
          <Play className="h-5 w-5 fill-white" />
          Start Backtest Session
        </button>

        {/* Recent sessions */}
        {recentSessions.length > 0 && (
          <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-700/50">
              <h3 className="text-sm font-semibold text-gray-200">Recent Sessions</h3>
            </div>
            {recentSessions.map((s) => {
              const winRate = s.wins + s.losses + s.scratches > 0
                ? (s.wins / (s.wins + s.losses + s.scratches)) * 100 : 0
              return (
                <div key={s.id}>
                  <button
                    onClick={() => toggleSessionExpand(s.id)}
                    className="w-full px-5 py-3 flex items-center justify-between hover:bg-gray-700/20 transition border-b border-gray-700/30"
                  >
                    <div className="text-left">
                      <p className="text-sm text-gray-200">
                        {new Date(s.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                        <span className="ml-2 text-xs text-gray-500">{s.total_trades_planned > 0 ? `${s.trade_count ?? 0} of ${s.total_trades_planned}` : s.trade_count ?? 0} trades · {s.setup_filter}</span>
                      </p>
                    </div>
                    <div className="flex items-center gap-4 text-xs">
                      <span className={cn('font-semibold', winRate >= 50 ? 'text-emerald-400' : 'text-yellow-400')}>
                        {winRate.toFixed(0)}% W
                      </span>
                      {s.avg_r_multiple != null && (
                        <span className={cn('font-semibold', s.avg_r_multiple >= 0 ? 'text-emerald-400' : 'text-red-400')}>
                          {s.avg_r_multiple > 0 ? '+' : ''}{s.avg_r_multiple.toFixed(2)}R
                        </span>
                      )}
                      <ChevronRight className={cn('h-4 w-4 text-gray-600 transition-transform', expandedSession === s.id && 'rotate-90')} />
                    </div>
                  </button>
                  {expandedSession === s.id && (
                    <div className="bg-gray-900/30 px-5 py-3 border-b border-gray-700/30">
                      {expandedLoading ? (
                        <p className="text-xs text-gray-500 py-2">Loading…</p>
                      ) : (
                        <>
                          {s.ai_session_note && (
                            <p className="text-xs text-blue-400/80 italic mb-3 leading-relaxed">{s.ai_session_note}</p>
                          )}
                          <div className="space-y-0.5">
                            {expandedTrades.map((t, i) => (
                              <button
                                key={t.id}
                                onClick={() => setReplayTrade(t)}
                                className="w-full group flex items-center gap-2 text-xs py-1.5 px-2 -mx-2 rounded hover:bg-gray-800/60 transition text-left"
                                title="Click to replay this trade"
                              >
                                <span className="text-gray-600 w-4">{i + 1}</span>
                                <span className={cn('font-semibold w-10',
                                  t.outcome === 'WIN' ? 'text-emerald-400' :
                                  t.outcome === 'LOSS' ? 'text-red-400' : 'text-gray-400')}>
                                  {t.outcome}
                                </span>
                                <span className="text-gray-500">{t.trade_setup ?? '—'}</span>
                                {t.r_multiple != null && (
                                  <span className={cn('ml-auto font-mono', t.r_multiple >= 0 ? 'text-emerald-400' : 'text-red-400')}>
                                    {t.r_multiple > 0 ? '+' : ''}{t.r_multiple.toFixed(2)}R
                                  </span>
                                )}
                                {t.ai_grade && (
                                  <span className={cn('px-1 rounded text-xs font-bold', gradeBg(t.ai_grade))}>
                                    {t.ai_grade}
                                  </span>
                                )}
                                <Eye className="h-3 w-3 text-gray-700 group-hover:text-blue-400 transition" />
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
        </>
        )}

        <TradeReplayModal
          trade={replayTrade}
          open={replayTrade !== null}
          onClose={() => setReplayTrade(null)}
          onUpdated={(updated) => {
            setReplayTrade(updated)
            setExpandedTrades((ts) => ts.map((t) => (t.id === updated.id ? updated : t)))
            setAllTrades((ts) => ts.map((t) => (t.id === updated.id ? updated : t)))
          }}
        />
      </div>
    )
  }

  // ── PHASE: session-setup ──────────────────────────────────────────────────

  if (phase === 'session-setup') {
    return (
      <div className="space-y-6 max-w-xl mx-auto">
        <div>
          <h2 className="text-lg font-bold text-white">Configure Session</h2>
          <p className="text-sm text-gray-400 mt-1">Set your filters, then click Begin.</p>
        </div>

        <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">Setup Filter (optional)</label>
            <div className="flex flex-wrap gap-2">
              {['All', ...SETUPS].map((s) => (
                <button
                  key={s}
                  onClick={() => setConfig((c) => ({ ...c, setupFilter: s }))}
                  className={cn('px-3 py-1.5 rounded-lg text-xs font-medium transition',
                    config.setupFilter === s ? 'bg-blue-600 text-white' : 'bg-gray-700/60 text-gray-300 hover:bg-gray-700')}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">Time Window Filter (cutoff zone)</label>
            <div className="flex flex-wrap gap-2">
              {TIME_WINDOWS.map((w) => (
                <button
                  key={w}
                  onClick={() => setConfig((c) => ({ ...c, timeWindowFilter: w }))}
                  className={cn('px-3 py-1.5 rounded-lg text-xs font-medium transition',
                    config.timeWindowFilter === w ? 'bg-blue-600 text-white' : 'bg-gray-700/60 text-gray-300 hover:bg-gray-700')}
                >
                  {w}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">Mode</label>
            <div className="flex flex-wrap gap-2">
              {([null, ...PROP_SIZES] as (PropSize | null)[]).map((m) => (
                <button
                  key={m ?? 'reps'}
                  onClick={() => setConfig((c) => ({ ...c, prop: m, contractType: m ? 'MES' : c.contractType }))}
                  className={cn('px-3 py-1.5 rounded-lg text-xs font-medium transition',
                    config.prop === m ? 'bg-blue-600 text-white' : 'bg-gray-700/60 text-gray-300 hover:bg-gray-700')}
                >
                  {m ? `Prop eval ${m / 1000}K` : 'Practice reps'}
                </button>
              ))}
            </div>
            {config.prop && (
              <p className="text-xs text-gray-500 mt-1.5">
                MES, sized to the plan budget. Up to {propRules(config.prop).maxTrades} trades a day on the same replayed day;
                daily stop ${propRules(config.prop).dailyStop}, target ${propRules(config.prop).dailyTarget};
                passes at {formatCurrency(propRules(config.prop).target)}, fails at the {formatCurrency(propRules(config.prop).trailingDrawdown)} trailing drawdown.
              </p>
            )}
          </div>

          {!config.prop && (<>
          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">Number of Trades</label>
            <div className="flex gap-2">
              {[5, 10, 15, 20].map((n) => (
                <button
                  key={n}
                  onClick={() => setConfig((c) => ({ ...c, tradeCount: n }))}
                  className={cn('w-16 py-2 rounded-lg text-sm font-semibold transition',
                    config.tradeCount === n ? 'bg-blue-600 text-white' : 'bg-gray-700/60 text-gray-300 hover:bg-gray-700')}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">Contract</label>
            <div className="flex gap-2">
              {(['ES', 'MES'] as const).map((ct) => (
                <button
                  key={ct}
                  onClick={() => setConfig((c) => ({ ...c, contractType: ct }))}
                  className={cn('px-4 py-2 rounded-lg text-sm font-semibold transition',
                    config.contractType === ct ? 'bg-blue-600 text-white' : 'bg-gray-700/60 text-gray-300 hover:bg-gray-700')}
                >
                  {ct} ({ct === 'ES' ? '$50/pt' : '$5/pt'})
                </button>
              ))}
            </div>
          </div>
          </>)}
        </div>

        <div className="flex gap-3">
          <button onClick={() => setPhase('home')}
            className="px-5 py-3 bg-gray-700/60 hover:bg-gray-700 text-gray-300 rounded-xl text-sm font-semibold transition">
            Cancel
          </button>
          <button onClick={startSession}
            className="flex-1 py-3 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-xl text-sm transition flex items-center justify-center gap-2">
            Begin Session <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    )
  }

  // ── PHASE: charting ───────────────────────────────────────────────────────

  if (phase === 'charting') {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-white">Historical ES Session</h2>
            <p className="text-xs text-gray-500">Date hidden · Chart cuts off at {chartData?.cutoffTimeCT ?? '…'} CT</p>
          </div>
          <ProgressBar />
        </div>

        {chartLoading && (
          <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl flex items-center justify-center h-[380px]">
            <div className="text-center">
              <RefreshCw className="h-6 w-6 text-blue-400 animate-spin mx-auto mb-2" />
              <p className="text-sm text-gray-400">Loading chart…</p>
            </div>
          </div>
        )}

        {chartError && (
          <div className="bg-red-900/20 border border-red-700/40 rounded-xl p-5 flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-red-400 mt-0.5 flex-shrink-0" />
            <div>
              <p className="text-sm text-red-300 font-medium">{chartError}</p>
              <button onClick={() => loadChart()} className="mt-2 text-xs text-red-400 hover:text-red-300 underline">Retry</button>
            </div>
          </div>
        )}

        {chartData && !chartLoading && (
          <>
            <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-3 space-y-2">
              <IndicatorToggleBar value={indicatorPrefs} onChange={setIndicatorPrefs} />
              <CandlestickChart candles={chartData.blindCandles} indicators={indicatorPrefs} height={380} />
            </div>

            {/* Five-Word Gate form */}
            <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-5 space-y-4">
              <h3 className="text-sm font-semibold text-gray-200">Five-Word Gate · Trade Plan</h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Bias */}
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1.5">1. Bias</label>
                  <div className="flex gap-2">
                    {['Bullish', 'Bearish', 'Neutral'].map((b) => (
                      <button key={b} onClick={() => setForm((f) => ({ ...f, bias: b }))}
                        className={cn('flex-1 py-2 rounded-lg text-xs font-semibold transition',
                          form.bias === b ? 'bg-blue-600 text-white' : 'bg-gray-700/60 text-gray-300 hover:bg-gray-700')}>
                        {b}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Setup */}
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1.5">2. Setup</label>
                  <select value={form.setup} onChange={(e) => setForm((f) => ({ ...f, setup: e.target.value }))}
                    className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white">
                    <option value="">Select setup…</option>
                    {SETUPS.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>

                {/* Trigger */}
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1.5">3. Trigger</label>
                  <input value={form.trigger} onChange={(e) => setForm((f) => ({ ...f, trigger: e.target.value }))}
                    placeholder="Exact 5m signal…"
                    className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600" />
                </div>

                {/* Location */}
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1.5">4. Location</label>
                  <input value={form.location} onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))}
                    placeholder="Key level / structure…"
                    className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600" />
                </div>

                {/* Risk */}
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-gray-400 mb-1.5">5. Risk</label>
                  <input value={form.risk} onChange={(e) => setForm((f) => ({ ...f, risk: e.target.value }))}
                    placeholder="Stop placement and risk reasoning…"
                    className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600" />
                </div>
              </div>

              {/* Prices */}
              <div className="grid grid-cols-3 gap-3">
                {[
                  { key: 'entryPrice', label: 'Entry Price' },
                  { key: 'stopPrice',  label: 'Stop Loss' },
                  { key: 'targetPrice',label: 'Target' },
                ].map(({ key, label }) => (
                  <div key={key}>
                    <label className="block text-xs font-medium text-gray-400 mb-1">{label}</label>
                    <input
                      type="number" step="0.01"
                      value={form[key as keyof TradeForm]}
                      onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
                      placeholder="0.00"
                      className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white font-mono"
                    />
                  </div>
                ))}
              </div>

              {/* ATR plan bracket */}
              <div className="rounded-lg bg-gray-800/60 border border-gray-700/60 px-3 py-2 text-xs space-y-1">
                {chartData?.atr5 != null ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-gray-300">
                      5m ATR <span className="font-mono font-semibold text-white">{chartData.atr5.toFixed(2)}</span> SPY pts
                      <span className="text-gray-500"> (≈ {(chartData.atr5 * SPY_TO_ES).toFixed(1)} ES pts)</span>
                      <span className="text-gray-500"> · plan: stop 1 ATR, target 2R</span>
                    </span>
                    <button onClick={fillAtrBracket}
                      className="px-2 py-1 rounded bg-blue-600/80 hover:bg-blue-600 text-white font-semibold">
                      Fill ATR bracket
                    </button>
                  </div>
                ) : (
                  <p className="text-gray-400">5m ATR still warming up at this cutoff — no plan bracket yet.</p>
                )}
                {atrPlanNotes.map((n) => <p key={n} className="text-amber-400">{n}</p>)}
                {propSizing && (propSkip ? (
                  <p className="text-red-400 font-semibold">
                    SKIP — 1 MES risks ${propSizing.riskPerMes.toFixed(0)}, over the ${propSizing.budget} budget. The plan doesn&apos;t take this trade.
                  </p>
                ) : (
                  <p className="text-gray-300">
                    Size: <span className="font-semibold text-white">{propSizing.contracts} MES</span>
                    <span className="text-gray-500"> · ${(propSizing.contracts * propSizing.riskPerMes).toFixed(0)} risk of ${propSizing.budget} budget</span>
                  </p>
                ))}
              </div>

              {/* Direction + Confidence */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1.5">Direction</label>
                  <div className="flex gap-2">
                    {['long', 'short'].map((d) => (
                      <button key={d} onClick={() => setForm((f) => ({ ...f, direction: d }))}
                        className={cn('flex-1 py-2 rounded-lg text-xs font-semibold capitalize transition',
                          form.direction === d
                            ? d === 'long' ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'
                            : 'bg-gray-700/60 text-gray-300 hover:bg-gray-700')}>
                        {d === 'long' ? '▲ Long' : '▼ Short'}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1.5">Confidence (1–5)</label>
                  <div className="flex gap-1">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button key={n} onClick={() => setForm((f) => ({ ...f, confidence: String(n) }))}
                        className={cn('flex-1 py-2 rounded-lg text-xs font-bold transition',
                          form.confidence === String(n) ? 'bg-blue-600 text-white' : 'bg-gray-700/60 text-gray-400 hover:bg-gray-700')}>
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <button
                onClick={goToChecklist}
                disabled={!formValid || propSkip}
                className={cn(
                  'w-full py-3 rounded-xl font-bold text-sm transition flex items-center justify-center gap-2',
                  formValid && !propSkip
                    ? 'bg-blue-600 hover:bg-blue-500 text-white'
                    : 'bg-gray-700/50 text-gray-500 cursor-not-allowed',
                )}
              >
                {propSkip ? 'Too big for the budget — skip this one' : formValid ? 'Review Plan & Go Live →' : 'Complete all fields to continue'}
              </button>

              {config.prop && propAccount && (
                <div className="flex gap-2">
                  <button onClick={() => chartData && propAdvance(sessionTrades, chartData.cutoffIndex + 3)}
                    className="flex-1 py-2 rounded-lg text-xs font-semibold bg-gray-700/60 hover:bg-gray-700 text-gray-300">
                    No trade — skip ahead
                  </button>
                  <button onClick={() => propAdvance(sessionTrades, null)}
                    className="flex-1 py-2 rounded-lg text-xs font-semibold bg-gray-700/60 hover:bg-gray-700 text-gray-300">
                    End day
                  </button>
                  <button onClick={() => finalizeSession(sessionTrades)}
                    className="px-3 py-2 rounded-lg text-xs font-semibold bg-gray-700/60 hover:bg-gray-700 text-gray-400">
                    End eval
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    )
  }

  // ── PHASE: checklist ──────────────────────────────────────────────────────

  if (phase === 'checklist' && chartData) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-white">Lock In Your Plan</h2>
          <ProgressBar />
        </div>
        <div className="rounded-lg border border-gray-700 bg-gray-900/30 p-3 text-sm text-gray-300">
          Reading complete. Verify all five pillars — when you hit play, the trade is live and you cannot change the plan.
        </div>
        <PreTradeChecklist
          values={checklist}
          onChange={setChecklist}
          onStartPlayback={handleStartPlayback}
        />
        <button
          onClick={() => setPhase('charting')}
          className="text-xs text-gray-500 hover:text-gray-300 underline"
        >
          ← back to charting
        </button>
      </div>
    )
  }

  // ── PHASE: playback ───────────────────────────────────────────────────────

  if (phase === 'playback' && chartData) {
    const dirNarrow = checklist.direction === 'long' || checklist.direction === 'short'
      ? checklist.direction
      : undefined
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-white">
            Live — {checklist.direction === 'long' ? '▲ Long' : '▼ Short'} {checklist.setup}
          </h2>
          <ProgressBar />
        </div>
        <CandlestickChart
          candles={chartData.fullCandles}
          visibleCount={replayIndex + 1}
          entryPrice={parseFloat(checklist.entryPrice)}
          stopPrice={parseFloat(checklist.stopPrice)}
          targetPrice={parseFloat(checklist.targetPrice)}
          cutoffTimestamp={chartData.fullCandles[entryBarIndex]?.t}
          direction={dirNarrow}
          indicators={indicatorPrefs}
          height={380}
        />
        <PlaybackControls
          playing={playbackPlaying}
          speed={playbackSpeed}
          currentBar={replayIndex - entryBarIndex}
          totalBars={chartData.fullCandles.length - entryBarIndex - 1}
          onTogglePlay={() => setPlaybackPlaying((p) => !p)}
          onSpeedChange={setPlaybackSpeed}
          onStep={handleStep}
          onBail={handleBail}
        />
      </div>
    )
  }

  // ── PHASE: reveal ─────────────────────────────────────────────────────────

  if (phase === 'reveal' && chartData && outcome) {
    const entry  = parseFloat(form.entryPrice)
    const stop   = parseFloat(form.stopPrice)
    const target = parseFloat(form.targetPrice)
    const cutoffCandle = chartData.blindCandles[chartData.blindCandles.length - 1]
    const stopDist = Math.abs(entry - stop)
    const mfeR = stopDist > 0 ? outcome.mfe / stopDist : 0
    const maeR = stopDist > 0 ? outcome.mae / stopDist : 0

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-white">Outcome Reveal</h2>
          <ProgressBar />
        </div>

        {/* Outcome banner */}
        <div className={cn('rounded-xl p-4 flex items-center gap-4',
          outcome.outcome === 'WIN' ? 'bg-emerald-900/30 border border-emerald-700/40' :
          outcome.outcome === 'LOSS' ? 'bg-red-900/30 border border-red-700/40' :
          'bg-gray-800/50 border border-gray-700/50')}>
          {outcome.outcome === 'WIN'  && <Trophy className="h-8 w-8 text-emerald-400 flex-shrink-0" />}
          {outcome.outcome === 'LOSS' && <TrendingDown className="h-8 w-8 text-red-400 flex-shrink-0" />}
          {outcome.outcome === 'SCRATCH' && <Minus className="h-8 w-8 text-gray-400 flex-shrink-0" />}
          <div className="flex-1">
            <p className={cn('text-2xl font-black',
              outcome.outcome === 'WIN' ? 'text-emerald-400' :
              outcome.outcome === 'LOSS' ? 'text-red-400' : 'text-gray-300')}>
              {outcome.outcome}
            </p>
            {!outcome.filled && (
              <p className="text-sm text-amber-400">Entry {parseFloat(checklist.entryPrice).toFixed(2)} never traded — no fill, counted as a 0R scratch.</p>
            )}
            {config.prop && propAccount && (propAccount.status === 'failed' ? (
              <p className="text-sm font-semibold text-red-400">Eval failed — equity reached the trailing drawdown floor.</p>
            ) : propDayOver(propAccount) && (
              <p className="text-sm text-amber-400">Day over: {propDayOver(propAccount)}.</p>
            ))}
            {revealSaveFailed && (
              <p className="text-sm text-red-400">This trade didn&apos;t save. It will try again when you click Save on the next screen.</p>
            )}
            <div className="flex flex-wrap gap-x-6 gap-y-1 mt-1">
              <span className="text-sm text-gray-400">
                P&L ≈ <span className={cn('font-bold', outcome.grossPnl >= 0 ? 'text-emerald-400' : 'text-red-400')}>{formatCurrency(outcome.grossPnl)}</span>
                <span className="text-xs text-gray-500"> ({config.prop ? `${propTradeContracts} MES` : `1 ${config.contractType}`}, ES-equivalent of SPY ×{SPY_TO_ES})</span>
              </span>
              <span className="text-sm text-gray-400">
                R: <span className={cn('font-bold', outcome.rMultiple >= 0 ? 'text-emerald-400' : 'text-red-400')}>
                  {outcome.rMultiple > 0 ? '+' : ''}{outcome.rMultiple.toFixed(2)}R
                </span>
              </span>
              <span className="text-sm text-gray-400">
                MFE: <span className="font-bold text-emerald-400">+{mfeR.toFixed(2)}R</span>
              </span>
              <span className="text-sm text-gray-400">
                MAE: <span className="font-bold text-red-400">−{maeR.toFixed(2)}R</span>
              </span>
              <span className="text-sm text-gray-500">Exit: {outcome.exitPrice.toFixed(2)}</span>
            </div>
          </div>
        </div>

        {/* Full chart with markers */}
        <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-3 space-y-2">
          <IndicatorToggleBar value={indicatorPrefs} onChange={setIndicatorPrefs} />
          <CandlestickChart
            candles={chartData.fullCandles}
            entryPrice={entry}
            stopPrice={stop}
            targetPrice={target}
            cutoffTimestamp={cutoffCandle?.t}
            indicators={indicatorPrefs}
            direction={form.direction as 'long' | 'short'}
            height={380}
          />
        </div>

        {/* Trade plan summary */}
        <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-4">
          <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">Your Trade Plan</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            {[
              ['Bias', form.bias],
              ['Setup', form.setup],
              ['Direction', form.direction === 'long' ? '▲ Long' : '▼ Short'],
              ['Entry', entry.toFixed(2)],
              ['Stop', stop.toFixed(2)],
              ['Target', target.toFixed(2)],
            ].map(([label, val]) => (
              <div key={label}>
                <p className="text-gray-500">{label}</p>
                <p className="text-gray-200 font-medium capitalize">{val}</p>
              </div>
            ))}
            <div className="sm:col-span-3">
              <p className="text-gray-500">Trigger</p>
              <p className="text-gray-200">{form.trigger}</p>
            </div>
            <div className="sm:col-span-3">
              <p className="text-gray-500">Risk</p>
              <p className="text-gray-200">{form.risk}</p>
            </div>
          </div>
        </div>

        <button
          onClick={() => setPhase('grading')}
          className="w-full py-3 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-xl text-sm transition"
        >
          Grade This Trade →
        </button>
      </div>
    )
  }

  // ── PHASE: grading ────────────────────────────────────────────────────────

  if (phase === 'grading' && outcome) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-white">Grade This Trade</h2>
          <ProgressBar />
        </div>

        {/* AI Grade */}
        <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-3">
            <Brain className="h-4 w-4 text-blue-400" />
            <h3 className="text-sm font-semibold text-gray-200">AI Coach Grade</h3>
          </div>
          {aiGrading ? (
            <div className="flex items-center gap-2 text-sm text-gray-400">
              <RefreshCw className="h-4 w-4 animate-spin text-blue-400" />
              Analyzing your reasoning…
            </div>
          ) : aiGrade ? (
            <div className="flex items-start gap-4">
              <div className={cn('text-4xl font-black px-4 py-2 rounded-xl', gradeBg(aiGrade.grade))}>
                {aiGrade.grade}
              </div>
              <div className="flex-1 space-y-2 text-sm text-gray-300">
                <p><span className="text-emerald-400 font-medium">✓ </span>{aiGrade.well}</p>
                <p><span className="text-yellow-400 font-medium">△ </span>{aiGrade.improve}</p>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={requestAiGrade}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600/20 text-blue-300 border border-blue-500/30 hover:bg-blue-600/30"
              >
                {aiGradeFailed ? 'Retry AI grade' : 'Get AI grade'}
              </button>
              <span className="text-xs text-gray-500">
                {aiGradeFailed ? 'Grade unavailable.' : 'One paid Claude API call.'}
              </span>
            </div>
          )}
        </div>

        {/* Self Grade */}
        <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-semibold text-gray-200">Self Evaluation</h3>

          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">Your Grade</label>
            <div className="flex gap-2">
              {(['A', 'B', 'C'] as const).map((g) => (
                <button key={g} onClick={() => setSelfGrade(g)}
                  className={cn('w-16 py-3 rounded-xl text-lg font-black transition',
                    selfGrade === g ? gradeBg(g) + ' border border-current/20' : 'bg-gray-700/50 text-gray-500 hover:bg-gray-700')}>
                  {g}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">Mood</label>
            <div className="flex flex-wrap gap-2">
              {MOODS.map((m) => (
                <button key={m} onClick={() => setGradeMood(m)}
                  className={cn('px-3 py-1.5 rounded-lg text-xs font-medium transition',
                    gradeMood === m ? 'bg-blue-600 text-white' : 'bg-gray-700/60 text-gray-300 hover:bg-gray-700')}>
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1">What did you see?</label>
            <textarea value={gradeNotes} onChange={(e) => setGradeNotes(e.target.value)} rows={2}
              placeholder="Describe what you saw in the chart…"
              className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 resize-none" />
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1">What would you do differently?</label>
            <textarea value={gradeReflection} onChange={(e) => setGradeReflection(e.target.value)} rows={2}
              placeholder="Reflection on process and execution…"
              className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 resize-none" />
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-400 mb-2">Mistake Tag</label>
            <MistakeSelector
              value={mistakeType}
              otherText={mistakeOther}
              onValueChange={setMistakeType}
              onOtherChange={setMistakeOther}
            />
          </div>

          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <Camera className="h-3.5 w-3.5 text-gray-400" />
              <label className="text-xs font-medium text-gray-400">Annotated Chart (optional)</label>
            </div>
            <ImageUploadSlot
              label=""
              currentUrl={gradeChartUrl}
              uploading={gradeChartUploading}
              onFile={handleGradeChartUpload}
              onClear={handleGradeChartRemove}
            />
          </div>
        </div>

        <button
          onClick={handleSaveAndNext}
          disabled={saving}
          className="w-full py-3 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold rounded-xl text-sm transition"
        >
          {saving ? 'Saving…'
            : config.prop ? (propAccount?.status === 'failed' ? 'Save & See Result' : propAccount && propDayOver(propAccount) ? 'Save & Next Day' : 'Save & Continue Day')
            : tradeIndex + 1 >= config.tradeCount ? 'Save & Complete Session ✓' : `Save & Next Trade (${tradeIndex + 1}/${config.tradeCount})`}
        </button>
      </div>
    )
  }

  // ── PHASE: complete ───────────────────────────────────────────────────────

  if (phase === 'complete') {
    const { total, wins, losses, scratches, avgR, bestR, worstR, grades, selfGrades, avgConfidence, bestTrade, worstTrade } = sessionStats

    return (
      <div className="space-y-5">
        <div>
          <h2 className="text-xl font-black text-white">Session Complete</h2>
          <p className="text-sm text-gray-400 mt-1">
            {config.prop ? `${total} trades · Prop ${config.prop / 1000}K eval` : `${config.tradeCount} trades · ${config.setupFilter} · ${config.timeWindowFilter}`}
          </p>
        </div>

        {config.prop && propAccount && (
          <div className={cn('rounded-xl border p-4',
            propAccount.status === 'passed' ? 'bg-emerald-900/20 border-emerald-700/50'
              : propAccount.status === 'failed' ? 'bg-red-900/20 border-red-700/50' : 'bg-gray-800/50 border-gray-700/50')}>
            <p className={cn('text-lg font-black',
              propAccount.status === 'passed' ? 'text-emerald-400' : propAccount.status === 'failed' ? 'text-red-400' : 'text-gray-200')}>
              {propAccount.status === 'passed' ? 'Eval passed' : propAccount.status === 'failed' ? 'Eval failed — drawdown breached' : 'Eval ended early'}
            </p>
            <p className="text-sm text-gray-400 mt-1">
              {[
                `Final balance ${formatCurrency(propAccount.balance)} (${formatCurrency(propAccount.balance - propAccount.size)})`,
                `target ${formatCurrency(propRules(propAccount.size).target)}`,
                `drawdown floor ${formatCurrency(drawdownFloor(propAccount))}`,
                `${propAccount.daysTraded + (propAccount.day.trades > 0 && propAccount.status !== 'passed' ? 1 : 0)} days traded`,
              ].join(' · ')}
            </p>
          </div>
        )}

        {/* Summary stats grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: 'Win / Loss / Scratch', value: `${wins} / ${losses} / ${scratches}`, color: wins > losses ? 'text-emerald-400' : 'text-red-400' },
            { label: 'Win Rate', value: total ? `${((wins / total) * 100).toFixed(0)}%` : '—', color: wins / total >= 0.5 ? 'text-emerald-400' : 'text-yellow-400' },
            { label: 'Avg R', value: avgR != null ? `${avgR > 0 ? '+' : ''}${avgR.toFixed(2)}R` : '—', color: avgR != null && avgR >= 0 ? 'text-emerald-400' : 'text-red-400' },
            { label: 'Avg Confidence', value: avgConfidence != null ? `${avgConfidence.toFixed(1)}/5` : '—', color: 'text-gray-300' },
          ].map(({ label, value, color }) => (
            <div key={label} className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-4">
              <p className="text-xs text-gray-500 mb-1">{label}</p>
              <p className={cn('text-xl font-bold', color)}>{value}</p>
            </div>
          ))}
        </div>

        {/* Grade breakdown */}
        <div className="grid grid-cols-2 gap-4">
          <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-4">
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">AI Grades</p>
            <div className="flex gap-4">
              {(['A', 'B', 'C'] as const).map((g) => (
                <div key={g} className="text-center">
                  <p className={cn('text-2xl font-black', gradeColor(g))}>{grades[g]}</p>
                  <p className="text-xs text-gray-600">{g}</p>
                </div>
              ))}
            </div>
          </div>
          <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-4">
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">Self Grades</p>
            <div className="flex gap-4">
              {(['A', 'B', 'C'] as const).map((g) => (
                <div key={g} className="text-center">
                  <p className={cn('text-2xl font-black', gradeColor(g))}>{selfGrades[g]}</p>
                  <p className="text-xs text-gray-600">{g}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Best / Worst */}
        {(bestTrade || worstTrade) && (
          <div className="grid grid-cols-2 gap-4">
            {bestTrade && (
              <div className="bg-emerald-900/20 border border-emerald-700/30 rounded-xl p-4">
                <div className="flex items-center gap-2 mb-2">
                  <TrendingUp className="h-4 w-4 text-emerald-400" />
                  <p className="text-xs font-semibold text-emerald-400">Best Trade</p>
                </div>
                <p className="text-lg font-bold text-emerald-400">+{bestR?.toFixed(2)}R</p>
                <p className="text-xs text-gray-400 mt-1">{bestTrade.trade_setup ?? '—'} · {bestTrade.direction}</p>
              </div>
            )}
            {worstTrade && (
              <div className="bg-red-900/20 border border-red-700/30 rounded-xl p-4">
                <div className="flex items-center gap-2 mb-2">
                  <TrendingDown className="h-4 w-4 text-red-400" />
                  <p className="text-xs font-semibold text-red-400">Worst Trade</p>
                </div>
                <p className="text-lg font-bold text-red-400">{worstR?.toFixed(2)}R</p>
                <p className="text-xs text-gray-400 mt-1">{worstTrade.trade_setup ?? '—'} · {worstTrade.direction}</p>
              </div>
            )}
          </div>
        )}

        {/* AI coaching note */}
        <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-3">
            <Target className="h-4 w-4 text-blue-400" />
            <h3 className="text-sm font-semibold text-gray-200">Coach Focus — Next Session</h3>
          </div>
          {sessionNoteLoading ? (
            <div className="flex items-center gap-2 text-sm text-gray-400">
              <RefreshCw className="h-4 w-4 animate-spin text-blue-400" />
              Generating coaching note…
            </div>
          ) : sessionNote ? (
            <p className="text-sm text-gray-300 leading-relaxed">{sessionNote}</p>
          ) : (
            <p className="text-sm text-gray-600">Coaching note unavailable</p>
          )}
        </div>

        {/* Trade list */}
        <div className="bg-gray-800/50 border border-gray-700/50 rounded-xl overflow-hidden">
          <div className="px-5 py-3 border-b border-gray-700/50">
            <h3 className="text-sm font-semibold text-gray-200">All Trades This Session</h3>
          </div>
          {sessionTrades.map((t, i) => (
            <div key={t.id} className="px-5 py-3 border-b border-gray-700/30 flex items-center gap-3 text-xs">
              <span className="text-gray-600 w-4">{i + 1}</span>
              <span className={cn('font-bold w-14',
                t.outcome === 'WIN' ? 'text-emerald-400' :
                t.outcome === 'LOSS' ? 'text-red-400' : 'text-gray-400')}>
                {t.outcome}
              </span>
              <span className="text-gray-400 flex-1">{t.trade_setup ?? '—'}</span>
              {t.r_multiple != null && (
                <span className={cn('font-mono font-semibold', t.r_multiple >= 0 ? 'text-emerald-400' : 'text-red-400')}>
                  {t.r_multiple > 0 ? '+' : ''}{t.r_multiple.toFixed(2)}R
                </span>
              )}
              {t.ai_grade && <span className={cn('px-1.5 py-0.5 rounded font-bold', gradeBg(t.ai_grade))}>{t.ai_grade}</span>}
            </div>
          ))}
        </div>

        <button
          onClick={() => {
            setPhase('home')
            resetForNextTrade()
            setSessionId(null)
            setSessionTrades([])
            setTradeIndex(0)
            setSessionNote('')
            setAllTradesLoaded(false)
            loadHomeStats()
          }}
          className="w-full py-3 bg-gray-700 hover:bg-gray-600 text-white font-bold rounded-xl text-sm transition"
        >
          End Session → Return Home
        </button>
      </div>
    )
  }

  return null
}
