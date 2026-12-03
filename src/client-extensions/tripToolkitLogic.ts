import {
  assignmentsApi,
  budgetApi,
  daysApi,
  packingApi,
  placesApi,
  reservationsApi,
  todoApi,
  tripsApi,
} from '../api/client'
import { useTripStore } from '../store/tripStore'
import type {
  Accommodation,
  Assignment,
  BudgetItem,
  Day,
  PackingItem,
  Place,
  Reservation,
  TodoItem,
  Trip,
  TripMember,
} from '../types'

export interface TripBundleData {
  trip: Trip
  days: Day[]
  places: Place[]
  packingItems: PackingItem[]
  todoItems: TodoItem[]
  budgetItems: BudgetItem[]
  reservations: Reservation[]
  accommodations: Accommodation[]
  members: TripMember[]
}

export async function fetchFullTripData(tripId: number | string): Promise<TripBundleData> {
  const raw = (await tripsApi.bundle(tripId)) as Partial<TripBundleData>
  return {
    trip: raw.trip as Trip,
    days: Array.isArray(raw.days) ? raw.days : [],
    places: Array.isArray(raw.places) ? raw.places : [],
    packingItems: Array.isArray(raw.packingItems) ? raw.packingItems : [],
    todoItems: Array.isArray(raw.todoItems) ? raw.todoItems : [],
    budgetItems: Array.isArray(raw.budgetItems) ? raw.budgetItems : [],
    reservations: Array.isArray(raw.reservations) ? raw.reservations : [],
    accommodations: Array.isArray(raw.accommodations) ? raw.accommodations : [],
    members: Array.isArray(raw.members) ? raw.members : [],
  }
}

export async function syncTripStoreIfActive(tripId: number | string): Promise<void> {
  try {
    const state = useTripStore.getState()
    if (state.trip && String(state.trip.id) === String(tripId)) {
      await state.hydrateActiveTrip(tripId)
    }
  } catch {
    // Store refresh is best-effort when invoked from outside the trip view.
  }
}

function sortedDays(days: Day[]): Day[] {
  return [...days].sort((a, b) => (a.day_number ?? a.id) - (b.day_number ?? b.id))
}

function dayAssignments(day: Day): Assignment[] {
  return Array.isArray(day.assignments)
    ? [...day.assignments].sort((a, b) => (a.order_index ?? 0) - (b.order_index ?? 0))
    : []
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2)
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

// ============================================================================
// Feature 1: Pre-Departure Trip Readiness & Gap Auditor
// ============================================================================

export type AuditSeverity = 'high' | 'warning' | 'info'
export type AuditCategory = 'itinerary' | 'stay' | 'booking' | 'places' | 'budget'

export interface ReadinessIssue {
  id: string
  severity: AuditSeverity
  category: AuditCategory
  title: string
  detail: string
  suggestedTodo: string
}

export interface ReadinessReport {
  tripId: number
  tripTitle: string
  score: number
  grade: 'Ready' | 'Almost Ready' | 'Needs Attention' | 'Early Draft'
  stats: {
    totalDays: number
    plannedDays: number
    emptyDays: number
    totalPlaces: number
    unassignedPlaces: number
    totalReservations: number
    missingConfirmations: number
    totalBudget: number
    currency: string
    openTodos: number
    packedItems: number
    totalPackingItems: number
  }
  issues: ReadinessIssue[]
}

