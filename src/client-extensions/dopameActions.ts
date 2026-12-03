import {
  assignmentsApi,
  budgetApi,
  daysApi,
  placesApi,
  reservationsApi,
  tripsApi,
} from '../api/client'
import type { Day, Trip } from '../types'
import {
  applyDayBalancePlan,
  auditTripReadiness,
  buildTripSnapshot,
  computeDayBalancePlan,
  fetchFullTripData,
  generateTripMarkdownBrief,
  importTripSnapshot,
  syncTripStoreIfActive,
  type RebalanceMode,
} from './tripToolkitLogic'

type ActionError = { readonly error: { readonly code: string; readonly message: string } }
type ActionResult = { readonly ok: true; readonly output?: unknown } | ActionError

interface AcdeActionCall {
  readonly signal?: AbortSignal
}

interface AcdeActionsModule {
  handle: <A = Record<string, unknown>>(
    name: string,
    handler: (args: A, call: AcdeActionCall) => ActionResult | Promise<ActionResult>,
  ) => () => boolean
}

let actionsRegistered = false
let windowListenerRegistered = false

function formatActionError(err: unknown): ActionError {
  const axiosErr = err as {
    response?: { status?: number; data?: { error?: string; message?: string } }
    message?: string
  }
  const status = axiosErr?.response?.status
  const serverMsg = axiosErr?.response?.data?.error || axiosErr?.response?.data?.message
  if (status === 401) {
    return {
      error: {
        code: 'unauthenticated',
        message: serverMsg || 'Sign in to TREK before calling this action',
      },
    }
  }
  if (status === 404) {
    return {
      error: {
        code: 'not_found',
        message: serverMsg || 'Requested trip or resource was not found',
      },
    }
  }
  if (status === 400 || status === 422) {
    return {
      error: {
        code: 'invalid_args',
        message: serverMsg || 'Invalid request parameters',
      },
    }
  }
  return {
    error: {
      code: 'action_failed',
      message: serverMsg || axiosErr?.message || String(err),
    },
  }
}

function asPositiveInt(value: unknown, field: string): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${field} must be a positive integer`)
  }
  return n
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} must be a non-empty string`)
  }
  return value.trim()
}

function wrapHandler<A extends Record<string, unknown>>(
  fn: (args: A, call: AcdeActionCall) => Promise<unknown>,
): (args: A, call: AcdeActionCall) => Promise<ActionResult> {
  return async (args, call) => {
    if (call?.signal?.aborted) {
      return { error: { code: 'aborted', message: 'Action call was aborted' } }
    }
    try {
      const output = await fn((args ?? {}) as A, call)
      return { ok: true, output }
    } catch (err) {
      return formatActionError(err)
    }
  }
}

async function resolveDayIdByNumber(tripId: number, dayNumber: number): Promise<number> {
  const daysRes = (await daysApi.list(tripId)) as { days?: Day[] } | Day[]
  const days: Day[] = Array.isArray(daysRes) ? daysRes : Array.isArray(daysRes?.days) ? daysRes.days : []
  const sorted = [...days].sort((a, b) => (a.day_number ?? a.id) - (b.day_number ?? b.id))
  const found = sorted.find((d, idx) => (d.day_number ?? idx + 1) === dayNumber)
  if (!found) {
    throw new Error(`Day ${dayNumber} does not exist on trip ${tripId}`)
  }
  return found.id
}

