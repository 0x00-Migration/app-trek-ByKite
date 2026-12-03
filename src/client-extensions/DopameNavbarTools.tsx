import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router'
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  ExternalLink,
  FileJson,
  FileText,
  Info,
  Plus,
  RefreshCw,
  Scale,
  Sparkles,
  Upload,
  X,
} from 'lucide-react'
import { useToast } from '../components/shared/Toast'
import { openTripInNewWindow } from './dopameActions'
import {
  applyDayBalancePlan,
  auditTripReadiness,
  buildTripSnapshot,
  computeDayBalancePlan,
  createTodoFromIssue,
  fetchFullTripData,
  generateTripMarkdownBrief,
  importTripSnapshot,
  type DayBalancePlan,
  type MarkdownBriefOptions,
  type ReadinessIssue,
  type ReadinessReport,
  type RebalanceMode,
  type TripBundleData,
} from './tripToolkitLogic'

interface DopameNavbarToolsProps {
  tripId?: number | string
  tripTitle?: string
}

type ToolkitTab = 'audit' | 'rebalance' | 'brief' | 'snapshot'

function triggerFileDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export default function DopameNavbarTools({
  tripId,
  tripTitle,
}: DopameNavbarToolsProps): React.ReactElement | null {
  const navigate = useNavigate()
  const location = useLocation()
  const toast = useToast()
  const addToast = useCallback(
    (msg: string, type: 'success' | 'error' | 'info' = 'info') => {
      toast[type](msg)
    },
    [toast],
  )

  const [toolkitOpen, setToolkitOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<ToolkitTab>('audit')
  const [bundle, setBundle] = useState<TripBundleData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Feature 1 state
  const [addedTodos, setAddedTodos] = useState<Record<string, boolean>>({})
  const [addingTodoId, setAddingTodoId] = useState<string | null>(null)

  // Feature 2 state (Import modal on Dashboard & inline import on Snapshot tab)
  const [importModalOpen, setImportModalOpen] = useState(false)
  const [importJsonText, setImportJsonText] = useState('')
  const [importTitleOverride, setImportTitleOverride] = useState('')
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)

  // Feature 3 state
  const [briefOptions, setBriefOptions] = useState<MarkdownBriefOptions>({
    includeSchedule: true,
    includeReservations: true,
    includeBudget: true,
    includeUnplanned: true,
    includeTodos: true,
  })

  // Feature 4 state
  const [rebalanceMode, setRebalanceMode] = useState<RebalanceMode>('assign_unplanned')
  const [applyingPlan, setApplyingPlan] = useState(false)

  // Listen for Dopame multi-window open-trip requests
  useEffect(() => {
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string }>).detail
      if (detail?.path) {
        event.preventDefault()
        navigate(detail.path)
      }
    }
    window.addEventListener('dopame:navigate', onNavigate)
    return () => window.removeEventListener('dopame:navigate', onNavigate)
  }, [navigate])

  // Close dialogs on Escape
  useEffect(() => {
    if (!toolkitOpen && !importModalOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setToolkitOpen(false)
        setImportModalOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toolkitOpen, importModalOpen])

  const loadBundle = useCallback(async () => {
    if (!tripId) return
    setLoading(true)
    setError(null)
    try {
      const data = await fetchFullTripData(tripId)
      setBundle(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load trip data')
    } finally {
      setLoading(false)
    }
  }, [tripId])

  useEffect(() => {
    if (toolkitOpen && tripId) {
      void loadBundle()
    }
  }, [toolkitOpen, tripId, loadBundle])

  const existingTodoNames = useMemo(
    () => new Set((bundle?.todoItems ?? []).map((t) => t.name.trim().toLowerCase())),
    [bundle],
  )

  const readiness: ReadinessReport | null = useMemo(
    () => (bundle ? auditTripReadiness(bundle) : null),
    [bundle],
  )

  const balancePlan: DayBalancePlan | null = useMemo(
    () => (bundle ? computeDayBalancePlan(bundle, rebalanceMode) : null),
    [bundle, rebalanceMode],
  )

  const briefResult = useMemo(
    () => (bundle ? generateTripMarkdownBrief(bundle, briefOptions) : null),
    [bundle, briefOptions],
  )

  const snapshotObj = useMemo(() => (bundle ? buildTripSnapshot(bundle) : null), [bundle])
  const snapshotJson = useMemo(
    () => (snapshotObj ? JSON.stringify(snapshotObj, null, 2) : ''),
    [snapshotObj],
  )

  const handleOpenNewWindow = async () => {
    if (!tripId) return
    const res = await openTripInNewWindow(tripId)
    addToast(res.message, res.opened ? 'success' : 'info')
  }

  const handleAddTodoFromIssue = async (issue: ReadinessIssue) => {
    if (!tripId) return
    setAddingTodoId(issue.id)
    try {
      const res = await createTodoFromIssue(tripId, issue)
      setAddedTodos((prev) => ({ ...prev, [issue.id]: true }))
      addToast(
        res.created ? `Added todo: ${issue.suggestedTodo}` : 'Todo already exists on this trip',
        res.created ? 'success' : 'info',
      )
      await loadBundle()
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Could not add todo', 'error')
    } finally {
      setAddingTodoId(null)
    }
  }

  const handleApplyBalancePlan = async () => {
    if (!tripId || !balancePlan || balancePlan.operations.length === 0) return
    setApplyingPlan(true)
    try {
      const res = await applyDayBalancePlan(tripId, balancePlan)
      addToast(
        `Updated itinerary: ${res.created} assigned, ${res.moved} moved`,
        'success',
      )
      await loadBundle()
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Failed to apply day plan', 'error')
    } finally {
      setApplyingPlan(false)
    }
  }

  const handleImportSubmit = async (rawText: string, overrideTitle: string) => {
    setImportError(null)
    if (!rawText.trim()) {
      setImportError('Paste a trek-trip-snapshot-v1 JSON payload or select a JSON file.')
      return
    }
    setImporting(true)
    try {
      const result = await importTripSnapshot(rawText, overrideTitle || undefined)
      addToast(
        `Imported "${result.title}" (${result.counts.places} places, ${result.counts.budgetItems} expenses, ${result.counts.reservations} bookings)`,
        'success',
      )
      setImportModalOpen(false)
      setToolkitOpen(false)
      setImportJsonText('')
      setImportTitleOverride('')
      navigate(`/trips/${result.tripId}`)
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Snapshot import failed')
    } finally {
      setImporting(false)
    }
  }

  const handleSnapshotFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      setImportJsonText(typeof reader.result === 'string' ? reader.result : '')
      setImportError(null)
    }
    reader.readAsText(file)
  }

  const pillCls =
    'inline-flex flex-none items-center gap-1.5 rounded-full bg-surface-card py-1 ps-2.5 pe-3 text-content shadow-sm ring-1 ring-inset ring-edge-faint transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-surface-hover active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent'

  const showDashboardImport = !tripId && location.pathname === '/dashboard'

  if (!tripId && !showDashboardImport) return null

  const severityBadge = (severity: ReadinessIssue['severity']) => {
    if (severity === 'high') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-semibold text-red-500">
          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
          High
        </span>
      )
    }
    if (severity === 'warning') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-500">
          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
          Attention
        </span>
      )
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-semibold text-sky-500">
        <Info className="h-3 w-3" aria-hidden="true" />
        Tip
      </span>
    )
  }

  return (
    <>
      {tripId ? (
        <div className="flex items-center gap-2 flex-none">
          <button
            type="button"
            onClick={() => setToolkitOpen(true)}
            aria-label="Open Trip Toolkit"
            className={pillCls}
          >
            <Sparkles className="h-3.5 w-3.5 flex-none text-content-muted" aria-hidden="true" />
            <span className="text-caption font-semibold">Trip Toolkit</span>
          </button>
          <button
            type="button"
            onClick={() => void handleOpenNewWindow()}
            aria-label="Open trip in new window"
            title="Open trip in new window"
            className={pillCls}
          >
            <ExternalLink className="h-3.5 w-3.5 flex-none text-content-muted" aria-hidden="true" />
            <span className="hidden xl:inline text-caption font-semibold">New Window</span>
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setImportError(null)
            setImportModalOpen(true)
          }}
          aria-label="Import Trip Snapshot"
          className={pillCls}
        >
          <Upload className="h-3.5 w-3.5 flex-none text-content-muted" aria-hidden="true" />
          <span className="text-caption font-semibold">Import Snapshot</span>
        </button>
      )}

      {/* Trip Toolkit Drawer Modal */}
      {toolkitOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[10050] flex justify-end bg-black/40 backdrop-blur-[2px]"
            role="presentation"
            onClick={(e) => {
              if (e.target === e.currentTarget) setToolkitOpen(false)
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Trip Toolkit"
              className="flex h-full w-full max-w-[640px] flex-col border-s border-edge bg-surface-card text-content shadow-2xl"
            >
              {/* Header */}
              <div className="flex items-center justify-between gap-3 border-b border-edge-secondary px-5 py-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-content-muted" aria-hidden="true" />
                    <h2 className="truncate text-base font-semibold text-content">
                      Trip Toolkit
                    </h2>
                  </div>
                  {tripTitle && (
                    <p className="mt-0.5 truncate text-xs text-content-muted">{tripTitle}</p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void loadBundle()}
                    aria-label="Refresh trip toolkit data"
                    disabled={loading}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-edge text-content-muted transition-[background-color,transform] duration-150 hover:bg-surface-hover active:scale-95 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setToolkitOpen(false)}
                    aria-label="Close Trip Toolkit"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-edge text-content-muted transition-[background-color,transform] duration-150 hover:bg-surface-hover active:scale-95"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Tabs */}
              <div
                role="tablist"
                aria-label="Trip Toolkit Sections"
                className="grid grid-cols-4 gap-1 border-b border-edge-secondary bg-surface-elevated/60 p-2"
              >
                {(
                  [
                    { id: 'audit', label: 'Readiness Audit', Icon: ClipboardCheck },
                    { id: 'rebalance', label: 'Day Rebalancer', Icon: Scale },
                    { id: 'brief', label: 'Markdown Brief', Icon: FileText },
                    { id: 'snapshot', label: 'JSON Snapshot', Icon: FileJson },
                  ] as const
                ).map(({ id, label, Icon }) => {
                  const selected = activeTab === id
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setActiveTab(id)}
                      className={`flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-semibold transition-[background-color,color] duration-150 ${
                        selected
                          ? 'bg-surface-card text-content shadow-sm ring-1 ring-inset ring-edge'
                          : 'text-content-muted hover:bg-surface-hover hover:text-content'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
                      <span className="truncate">{label}</span>
                    </button>
                  )
                })}
              </div>

              {/* Body */}
              <div className="flex-1 overflow-y-auto p-5">
                {error && (
                  <div className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-500">
                    {error}
                  </div>
                )}

                {loading && !bundle ? (
                  <div className="py-12 text-center text-sm text-content-muted">
                    Loading trip analysis...
                  </div>
                ) : null}

                {/* Tab 1: Readiness Audit */}
                {activeTab === 'audit' && readiness && (
                  <div role="tabpanel" aria-label="Readiness Audit" className="space-y-4">
                    <div className="flex items-center justify-between gap-4 rounded-2xl border border-edge bg-surface-elevated p-4">
                      <div>
                        <p className="text-xs font-medium uppercase tracking-wide text-content-muted">
                          Pre-Departure Score
                        </p>
                        <div className="mt-1 flex items-baseline gap-2.5">
                          <span className="text-3xl font-bold tabular-nums text-content">
                            {readiness.score}/100
                          </span>
                          <span className="rounded-full bg-surface-card px-2.5 py-0.5 text-xs font-semibold text-content ring-1 ring-inset ring-edge">
                            {readiness.grade}
                          </span>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-right text-xs text-content-muted">
                        <span>
                          Days planned:{' '}
                          <strong className="text-content">
                            {readiness.stats.plannedDays}/{readiness.stats.totalDays}
                          </strong>
                        </span>
                        <span>
                          Bookings:{' '}
                          <strong className="text-content">{readiness.stats.totalReservations}</strong>
                        </span>
                        <span>
                          Budget:{' '}
                          <strong className="text-content">
                            {readiness.stats.totalBudget.toFixed(2)} {readiness.stats.currency}
                          </strong>
                        </span>
                        <span>
                          Open todos:{' '}
                          <strong className="text-content">{readiness.stats.openTodos}</strong>
                        </span>
                      </div>
                    </div>

                    {readiness.issues.length === 0 ? (
                      <div className="flex items-center gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="h-5 w-5 flex-none" aria-hidden="true" />
                        <span>All readiness checks passed — this itinerary is ready to go.</span>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-content-muted">
                          Detected Gaps ({readiness.issues.length})
                        </h3>
                        {readiness.issues.map((issue) => (
                          <div
                            key={issue.id}
                            className="rounded-xl border border-edge bg-surface-elevated/70 p-3.5"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  {severityBadge(issue.severity)}
                                  <span className="text-sm font-semibold text-content">
                                    {issue.title}
                                  </span>
                                </div>
                                <p className="text-xs text-content-muted">{issue.detail}</p>
                              </div>
                              <button
                                type="button"
                                disabled={
                                  addingTodoId === issue.id ||
                                  addedTodos[issue.id] ||
                                  existingTodoNames.has(issue.suggestedTodo.trim().toLowerCase())
                                }
                                onClick={() => void handleAddTodoFromIssue(issue)}
                                aria-label={`Add todo: ${issue.title}`}
                                className="inline-flex flex-none items-center gap-1 rounded-lg border border-edge bg-surface-card px-2.5 py-1.5 text-xs font-semibold text-content transition-[background-color,transform] duration-150 hover:bg-surface-hover active:scale-95 disabled:opacity-60"
                              >
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                {addedTodos[issue.id] ||
                                existingTodoNames.has(issue.suggestedTodo.trim().toLowerCase())
                                  ? 'Added'
                                  : 'Add to Todo'}
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Tab 2: Smart Multi-Day Auto-Planner & Load Balancer */}
                {activeTab === 'rebalance' && balancePlan && (
                  <div role="tabpanel" aria-label="Day Rebalancer" className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex rounded-xl border border-edge bg-surface-elevated p-1">
                        <button
                          type="button"
                          onClick={() => setRebalanceMode('assign_unplanned')}
                          aria-pressed={rebalanceMode === 'assign_unplanned'}
                          className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                            rebalanceMode === 'assign_unplanned'
                              ? 'bg-surface-card text-content shadow-sm'
                              : 'text-content-muted hover:text-content'
                          }`}
                        >
                          Assign Unplanned Places
                        </button>
                        <button
                          type="button"
                          onClick={() => setRebalanceMode('rebalance_all')}
                          aria-pressed={rebalanceMode === 'rebalance_all'}
                          className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                            rebalanceMode === 'rebalance_all'
                              ? 'bg-surface-card text-content shadow-sm'
                              : 'text-content-muted hover:text-content'
                          }`}
                        >
                          Rebalance All Days
                        </button>
                      </div>

                      <button
                        type="button"
                        disabled={applyingPlan || balancePlan.operations.length === 0}
                        onClick={() => void handleApplyBalancePlan()}
                        aria-label="Apply Day Balance Plan"
                        className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-accent-text shadow-sm transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.98] disabled:opacity-45"
                      >
                        <Scale className="h-3.5 w-3.5" aria-hidden="true" />
                        {applyingPlan ? 'Applying...' : `Apply Plan (${balancePlan.operations.length})`}
                      </button>
                    </div>

                    <p className="rounded-xl border border-edge bg-surface-elevated/70 px-3.5 py-2.5 text-xs text-content-muted">
                      {balancePlan.summary}
                    </p>

                    <div className="overflow-hidden rounded-xl border border-edge">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-surface-elevated text-content-muted">
                          <tr>
                            <th className="px-3 py-2 font-semibold">Day</th>
                            <th className="px-3 py-2 font-semibold">Before</th>
                            <th className="px-3 py-2 font-semibold">After</th>
                            <th className="px-3 py-2 font-semibold">Est. Route</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-edge-secondary">
                          {balancePlan.before.map((b, idx) => {
                            const a = balancePlan.after[idx]
                            const changed = a && b.stops !== a.stops
                            return (
                              <tr key={b.dayId} className={changed ? 'bg-surface-elevated/40' : ''}>
                                <td className="px-3 py-2 font-semibold text-content">
                                  Day {b.dayNumber}
                                </td>
                                <td className="px-3 py-2 tabular-nums text-content-muted">
                                  {b.stops} {b.stops === 1 ? 'stop' : 'stops'}
                                </td>
                                <td className="px-3 py-2 tabular-nums font-semibold text-content">
                                  {a?.stops ?? b.stops} {(a?.stops ?? b.stops) === 1 ? 'stop' : 'stops'}
                                </td>
                                <td className="px-3 py-2 tabular-nums text-content-muted">
                                  {b.distanceKm} km → {a?.distanceKm ?? b.distanceKm} km
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>

                    {balancePlan.operations.length > 0 && (
                      <div className="space-y-1.5">
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-content-muted">
                          Planned Operations
                        </h3>
                        <ul className="space-y-1.5 text-xs">
                          {balancePlan.operations.map((op, i) => (
                            <li
                              key={`${op.kind}-${op.placeId}-${i}`}
                              className="flex items-center justify-between rounded-lg border border-edge-secondary bg-surface-elevated/50 px-3 py-2"
                            >
                              <span className="font-medium text-content">{op.placeName}</span>
                              <span className="text-content-muted">
                                {op.kind === 'create'
                                  ? `Unplanned → Day ${op.targetDayNumber}`
                                  : `Day ${op.fromDayNumber} → Day ${op.targetDayNumber}`}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}

                {/* Tab 3: Structured Markdown Brief */}
                {activeTab === 'brief' && briefResult && (
                  <div role="tabpanel" aria-label="Markdown Brief" className="space-y-4">
                    <div className="flex flex-wrap gap-3 rounded-xl border border-edge bg-surface-elevated/70 p-3 text-xs">
                      {(
                        [
                          { key: 'includeSchedule', label: 'Schedule' },
                          { key: 'includeReservations', label: 'Reservations' },
                          { key: 'includeBudget', label: 'Budget' },
                          { key: 'includeUnplanned', label: 'Unplanned Places' },
                          { key: 'includeTodos', label: 'Todos & Packing' },
                        ] as const
                      ).map(({ key, label }) => (
                        <label
                          key={key}
                          className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-content"
                        >
                          <input
                            type="checkbox"
                            checked={briefOptions[key] !== false}
                            onChange={(e) =>
                              setBriefOptions((prev) => ({ ...prev, [key]: e.target.checked }))
                            }
                          />
                          {label}
                        </label>
                      ))}
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-content-muted">
                        {briefResult.lineCount} lines · {briefResult.charCount} chars
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await copyText(briefResult.markdown)
                            addToast(
                              ok ? 'Copied Markdown brief to clipboard' : 'Copy failed — select from preview below',
                              ok ? 'success' : 'info',
                            )
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-surface-card px-3 py-1.5 text-xs font-semibold text-content hover:bg-surface-hover"
                        >
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          Copy Markdown
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            triggerFileDownload(
                              briefResult.filename,
                              briefResult.markdown,
                              'text/markdown;charset=utf-8',
                            )
                            addToast(`Downloaded ${briefResult.filename}`, 'success')
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-text hover:opacity-90"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          Download .md
                        </button>
                      </div>
                    </div>

                    <textarea
                      readOnly
                      aria-label="Markdown itinerary brief"
                      value={briefResult.markdown}
                      rows={18}
                      className="w-full rounded-xl border border-edge bg-surface-elevated p-3 font-mono text-xs leading-relaxed text-content focus:outline-none focus:ring-2 focus:ring-accent"
                    />
                  </div>
                )}

                {/* Tab 4: Portable JSON Snapshot Export & Re-Import */}
                {activeTab === 'snapshot' && snapshotObj && (
                  <div role="tabpanel" aria-label="JSON Snapshot" className="space-y-5">
                    <div className="space-y-3 rounded-2xl border border-edge bg-surface-elevated/70 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold text-content">
                            Export Portable Snapshot
                          </h3>
                          <p className="text-xs text-content-muted">
                            Schema <code>trek-trip-snapshot-v1</code> · {snapshotObj.days.length} days,{' '}
                            {snapshotObj.places.length} places, {snapshotObj.assignments.length} stops,{' '}
                            {snapshotObj.budgetItems.length} expenses, {snapshotObj.reservations.length} bookings
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const slug =
                              snapshotObj.trip.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') ||
                              'trip'
                            triggerFileDownload(
                              `${slug}-snapshot.json`,
                              snapshotJson,
                              'application/json;charset=utf-8',
                            )
                            addToast(`Downloaded ${slug}-snapshot.json`, 'success')
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-text hover:opacity-90"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          Download Snapshot JSON
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await copyText(snapshotJson)
                            addToast(
                              ok ? 'Copied JSON snapshot' : 'Copy failed — copy from box below',
                              ok ? 'success' : 'info',
                            )
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-surface-card px-3 py-1.5 text-xs font-semibold text-content hover:bg-surface-hover"
                        >
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          Copy JSON
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setImportJsonText(snapshotJson)
                            setImportTitleOverride(`${snapshotObj.trip.title} (Snapshot Copy)`)
                            setImportError(null)
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-surface-card px-3 py-1.5 text-xs font-semibold text-content hover:bg-surface-hover"
                        >
                          <FileJson className="h-3.5 w-3.5" aria-hidden="true" />
                          Load Into Importer
                        </button>
                      </div>
                      <textarea
                        readOnly
                        aria-label="Exported snapshot JSON"
                        value={snapshotJson}
                        rows={7}
                        className="w-full rounded-xl border border-edge bg-surface-card p-2.5 font-mono text-[11px] text-content-muted"
                      />
                    </div>

                    <div className="space-y-3 rounded-2xl border border-edge bg-surface-elevated/70 p-4">
                      <h3 className="text-sm font-semibold text-content">
                        Import Snapshot as New Trip
                      </h3>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-content-muted">
                          Optional New Trip Title
                        </label>
                        <input
                          type="text"
                          aria-label="Imported trip title"
                          value={importTitleOverride}
                          onChange={(e) => setImportTitleOverride(e.target.value)}
                          placeholder="Leave blank to keep snapshot title"
                          className="w-full rounded-lg border border-edge bg-surface-card px-3 py-2 text-xs text-content"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-content-muted">
                          Upload Snapshot File (.json)
                        </label>
                        <input
                          type="file"
                          accept=".json,application/json"
                          aria-label="Choose snapshot JSON file"
                          onChange={handleSnapshotFileChange}
                          className="block w-full text-xs text-content-muted file:me-3 file:cursor-pointer file:rounded-lg file:border file:border-edge file:bg-surface-card file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-content hover:file:bg-surface-hover"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-content-muted">
                          Snapshot JSON Content
                        </label>
                        <textarea
                          aria-label="Snapshot JSON content"
                          value={importJsonText}
                          onChange={(e) => setImportJsonText(e.target.value)}
                          rows={5}
                          placeholder='{"schema":"trek-trip-snapshot-v1", ...}'
                          className="w-full rounded-xl border border-edge bg-surface-card p-2.5 font-mono text-[11px] text-content"
                        />
                      </div>
                      {importError && (
                        <p className="text-xs font-medium text-red-500">{importError}</p>
                      )}
                      <button
                        type="button"
                        disabled={importing}
                        onClick={() => void handleImportSubmit(importJsonText, importTitleOverride)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-accent-text hover:opacity-90 disabled:opacity-50"
                      >
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        {importing ? 'Importing Trip...' : 'Import Snapshot Trip'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Dashboard Import Snapshot Modal */}
      {importModalOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[10050] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
            role="presentation"
            onClick={(e) => {
              if (e.target === e.currentTarget) setImportModalOpen(false)
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Import Trip Snapshot"
              className="w-full max-w-lg rounded-2xl border border-edge bg-surface-card p-5 text-content shadow-2xl"
            >
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FileJson className="h-4 w-4 text-content-muted" aria-hidden="true" />
                  <h2 className="text-base font-semibold text-content">Import Trip Snapshot</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setImportModalOpen(false)}
                  aria-label="Close Import Trip Snapshot"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-edge text-content-muted hover:bg-surface-hover"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-content-muted">
                    Optional Trip Title Override
                  </label>
                  <input
                    type="text"
                    aria-label="Imported trip title"
                    value={importTitleOverride}
                    onChange={(e) => setImportTitleOverride(e.target.value)}
                    placeholder="Keep snapshot title if blank"
                    className="w-full rounded-lg border border-edge bg-surface-elevated px-3 py-2 text-sm text-content"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-content-muted">
                    Choose Snapshot File (.json)
                  </label>
                  <input
                    type="file"
                    accept=".json,application/json"
                    aria-label="Choose snapshot JSON file"
                    onChange={handleSnapshotFileChange}
                    className="block w-full text-xs text-content-muted file:me-3 file:cursor-pointer file:rounded-lg file:border file:border-edge file:bg-surface-card file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-content hover:file:bg-surface-hover"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-content-muted">
                    Or Paste Snapshot JSON
                  </label>
                  <textarea
                    aria-label="Snapshot JSON content"
                    value={importJsonText}
                    onChange={(e) => setImportJsonText(e.target.value)}
                    rows={8}
                    placeholder='{"schema":"trek-trip-snapshot-v1", ...}'
                    className="w-full rounded-xl border border-edge bg-surface-elevated p-3 font-mono text-xs text-content"
                  />
                </div>
                {importError && <p className="text-xs font-medium text-red-500">{importError}</p>}
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setImportModalOpen(false)}
                    className="rounded-lg border border-edge px-3.5 py-2 text-xs font-semibold text-content-muted hover:bg-surface-hover"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => void handleImportSubmit(importJsonText, importTitleOverride)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-text hover:opacity-90 disabled:opacity-50"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    {importing ? 'Importing...' : 'Import Snapshot Trip'}
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