export function auditTripReadiness(data: TripBundleData): ReadinessReport {
  const days = sortedDays(data.days)
  const placesById = new Map(data.places.map((p) => [p.id, p]))
  const assignedPlaceIds = new Set<number>()

  const emptyDayNumbers: number[] = []
  let plannedDays = 0

  for (let i = 0; i < days.length; i++) {
    const day = days[i]
    const dayNum = day.day_number ?? i + 1
    const list = dayAssignments(day)
    if (list.length === 0) {
      emptyDayNumbers.push(dayNum)
    } else {
      plannedDays++
      for (const a of list) {
        const pid = a.place_id ?? a.place?.id
        if (pid != null) assignedPlaceIds.add(Number(pid))
      }
    }
  }

  const unassignedPlaces = data.places.filter((p) => !assignedPlaceIds.has(p.id))
  const issues: ReadinessIssue[] = []
  let penalty = 0

  // 1. Empty days check
  if (days.length === 0) {
    penalty += 25
    issues.push({
      id: 'no-days',
      severity: 'high',
      category: 'itinerary',
      title: 'Trip has no days configured',
      detail: 'Add dates or a day count so stops and stays can be scheduled.',
      suggestedTodo: 'Set travel dates or day count for the trip',
    })
  } else if (emptyDayNumbers.length > 0) {
    const dayList = emptyDayNumbers.map((n) => `Day ${n}`).join(', ')
    const allEmpty = emptyDayNumbers.length === days.length
    penalty += allEmpty ? 25 : Math.min(20, emptyDayNumbers.length * 6)
    issues.push({
      id: `empty-days-${emptyDayNumbers.join('-')}`,
      severity: allEmpty ? 'high' : 'warning',
      category: 'itinerary',
      title: `${emptyDayNumbers.length} unplanned ${emptyDayNumbers.length === 1 ? 'day' : 'days'}`,
      detail: `${dayList} currently ${emptyDayNumbers.length === 1 ? 'has' : 'have'} no stops assigned.`,
      suggestedTodo: `Plan stops for ${dayList}`,
    })
  }

  // 2. Unassigned places sitting in the pool
  if (unassignedPlaces.length > 0) {
    penalty += Math.min(10, unassignedPlaces.length * 2)
    const sample = unassignedPlaces.slice(0, 3).map((p) => p.name).join(', ')
    issues.push({
      id: `unassigned-places-${unassignedPlaces.length}`,
      severity: 'info',
      category: 'itinerary',
      title: `${unassignedPlaces.length} saved ${unassignedPlaces.length === 1 ? 'place is' : 'places are'} not scheduled on a day`,
      detail: `Unplanned pool includes: ${sample}${unassignedPlaces.length > 3 ? ` (+${unassignedPlaces.length - 3} more)` : ''}.`,
      suggestedTodo: `Assign ${unassignedPlaces.length} unplanned place(s) to itinerary days`,
    })
  }

  // 3. Overnight stay coverage (for multi-day trips: nights between Day 1 and Day N)
  if (days.length >= 2) {
    const dayIndexById = new Map(days.map((d, idx) => [d.id, idx]))
    const coveredNights = new Set<number>()

    for (const acc of data.accommodations) {
      const startIdx = dayIndexById.get(acc.start_day_id)
      const endIdx = dayIndexById.get(acc.end_day_id)
      if (startIdx != null && endIdx != null && endIdx > startIdx) {
        for (let n = startIdx; n < endIdx; n++) coveredNights.add(n)
      } else if (startIdx != null) {
        coveredNights.add(startIdx)
      }
    }

    const hotelReservations = data.reservations.filter(
      (r) => r.type === 'hotel' || r.type === 'accommodation',
    )
    for (const r of hotelReservations) {
      if (r.day_id != null && dayIndexById.has(r.day_id)) {
        const s = dayIndexById.get(r.day_id)!
        const e = r.end_day_id != null && dayIndexById.has(r.end_day_id) ? dayIndexById.get(r.end_day_id)! : s + 1
        for (let n = s; n < Math.max(s + 1, e); n++) coveredNights.add(n)
      } else {
        // An undated hotel booking at least covers Night 1 if nothing else is linked
        coveredNights.add(0)
      }
    }

    const uncoveredNights: number[] = []
    for (let n = 0; n < days.length - 1; n++) {
      if (!coveredNights.has(n)) uncoveredNights.push((days[n].day_number ?? n + 1))
    }

    if (uncoveredNights.length > 0) {
      penalty += Math.min(20, uncoveredNights.length * 7)
      const nightLabel = uncoveredNights.map((n) => `Night ${n}`).join(', ')
      issues.push({
        id: `uncovered-nights-${uncoveredNights.join('-')}`,
        severity: uncoveredNights.length === days.length - 1 ? 'high' : 'warning',
        category: 'stay',
        title: `${uncoveredNights.length} overnight ${uncoveredNights.length === 1 ? 'stay' : 'stays'} not booked`,
        detail: `No accommodation or hotel reservation covers ${nightLabel}.`,
        suggestedTodo: `Book accommodation for ${nightLabel}`,
      })
    }
  }

  // 4. Reservations needing confirmation or missing booking references
  let missingConfirmations = 0
  for (const r of data.reservations) {
    if (r.status === 'pending') {
      penalty += 8
      issues.push({
        id: `pending-res-${r.id}`,
        severity: 'high',
        category: 'booking',
        title: `Pending booking: ${r.title}`,
        detail: `Reservation "${r.title}" is still marked pending.`,
        suggestedTodo: `Confirm pending booking: ${r.title}`,
      })
    } else if (!r.confirmation_number || !r.confirmation_number.trim()) {
      missingConfirmations++
      penalty += 5
      issues.push({
        id: `noconf-res-${r.id}`,
        severity: 'warning',
        category: 'booking',
        title: `Missing confirmation code: ${r.title}`,
        detail: `Add a booking reference for "${r.title}" so it is ready offline at check-in.`,
        suggestedTodo: `Record confirmation number for ${r.title}`,
      })
    }
  }

  // 5. Places missing both coordinates and address
  const unlocatedPlaces = data.places.filter(
    (p) => (p.lat == null || p.lng == null) && (!p.address || !p.address.trim()),
  )
  if (unlocatedPlaces.length > 0) {
    penalty += Math.min(12, unlocatedPlaces.length * 4)
    const names = unlocatedPlaces.slice(0, 3).map((p) => p.name).join(', ')
    issues.push({
      id: `unlocated-places-${unlocatedPlaces.length}`,
      severity: 'warning',
      category: 'places',
      title: `${unlocatedPlaces.length} ${unlocatedPlaces.length === 1 ? 'place lacks' : 'places lack'} address and coordinates`,
      detail: `${names}${unlocatedPlaces.length > 3 ? ` (+${unlocatedPlaces.length - 3} more)` : ''} cannot be routed or navigated to.`,
      suggestedTodo: `Add address or map coordinates for ${names}`,
    })
  }

  // 6. Budget tracking check
  const totalBudget = data.budgetItems.reduce((sum, item) => sum + (Number(item.total_price) || 0), 0)
  if (data.budgetItems.length === 0 && (data.places.length > 0 || data.reservations.length > 0)) {
    penalty += 8
    issues.push({
      id: 'no-budget',
      severity: 'info',
      category: 'budget',
      title: 'No budget items recorded yet',
      detail: 'Log key flights, lodging, or daily meal estimates to track trip spend.',
      suggestedTodo: 'Add initial budget estimates for transport, stay, and meals',
    })
  }

  // 7. Open todos check
  const openTodos = data.todoItems.filter((t) => !t.checked).length
  const packedItems = data.packingItems.filter((p) => Boolean(p.checked)).length

  // Suppress unused variable lint for placesById if needed
  void placesById

  const score = Math.max(0, Math.min(100, Math.round(100 - penalty)))
  const grade: ReadinessReport['grade'] =
    score >= 85 ? 'Ready' : score >= 65 ? 'Almost Ready' : score >= 40 ? 'Needs Attention' : 'Early Draft'

  return {
    tripId: data.trip.id,
    tripTitle: data.trip.title,
    score,
    grade,
    stats: {
      totalDays: days.length,
      plannedDays,
      emptyDays: emptyDayNumbers.length,
      totalPlaces: data.places.length,
      unassignedPlaces: unassignedPlaces.length,
      totalReservations: data.reservations.length,
      missingConfirmations,
      totalBudget: Math.round(totalBudget * 100) / 100,
      currency: data.trip.currency || 'EUR',
      openTodos,
      packedItems,
      totalPackingItems: data.packingItems.length,
    },
    issues,
  }
}