export async function registerDopameActions(): Promise<void> {
  if (actionsRegistered) return
  actionsRegistered = true

  let actions: AcdeActionsModule | null = null
  try {
    const mod = (await import('acde:actions')) as { default?: AcdeActionsModule; actions?: AcdeActionsModule }
    actions = mod?.default ?? mod?.actions ?? null
  } catch {
    return
  }
  if (!actions || typeof actions.handle !== 'function') return

  actions.handle(
    'list_trips',
    wrapHandler(async (args) => {
      const includeArchived = Boolean(args.archived)
      const res = (await tripsApi.list(includeArchived ? { archived: 'true' } : undefined)) as
        | { trips?: Trip[] }
        | Trip[]
      const trips: Trip[] = Array.isArray(res) ? res : Array.isArray(res?.trips) ? res.trips : []
      return {
        count: trips.length,
        trips: trips.map((t) => ({
          id: t.id,
          title: t.title,
          description: t.description ?? null,
          start_date: t.start_date ?? null,
          end_date: t.end_date ?? null,
          day_count: t.day_count ?? null,
          place_count: t.place_count ?? null,
          currency: t.currency,
          is_archived: Boolean(t.is_archived),
        })),
      }
    }),
  )

  actions.handle(
    'get_trip_overview',
    wrapHandler(async (args) => {
      const tripId = asPositiveInt(args.tripId, 'tripId')
      const bundle = await fetchFullTripData(tripId)
      const totalBudget = bundle.budgetItems.reduce((sum, b) => sum + (Number(b.total_price) || 0), 0)
      return {
        trip: {
          id: bundle.trip.id,
          title: bundle.trip.title,
          description: bundle.trip.description ?? null,
          start_date: bundle.trip.start_date ?? null,
          end_date: bundle.trip.end_date ?? null,
          currency: bundle.trip.currency,
        },
        days: bundle.days.map((d, idx) => ({
          id: d.id,
          day_number: d.day_number ?? idx + 1,
          date: d.date ?? null,
          title: d.title ?? null,
          stops: (d.assignments ?? []).map((a) => ({
            assignmentId: a.id,
            placeId: a.place_id ?? a.place?.id ?? null,
            name: a.place?.name ?? null,
          })),
        })),
        places: bundle.places.map((p) => ({
          id: p.id,
          name: p.name,
          address: p.address ?? null,
          lat: p.lat ?? null,
          lng: p.lng ?? null,
        })),
        budget: {
          currency: bundle.trip.currency,
          total: Math.round(totalBudget * 100) / 100,
          itemCount: bundle.budgetItems.length,
          items: bundle.budgetItems.map((b) => ({
            id: b.id,
            name: b.name,
            category: b.category,
            total_price: b.total_price,
            currency: b.currency ?? bundle.trip.currency,
          })),
        },
        reservations: bundle.reservations.map((r) => ({
          id: r.id,
          title: r.title,
          type: r.type,
          status: r.status,
          confirmation_number: r.confirmation_number ?? null,
          location: r.location ?? null,
        })),
        todos: {
          total: bundle.todoItems.length,
          open: bundle.todoItems.filter((t) => !t.checked).length,
        },
        packing: {
          total: bundle.packingItems.length,
          packed: bundle.packingItems.filter((p) => Boolean(p.checked)).length,
        },
      }
    }),
  )

  actions.handle(
    'create_trip',
    wrapHandler(async (args) => {
      const title = asNonEmptyString(args.title, 'title')
      const payload: Record<string, unknown> = { title }
      if (typeof args.description === 'string' && args.description.trim()) {
        payload.description = args.description.trim()
      }
      if (typeof args.currency === 'string' && args.currency.trim()) {
        payload.currency = args.currency.trim().toUpperCase()
      }
      if (typeof args.startDate === 'string' && args.startDate.trim()) {
        payload.start_date = args.startDate.trim()
      }
      if (typeof args.endDate === 'string' && args.endDate.trim()) {
        payload.end_date = args.endDate.trim()
      }
      if (!payload.start_date && !payload.end_date) {
        const dc = args.dayCount != null ? Number(args.dayCount) : 3
        payload.day_count = Number.isInteger(dc) && dc >= 1 ? dc : 3
      }
      const res = (await tripsApi.create(payload as Parameters<typeof tripsApi.create>[0])) as {
        trip?: Trip
      }
      const trip = res.trip
      return {
        tripId: trip?.id,
        title: trip?.title ?? title,
        currency: trip?.currency ?? payload.currency ?? 'EUR',
      }
    }),
  )

  actions.handle(
    'add_trip_place',
    wrapHandler(async (args) => {
      const tripId = asPositiveInt(args.tripId, 'tripId')
      const name = asNonEmptyString(args.name, 'name')
      const payload: Record<string, unknown> = { name }
      if (typeof args.address === 'string' && args.address.trim()) payload.address = args.address.trim()
      if (typeof args.notes === 'string' && args.notes.trim()) payload.notes = args.notes.trim()
      if (typeof args.lat === 'number' && Number.isFinite(args.lat)) payload.lat = args.lat
      if (typeof args.lng === 'number' && Number.isFinite(args.lng)) payload.lng = args.lng

      const created = await placesApi.create(tripId, payload as Parameters<typeof placesApi.create>[1])
      const placeId = created.place.id
      let assignedDayNumber: number | null = null
      let assignmentId: number | null = null

      if (args.dayNumber != null) {
        const dayNum = asPositiveInt(args.dayNumber, 'dayNumber')
        const dayId = await resolveDayIdByNumber(tripId, dayNum)
        const assignRes = (await assignmentsApi.create(tripId, dayId, {
          place_id: placeId,
        })) as { assignment?: { id?: number }; id?: number }
        assignedDayNumber = dayNum
        assignmentId = assignRes?.assignment?.id ?? assignRes?.id ?? null
      }

      await syncTripStoreIfActive(tripId)
      return {
        tripId,
        placeId,
        name: created.place.name,
        assignedDayNumber,
        assignmentId,
      }
    }),
  )

  actions.handle(
    'add_trip_expense',
    wrapHandler(async (args) => {
      const tripId = asPositiveInt(args.tripId, 'tripId')
      const name = asNonEmptyString(args.name, 'name')
      const totalPrice = Number(args.totalPrice)
      if (!Number.isFinite(totalPrice) || totalPrice < 0) {
        throw new Error('totalPrice must be a non-negative number')
      }
      const res = (await budgetApi.create(tripId, {
        name,
        total_price: totalPrice,
        category: typeof args.category === 'string' && args.category.trim() ? args.category.trim() : 'other',
        ...(typeof args.currency === 'string' && args.currency.trim()
          ? { currency: args.currency.trim().toUpperCase() }
          : {}),
        ...(typeof args.note === 'string' && args.note.trim() ? { note: args.note.trim() } : {}),
        ...(typeof args.expenseDate === 'string' && args.expenseDate.trim()
          ? { expense_date: args.expenseDate.trim() }
          : {}),
      })) as { item?: { id?: number; name?: string; total_price?: number; category?: string } }
      await syncTripStoreIfActive(tripId)
      return {
        tripId,
        expenseId: res?.item?.id ?? null,
        name: res?.item?.name ?? name,
        totalPrice: res?.item?.total_price ?? totalPrice,
        category: res?.item?.category ?? (args.category || 'other'),
      }
    }),
  )

  actions.handle(
    'add_trip_reservation',
    wrapHandler(async (args) => {
      const tripId = asPositiveInt(args.tripId, 'tripId')
      const title = asNonEmptyString(args.title, 'title')
      const payload: Record<string, unknown> = {
        title,
        type: typeof args.type === 'string' && args.type.trim() ? args.type.trim() : 'hotel',
        status: typeof args.status === 'string' && args.status.trim() ? args.status.trim() : 'confirmed',
      }
      if (typeof args.confirmationNumber === 'string' && args.confirmationNumber.trim()) {
        payload.confirmation_number = args.confirmationNumber.trim()
      }
      if (typeof args.location === 'string' && args.location.trim()) {
        payload.location = args.location.trim()
      }
      if (typeof args.reservationTime === 'string' && args.reservationTime.trim()) {
        payload.reservation_time = args.reservationTime.trim()
      }
      if (typeof args.notes === 'string' && args.notes.trim()) {
        payload.notes = args.notes.trim()
      }
      if (args.dayNumber != null) {
        const dayNum = asPositiveInt(args.dayNumber, 'dayNumber')
        payload.day_id = await resolveDayIdByNumber(tripId, dayNum)
      }
      const res = (await reservationsApi.create(
        tripId,
        payload as Parameters<typeof reservationsApi.create>[1],
      )) as { reservation?: { id?: number; title?: string; confirmation_number?: string | null } }
      await syncTripStoreIfActive(tripId)
      return {
        tripId,
        reservationId: res?.reservation?.id ?? null,
        title: res?.reservation?.title ?? title,
        confirmationNumber: res?.reservation?.confirmation_number ?? payload.confirmation_number ?? null,
      }
    }),
  )

  actions.handle(
    'audit_trip_readiness',
    wrapHandler(async (args) => {
      const tripId = asPositiveInt(args.tripId, 'tripId')
      const bundle = await fetchFullTripData(tripId)
      return auditTripReadiness(bundle)
    }),
  )

  actions.handle(
    'export_trip_brief',
    wrapHandler(async (args) => {
      const tripId = asPositiveInt(args.tripId, 'tripId')
      const bundle = await fetchFullTripData(tripId)
      return generateTripMarkdownBrief(bundle, {
        includeSchedule: args.includeSchedule !== false,
        includeReservations: args.includeReservations !== false,
        includeBudget: args.includeBudget !== false,
        includeUnplanned: args.includeUnplanned !== false,
        includeTodos: args.includeTodos !== false,
      })
    }),
  )

  actions.handle(
    'export_trip_snapshot',
    wrapHandler(async (args) => {
      const tripId = asPositiveInt(args.tripId, 'tripId')
      const bundle = await fetchFullTripData(tripId)
      return buildTripSnapshot(bundle)
    }),
  )

  actions.handle(
    'import_trip_snapshot',
    wrapHandler(async (args) => {
      if (args.snapshot == null) {
        throw new Error('snapshot is required')
      }
      const titleOverride = typeof args.titleOverride === 'string' ? args.titleOverride : undefined
      return await importTripSnapshot(args.snapshot as string | Parameters<typeof importTripSnapshot>[0], titleOverride)
    }),
  )

  actions.handle(
    'rebalance_trip_days',
    wrapHandler(async (args) => {
      const tripId = asPositiveInt(args.tripId, 'tripId')
      const mode: RebalanceMode =
        args.mode === 'rebalance_all' ? 'rebalance_all' : 'assign_unplanned'
      const shouldApply = args.apply === true
      const bundle = await fetchFullTripData(tripId)
      const plan = computeDayBalancePlan(bundle, mode)
      if (!shouldApply || plan.operations.length === 0) {
        return { applied: false, plan }
      }
      const result = await applyDayBalancePlan(tripId, plan)
      return { applied: true, result, plan }
    }),
  )
}

