import { courses as staticCourses } from './courses.js'

const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1']
const LANGS = ['de', 'en']
const MODES = ['Танхим', 'Онлайн', 'Холимог']

/** Max ~900KB payload after base64 — keep under 2mb JSON limit. */
const MAX_DATA_IMAGE = 900_000

export function clean(value, max = 500) {
  return value == null ? '' : String(value).trim().slice(0, max)
}

export function safeImage(url) {
  const v = clean(url, MAX_DATA_IMAGE)
  if (!v) return ''
  if (/^https:\/\/[^\s"'<>]+$/i.test(v)) return v
  if (/^\/[\w\-./]+$/.test(v)) return v
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(v) && v.length <= MAX_DATA_IMAGE) {
    return v
  }
  return ''
}

function slugify(title) {
  const base = clean(title, 40)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return base || 'course'
}

export function courseFromBody(body = {}, { requireTitle = true } = {}) {
  const title = clean(body.title, 80)
  if (requireTitle && !title) return { error: 'Сургалтын нэр заавал' }

  const lang = LANGS.includes(body.lang) ? body.lang : 'de'
  const level = LEVELS.includes(String(body.level || '').toUpperCase())
    ? String(body.level).toUpperCase()
    : 'A1'
  const mode = MODES.includes(body.mode) ? body.mode : 'Танхим'
  const priceMnt = Math.max(0, Math.round(Number(body.priceMnt) || 0))
  const seatsRaw = body.seats
  const seats =
    seatsRaw === '' || seatsRaw == null ? null : Math.max(1, Math.min(200, Math.round(Number(seatsRaw) || 0)))
  const hoursRaw = body.hours
  const hours =
    hoursRaw === '' || hoursRaw == null ? null : Math.max(1, Math.min(500, Math.round(Number(hoursRaw) || 0)))
  const pointsText = clean(body.points, 2000)
  const points = pointsText
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, 12)
  const startDate = clean(body.startDate, 12)
  const classTime = clean(body.classTime, 40)
  const duration = clean(body.duration, 40)
  const subtitle = clean(body.subtitle, 120)
  const description = clean(body.description, 2000)
  const badge = clean(body.badge, 40)
  const schedule =
    clean(body.schedule, 80) ||
    [startDate, classTime].filter(Boolean).join(' · ') ||
    'Удахгүй'
  const enrolling = body.enrolling !== false && body.enrolling !== 'false'
  const image = safeImage(body.image)

  return {
    data: {
      kind: 'course',
      type: 'language',
      lang,
      level,
      hsk: level,
      title,
      subtitle: subtitle || `${level} · ${mode}`,
      duration: duration || (hours ? `${hours} цаг` : 'Курс'),
      hours: hours || undefined,
      mode,
      schedule,
      classTime: classTime || undefined,
      startDate: startDate || undefined,
      priceMnt: priceMnt || undefined,
      priceLabel: priceMnt > 0 ? `₮${priceMnt.toLocaleString('en-US')}` : 'Зөвлөгөө аваарай',
      seats,
      seatsLeft: seats,
      image: image || undefined,
      points: points.length ? points : [`${title} сургалт`],
      badge: badge || (enrolling ? 'Элсэлт нээлттэй' : 'Элсэлт хаалттай'),
      enrolling,
      open: true,
      description: description || subtitle || title,
    },
  }
}

export function newCourseId(title) {
  return `${slugify(title)}-${cryptoRandom(5)}`
}

function cryptoRandom(n) {
  return Math.random().toString(36).slice(2, 2 + n)
}

/**
 * Merge built-in courses + admin overrides/extras − hidden.
 * Countries (Au Pair) stay from static list.
 */
export async function resolveCourseCatalog(store) {
  const [adminRows, hiddenRows] = await Promise.all([
    store.all('coursesAdmin'),
    store.all('coursesHidden'),
  ])
  const hidden = new Set(hiddenRows.map((h) => h.id))
  const byId = new Map()

  for (const c of staticCourses) {
    if (c.kind === 'country' || c.type === 'country') {
      byId.set(c.id, { ...c })
      continue
    }
    if (hidden.has(c.id)) continue
    byId.set(c.id, { ...c, source: 'static' })
  }

  for (const row of adminRows) {
    if (!row?.id) continue
    const prev = byId.get(row.id)
    if (prev && (prev.kind === 'country' || prev.type === 'country')) continue
    if (hidden.has(row.id) && !prev) continue
    const merged = {
      ...(prev || {}),
      ...row,
      kind: 'course',
      type: row.type || 'language',
      source: prev?.source === 'static' ? 'override' : 'admin',
    }
    byId.set(row.id, merged)
  }

  return [...byId.values()]
}

export async function findCourse(store, id) {
  const list = await resolveCourseCatalog(store)
  return list.find((c) => c.id === id) || null
}

export function adminCourseList(staticList, adminRows, hiddenRows) {
  const hidden = new Set(hiddenRows.map((h) => h.id))
  const adminById = new Map(adminRows.map((r) => [r.id, r]))
  const items = []

  for (const c of staticList) {
    if (c.kind === 'country' || c.type === 'country') continue
    const override = adminById.get(c.id)
    const merged = override ? { ...c, ...override, source: 'override' } : { ...c, source: 'static' }
    items.push({
      ...merged,
      hidden: hidden.has(c.id),
      isStatic: true,
    })
  }

  for (const row of adminRows) {
    if (staticList.some((c) => c.id === row.id && c.kind !== 'country' && c.type !== 'country')) continue
    items.push({ ...row, source: 'admin', isStatic: false, hidden: false })
  }

  return items
}

export { LEVELS, LANGS, MODES, staticCourses }