export async function createTodoFromIssue(
  tripId: number | string,
  issue: ReadinessIssue,
): Promise<{ created: boolean; item?: TodoItem }> {
  const existingRes = (await todoApi.list(tripId)) as { items?: TodoItem[] }
  const existing = Array.isArray(existingRes?.items) ? existingRes.items : []
  const dup = existing.find((t) => t.name.trim().toLowerCase() === issue.suggestedTodo.trim().toLowerCase())
  if (dup) {
    return { created: false, item: dup }
  }
  const priority = issue.severity === 'high' ? 3 : issue.severity === 'warning' ? 2 : 1
  const created = (await todoApi.create(tripId, {
    name: issue.suggestedTodo,
    category: 'Readiness',
    description: issue.detail,
    priority,
  })) as { item?: TodoItem }
  await syncTripStoreIfActive(tripId)
  return { created: true, item: created?.item }
}

// ============================================================================
// Feature 2: Portable Single-Trip JSON Snapshot Export & Re-Import
// ============================================================================

export interface TripSnapshotV1 {
  schema: 'trek-trip-snapshot-v1'
  exportedAt: string
  trip: {
    title: string
    description: string | null
    start_date: string | null
    end_date: string | null
    currency: string
    day_count: number
  }
  days: Array<{
    day_number: number
    date: string | null
    title: string | null
    notes: string | null
  }>
  places: Array<{
    key: string
    name: string
    description: string | null
    address: string | null
    lat: number | null
    lng: number | null
    notes: string | null
    website: string | null
    phone: string | null
    price: number | null
    currency: string | null
    transport_mode: string | null
  }>
  assignments: Array<{
    day_number: number
    place_key: string
    order_index: number
    notes: string | null
  }>
  budgetItems: Array<{
    name: string
    category: string
    total_price: number
    currency: string | null
    note: string | null
    expense_date: string | null
  }>
  reservations: Array<{
    title: string
    type: string
    status: string
    confirmation_number: string | null
    location: string | null
    reservation_time: string | null
    reservation_end_time: string | null
    notes: string | null
    url: string | null
    day_number: number | null
    end_day_number: number | null
  }>
  packingItems: Array<{
    name: string
    category: string | null
    quantity: number
    checked: boolean
  }>
  todoItems: Array<{
    name: string
    category: string | null
    description: string | null
    due_date: string | null
    priority: number
    checked: boolean
  }>
}

export interface ImportSnapshotResult {
  tripId: number
  title: string
  counts: {
    days: number
    places: number
    assignments: number
    budgetItems: number
    reservations: number
    packingItems: number
    todoItems: number
  }
}