export async function openTripInNewWindow(tripId: number | string): Promise<{ opened: boolean; message: string }> {
  try {
    const mod = (await import('acde:open')) as {
      default?: (
        app: string,
        req?: Record<string, unknown>,
        options?: { newWindow?: boolean },
      ) => Promise<unknown>
      open?: (
        app: string,
        req?: Record<string, unknown>,
        options?: { newWindow?: boolean },
      ) => Promise<unknown>
    }
    const openFn = mod?.default ?? mod?.open
    if (typeof openFn !== 'function') {
      return { opened: false, message: 'Multi-window opening is unavailable in this host' }
    }
    await openFn('trek', { kind: 'open-trip', tripId: Number(tripId) }, { newWindow: true })
    return { opened: true, message: 'Opened trip in a new window' }
  } catch (err) {
    return {
      opened: false,
      message: err instanceof Error ? err.message : 'Unable to open a second window',
    }
  }
}

export async function registerOpenTripRequestHandler(): Promise<void> {
  if (windowListenerRegistered) return
  windowListenerRegistered = true

  try {
    const mod = (await import('acde:window')) as {
      default?: { on?: (event: string, fn: (req: unknown) => void) => () => boolean }
      window?: { on?: (event: string, fn: (req: unknown) => void) => () => boolean }
    }
    const win = mod?.default ?? mod?.window
    if (!win || typeof win.on !== 'function') return

    win.on('request', (req: unknown) => {
      if (!req || typeof req !== 'object') return
      const payload = req as { kind?: string; tripId?: number | string }
      if (payload.kind === 'open-trip' && payload.tripId != null) {
        const target = `/trips/${payload.tripId}`
        const handled = !window.dispatchEvent(
          new CustomEvent('dopame:navigate', { detail: { path: target }, cancelable: true }),
        )
        if (!handled && window.location.pathname !== target) {
          window.location.assign(target)
        }
      }
    })
  } catch {
    // Running outside Dopame window host; ignore gracefully.
  }
}
