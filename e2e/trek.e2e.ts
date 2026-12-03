import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Acde, E2eRun, expect, test, type AppWindow } from 'acdev/test'

const PROJECT_ROOT = path.resolve(import.meta.dir, '..')

async function waitForVisible(
  locator: ReturnType<AppWindow['getByRole']>,
  timeout = 30000,
): Promise<void> {
  const deadline = Date.now() + timeout
  let lastErr: unknown = null
  while (Date.now() < deadline) {
    try {
      if (await locator.isVisible()) return
    } catch (err) {
      lastErr = err
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  if (lastErr instanceof Error) throw lastErr
  await expect(locator).toBeVisible({ timeout: 2000 })
}

async function dismissChangelogIfVisible(win: AppWindow): Promise<void> {
  const closeBtn = win.getByRole('button', { name: 'Close', exact: true })
  try {
    await closeBtn.waitFor({ state: 'visible', timeout: 2500 })
    await closeBtn.click()
    await closeBtn.waitFor({ state: 'hidden', timeout: 5000 })
  } catch {
    // Modal not shown on this view; continue normally.
  }
}

async function registerFirstUser(
  win: AppWindow,
  user: { username: string; email: string; password: string },
): Promise<void> {
  await waitForVisible(win.getByRole('textbox', { name: 'Username' }), 30000)
  await win.getByRole('textbox', { name: 'Username' }).fill(user.username)
  await win.getByRole('textbox', { name: 'Email' }).fill(user.email)
  await win.getByRole('textbox', { name: 'Password' }).fill(user.password)
  await win.getByRole('button', { name: 'Create Account' }).click()
  await waitForVisible(win.getByRole('button', { name: 'New Trip' }).first(), 30000)
  await dismissChangelogIfVisible(win)
}

async function createTripViaUi(
  win: AppWindow,
  title: string,
  days = '3',
): Promise<number> {
  await win.getByRole('button', { name: 'New Trip' }).first().click()
  const dialog = win.getByRole('dialog', { name: 'Create New Trip' })
  await expect(dialog).toBeVisible({ timeout: 10000 })
  const titleInput = dialog.getByRole('textbox', { name: 'Title', exact: true })
  await expect(titleInput).toBeVisible({ timeout: 10000 })
  await titleInput.fill(title)

  const daysInput = dialog.getByRole('textbox', { name: 'Number of Days', exact: true })
  if (await daysInput.isVisible()) {
    await daysInput.fill(days)
  }

  await dialog.getByRole('button', { name: 'Create New Trip', exact: true }).click()
  const tripHeading = win.getByRole('heading', { name: title, exact: true }).first()
  await waitForVisible(tripHeading, 15000)
  await tripHeading.click()
  await waitForVisible(win.getByRole('button', { name: 'Open Trip Toolkit' }), 25000)
  const pathname = await win.evaluate<string>('window.location.pathname')
  const match = pathname.match(/\/trips\/(\d+)/)
  expect(match).not.toBeNull()
  return Number(match![1])
}

async function assertNoConsoleErrors(win: AppWindow, label: string): Promise<void> {
  const page = await win.console({ level: 'error' })
  if (page.entries.length > 0) {
    throw new Error(
      `${label} recorded ${page.entries.length} console error(s):\n${page.entries.map((e) => `  - [${e.kind}] ${e.text}`).join('\n')}`,
    )
  }
}

function persistentEnv(rootDir: string): Record<string, string> {
  const storageDir = path.join(rootDir, 'storage')
  fs.mkdirSync(storageDir, { recursive: true })
  return {
    ...E2eRun.env(rootDir),
    ACDE_STORAGE: storageDir,
  }
}

test(
  'two-pass core workflow, 11 acde:actions, 4 new features, and offline list view',
  { timeout: 180000 },
  async ({ acde }) => {
    // Use a dedicated persistent Dopame storage root (real Dopame OS keeps cookies/localStorage across reloads)
    await acde.close()
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trek-twopass-'))
    let sess: Acde | null = null
    try {
      sess = await Acde.launch({
        dirs: [PROJECT_ROOT],
        env: persistentEnv(rootDir),
        headless: true,
        startTimeout: 120000,
      })
      const win = sess.window('trek')
      await win.waitFor({ state: 'open', timeout: 30000 })

      // 1. Pre-auth acde:actions guard must return clean unauthenticated error
      await waitForVisible(win.getByRole('textbox', { name: 'Username' }), 30000)
      const unauth = await sess.action('trek', 'list_trips', {})
      expect('error' in unauth).toBe(true)
      if ('error' in unauth) {
        expect(unauth.error.code).toBe('unauthenticated')
      }

      // 2. Register & sign in via accessible roles
      await registerFirstUser(win, {
        username: 'alice',
        email: 'alice@example.com',
        password: 'TrekPass123!',
      })

      // 3. Pass 1 — Create trip via UI and populate places, budget, and reservations via acde:actions
      const tripId = await createTripViaUi(win, 'Kyoto Autumn Escape', '3')

      const place1 = await sess.action('trek', 'add_trip_place', {
        tripId,
        name: 'Fushimi Inari Taisha',
        address: '68 Fukakusa Yabunouchicho, Kyoto',
        lat: 34.9671,
        lng: 135.7727,
        dayNumber: 1,
      })
      expect('ok' in place1 && place1.ok).toBe(true)

      const place2 = await sess.action('trek', 'add_trip_place', {
        tripId,
        name: 'Arashiyama Bamboo Grove',
        address: 'Sagaogurayama Tabuchiyamacho, Kyoto',
        lat: 35.017,
        lng: 135.6713,
      })
      expect('ok' in place2 && place2.ok).toBe(true)

      const place3 = await sess.action('trek', 'add_trip_place', {
        tripId,
        name: 'Kinkaku-ji Golden Pavilion',
        address: '1 Kinkakujicho, Kita Ward, Kyoto',
        lat: 35.0394,
        lng: 135.7292,
      })
      expect('ok' in place3 && place3.ok).toBe(true)

      const exp1 = await sess.action('trek', 'add_trip_expense', {
        tripId,
        name: 'Kyoto Ryokan Stay',
        totalPrice: 240,
        category: 'accommodation',
        currency: 'EUR',
      })
      expect('ok' in exp1 && exp1.ok).toBe(true)

      const res1 = await sess.action('trek', 'add_trip_reservation', {
        tripId,
        title: 'Hoshinoya Kyoto',
        type: 'hotel',
        status: 'confirmed',
        confirmationNumber: 'KY-2026-881',
        location: 'Arashiyama, Kyoto',
        dayNumber: 1,
      })
      expect('ok' in res1 && res1.ok).toBe(true)

      // Verify Fushimi Inari appears live in the planner sidebar
      await expect(win.getByText('Fushimi Inari Taisha').first()).toBeVisible({ timeout: 15000 })

      // 4. Exercise all 4 new features inside Trip Toolkit UI drawer
      await win.getByRole('button', { name: 'Open Trip Toolkit' }).click()
      const toolkit = win.getByRole('dialog', { name: 'Trip Toolkit' })
      await expect(toolkit).toBeVisible({ timeout: 10000 })

      // Feature 1: Readiness Audit + one-click Add to Todo (drawer must stay open)
      await expect(toolkit.getByText(/Pre-Departure Score/i)).toBeVisible({ timeout: 10000 })
      const firstAddTodo = toolkit.getByRole('button', { name: /^Add todo:/i }).first()
      await expect(firstAddTodo).toBeVisible({ timeout: 10000 })
      await firstAddTodo.click()
      await expect(toolkit).toBeVisible()
      await expect(toolkit.getByRole('button', { name: /^Add todo:/i }).first()).toBeDisabled({
        timeout: 10000,
      })

      // Feature 4: Smart Multi-Day Auto-Planner & Load Balancer
      await toolkit.getByRole('tab', { name: 'Day Rebalancer' }).click()
      await expect(toolkit.getByText('Arashiyama Bamboo Grove')).toBeVisible({ timeout: 10000 })
      const applyPlanBtn = toolkit.getByRole('button', { name: 'Apply Day Balance Plan' })
      await expect(applyPlanBtn).toBeEnabled({ timeout: 10000 })
      await applyPlanBtn.click()
      await expect(applyPlanBtn).toBeDisabled({ timeout: 15000 })

      // Re-check Readiness Audit reflects 3/3 days planned
      await toolkit.getByRole('tab', { name: 'Readiness Audit' }).click()
      await expect(toolkit.getByText('3/3')).toBeVisible({ timeout: 10000 })

      // Feature 3: Structured Markdown Brief Generator
      await toolkit.getByRole('tab', { name: 'Markdown Brief' }).click()
      const briefBox = toolkit.getByRole('textbox', { name: 'Markdown itinerary brief' })
      await expect(briefBox).toBeVisible({ timeout: 10000 })
      const briefText = await win.evaluate<string>(
        `document.querySelector('textarea[aria-label="Markdown itinerary brief"]')?.value || ''`,
      )
      expect(briefText).toContain('# Kyoto Autumn Escape')
      expect(briefText).toContain('Fushimi Inari Taisha')
      expect(briefText).toContain('Arashiyama Bamboo Grove')
      expect(briefText).toContain('Hoshinoya Kyoto')
      expect(briefText).toContain('Kyoto Ryokan Stay')

      // Feature 2: Portable JSON Snapshot Export & Re-Import into new trip
      await toolkit.getByRole('tab', { name: 'JSON Snapshot' }).click()
      await toolkit.getByRole('button', { name: 'Load Into Importer' }).click()
      await toolkit.getByRole('button', { name: 'Import Snapshot Trip' }).click()
      await expect(win.getByText('Kyoto Autumn Escape (Snapshot Copy)').first()).toBeVisible({
        timeout: 20000,
      })

      const clonedPath = await win.evaluate<string>('window.location.pathname')
      const clonedMatch = clonedPath.match(/\/trips\/(\d+)/)
      expect(clonedMatch).not.toBeNull()
      const clonedTripId = Number(clonedMatch![1])
      expect(clonedTripId).not.toBe(tripId)

      // 5. Verify all remaining acde:actions end-to-end
      const listRes = await sess.action('trek', 'list_trips', {})
      expect('ok' in listRes && listRes.ok).toBe(true)
      const listOut = ('ok' in listRes ? listRes.output : null) as { count: number }
      expect(listOut.count).toBeGreaterThanOrEqual(2)

      const overviewRes = await sess.action('trek', 'get_trip_overview', { tripId: clonedTripId })
      expect('ok' in overviewRes && overviewRes.ok).toBe(true)
      const overview = ('ok' in overviewRes ? overviewRes.output : null) as {
        places: unknown[]
        budget: { itemCount: number; total: number }
        reservations: unknown[]
        todos: { total: number }
      }
      expect(overview.places.length).toBe(3)
      expect(overview.budget.itemCount).toBe(1)
      expect(overview.budget.total).toBe(240)
      expect(overview.reservations.length).toBe(1)
      expect(overview.todos.total).toBeGreaterThanOrEqual(1)

      const auditRes = await sess.action('trek', 'audit_trip_readiness', { tripId })
      expect('ok' in auditRes && auditRes.ok).toBe(true)
      const auditOut = ('ok' in auditRes ? auditRes.output : null) as { score: number }
      expect(auditOut.score).toBeGreaterThanOrEqual(70)

      const briefRes = await sess.action('trek', 'export_trip_brief', {
        tripId,
        includeBudget: false,
      })
      expect('ok' in briefRes && briefRes.ok).toBe(true)
      const briefOut = ('ok' in briefRes ? briefRes.output : null) as { markdown: string }
      expect(briefOut.markdown).toContain('# Kyoto Autumn Escape')
      expect(briefOut.markdown).not.toContain('## Budget')

      const snapRes = await sess.action('trek', 'export_trip_snapshot', { tripId })
      expect('ok' in snapRes && snapRes.ok).toBe(true)
      const snapOut = ('ok' in snapRes ? snapRes.output : null) as { schema: string }
      expect(snapOut.schema).toBe('trek-trip-snapshot-v1')

      const createdViaAction = await sess.action('trek', 'create_trip', {
        title: 'Osaka Food Weekend',
        dayCount: 2,
        currency: 'JPY',
      })
      expect('ok' in createdViaAction && createdViaAction.ok).toBe(true)
      const osakaId = (('ok' in createdViaAction ? createdViaAction.output : null) as { tripId: number }).tripId
      expect(osakaId).toBeGreaterThan(0)

      const importRes = await sess.action('trek', 'import_trip_snapshot', {
        snapshot: snapOut,
        titleOverride: 'Kyoto Action Clone',
      })
      expect('ok' in importRes && importRes.ok).toBe(true)

      const dryRunRebalance = await sess.action('trek', 'rebalance_trip_days', {
        tripId,
        mode: 'rebalance_all',
        apply: false,
      })
      expect('ok' in dryRunRebalance && dryRunRebalance.ok).toBe(true)

      // 6. Offline list-view check + Pass 2 stability reusing Pass 1's persisted data
      await win.route(/openstreetmap\.org|openfreemap\.org|tile\.|nominatim/, {
        status: 503,
        body: '',
      })

      // Navigate back to Trip #1 and run Pass 2 additions reusing Pass 1 data
      await win.evaluate(`window.location.assign('/trips/${tripId}')`)
      await waitForVisible(win.getByRole('button', { name: 'Open Trip Toolkit' }), 25000)
      await expect(win.getByText('Fushimi Inari Taisha').first()).toBeVisible({ timeout: 15000 })

      const p2Place = await sess.action('trek', 'add_trip_place', {
        tripId,
        name: 'Nishiki Market',
        lat: 35.005,
        lng: 135.7649,
        dayNumber: 2,
      })
      expect('ok' in p2Place && p2Place.ok).toBe(true)

      const p2Exp = await sess.action('trek', 'add_trip_expense', {
        tripId,
        name: 'Matcha Tasting',
        totalPrice: 18,
        category: 'food',
        currency: 'EUR',
      })
      expect('ok' in p2Exp && p2Exp.ok).toBe(true)

      const p2Res = await sess.action('trek', 'add_trip_reservation', {
        tripId,
        title: 'Shinkansen Nozomi 24',
        type: 'train',
        status: 'confirmed',
        confirmationNumber: 'JR-9910',
        dayNumber: 3,
      })
      expect('ok' in p2Res && p2Res.ok).toBe(true)

      // Full document reload while external map tiles are blocked, confirming Pass 1 & Pass 2 records persist intact
      await win.evaluate(`window.location.assign('/trips/${tripId}?offline=1')`)
      await expect
        .poll(async () => win.evaluate<string>('window.location.search').catch(() => ''), {
          timeout: 15000,
        })
        .toBe('?offline=1')
      await waitForVisible(win.getByRole('button', { name: 'Open Trip Toolkit' }), 25000)
      await waitForVisible(win.getByText('Fushimi Inari Taisha').first(), 25000)
      await expect(win.getByText('Nishiki Market').first()).toBeVisible({ timeout: 15000 })

      const finalOverview = await sess.action('trek', 'get_trip_overview', { tripId })
      expect('ok' in finalOverview && finalOverview.ok).toBe(true)
      const finalOut = ('ok' in finalOverview ? finalOverview.output : null) as {
        places: unknown[]
        budget: { itemCount: number; total: number }
        reservations: unknown[]
      }
      expect(finalOut.places.length).toBe(4)
      expect(finalOut.budget.itemCount).toBe(2)
      expect(finalOut.budget.total).toBe(258)
      expect(finalOut.reservations.length).toBe(2)

      await assertNoConsoleErrors(win, 'two-pass workflow')
    } finally {
      if (sess && !sess.closed) {
        await sess.close()
      }
      fs.rmSync(rootDir, { recursive: true, force: true })
    }
  },
)

test(
  'cold-restart persistence preserves trips, places, budget, reservations, and user settings',
  { timeout: 180000 },
  async ({ acde }) => {
    await acde.close()
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trek-restart-'))
    const env = persistentEnv(rootDir)

    let tripId = 0
    let s1: Acde | null = null
    let s2: Acde | null = null
    try {
      // Session 1: register, create data, and change a persisted setting (Distance Unit -> mi Imperial)
      s1 = await Acde.launch({
        dirs: [PROJECT_ROOT],
        env,
        headless: true,
        startTimeout: 120000,
      })
      const win1 = s1.window('trek')
      await win1.waitFor({ state: 'open', timeout: 30000 })

      await registerFirstUser(win1, {
        username: 'persist_user',
        email: 'persist@example.com',
        password: 'PersistPass123!',
      })

      tripId = await createTripViaUi(win1, 'Sapporo Winter Persistence', '2')
      const p = await s1.action('trek', 'add_trip_place', {
        tripId,
        name: 'Odori Park',
        lat: 43.0598,
        lng: 141.3469,
        dayNumber: 1,
      })
      expect('ok' in p && p.ok).toBe(true)

      const e = await s1.action('trek', 'add_trip_expense', {
        tripId,
        name: 'JR Hokkaido Pass',
        totalPrice: 135,
        category: 'transport',
        currency: 'EUR',
      })
      expect('ok' in e && e.ok).toBe(true)

      const r = await s1.action('trek', 'add_trip_reservation', {
        tripId,
        title: 'Cross Hotel Sapporo',
        type: 'hotel',
        status: 'confirmed',
        confirmationNumber: 'SPK-772',
        dayNumber: 1,
      })
      expect('ok' in r && r.ok).toBe(true)

      // Change user setting in /settings UI and confirm backend stores it
      await win1.evaluate(`window.location.assign('/settings')`)
      const imperialBtn = win1.getByRole('button', { name: 'mi Imperial' })
      await waitForVisible(imperialBtn, 25000)
      await imperialBtn.click()
      await expect.poll(
        async () =>
          win1.evaluate<string>(
            `fetch('/api/settings').then(r => r.json()).then(d => (d.settings || d).distance_unit || '')`,
          ),
        { timeout: 10000 },
      ).toBe('imperial')

      await assertNoConsoleErrors(win1, 'cold-restart session 1')

      // Completely quit Session 1 (web + backend shut down)
      await s1.close()
      s1 = null

      // Session 2: cold-launch a fresh Dopame OS session reusing the exact same user home + storage directory
      s2 = await Acde.launch({
        dirs: [PROJECT_ROOT],
        env,
        headless: true,
        startTimeout: 120000,
      })
      const win2 = s2.window('trek')
      await win2.waitFor({ state: 'open', timeout: 30000 })

      // Must remain signed in (no login screen) and show saved trip on Dashboard
      await waitForVisible(win2.getByText('Sapporo Winter Persistence').first(), 30000)

      // Verify persisted data via acde:actions
      const overviewRes = await s2.action('trek', 'get_trip_overview', { tripId })
      expect('ok' in overviewRes && overviewRes.ok).toBe(true)
      const overview = ('ok' in overviewRes ? overviewRes.output : null) as {
        trip: { title: string }
        places: Array<{ name: string }>
        budget: { total: number; itemCount: number }
        reservations: Array<{ title: string; confirmation_number: string | null }>
      }
      expect(overview.trip.title).toBe('Sapporo Winter Persistence')
      expect(overview.places.map((x) => x.name)).toContain('Odori Park')
      expect(overview.budget.itemCount).toBe(1)
      expect(overview.budget.total).toBe(135)
      expect(overview.reservations[0]?.title).toBe('Cross Hotel Sapporo')
      expect(overview.reservations[0]?.confirmation_number).toBe('SPK-772')

      // Verify persisted user setting survived cold restart
      await win2.evaluate(`window.location.assign('/settings')`)
      await waitForVisible(win2.getByRole('button', { name: 'mi Imperial' }), 25000)
      const persistedUnit = await win2.evaluate<string>(
        `fetch('/api/settings').then(r => r.json()).then(d => (d.settings || d).distance_unit || '')`,
      )
      expect(persistedUnit).toBe('imperial')

      await assertNoConsoleErrors(win2, 'cold-restart session 2')
    } finally {
      if (s1 && !s1.closed) await s1.close()
      if (s2 && !s2.closed) await s2.close()
      fs.rmSync(rootDir, { recursive: true, force: true })
    }
  },
)

test(
  'two-window simultaneous editing syncs changes in real time via WebSocket',
  { timeout: 180000 },
  async ({ acde }) => {
    // Shut down default single-app session to launch a desktop multi-window session cleanly
    await acde.close()

    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'trek-multiwin-'))
    const deskDir = path.join(tmpBase, 'desk')
    const homeDir = path.join(tmpBase, 'home')
    fs.mkdirSync(deskDir, { recursive: true })
    fs.mkdirSync(homeDir, { recursive: true })

    fs.writeFileSync(
      path.join(deskDir, 'acde.config.jsonc'),
      JSON.stringify(
        {
          type: 'desktop',
          id: 'trek-sync-desk',
          label: 'trek-sync-desk',
          entry: 'index.html',
          services: {},
          apps: [],
        },
        null,
        2,
      ),
    )
    fs.writeFileSync(
      path.join(deskDir, 'index.html'),
      '<!doctype html><html><head><meta charset="utf-8"><title>desk</title></head><body></body></html>\n',
    )

    let multi: Acde | null = null
    try {
      multi = await Acde.launch({
        dirs: [PROJECT_ROOT, deskDir],
        env: persistentEnv(homeDir),
        headless: true,
        startTimeout: 120000,
      })

      const win1 = await multi.open('trek', { timeout: 30000 })
      await registerFirstUser(win1, {
        username: 'sync_user',
        email: 'sync@example.com',
        password: 'SyncPass123!',
      })

      const tripId = await createTripViaUi(win1, 'Two-Window Live Sync Trip', '2')

      // Trigger multi-window open from Window 1 ("Open trip in new window")
      const openWinBtn = win1.getByRole('button', { name: 'Open trip in new window' })
      await expect(openWinBtn).toBeVisible({ timeout: 10000 })

      // Auto-allow optional open capability if runtime prompts
      const allowPromise = multi
        .allow({ app: 'trek', capability: 'open', timeout: 5000 })
        .catch(() => null)
      await openWinBtn.click()
      await allowPromise

      // Wait for Window 2 to open
      await expect
        .poll(async () => (await multi!.windows()).filter((w) => w.app === 'trek').length, {
          timeout: 20000,
        })
        .toBe(2)

      const allWins = (await multi.windows()).filter((w) => w.app === 'trek')
      const win1Info = await win1.info()
      const win2Info = allWins.find((w) => w.id !== win1Info.id)
      expect(win2Info).toBeDefined()
      const win2 = multi.window({ id: win2Info!.id })
      await win2.waitFor({ state: 'open', timeout: 20000 })

      // Confirm Window 2 opened directly on the same trip via open-trip request
      await waitForVisible(win2.getByRole('button', { name: 'Open Trip Toolkit' }), 25000)
      const win2Path = await win2.evaluate<string>('window.location.pathname')
      expect(win2Path).toBe(`/trips/${tripId}`)

      // Edit trip from Window 1 side (REST create place + assign to Day 1)
      await win1.evaluate(`(async () => {
        const daysResp = await fetch('/api/trips/${tripId}/days').then(r => r.json());
        const days = Array.isArray(daysResp) ? daysResp : daysResp.days;
        const day1 = days[0];
        const created = await fetch('/api/trips/${tripId}/places', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Gion Hanamikoji Live Sync', lat: 35.0037, lng: 135.7756 })
        }).then(r => r.json());
        await fetch('/api/trips/${tripId}/days/' + day1.id + '/assignments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ place_id: created.place.id })
        });
      })()`)

      // Assert the new place appears LIVE in Window 2 WITHOUT reloading Window 2!
      await expect(win2.getByText('Gion Hanamikoji Live Sync').first()).toBeVisible({
        timeout: 15000,
      })

      await assertNoConsoleErrors(win1, 'multi-window win1')
      await assertNoConsoleErrors(win2, 'multi-window win2')
    } finally {
      if (multi && !multi.closed) {
        await multi.close()
      }
      fs.rmSync(tmpBase, { recursive: true, force: true })
    }
  },
)