export function buildTripSnapshot(data: TripBundleData): TripSnapshotV1 {
  const days = sortedDays(data.days)
  const dayNumberById = new Map<number, number>()
  days.forEach((d, idx) => dayNumberById.set(d.id, d.day_number ?? idx + 1))

  const placeKeyById = new Map<number, string>()
  const places = data.places.map((p, idx) => {
    const key = `p${idx + 1}`
    placeKeyById.set(p.id, key)
    return {
      key,
      name: p.name,
      description: p.description ?? null,
      address: p.address ?? null,
      lat: p.lat ?? null,
      lng: p.lng ?? null,
      notes: p.notes ?? null,
      website: p.website ?? null,
      phone: p.phone ?? null,
      price: p.price ?? null,
      currency: p.currency ?? null,
      transport_mode: p.transport_mode ?? null,
    }
  })

  const assignments: TripSnapshotV1['assignments'] = []
  for (let i = 0; i < days.length; i++) {
    const day = days[i]
    const dayNum = day.day_number ?? i + 1
    for (const a of dayAssignments(day)) {
      const pid = a.place_id ?? a.place?.id
      if (pid == null) continue
      const placeKey = placeKeyById.get(Number(pid))
      if (!placeKey) continue
      assignments.push({
        day_number: dayNum,
        place_key: placeKey,
        order_index: a.order_index ?? assignments.length,
        notes: a.notes ?? null,
      })
    }
  }

  return {
    schema: 'trek-trip-snapshot-v1',
    exportedAt: new Date().toISOString(),
    trip: {
      title: data.trip.title,
      description: data.trip.description ?? null,
      start_date: data.trip.start_date ?? null,
      end_date: data.trip.end_date ?? null,
      currency: data.trip.currency || 'EUR',
      day_count: days.length || data.trip.day_count || 1,
    },
    days: days.map((d, idx) => ({
      day_number: d.day_number ?? idx + 1,
      date: d.date ?? null,
      title: d.title ?? null,
      notes: d.notes ?? null,
    })),
    places,
    assignments,
    budgetItems: data.budgetItems.map((b) => ({
      name: b.name,
      category: b.category || 'other',
      total_price: Number(b.total_price) || 0,
      currency: b.currency ?? null,
      note: b.note ?? null,
      expense_date: b.expense_date ?? null,
    })),
    reservations: data.reservations.map((r) => ({
      title: r.title,
      type: r.type || 'other',
      status: r.status || 'confirmed',
      confirmation_number: r.confirmation_number ?? null,
      location: r.location ?? null,
      reservation_time: r.reservation_time ?? null,
      reservation_end_time: r.reservation_end_time ?? null,
      notes: r.notes ?? null,
      url: r.url ?? null,
      day_number: r.day_id != null ? (dayNumberById.get(r.day_id) ?? null) : null,
      end_day_number: r.end_day_id != null ? (dayNumberById.get(r.end_day_id) ?? null) : null,
    })),
    packingItems: data.packingItems.map((p) => ({
      name: p.name,
      category: p.category ?? null,
      quantity: p.quantity ?? 1,
      checked: Boolean(p.checked),
    })),
    todoItems: data.todoItems.map((t) => ({
      name: t.name,
      category: t.category ?? null,
      description: t.description ?? null,
      due_date: t.due_date ?? null,
      priority: t.priority ?? 1,
      checked: Boolean(t.checked),
    })),
  }
}

export function parseTripSnapshot(input: string | unknown): TripSnapshotV1 {
  const parsed = typeof input === 'string' ? JSON.parse(input) : input
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Snapshot must be a valid JSON object')
  }
  const obj = parsed as Record<string, unknown>
  if (obj.schema !== 'trek-trip-snapshot-v1') {
    throw new Error('Unsupported snapshot schema (expected "trek-trip-snapshot-v1")')
  }
  const trip = obj.trip as Record<string, unknown> | undefined
  if (!trip || typeof trip.title !== 'string' || !trip.title.trim()) {
    throw new Error('Snapshot is missing trip.title')
  }
  return {
    schema: 'trek-trip-snapshot-v1',
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
    trip: {
      title: trip.title.trim(),
      description: typeof trip.description === 'string' ? trip.description : null,
      start_date: typeof trip.start_date === 'string' ? trip.start_date : null,
      end_date: typeof trip.end_date === 'string' ? trip.end_date : null,
      currency: typeof trip.currency === 'string' && trip.currency ? trip.currency : 'EUR',
      day_count: typeof trip.day_count === 'number' && trip.day_count >= 1 ? Math.floor(trip.day_count) : 1,
    },
    days: Array.isArray(obj.days) ? (obj.days as TripSnapshotV1['days']) : [],
    places: Array.isArray(obj.places) ? (obj.places as TripSnapshotV1['places']) : [],
    assignments: Array.isArray(obj.assignments) ? (obj.assignments as TripSnapshotV1['assignments']) : [],
    budgetItems: Array.isArray(obj.budgetItems) ? (obj.budgetItems as TripSnapshotV1['budgetItems']) : [],
    reservations: Array.isArray(obj.reservations) ? (obj.reservations as TripSnapshotV1['reservations']) : [],
    packingItems: Array.isArray(obj.packingItems) ? (obj.packingItems as TripSnapshotV1['packingItems']) : [],
    todoItems: Array.isArray(obj.todoItems) ? (obj.todoItems as TripSnapshotV1['todoItems']) : [],
  }
}

export async function importTripSnapshot(
  input: string | TripSnapshotV1,
  titleOverride?: string,
): Promise<ImportSnapshotResult> {
  const snap = typeof input === 'string' ? parseTripSnapshot(input) : parseTripSnapshot(input)
  const targetTitle = titleOverride?.trim() || snap.trip.title
  const desiredDays = Math.max(snap.days.length, snap.trip.day_count || 1)

  const createPayload: Record<string, unknown> = {
    title: targetTitle,
    description: snap.trip.description || undefined,
    currency: snap.trip.currency || 'EUR',
  }
  if (snap.trip.start_date && snap.trip.end_date) {
    createPayload.start_date = snap.trip.start_date
    createPayload.end_date = snap.trip.end_date
  } else {
    createPayload.day_count = desiredDays
  }

  const tripRes = (await tripsApi.create(createPayload as Parameters<typeof tripsApi.create>[0])) as {
    trip?: Trip
    id?: number
  }
  const newTripId = Number(tripRes.trip?.id ?? tripRes.id)
  if (!Number.isFinite(newTripId) || newTripId <= 0) {
    throw new Error('Failed to create trip from snapshot')
  }

  // Ensure days exist & restore day titles/notes
  const daysRes = (await daysApi.list(newTripId)) as { days?: Day[] } | Day[]
  let createdDays: Day[] = Array.isArray(daysRes) ? daysRes : Array.isArray(daysRes?.days) ? daysRes.days : []
  while (createdDays.length < desiredDays) {
    const added = await daysApi.create(newTripId, {})
    if (added?.day) createdDays.push(added.day)
    else break
  }
  createdDays = sortedDays(createdDays)

  const dayIdByNumber = new Map<number, number>()
  for (let i = 0; i < createdDays.length; i++) {
    const day = createdDays[i]
    const num = day.day_number ?? i + 1
    dayIdByNumber.set(num, day.id)
    const snapDay = snap.days.find((d) => d.day_number === num) ?? snap.days[i]
    if (snapDay && (snapDay.title || snapDay.notes)) {
      await daysApi.update(newTripId, day.id, {
        ...(snapDay.title ? { title: snapDay.title } : {}),
        ...(snapDay.notes ? { notes: snapDay.notes } : {}),
      })
    }
  }

  // Create places and map old keys -> new IDs
  const placeIdByKey = new Map<string, number>()
  let createdPlaces = 0
  for (const p of snap.places) {
    if (!p.name || !p.name.trim()) continue
    const placeBody: Record<string, unknown> = { name: p.name.trim() }
    if (p.description) placeBody.description = p.description
    if (p.address) placeBody.address = p.address
    if (p.lat != null) placeBody.lat = p.lat
    if (p.lng != null) placeBody.lng = p.lng
    if (p.notes) placeBody.notes = p.notes
    if (p.website) placeBody.website = p.website
    if (p.phone) placeBody.phone = p.phone
    if (p.price != null) placeBody.price = p.price
    if (p.currency) placeBody.currency = p.currency
    if (p.transport_mode) placeBody.transport_mode = p.transport_mode
    const created = await placesApi.create(newTripId, placeBody as Parameters<typeof placesApi.create>[1])
    if (created?.place?.id != null) {
      placeIdByKey.set(p.key, created.place.id)
      createdPlaces++
    }
  }

  // Restore day-place assignments in order
  let createdAssignments = 0
  const sortedAssignments = [...snap.assignments].sort(
    (a, b) => a.day_number - b.day_number || a.order_index - b.order_index,
  )
  for (const a of sortedAssignments) {
    const dayId = dayIdByNumber.get(a.day_number)
    const placeId = placeIdByKey.get(a.place_key)
    if (dayId == null || placeId == null) continue
    await assignmentsApi.create(newTripId, dayId, {
      place_id: placeId,
      ...(a.notes ? { notes: a.notes } : {}),
    })
    createdAssignments++
  }

  // Restore budget items
  let createdBudget = 0
  for (const b of snap.budgetItems) {
    if (!b.name || !b.name.trim()) continue
    await budgetApi.create(newTripId, {
      name: b.name.trim(),
      category: b.category || 'other',
      total_price: Number(b.total_price) || 0,
      ...(b.currency ? { currency: b.currency } : {}),
      ...(b.note ? { note: b.note } : {}),
      ...(b.expense_date ? { expense_date: b.expense_date } : {}),
    })
    createdBudget++
  }

  // Restore reservations
  let createdReservations = 0
  for (const r of snap.reservations) {
    if (!r.title || !r.title.trim()) continue
    const dayId = r.day_number != null ? (dayIdByNumber.get(r.day_number) ?? undefined) : undefined
    const endDayId = r.end_day_number != null ? (dayIdByNumber.get(r.end_day_number) ?? undefined) : undefined
    const resBody: Record<string, unknown> = {
      title: r.title.trim(),
      type: r.type || 'other',
      status: r.status || 'confirmed',
    }
    if (r.confirmation_number) resBody.confirmation_number = r.confirmation_number
    if (r.location) resBody.location = r.location
    if (r.reservation_time) resBody.reservation_time = r.reservation_time
    if (r.reservation_end_time) resBody.reservation_end_time = r.reservation_end_time
    if (r.notes) resBody.notes = r.notes
    if (r.url) resBody.url = r.url
    if (dayId != null) resBody.day_id = dayId
    if (endDayId != null) resBody.end_day_id = endDayId
    await reservationsApi.create(newTripId, resBody as Parameters<typeof reservationsApi.create>[1])
    createdReservations++
  }

  // Restore packing items
  let createdPacking = 0
  for (const p of snap.packingItems) {
    if (!p.name || !p.name.trim()) continue
    await packingApi.create(newTripId, {
      name: p.name.trim(),
      ...(p.category ? { category: p.category } : {}),
      quantity: p.quantity || 1,
      checked: Boolean(p.checked),
    })
    createdPacking++
  }

  // Restore todos
  let createdTodos = 0
  for (const t of snap.todoItems) {
    if (!t.name || !t.name.trim()) continue
    const res = (await todoApi.create(newTripId, {
      name: t.name.trim(),
      ...(t.category ? { category: t.category } : {}),
      ...(t.description ? { description: t.description } : {}),
      ...(t.due_date ? { due_date: t.due_date } : {}),
      priority: t.priority ?? 1,
    })) as { item?: TodoItem }
    if (t.checked && res?.item?.id != null) {
      await todoApi.update(newTripId, res.item.id, { checked: true })
    }
    createdTodos++
  }

  return {
    tripId: newTripId,
    title: targetTitle,
    counts: {
      days: createdDays.length,
      places: createdPlaces,
      assignments: createdAssignments,
      budgetItems: createdBudget,
      reservations: createdReservations,
      packingItems: createdPacking,
      todoItems: createdTodos,
    },
  }
}

// ============================================================================
// Feature 3: Full-Trip Structured Markdown Itinerary Brief Generator
// ============================================================================

export interface MarkdownBriefOptions {
  includeSchedule?: boolean
  includeReservations?: boolean
  includeBudget?: boolean
  includeUnplanned?: boolean
  includeTodos?: boolean
}

export interface MarkdownBriefResult {
  markdown: string
  filename: string
  lineCount: number
  charCount: number
}

function escapeMdCell(text: string | null | undefined): string {
  if (!text) return '—'
  return String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim() || '—'
}

export function generateTripMarkdownBrief(
  data: TripBundleData,
  options: MarkdownBriefOptions = {},
): MarkdownBriefResult {
  const opts = {
    includeSchedule: options.includeSchedule ?? true,
    includeReservations: options.includeReservations ?? true,
    includeBudget: options.includeBudget ?? true,
    includeUnplanned: options.includeUnplanned ?? true,
    includeTodos: options.includeTodos ?? true,
  }

  const days = sortedDays(data.days)
  const placesById = new Map(data.places.map((p) => [p.id, p]))
  const assignedIds = new Set<number>()
  for (const d of days) {
    for (const a of dayAssignments(d)) {
      const pid = a.place_id ?? a.place?.id
      if (pid != null) assignedIds.add(Number(pid))
    }
  }

  const currency = data.trip.currency || 'EUR'
  const totalBudget = data.budgetItems.reduce((sum, b) => sum + (Number(b.total_price) || 0), 0)
  const readiness = auditTripReadiness(data)

  const lines: string[] = []
  lines.push(`# ${data.trip.title}`)
  lines.push('')
  if (data.trip.description?.trim()) {
    lines.push(data.trip.description.trim())
    lines.push('')
  }

  const dateInfo =
    data.trip.start_date && data.trip.end_date
      ? `${data.trip.start_date} to ${data.trip.end_date} (${days.length} days)`
      : `${days.length} ${days.length === 1 ? 'day' : 'days'}`

  lines.push(`- **Duration:** ${dateInfo}`)
  lines.push(`- **Currency:** ${currency}`)
  lines.push(`- **Readiness Score:** ${readiness.score}/100 (${readiness.grade})`)
  lines.push(`- **Summary:** ${data.places.length} places, ${data.reservations.length} reservations, ${totalBudget.toFixed(2)} ${currency} budgeted`)
  lines.push('')

  if (opts.includeSchedule) {
    lines.push('## Day-by-Day Schedule')
    lines.push('')
    if (days.length === 0) {
      lines.push('_No days configured yet._')
      lines.push('')
    } else {
      for (let i = 0; i < days.length; i++) {
        const day = days[i]
        const dayNum = day.day_number ?? i + 1
        const headingParts = [`Day ${dayNum}`]
        if (day.date) headingParts.push(day.date)
        if (day.title) headingParts.push(day.title)
        lines.push(`### ${headingParts.join(' — ')}`)
        if (day.notes?.trim()) {
          lines.push(`> ${day.notes.trim()}`)
        }
        const list = dayAssignments(day)
        if (list.length === 0) {
          lines.push('- _No stops scheduled yet._')
        } else {
          list.forEach((a, idx) => {
            const p = a.place ?? (a.place_id != null ? placesById.get(a.place_id) : undefined)
            const name = p?.name || `Place #${a.place_id}`
            const meta: string[] = []
            if (p?.address) meta.push(p.address)
            if (p?.lat != null && p?.lng != null) {
              meta.push(`${Number(p.lat).toFixed(4)}, ${Number(p.lng).toFixed(4)}`)
            }
            const note = a.notes || p?.notes
            lines.push(`${idx + 1}. **${name}**${meta.length ? ` — ${meta.join(' · ')}` : ''}`)
            if (note?.trim()) lines.push(`   - Note: ${note.trim()}`)
          })
        }
        lines.push('')
      }
    }
  }

  if (opts.includeReservations) {
    lines.push('## Reservations & Confirmations')
    lines.push('')
    if (data.reservations.length === 0) {
      lines.push('_No reservations recorded._')
      lines.push('')
    } else {
      lines.push('| Type | Title | Status | Confirmation | Location | Time |')
      lines.push('| --- | --- | --- | --- | --- | --- |')
      for (const r of data.reservations) {
        lines.push(
          `| ${escapeMdCell(r.type)} | ${escapeMdCell(r.title)} | ${escapeMdCell(r.status)} | ${escapeMdCell(r.confirmation_number)} | ${escapeMdCell(r.location)} | ${escapeMdCell(r.reservation_time)} |`,
        )
      }
      lines.push('')
    }
  }

  if (opts.includeBudget) {
    lines.push('## Budget Summary')
    lines.push('')
    if (data.budgetItems.length === 0) {
      lines.push('_No expenses recorded._')
      lines.push('')
    } else {
      const byCategory = new Map<string, number>()
      for (const item of data.budgetItems) {
        const cat = item.category || 'other'
        byCategory.set(cat, (byCategory.get(cat) || 0) + (Number(item.total_price) || 0))
      }
      lines.push(`**Total:** ${totalBudget.toFixed(2)} ${currency}`)
      lines.push('')
      lines.push('| Expense | Category | Amount | Note |')
      lines.push('| --- | --- | ---: | --- |')
      for (const item of data.budgetItems) {
        const itemCurrency = item.currency || currency
        lines.push(
          `| ${escapeMdCell(item.name)} | ${escapeMdCell(item.category || 'other')} | ${(Number(item.total_price) || 0).toFixed(2)} ${itemCurrency} | ${escapeMdCell(item.note)} |`,
        )
      }
      lines.push('')
      lines.push('**By Category:** ' + [...byCategory.entries()].map(([k, v]) => `${k}: ${v.toFixed(2)} ${currency}`).join(' · '))
      lines.push('')
    }
  }

  if (opts.includeUnplanned) {
    const unplanned = data.places.filter((p) => !assignedIds.has(p.id))
    if (unplanned.length > 0) {
      lines.push('## Unplanned Places Pool')
      lines.push('')
      for (const p of unplanned) {
        lines.push(`- **${p.name}**${p.address ? ` — ${p.address}` : ''}`)
      }
      lines.push('')
    }
  }

  if (opts.includeTodos) {
    lines.push('## Checklist & Packing Status')
    lines.push('')
    const packedCount = data.packingItems.filter((p) => Boolean(p.checked)).length
    lines.push(`- **Packing Progress:** ${packedCount}/${data.packingItems.length} packed`)
    if (data.todoItems.length === 0) {
      lines.push('- _No trip todos recorded._')
    } else {
      for (const item of data.todoItems) {
        lines.push(`- [${item.checked ? 'x' : ' '}] ${item.name}${item.category ? ` (${item.category})` : ''}`)
      }
    }
    lines.push('')
  }

  const markdown = lines.join('\n').trim() + '\n'
  const slug = data.trip.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'trip'
  return {
    markdown,
    filename: `${slug}-itinerary-brief.md`,
    lineCount: markdown.split('\n').length,
    charCount: markdown.length,
  }
}

// ============================================================================
// Feature 4: Smart Multi-Day Auto-Planner & Load Balancer
// ============================================================================

export type RebalanceMode = 'assign_unplanned' | 'rebalance_all'

export interface DayLoadMetric {
  dayId: number
  dayNumber: number
  stops: number
  distanceKm: number
}

export type BalanceOperation =
  | {
      kind: 'create'
      placeId: number
      placeName: string
      targetDayId: number
      targetDayNumber: number
      orderIndex: number
    }
  | {
      kind: 'move'
      assignmentId: number
      placeId: number
      placeName: string
      fromDayNumber: number
      targetDayId: number
      targetDayNumber: number
      orderIndex: number
    }

export interface DayBalancePlan {
  mode: RebalanceMode
  totalDays: number
  before: DayLoadMetric[]
  after: DayLoadMetric[]
  operations: BalanceOperation[]
  summary: string
}

interface StopCoords {
  lat: number | null
  lng: number | null
}

function estimateRouteKm(stops: StopCoords[]): number {
  let km = 0
  let prev: { lat: number; lng: number } | null = null
  for (const s of stops) {
    if (s.lat != null && s.lng != null) {
      if (prev) km += haversineKm(prev.lat, prev.lng, s.lat, s.lng)
      prev = { lat: s.lat, lng: s.lng }
    }
  }
  return Math.round(km * 10) / 10
}

function dayCentroid(stops: StopCoords[]): { lat: number; lng: number } | null {
  const located = stops.filter((s) => s.lat != null && s.lng != null) as Array<{ lat: number; lng: number }>
  if (located.length === 0) return null
  const lat = located.reduce((sum, p) => sum + p.lat, 0) / located.length
  const lng = located.reduce((sum, p) => sum + p.lng, 0) / located.length
  return { lat, lng }
}

export function computeDayBalancePlan(data: TripBundleData, mode: RebalanceMode): DayBalancePlan {
  const days = sortedDays(data.days)
  const placesById = new Map(data.places.map((p) => [p.id, p]))

  if (days.length === 0) {
    return {
      mode,
      totalDays: 0,
      before: [],
      after: [],
      operations: [],
      summary: 'No days available in this trip.',
    }
  }

  interface WorkingStop {
    assignmentId: number | null
    originalDayId: number | null
    originalDayNumber: number | null
    placeId: number
    placeName: string
    lat: number | null
    lng: number | null
  }

  const dayMeta = days.map((d, idx) => ({
    dayId: d.id,
    dayNumber: d.day_number ?? idx + 1,
  }))

  const assignedPlaceIds = new Set<number>()
  const currentBuckets: WorkingStop[][] = days.map((d, idx) => {
    const dayNum = d.day_number ?? idx + 1
    return dayAssignments(d).map((a) => {
      const pid = Number(a.place_id ?? a.place?.id)
      assignedPlaceIds.add(pid)
      const fullPlace = placesById.get(pid)
      const lat = fullPlace?.lat ?? a.place?.lat ?? null
      const lng = fullPlace?.lng ?? a.place?.lng ?? null
      return {
        assignmentId: a.id,
        originalDayId: d.id,
        originalDayNumber: dayNum,
        placeId: pid,
        placeName: fullPlace?.name || a.place?.name || `Place #${pid}`,
        lat: lat != null ? Number(lat) : null,
        lng: lng != null ? Number(lng) : null,
      }
    })
  })

  const before: DayLoadMetric[] = dayMeta.map((m, idx) => ({
    dayId: m.dayId,
    dayNumber: m.dayNumber,
    stops: currentBuckets[idx].length,
    distanceKm: estimateRouteKm(currentBuckets[idx]),
  }))

  const unplanned: WorkingStop[] = data.places
    .filter((p) => !assignedPlaceIds.has(p.id))
    .map((p) => ({
      assignmentId: null,
      originalDayId: null,
      originalDayNumber: null,
      placeId: p.id,
      placeName: p.name,
      lat: p.lat != null ? Number(p.lat) : null,
      lng: p.lng != null ? Number(p.lng) : null,
    }))

  const targetBuckets: WorkingStop[][] = days.map(() => [])

  if (mode === 'assign_unplanned') {
    for (let i = 0; i < days.length; i++) {
      targetBuckets[i] = [...currentBuckets[i]]
    }
    for (const stop of unplanned) {
      // Pick the lightest day; break ties by geographic proximity when coordinates exist
      let bestIdx = 0
      let bestScore = Number.POSITIVE_INFINITY
      for (let i = 0; i < days.length; i++) {
        const loadWeight = targetBuckets[i].length * 100
        let geoPenalty = 0
        if (stop.lat != null && stop.lng != null) {
          const centroid = dayCentroid(targetBuckets[i])
          if (centroid) {
            geoPenalty = Math.min(80, haversineKm(stop.lat, stop.lng, centroid.lat, centroid.lng))
          }
        }
        const score = loadWeight + geoPenalty
        if (score < bestScore) {
          bestScore = score
          bestIdx = i
        }
      }
      targetBuckets[bestIdx].push(stop)
    }
  } else {
    // Rebalance ALL stops (assigned + unplanned) evenly across all days
    const allStops: WorkingStop[] = [...currentBuckets.flat(), ...unplanned]
    if (allStops.length > 0) {
      const located = allStops.filter((s) => s.lat != null && s.lng != null)
      const unlocated = allStops.filter((s) => s.lat == null || s.lng == null)

      // Sort located stops along their primary geographic axis (lat or lng with wider span)
      if (located.length >= 2) {
        const lats = located.map((s) => s.lat!)
        const lngs = located.map((s) => s.lng!)
        const latSpan = Math.max(...lats) - Math.min(...lats)
        const lngSpan = Math.max(...lngs) - Math.min(...lngs)
        located.sort((a, b) => (lngSpan >= latSpan ? a.lng! - b.lng! : a.lat! - b.lat!))
      }

      const ordered = [...located, ...unlocated]
      const baseCount = Math.floor(ordered.length / days.length)
      const remainder = ordered.length % days.length
      let cursor = 0
      for (let i = 0; i < days.length; i++) {
        const take = baseCount + (i < remainder ? 1 : 0)
        targetBuckets[i] = ordered.slice(cursor, cursor + take)
        cursor += take
      }
    }
  }

  const operations: BalanceOperation[] = []
  for (let i = 0; i < days.length; i++) {
    const meta = dayMeta[i]
    const bucket = targetBuckets[i]
    for (let orderIdx = 0; orderIdx < bucket.length; orderIdx++) {
      const stop = bucket[orderIdx]
      if (stop.assignmentId == null) {
        operations.push({
          kind: 'create',
          placeId: stop.placeId,
          placeName: stop.placeName,
          targetDayId: meta.dayId,
          targetDayNumber: meta.dayNumber,
          orderIndex: orderIdx,
        })
      } else if (stop.originalDayId !== meta.dayId) {
        operations.push({
          kind: 'move',
          assignmentId: stop.assignmentId,
          placeId: stop.placeId,
          placeName: stop.placeName,
          fromDayNumber: stop.originalDayNumber ?? 0,
          targetDayId: meta.dayId,
          targetDayNumber: meta.dayNumber,
          orderIndex: orderIdx,
        })
      }
    }
  }

  const after: DayLoadMetric[] = dayMeta.map((m, idx) => ({
    dayId: m.dayId,
    dayNumber: m.dayNumber,
    stops: targetBuckets[idx].length,
    distanceKm: estimateRouteKm(targetBuckets[idx]),
  }))

  const createdCount = operations.filter((o) => o.kind === 'create').length
  const movedCount = operations.filter((o) => o.kind === 'move').length
  const summary =
    operations.length === 0
      ? 'Days are already balanced — no moves required.'
      : `Plan will assign ${createdCount} unplanned ${createdCount === 1 ? 'place' : 'places'} and move ${movedCount} existing ${movedCount === 1 ? 'stop' : 'stops'} across ${days.length} days.`

  return {
    mode,
    totalDays: days.length,
    before,
    after,
    operations,
    summary,
  }
}

export async function applyDayBalancePlan(
  tripId: number | string,
  plan: DayBalancePlan,
): Promise<{ applied: number; created: number; moved: number }> {
  let created = 0
  let moved = 0

  for (const op of plan.operations) {
    if (op.kind === 'create') {
      await assignmentsApi.create(tripId, op.targetDayId, { place_id: op.placeId })
      created++
    } else {
      await assignmentsApi.move(tripId, op.assignmentId, op.targetDayId, op.orderIndex)
      moved++
    }
  }

  await syncTripStoreIfActive(tripId)
  return { applied: created + moved, created, moved }
}
