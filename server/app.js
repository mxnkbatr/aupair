import express from 'express'
import cors from 'cors'
import crypto from 'node:crypto'
import { createStore } from './store.js'
import {
  adminCourseList,
  courseFromBody,
  findCourse,
  newCourseId,
  resolveCourseCatalog,
  safeImage as safeCourseImage,
  staticCourses,
  LEVELS as COURSE_LEVELS,
  LANGS as COURSE_LANGS,
  MODES as COURSE_MODES,
} from './courseCatalog.js'
import { GERMAN_LEVEL_LABELS, OPEN_ENROLLMENT_IDS, newsItems, products } from '../src/data.js'

/** A1/A2 үнэ — data.js-д байхгүй байсан ч QPay алгасахгүй */
const COURSE_PRICE_MNT = {
  'german-a1': 990000,
  'german-a2': 840000,
}

function courseAmountMnt(course) {
  const n = Number(course?.priceMnt)
  if (Number.isFinite(n) && n > 0) return n
  return COURSE_PRICE_MNT[course?.id] || 0
}

function withCoursePricing(course) {
  const amount = courseAmountMnt(course)
  if (!amount) return course
  return {
    ...course,
    priceMnt: amount,
    priceLabel: course.priceLabel && !/зөвлөгөө|удахгүй/i.test(String(course.priceLabel))
      ? course.priceLabel
      : `₮${amount.toLocaleString('en-US')}`,
  }
}
import {
  PROGRAM_CATEGORIES,
  PROGRAM_CATEGORY_LABELS,
  PROGRAM_STAGES,
  DOC_STATUSES,
  ATTENDANCE_STATUSES,
  ATTENDANCE_STATUS_LABELS,
  emptyChecklist,
  mergeChecklist,
  checklistSummary,
  nextStageAfterChecklist,
  courseLevelFromPlacementPercent,
} from './program.js'
import { sendPushToTokens } from './fcm.js'
import {
  defaultHomework,
  homeworkSummary,
  normalizeHomework,
  HW_STATUSES,
} from './courseProgress.js'
import {
  formatSchedule,
  isClassSoon,
  nextClassAt,
  normalizeSchedule,
  WEEKDAY_LABELS,
} from './classRoom.js'
import {
  checkQPayInvoicePayment,
  createQPayInvoice,
  isInvoicePaid,
  isQPayConfigured,
  publicPaymentPayload,
} from './qpay.js'

const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000

const STATUSES = {
  enrollments: ['pending', 'pending_payment', 'paid', 'contacted', 'accepted', 'cancelled'],
  contacts: ['pending', 'contacted', 'done'],
  orders: ['pending', 'contacted', 'done', 'cancelled'],
}

/** Суудал эзэлнэ (цуцлаагүй) */
const SEAT_HOLD_STATUSES = new Set(['pending', 'pending_payment', 'paid', 'contacted', 'accepted'])

const GERMAN_LEVELS = Object.keys(GERMAN_LEVEL_LABELS)

const IS_PROD = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL)
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || 'gariddoljinsuren@gmail.com')
  .trim()
  .toLowerCase()
/** Phone logins allowed for /admin (8 digits, comma-separated). */
const ADMIN_PHONES = String(process.env.ADMIN_PHONE || process.env.ADMIN_PHONES || '77116906')
  .split(/[,;\s]+/)
  .map((p) => p.replace(/\D/g, ''))
  .filter((p) => p.length >= 8)
const ADMIN_KEY = process.env.ADMIN_KEY || 'Aupair2026'

if (!ADMIN_KEY) {
  console.warn('ADMIN_KEY тохируулаагүй тул админ хуудас хаалттай.')
}

function safeEqualStr(a, b) {
  const left = Buffer.from(String(a || ''))
  const right = Buffer.from(String(b || ''))
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right)
}

const store = await createStore()
let authSecret = process.env.AUTH_SECRET || ''

async function getSecret() {
  if (!authSecret) authSecret = await store.secret()
  return authSecret
}

function id() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function clean(value, max = 500) {
  return value == null ? '' : String(value).trim().slice(0, max)
}

function validPhone(phone) {
  return phone.replace(/\D/g, '').length >= 8
}

function validEmail(email) {
  return !email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

function phoneKey(phone) {
  const digits = String(phone || '').replace(/\D/g, '')
  return digits.length === 11 && digits.startsWith('976') ? digits.slice(3) : digits
}

function parseAge(value) {
  if (value === '' || value == null) return null
  const age = Number.parseInt(value, 10)
  return Number.isInteger(age) && age >= 16 && age <= 45 ? age : undefined
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(password, salt, 64).toString('hex')
  return `${salt}:${hash}`
}

function checkPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':')
  if (!salt || !hash) return false
  const expected = Buffer.from(hash, 'hex')
  const actual = crypto.scryptSync(password, salt, 64)
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
}

async function sign(payload) {
  return crypto.createHmac('sha256', await getSecret()).update(payload).digest('base64url')
}

async function createToken(user) {
  const payload = Buffer.from(
    JSON.stringify({ uid: user.id, v: user.tokenVersion || 0, exp: Date.now() + TOKEN_TTL_MS }),
  ).toString('base64url')
  return `${payload}.${await sign(payload)}`
}

async function authUser(req) {
  const header = String(req.headers.authorization || '')
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  const [payload, signature] = token.split('.')
  if (!payload || !signature) return null
  const expected = Buffer.from(await sign(payload))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null
  let data
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!data.exp || data.exp < Date.now()) return null
  const user = await store.one('users', { id: data.uid })
  if (!user || (user.tokenVersion || 0) !== data.v) return null
  return user
}

async function requireUser(req, res, next) {
  const user = await authUser(req)
  if (!user) return res.status(401).json({ error: 'Дахин нэвтэрнэ үү' })
  req.user = user
  next()
}

function isAdminPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '')
  const key = digits.length === 11 && digits.startsWith('976') ? digits.slice(3) : digits
  return ADMIN_PHONES.some((p) => p === key || p === digits)
}

function publicUser(user, { includeChecklist = false } = {}) {
  const inProgram = Boolean(user.inProgram)
  const checklist = inProgram ? mergeChecklist(user.programChecklist) : []
  const base = {
    id: user.id,
    name: user.name,
    phone: user.phone,
    email: user.email || '',
    age: user.age ?? null,
    germanLevel: user.germanLevel || 'none',
    createdAt: user.createdAt,
    isAdmin: isAdminPhone(user.phone) || user.role === 'admin',
    inProgram,
    programCategory: inProgram && PROGRAM_CATEGORIES.includes(user.programCategory)
      ? user.programCategory
      : null,
    programStage: inProgram ? Math.min(5, Math.max(1, Number(user.programStage) || 1)) : null,
    programNote: inProgram ? String(user.programNote || '') : '',
    programSummary: inProgram ? checklistSummary(checklist) : null,
    visaAppointment: inProgram && user.visaAppointment ? user.visaAppointment : null,
  }
  if (includeChecklist && inProgram) base.programChecklist = checklist
  return base
}

function adminUser(user) {
  const base = publicUser(user, { includeChecklist: true })
  const tokens = Array.isArray(user.pushTokens) ? user.pushTokens : []
  return {
    ...base,
    programEnrolledAt: user.programEnrolledAt || null,
    programNote: String(user.programNote || ''),
    pushTokenCount: tokens.length,
    visaAppointment: user.visaAppointment || null,
  }
}

const authAttempts = new Map()
function limitAuth(req, res, next) {
  const now = Date.now()
  const windowMs = 15 * 60 * 1000
  const recent = (authAttempts.get(req.ip) || []).filter((t) => now - t < windowMs)
  if (recent.length >= 20) {
    return res.status(429).json({ error: 'Хэт олон оролдлого. 15 минутын дараа дахин оролдоно уу.' })
  }
  recent.push(now)
  authAttempts.set(req.ip, recent)
  next()
}

async function activeEnrollments(courseId) {
  return (await store.all('enrollments', { courseId })).filter((e) =>
    SEAT_HOLD_STATUSES.has(e.status),
  )
}

async function acceptEnrollmentSeat(enrollment, extraPatch = {}) {
  const patch = {
    status: 'accepted',
    paidAt: enrollment.paidAt || new Date().toISOString(),
    payment: {
      ...(enrollment.payment || {}),
      status: 'paid',
      paidAt: enrollment.paidAt || new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
    ...extraPatch,
  }
  if (enrollment.kind === 'course') {
    const hw = normalizeHomework(enrollment.homework)
    if (hw.length === 0) patch.homework = defaultHomework(enrollment.courseId)
    if (typeof enrollment.attendanceCount !== 'number') patch.attendanceCount = 0
  }
  const updated = await store.update('enrollments', enrollment.id, patch)
  if (updated?.userId) {
    await store
      .insert('notifications', {
        id: id(),
        userId: updated.userId,
        title: 'Суудал баталгаажлаа',
        body: `${updated.courseTitle || 'Анги'} · төлбөр амжилттай`,
        kind: 'enrollment_paid',
        createdAt: new Date().toISOString(),
        read: false,
      })
      .catch(() => {})
  }
  return updated
}

async function confirmEnrollmentPayment(enrollment) {
  if (!enrollment) return null
  if (enrollment.status === 'accepted' || enrollment.status === 'paid') {
    if (enrollment.status === 'paid') return acceptEnrollmentSeat(enrollment)
    return enrollment
  }
  const invoiceId = enrollment.payment?.invoiceId
  if (!invoiceId) return enrollment
  if (!isQPayConfigured()) {
    throw new Error('QPay тохиргоо хийгдээгүй')
  }
  const result = await checkQPayInvoicePayment(invoiceId)
  if (!isInvoicePaid(result)) return enrollment
  return acceptEnrollmentSeat(enrollment, {
    paidAt: new Date().toISOString(),
    payment: {
      ...(enrollment.payment || {}),
      status: 'paid',
      paidAt: new Date().toISOString(),
      check: { count: result.count, paid_amount: result.paid_amount },
    },
  })
}

async function seatsLeft(courseId) {
  const course = await findCourse(store, courseId)
  if (!course || !course.seats) return null
  return Math.max(0, course.seats - (await activeEnrollments(courseId)).length)
}

function isCourseOpen(course) {
  if (!course || course.kind === 'country' || course.type === 'country') return false
  if (course.open === false) return false
  return course.enrolling === true || OPEN_ENROLLMENT_IDS.includes(course.id)
}

function isAdmin(req) {
  if (!ADMIN_KEY) return false
  const identity = String(req.headers['x-admin-email'] || '').trim()
  const phoneDigits = identity.replace(/\D/g, '')
  const phoneKeyId = phoneDigits.length === 11 && phoneDigits.startsWith('976')
    ? phoneDigits.slice(3)
    : phoneDigits
  const phoneOk = ADMIN_PHONES.some((p) => safeEqualStr(phoneKeyId, p) || safeEqualStr(phoneDigits, p))
  const emailOk = Boolean(ADMIN_EMAIL) && safeEqualStr(identity.toLowerCase(), ADMIN_EMAIL)
  const keyOk = safeEqualStr(req.headers['x-admin-key'], ADMIN_KEY)
  return keyOk && (phoneOk || emailOk)
}

function requireAdmin(req, res, next) {
  if (!ADMIN_KEY) return res.status(503).json({ error: 'Админ хаалттай байна' })
  if (!isAdmin(req)) return res.status(401).json({ error: 'Утас/имэйл эсвэл нууц үг буруу байна' })
  next()
}

const app = express()
app.set('trust proxy', 1)
app.use(cors())
app.use(express.json({ limit: '2mb' }))

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'mongolian-aupair-api', store: store.kind })
})

app.get('/api/courses', async (_req, res) => {
  const catalog = await resolveCourseCatalog(store)
  const list = await Promise.all(
    catalog.map(async (course) => ({
      ...withCoursePricing(course),
      seatsLeft: await seatsLeft(course.id),
    })),
  )
  res.json(list)
})

app.get('/api/courses/:id', async (req, res) => {
  const course = await findCourse(store, req.params.id)
  if (!course) return res.status(404).json({ error: 'Хөтөлбөр олдсонгүй' })
  res.json({ ...withCoursePricing(course), seatsLeft: await seatsLeft(course.id) })
})

app.post('/api/enrollments', async (req, res) => {
  const body = req.body || {}
  const name = clean(body.name, 120)
  const phone = clean(body.phone, 40)
  const email = clean(body.email, 120)
  const note = clean(body.note, 1000)
  const courseId = clean(body.courseId, 60)
  const age = Number.parseInt(body.age, 10)
  const germanLevel = GERMAN_LEVELS.includes(body.germanLevel) ? body.germanLevel : 'none'

  if (!name || !phone || !courseId) {
    return res.status(400).json({ error: 'Нэр, утас заавал бөглөнө үү' })
  }
  if (!validPhone(phone)) {
    return res.status(400).json({ error: 'Утасны дугаар буруу байна' })
  }
  if (!validEmail(email)) {
    return res.status(400).json({ error: 'Имэйл хаяг буруу байна' })
  }
  if (!Number.isInteger(age) || age < 16 || age > 45) {
    return res.status(400).json({ error: 'Насаа зөв оруулна уу' })
  }

  const course = await findCourse(store, courseId)
  if (!course) return res.status(404).json({ error: 'Хөтөлбөр олдсонгүй' })
  if (!isCourseOpen(course)) {
    return res.status(403).json({ error: 'Энэ хөтөлбөрт одоо элсэлт авахгүй байна' })
  }

  const user = await authUser(req)
  const key = phoneKey(phone)
  const active = await activeEnrollments(courseId)
  const duplicate = active.some(
    (e) => (user && e.userId === user.id) || phoneKey(e.phone) === key,
  )
  if (duplicate) {
    return res.status(409).json({ error: 'Та энэ хөтөлбөрт аль хэдийн бүртгүүлсэн байна' })
  }
  if (course.seats && active.length >= course.seats) {
    return res.status(409).json({ error: 'Энэ ангийн суудал дууссан байна' })
  }

  const priced = withCoursePricing(course)
  const amount = courseAmountMnt(priced)
  const needsPayment = priced.kind === 'course' && amount > 0
  if (needsPayment && !isQPayConfigured()) {
    return res.status(503).json({
      error: 'QPay төлбөр түр ажиллахгүй байна. Vercel дээр QPAY_* env тохируулна уу.',
    })
  }

  const enrollmentId = id()
  const enrollment = {
    id: enrollmentId,
    userId: user?.id || null,
    kind: course.kind,
    courseId,
    courseTitle: course.title,
    name,
    phone,
    email,
    age,
    germanLevel,
    note,
    status: needsPayment ? 'pending_payment' : 'pending',
    amountMnt: needsPayment ? amount : null,
    attendanceCount: 0,
    homework: course.kind === 'course' ? [] : undefined,
    createdAt: new Date().toISOString(),
  }

  let paymentPublic = null
  if (needsPayment) {
    try {
      const invoice = await createQPayInvoice({
        senderInvoiceNo: enrollmentId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 45) || enrollmentId.slice(0, 45),
        description: `${course.title} · ${name}`,
        amountMnt: amount,
      })
      enrollment.payment = {
        invoiceId: invoice.invoice_id,
        amount,
        qrImage: invoice.qr_image || null,
        qrText: invoice.qr_text || null,
        shortUrl: invoice.qPay_shortUrl || null,
        urls: invoice.urls || [],
        status: 'pending',
        createdAt: new Date().toISOString(),
      }
      paymentPublic = publicPaymentPayload(enrollment)
    } catch (err) {
      console.error('QPay invoice failed', err)
      return res.status(502).json({
        error: err.message || 'QPay нэхэмжлэл үүсгэж чадсангүй',
      })
    }
  }

  await store.insert('enrollments', enrollment)

  res.status(201).json({
    ok: true,
    enrollment: {
      id: enrollment.id,
      status: enrollment.status,
      amountMnt: enrollment.amountMnt,
    },
    payment: paymentPublic,
    seatsLeft: await seatsLeft(courseId),
    message: needsPayment
      ? 'QPay-аар төлбөрөө төлнө үү. Төлсний дараа суудал автоматаар бүртгэгдэнэ.'
      : 'Бүртгэл амжилттай. Бид удахгүй холбогдоно.',
  })
})

/** Хэрэглэгч: төлбөр шалгах → суудал баталгаажуулах */
app.post('/api/enrollments/:id/check-payment', async (req, res) => {
  const enrollment = await store.one('enrollments', { id: req.params.id })
  if (!enrollment) return res.status(404).json({ error: 'Бүртгэл олдсонгүй' })

  const user = await authUser(req)
  const phone = clean(req.body?.phone, 40)
  const allowed =
    (user && enrollment.userId === user.id) ||
    (phone && phoneKey(phone) === phoneKey(enrollment.phone))
  if (!allowed && !isAdmin(req)) {
    return res.status(403).json({ error: 'Энэ бүртгэлийг шалгах эрхгүй' })
  }

  try {
    const updated = await confirmEnrollmentPayment(enrollment)
    res.json({
      ok: true,
      enrollment: {
        id: updated.id,
        status: updated.status,
        amountMnt: updated.amountMnt,
      },
      payment: publicPaymentPayload(updated),
      paid: updated.status === 'accepted' || updated.status === 'paid',
      seatsLeft: await seatsLeft(updated.courseId),
      message:
        updated.status === 'accepted'
          ? 'Төлбөр баталгаажлаа · суудал бүртгэгдлээ'
          : 'Төлбөр хараахан орж ирээгүй байна',
    })
  } catch (err) {
    res.status(502).json({ error: err.message || 'Төлбөр шалгахад алдаа гарлаа' })
  }
})

/** QPay callback */
app.post('/api/qpay/callback', async (req, res) => {
  const invoiceId =
    clean(req.body?.invoice_id || req.query?.invoice_id || req.body?.object_id, 80) ||
    clean(req.body?.sender_invoice_no, 80)
  // Find by invoice id
  const all = await store.all('enrollments')
  let enrollment = (all || []).find((e) => e.payment?.invoiceId === invoiceId)
  if (!enrollment && invoiceId) {
    enrollment = (all || []).find((e) => e.id === invoiceId || e.id.replace(/[^a-zA-Z0-9_-]/g, '') === invoiceId)
  }
  if (!enrollment) {
    return res.status(200).json({ ok: true, matched: false })
  }
  try {
    const updated = await confirmEnrollmentPayment(enrollment)
    res.json({
      ok: true,
      matched: true,
      status: updated.status,
    })
  } catch (err) {
    console.error('QPay callback', err)
    res.status(200).json({ ok: false, error: err.message })
  }
})

/** Admin: QPay шалгах / гараар төлбөр батлах */
app.post('/api/admin/enrollments/:id/payment', requireAdmin, async (req, res) => {
  const enrollment = await store.one('enrollments', { id: req.params.id })
  if (!enrollment) return res.status(404).json({ error: 'Бүртгэл олдсонгүй' })
  const action = clean(req.body?.action, 20) || 'check'

  try {
    if (action === 'markPaid' || action === 'accept') {
      const updated = await acceptEnrollmentSeat(enrollment, {
        payment: {
          ...(enrollment.payment || {}),
          status: 'paid',
          paidAt: new Date().toISOString(),
          manual: true,
        },
      })
      return res.json({
        ok: true,
        item: updated,
        payment: publicPaymentPayload(updated),
        message: 'Төлбөр баталгаажуулж суудал бүртгэлээ',
      })
    }

    const updated = await confirmEnrollmentPayment(enrollment)
    res.json({
      ok: true,
      item: updated,
      payment: publicPaymentPayload(updated),
      paid: updated.status === 'accepted',
      message:
        updated.status === 'accepted'
          ? 'QPay төлбөр олдлоо · суудал баталгаажлаа'
          : 'QPay дээр төлбөр олдсонгүй',
    })
  } catch (err) {
    res.status(502).json({ error: err.message || 'Төлбөр шалгахад алдаа' })
  }
})

app.post('/api/contacts', async (req, res) => {
  const body = req.body || {}
  const name = clean(body.name, 120)
  const phone = clean(body.phone, 40)
  if (!name || !phone) {
    return res.status(400).json({ error: 'Нэр, утас заавал бөглөнө үү' })
  }
  if (!validPhone(phone)) {
    return res.status(400).json({ error: 'Утасны дугаар буруу байна' })
  }

  await store.insert('contacts', {
    id: id(),
    userId: (await authUser(req))?.id || null,
    name,
    phone,
    email: clean(body.email, 120),
    interest: clean(body.interest, 40) || 'other',
    message: clean(body.message, 1000),
    status: 'pending',
    createdAt: new Date().toISOString(),
  })
  res.status(201).json({ ok: true, message: 'Хүсэлт хүлээн авлаа. Удахгүй холбогдоно.' })
})

app.post('/api/orders', async (req, res) => {
  const body = req.body || {}
  const name = clean(body.name, 120)
  const phone = clean(body.phone, 40)
  const items = (Array.isArray(body.items) ? body.items.slice(0, 50) : [])
    .map((item) => products.find((p) => p.id === item?.id))
    .filter(Boolean)
    .map((p) => ({ id: p.id, name: p.name, price: p.price }))
  if (!name || !phone || !items.length) {
    return res.status(400).json({ error: 'Нэр, утас, бараа заавал' })
  }
  if (!validPhone(phone)) {
    return res.status(400).json({ error: 'Утасны дугаар буруу байна' })
  }

  const order = {
    id: id(),
    userId: (await authUser(req))?.id || null,
    name,
    phone,
    items,
    status: 'pending',
    createdAt: new Date().toISOString(),
  }
  await store.insert('orders', order)
  res.status(201).json({ ok: true, order: { id: order.id }, message: 'Захиалга бүртгэгдлээ' })
})

app.post('/api/auth/register', limitAuth, async (req, res) => {
  const body = req.body || {}
  const name = clean(body.name, 120)
  const phone = clean(body.phone, 40)
  const email = clean(body.email, 120)
  const password = String(body.password || '')
  const age = parseAge(body.age)
  const germanLevel = GERMAN_LEVELS.includes(body.germanLevel) ? body.germanLevel : 'none'

  if (!name || !phone) return res.status(400).json({ error: 'Нэр, утас заавал бөглөнө үү' })
  if (!validPhone(phone)) return res.status(400).json({ error: 'Утасны дугаар буруу байна' })
  if (!validEmail(email)) return res.status(400).json({ error: 'Имэйл хаяг буруу байна' })
  if (age === undefined) return res.status(400).json({ error: 'Насаа зөв оруулна уу (16-45)' })
  if (password.length < 6 || password.length > 100) {
    return res.status(400).json({ error: 'Нууц үг хамгийн багадаа 6 тэмдэгт байна' })
  }

  const key = phoneKey(phone)
  const taken = () =>
    res.status(409).json({ error: 'Энэ утасны дугаараар бүртгэл үүссэн байна. Нэвтэрнэ үү.' })
  if (await store.one('users', { phoneKey: key })) return taken()

  const user = {
    id: id(),
    name,
    phone,
    phoneKey: key,
    email,
    age,
    germanLevel,
    passwordHash: hashPassword(password),
    tokenVersion: 0,
    createdAt: new Date().toISOString(),
  }
  try {
    await store.insert('users', user)
  } catch (err) {
    if (err?.code === 11000) return taken()
    throw err
  }
  res.status(201).json({ token: await createToken(user), user: publicUser(user) })
})

app.post('/api/auth/login', limitAuth, async (req, res) => {
  const body = req.body || {}
  const key = phoneKey(body.phone)
  const password = String(body.password || '')
  const user = key ? await store.one('users', { phoneKey: key }) : null
  if (!user || !checkPassword(password, user.passwordHash)) {
    return res.status(401).json({ error: 'Утас эсвэл нууц үг буруу байна' })
  }
  res.json({ token: await createToken(user), user: publicUser(user) })
})

app.get('/api/me', requireUser, async (req, res) => {
  const mine = { userId: req.user.id }
  const [enrollments, contacts, orders, allGroups, allNotifs] = await Promise.all([
    store.all('enrollments', mine),
    store.all('contacts', mine),
    store.all('orders', mine),
    store.all('classGroups'),
    store.all('notifications'),
  ])
  const acceptedIds = new Set(
    enrollments.filter((e) => e.status === 'accepted').map((e) => e.courseId),
  )
  const classGroups = (allGroups || []).filter((g) => acceptedIds.has(g.courseId || g.id))
  const notifications = (allNotifs || [])
    .filter((n) => {
      if (n.userId && n.userId === req.user.id) return true
      if (n.audience === 'all') return true
      if (n.audience === 'students') {
        return enrollments.some((e) => e.kind === 'course' && e.status === 'accepted')
      }
      if (n.audience === 'aupair') {
        return (
          req.user.inProgram ||
          enrollments.some((e) => e.kind === 'country' && e.status === 'accepted')
        )
      }
      return false
    })
    .slice(0, 40)
  res.json({
    user: publicUser(req.user, { includeChecklist: true }),
    enrollments,
    contacts,
    orders,
    classGroups,
    notifications,
    programMeta: {
      stages: PROGRAM_STAGES,
      categories: PROGRAM_CATEGORY_LABELS,
      weekdays: WEEKDAY_LABELS,
    },
  })
})

async function userAcceptedForCourse(userId, courseId) {
  const list = await store.all('enrollments', { userId })
  return list.some((e) => e.courseId === courseId && e.status === 'accepted')
}

async function upsertClassGroup(courseId, patch) {
  const course = await findCourse(store, courseId)
  if (!course) return null
  const id = courseId
  const prev = await store.one('classGroups', { id })
  const schedule = normalizeSchedule(patch.schedule ?? prev?.schedule ?? {})
  const doc = {
    id,
    courseId,
    kind: course.kind,
    courseTitle: course.title,
    schedule,
    teacherName: clean(patch.teacherName ?? schedule.teacherName ?? prev?.teacherName, 80),
    homeworkBank:
      patch.homeworkBank !== undefined
        ? patch.homeworkBank
        : Array.isArray(prev?.homeworkBank)
          ? prev.homeworkBank
          : [],
    updatedAt: new Date().toISOString(),
    createdAt: prev?.createdAt || new Date().toISOString(),
  }
  if (prev) return store.update('classGroups', id, doc)
  return store.insert('classGroups', doc)
}

async function pushToCourseEnrolled(courseId, { title, body, url }) {
  const enrolled = (await store.all('enrollments', { courseId })).filter(
    (e) => e.status === 'accepted' && e.userId,
  )
  const userIds = [...new Set(enrolled.map((e) => e.userId))]
  const users = (
    await Promise.all(userIds.map((uid) => store.one('users', { id: uid })))
  ).filter(Boolean)
  const tokens = users.flatMap((u) => (u.pushTokens || []).map((t) => t.token)).filter(Boolean)
  if (!tokens.length) return { sent: 0, failed: 0, recipients: users.length, tokens: 0 }
  const result = await sendPushToTokens(tokens, { title, body, url })
  return { ...result, recipients: users.length, tokens: tokens.length }
}

/** Classroom schedule for an enrolled student. */
app.get('/api/me/classes/:courseId', requireUser, async (req, res) => {
  const courseId = clean(req.params.courseId, 60)
  if (!(await userAcceptedForCourse(req.user.id, courseId))) {
    return res.status(403).json({ error: 'Энэ ангид бүртгэлгүй байна' })
  }
  const group = (await store.one('classGroups', { id: courseId })) || null
  const next = group?.schedule ? nextClassAt(group.schedule) : null
  res.json({
    group,
    scheduleLabel: group?.schedule ? formatSchedule(group.schedule) : '',
    nextClassAt: next ? next.toISOString() : null,
    soon: group?.schedule ? isClassSoon(group.schedule) : false,
  })
})

/** Group chat messages — only accepted classmates. */
app.get('/api/me/classes/:courseId/messages', requireUser, async (req, res) => {
  const courseId = clean(req.params.courseId, 60)
  if (!(await userAcceptedForCourse(req.user.id, courseId))) {
    return res.status(403).json({ error: 'Энэ ангид бүртгэлгүй байна' })
  }
  const all = await store.all('classMessages', { courseId })
  const messages = all
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    .slice(-100)
  res.json({ messages })
})

app.post('/api/me/classes/:courseId/messages', requireUser, async (req, res) => {
  const courseId = clean(req.params.courseId, 60)
  if (!(await userAcceptedForCourse(req.user.id, courseId))) {
    return res.status(403).json({ error: 'Энэ ангид бүртгэлгүй байна' })
  }
  const text = clean(req.body?.text, 1000)
  if (!text) return res.status(400).json({ error: 'Зурвас хоосон байна' })

  const msg = {
    id: id(),
    courseId,
    userId: req.user.id,
    userName: req.user.name || 'Сурагч',
    role: 'student',
    text,
    createdAt: new Date().toISOString(),
  }
  await store.insert('classMessages', msg)
  res.status(201).json({ ok: true, message: msg })
})

/** User submits / updates one checklist item (link + note). Only when inProgram. */
app.patch('/api/me/program-docs/:key', requireUser, async (req, res) => {
  const user = req.user
  if (!user.inProgram) {
    return res.status(403).json({ error: 'Та хөтөлбөрт ороогүй байна' })
  }
  const key = clean(req.params.key, 40)
  const checklist = mergeChecklist(user.programChecklist)
  const idx = checklist.findIndex((d) => d.key === key)
  if (idx < 0) return res.status(404).json({ error: 'Баримт олдсонгүй' })

  const link = clean(req.body?.link, 500)
  const note = clean(req.body?.note, 500)
  if (!link && !note) {
    return res.status(400).json({ error: 'Линк эсвэл тайлбар оруулна уу' })
  }

  checklist[idx] = {
    ...checklist[idx],
    link,
    note,
    status: 'submitted',
    updatedAt: new Date().toISOString(),
  }

  const updated = await store.update('users', user.id, {
    programChecklist: checklist,
    updatedAt: new Date().toISOString(),
  })
  if (!updated) return res.status(401).json({ error: 'Дахин нэвтэрнэ үү' })
  res.json({ user: publicUser(updated, { includeChecklist: true }), item: checklist[idx] })
})

/** Save / refresh FCM device token for the signed-in user. */
app.post('/api/me/push-token', requireUser, async (req, res) => {
  const token = clean(req.body?.token, 4096)
  const platform = clean(req.body?.platform, 20) || 'unknown'
  if (!token) return res.status(400).json({ error: 'Token шаардлагатай' })

  const existing = Array.isArray(req.user.pushTokens) ? req.user.pushTokens : []
  const next = [
    { token, platform, updatedAt: new Date().toISOString() },
    ...existing.filter((t) => t.token !== token),
  ].slice(0, 8)

  const updated = await store.update('users', req.user.id, {
    pushTokens: next,
    updatedAt: new Date().toISOString(),
  })
  if (!updated) return res.status(401).json({ error: 'Дахин нэвтэрнэ үү' })
  res.json({ ok: true, count: next.length })
})

app.patch('/api/me', requireUser, async (req, res) => {
  const body = req.body || {}
  const user = req.user
  const patch = {}

  if (body.name !== undefined) {
    const name = clean(body.name, 120)
    if (!name) return res.status(400).json({ error: 'Нэр хоосон байж болохгүй' })
    patch.name = name
  }
  if (body.email !== undefined) {
    const email = clean(body.email, 120)
    if (!validEmail(email)) return res.status(400).json({ error: 'Имэйл хаяг буруу байна' })
    patch.email = email
  }
  if (body.age !== undefined) {
    const age = parseAge(body.age)
    if (age === undefined) return res.status(400).json({ error: 'Насаа зөв оруулна уу (16-45)' })
    patch.age = age
  }
  if (body.germanLevel !== undefined) {
    if (!GERMAN_LEVELS.includes(body.germanLevel)) {
      return res.status(400).json({ error: 'Хэлний түвшин буруу байна' })
    }
    patch.germanLevel = body.germanLevel
  }

  if (body.newPassword !== undefined) {
    const newPassword = String(body.newPassword)
    if (!checkPassword(String(body.currentPassword || ''), user.passwordHash)) {
      return res.status(400).json({ error: 'Одоогийн нууц үг буруу байна' })
    }
    if (newPassword.length < 6 || newPassword.length > 100) {
      return res.status(400).json({ error: 'Шинэ нууц үг хамгийн багадаа 6 тэмдэгт байна' })
    }
    patch.passwordHash = hashPassword(newPassword)
    patch.tokenVersion = (user.tokenVersion || 0) + 1
  }

  patch.updatedAt = new Date().toISOString()
  const updated = await store.update('users', user.id, patch)
  if (!updated) return res.status(401).json({ error: 'Дахин нэвтэрнэ үү' })
  const token = patch.passwordHash ? await createToken(updated) : undefined
  res.json({ user: publicUser(updated), token })
})

app.delete('/api/me', requireUser, async (req, res) => {
  const user = req.user
  const key = phoneKey(user.phone)

  for (const name of ['enrollments', 'contacts', 'orders']) {
    const rows = await store.all(name)
    await Promise.all(
      rows
        .filter((row) => row.userId === user.id || (key && phoneKey(row.phone) === key))
        .map((row) => store.remove(name, row.id)),
    )
  }

  const removed = await store.remove('users', user.id)
  if (!removed) return res.status(401).json({ error: 'Дахин нэвтэрнэ үү' })
  res.json({ ok: true, message: 'Бүртгэл устгагдлаа' })
})

/* ---------- News (admin-managed, falls back to built-in items) ---------- */
const NEWS_TAGS = ['Элсэлт', 'Сургалт', 'Au Pair', 'Зар', 'Мэдээ']
const MN_MONTHS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12']

function newsDateLabel(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${MN_MONTHS[d.getMonth()]} сарын ${d.getDate()}`
}

function safeImage(url) {
  return safeCourseImage(url)
}

function newsFromBody(body = {}) {
  const title = clean(body.title, 120)
  const excerpt = clean(body.excerpt, 200)
  const text = clean(body.body, 5000)
  const tag = NEWS_TAGS.includes(body.tag) ? body.tag : 'Мэдээ'
  const ctaTo = clean(body.ctaTo, 120)
  const ctaLabel = clean(body.ctaLabel, 40)
  const cta = ctaTo.startsWith('/') && !ctaTo.startsWith('//') && ctaLabel ? { to: ctaTo, label: ctaLabel } : null
  return {
    title,
    excerpt,
    body: text
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean),
    tag,
    image: safeImage(body.image),
    cta,
    published: body.published !== false,
  }
}

function publicNews(item) {
  return { ...item, dateLabel: newsDateLabel(item.date || item.createdAt), source: 'admin' }
}

app.get('/api/news', async (_req, res) => {
  const stored = (await store.all('news')).filter((n) => n.published !== false).map(publicNews)
  const hidden = new Set(
    (await store.all('newsHidden')).map((h) => h.id),
  )
  const builtIn = newsItems.filter((n) => !hidden.has(n.id)).map((n) => ({ ...n, source: 'static' }))
  res.json([...stored, ...builtIn])
})

app.get('/api/admin/news', requireAdmin, async (_req, res) => {
  const stored = (await store.all('news')).map(publicNews)
  const hidden = new Set((await store.all('newsHidden')).map((h) => h.id))
  const builtIn = newsItems.map((n) => ({ ...n, source: 'static', hidden: hidden.has(n.id) }))
  res.json({ items: [...stored, ...builtIn], tags: NEWS_TAGS })
})

app.post('/api/admin/news', requireAdmin, async (req, res) => {
  const data = newsFromBody(req.body)
  if (!data.title || !data.body.length) {
    return res.status(400).json({ error: 'Гарчиг болон агуулга оруулна уу' })
  }
  const now = new Date().toISOString()
  const item = await store.insert('news', {
    id: `a${crypto.randomUUID().slice(0, 8)}`,
    ...data,
    excerpt: data.excerpt || data.body[0].slice(0, 140),
    date: now.slice(0, 10),
    createdAt: now,
    updatedAt: now,
  })
  res.json({ ok: true, item: publicNews(item) })
})

app.patch('/api/admin/news/:id', requireAdmin, async (req, res) => {
  const prev = await store.one('news', { id: req.params.id })
  if (!prev) return res.status(404).json({ error: 'Мэдээ олдсонгүй' })
  const data = newsFromBody({ ...prev, body: (prev.body || []).join('\n'), ctaTo: prev.cta?.to, ctaLabel: prev.cta?.label, ...req.body })
  if (!data.title || !data.body.length) {
    return res.status(400).json({ error: 'Гарчиг болон агуулга оруулна уу' })
  }
  const item = await store.update('news', prev.id, {
    ...data,
    excerpt: data.excerpt || data.body[0].slice(0, 140),
    updatedAt: new Date().toISOString(),
  })
  res.json({ ok: true, item: publicNews(item) })
})

app.delete('/api/admin/news/:id', requireAdmin, async (req, res) => {
  const ok = await store.remove('news', req.params.id)
  if (!ok) return res.status(404).json({ error: 'Мэдээ олдсонгүй' })
  res.json({ ok: true })
})

/** Built-in (code) news can't be edited, only hidden / shown. */
app.patch('/api/admin/news-static/:id', requireAdmin, async (req, res) => {
  const id = clean(req.params.id, 40)
  if (!newsItems.some((n) => n.id === id)) return res.status(404).json({ error: 'Мэдээ олдсонгүй' })
  const hide = Boolean(req.body?.hidden)
  const existing = await store.one('newsHidden', { id })
  if (hide && !existing) await store.insert('newsHidden', { id, createdAt: new Date().toISOString() })
  if (!hide && existing) await store.remove('newsHidden', id)
  res.json({ ok: true, id, hidden: hide })
})

/* ---------- Courses CMS (admin) ---------- */
app.get('/api/admin/courses', requireAdmin, async (_req, res) => {
  const [adminRows, hiddenRows] = await Promise.all([
    store.all('coursesAdmin'),
    store.all('coursesHidden'),
  ])
  res.json({
    items: adminCourseList(staticCourses, adminRows, hiddenRows),
    levels: COURSE_LEVELS,
    langs: COURSE_LANGS,
    modes: COURSE_MODES,
  })
})

app.post('/api/admin/courses', requireAdmin, async (req, res) => {
  const parsed = courseFromBody(req.body)
  if (parsed.error) return res.status(400).json({ error: parsed.error })
  const now = new Date().toISOString()
  const item = await store.insert('coursesAdmin', {
    id: newCourseId(parsed.data.title),
    ...parsed.data,
    createdAt: now,
    updatedAt: now,
  })
  res.status(201).json({ ok: true, item: { ...item, source: 'admin', isStatic: false, hidden: false } })
})

app.patch('/api/admin/courses/:id', requireAdmin, async (req, res) => {
  const id = clean(req.params.id, 60)
  const builtin = staticCourses.find((c) => c.id === id && c.kind !== 'country' && c.type !== 'country')
  const prev = (await store.one('coursesAdmin', { id })) || builtin
  if (!prev) return res.status(404).json({ error: 'Сургалт олдсонгүй' })

  const base = {
    ...prev,
    points: Array.isArray(prev.points) ? prev.points.join('\n') : prev.points,
  }
  const parsed = courseFromBody({ ...base, ...req.body })
  if (parsed.error) return res.status(400).json({ error: parsed.error })

  const now = new Date().toISOString()
  const existing = await store.one('coursesAdmin', { id })
  const doc = {
    id,
    ...parsed.data,
    createdAt: existing?.createdAt || builtin?.createdAt || now,
    updatedAt: now,
  }
  const item = existing
    ? await store.update('coursesAdmin', id, doc)
    : await store.insert('coursesAdmin', doc)

  res.json({
    ok: true,
    item: {
      ...item,
      source: builtin ? 'override' : 'admin',
      isStatic: Boolean(builtin),
      hidden: Boolean(await store.one('coursesHidden', { id })),
    },
  })
})

app.delete('/api/admin/courses/:id', requireAdmin, async (req, res) => {
  const id = clean(req.params.id, 60)
  const builtin = staticCourses.find((c) => c.id === id && c.kind !== 'country' && c.type !== 'country')
  const existing = await store.one('coursesAdmin', { id })
  if (builtin) {
    // Built-in: reset override + hide from catalog
    if (existing) await store.remove('coursesAdmin', id)
    if (!(await store.one('coursesHidden', { id }))) {
      await store.insert('coursesHidden', { id, createdAt: new Date().toISOString() })
    }
    return res.json({ ok: true, hidden: true })
  }
  if (!existing) return res.status(404).json({ error: 'Сургалт олдсонгүй' })
  await store.remove('coursesAdmin', id)
  res.json({ ok: true })
})

app.patch('/api/admin/courses-static/:id', requireAdmin, async (req, res) => {
  const id = clean(req.params.id, 60)
  if (!staticCourses.some((c) => c.id === id && c.kind !== 'country' && c.type !== 'country')) {
    return res.status(404).json({ error: 'Сургалт олдсонгүй' })
  }
  const hide = Boolean(req.body?.hidden)
  const existing = await store.one('coursesHidden', { id })
  if (hide && !existing) await store.insert('coursesHidden', { id, createdAt: new Date().toISOString() })
  if (!hide && existing) await store.remove('coursesHidden', id)
  res.json({ ok: true, id, hidden: hide })
})

/** Reset built-in course to code defaults (drop override). */
app.post('/api/admin/courses/:id/reset', requireAdmin, async (req, res) => {
  const id = clean(req.params.id, 60)
  const builtin = staticCourses.find((c) => c.id === id && c.kind !== 'country' && c.type !== 'country')
  if (!builtin) return res.status(400).json({ error: 'Зөвхөн үндсэн сургалтыг буцааж болно' })
  await store.remove('coursesAdmin', id)
  res.json({ ok: true, item: { ...builtin, source: 'static', isStatic: true, hidden: Boolean(await store.one('coursesHidden', { id })) } })
})

app.get('/api/admin/data', requireAdmin, async (_req, res) => {
  const [enrollments, contacts, orders, users] = await Promise.all([
    store.all('enrollments'),
    store.all('contacts'),
    store.all('orders'),
    store.all('users'),
  ])
  const mapped = users.map(adminUser)
  const programUsers = mapped.filter((u) => u.inProgram)
  const pendingDocs = programUsers.reduce(
    (n, u) => n + (u.programSummary?.submitted || 0),
    0,
  )
  res.json({
    enrollments,
    contacts,
    orders,
    users: mapped,
    program: {
      users: programUsers,
      pendingDocs,
      enrolled: programUsers.length,
    },
    programMeta: {
      stages: PROGRAM_STAGES,
      categories: PROGRAM_CATEGORY_LABELS,
      docStatuses: DOC_STATUSES,
    },
  })
})

/** Admin enrolls / updates program fields for a user. */
app.patch('/api/admin/users/:id/program', requireAdmin, async (req, res) => {
  const user = await store.one('users', { id: req.params.id })
  if (!user) return res.status(404).json({ error: 'Хэрэглэгч олдсонгүй' })

  const body = req.body || {}
  const patch = { updatedAt: new Date().toISOString() }

  if (body.inProgram !== undefined) {
    const on = Boolean(body.inProgram)
    patch.inProgram = on
    if (on) {
      patch.programStage = Math.min(5, Math.max(1, Number(body.programStage) || user.programStage || 1))
      patch.programCategory = PROGRAM_CATEGORIES.includes(body.programCategory)
        ? body.programCategory
        : user.programCategory || 'standard'
      patch.programChecklist = mergeChecklist(
        body.resetChecklist ? emptyChecklist() : user.programChecklist?.length ? user.programChecklist : emptyChecklist(),
      )
      if (body.programNote !== undefined) patch.programNote = clean(body.programNote, 500)
      if (!user.programEnrolledAt) patch.programEnrolledAt = new Date().toISOString()
    } else {
      patch.programStage = null
      patch.programCategory = null
      // keep checklist history on user for audit; hide via inProgram flag
    }
  } else if (user.inProgram) {
    if (body.programStage !== undefined) {
      const stage = Number(body.programStage)
      if (!Number.isInteger(stage) || stage < 1 || stage > 5) {
        return res.status(400).json({ error: 'Шат 1–5 байна' })
      }
      patch.programStage = stage
    }
    if (body.programCategory !== undefined) {
      if (!PROGRAM_CATEGORIES.includes(body.programCategory)) {
        return res.status(400).json({ error: 'Ангилал буруу байна' })
      }
      patch.programCategory = body.programCategory
    }
    if (body.programNote !== undefined) patch.programNote = clean(body.programNote, 500)
    if (body.resetChecklist) {
      patch.programChecklist = emptyChecklist()
    }
  } else {
    return res.status(400).json({ error: 'Эхлээд хөтөлбөрт оруулна уу' })
  }

  const updated = await store.update('users', user.id, patch)
  if (!updated) return res.status(404).json({ error: 'Хэрэглэгч олдсонгүй' })
  res.json({ ok: true, user: adminUser(updated) })
})

/** Admin reviews / edits one checklist document. */
app.patch('/api/admin/users/:id/program-docs/:key', requireAdmin, async (req, res) => {
  const user = await store.one('users', { id: req.params.id })
  if (!user) return res.status(404).json({ error: 'Хэрэглэгч олдсонгүй' })
  if (!user.inProgram) return res.status(400).json({ error: 'Хэрэглэгч хөтөлбөрт ороогүй' })

  const key = clean(req.params.key, 40)
  const body = req.body || {}
  const status = body.status !== undefined ? clean(body.status, 20) : undefined
  if (status !== undefined && !DOC_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'Төлөв буруу байна' })
  }

  const checklist = mergeChecklist(user.programChecklist)
  const idx = checklist.findIndex((d) => d.key === key)
  if (idx < 0) return res.status(404).json({ error: 'Баримт олдсонгүй' })

  const next = { ...checklist[idx], updatedAt: new Date().toISOString() }
  if (status !== undefined) next.status = status
  if (body.adminNote !== undefined) next.adminNote = clean(body.adminNote, 500)
  if (body.link !== undefined) next.link = clean(body.link, 500)
  if (body.note !== undefined) next.note = clean(body.note, 500)
  if (status === 'empty') {
    next.link = body.link !== undefined ? next.link : ''
    next.note = body.note !== undefined ? next.note : ''
    next.adminNote = body.adminNote !== undefined ? next.adminNote : ''
  }
  checklist[idx] = next

  const prevStage = Math.min(5, Math.max(1, Number(user.programStage) || 1))
  const advanced = nextStageAfterChecklist(checklist, prevStage)
  const patch = {
    programChecklist: checklist,
    updatedAt: new Date().toISOString(),
  }
  if (advanced > prevStage) {
    patch.programStage = advanced
    const stageMeta = PROGRAM_STAGES.find((s) => s.id === advanced)
    await store.insert('notifications', {
      id: id(),
      userId: user.id,
      title: 'Шинэ шат нээгдлээ',
      body: stageMeta
        ? `${advanced}-р шат · ${stageMeta.label} — ${stageMeta.hint}`
        : `${advanced}-р шат нээгдлээ`,
      kind: 'program_stage',
      createdAt: new Date().toISOString(),
      read: false,
    }).catch(() => {})
  }

  const updated = await store.update('users', user.id, patch)
  if (!updated) return res.status(404).json({ error: 'Хэрэглэгч олдсонгүй' })
  res.json({
    ok: true,
    user: adminUser(updated),
    item: checklist[idx],
    stageAdvanced: advanced > prevStage ? advanced : null,
  })
})

app.patch('/api/admin/:collection/:id', requireAdmin, async (req, res) => {
  const { collection, id: itemId } = req.params
  if (!Object.hasOwn(STATUSES, collection)) return res.status(404).json({ error: 'Олдсонгүй' })

  const status = clean(req.body?.status, 20)
  if (!STATUSES[collection].includes(status)) {
    return res.status(400).json({ error: 'Төлөв буруу байна' })
  }

  const patch = {
    status,
    updatedAt: new Date().toISOString(),
  }

  if (collection === 'enrollments' && status === 'accepted') {
    const prev = await store.one(collection, { id: itemId })
    if (prev?.kind === 'course') {
      const hw = normalizeHomework(prev.homework)
      if (hw.length === 0) patch.homework = defaultHomework(prev.courseId)
      if (typeof prev.attendanceCount !== 'number') patch.attendanceCount = 0
    }
    // Au Pair улсын элсэлт зөвшөөрөгдөхөд автоматаар хөтөлбөрт оруулна
    if (prev?.kind === 'country' && prev.userId) {
      const enrollee = await store.one('users', { id: prev.userId })
      if (enrollee && !enrollee.inProgram) {
        await store.update('users', enrollee.id, {
          inProgram: true,
          programStage: Number(enrollee.programStage) || 1,
          programCategory: PROGRAM_CATEGORIES.includes(enrollee.programCategory)
            ? enrollee.programCategory
            : 'standard',
          programChecklist: mergeChecklist(
            enrollee.programChecklist?.length ? enrollee.programChecklist : emptyChecklist(),
          ),
          programEnrolledAt: enrollee.programEnrolledAt || new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })
      }
    }
  }

  const item = await store.update(collection, itemId, patch)
  if (!item) return res.status(404).json({ error: 'Олдсонгүй' })
  res.json({ ok: true, item })
})

/** Admin: change enrollment type (course ↔ country) and target program. */
app.patch('/api/admin/enrollments/:id/assign', requireAdmin, async (req, res) => {
  const prev = await store.one('enrollments', { id: req.params.id })
  if (!prev) return res.status(404).json({ error: 'Олдсонгүй' })

  const body = req.body || {}
  const patch = { updatedAt: new Date().toISOString() }

  if (body.kind !== undefined) {
    if (body.kind !== 'course' && body.kind !== 'country') {
      return res.status(400).json({ error: 'Төрөл буруу (course | country)' })
    }
    patch.kind = body.kind
  }

  if (body.courseId !== undefined) {
    const courseId = clean(body.courseId, 60)
    const course = await findCourse(store, courseId)
    if (!course) return res.status(404).json({ error: 'Хөтөлбөр олдсонгүй' })
    const nextKind = patch.kind || prev.kind
    if (course.kind !== nextKind) {
      return res.status(400).json({
        error:
          nextKind === 'course'
            ? 'Сургалтын анги сонгоно уу'
            : 'Au Pair улс сонгоно уу',
      })
    }
    patch.courseId = course.id
    patch.courseTitle = course.title
    patch.kind = course.kind
  }

  if (body.courseTitle !== undefined && body.courseId === undefined) {
    patch.courseTitle = clean(body.courseTitle, 160)
  }

  // Switching to course: ensure progress fields exist
  const finalKind = patch.kind || prev.kind
  if (finalKind === 'course') {
    if (typeof prev.attendanceCount !== 'number' && patch.attendanceCount === undefined) {
      patch.attendanceCount = prev.attendanceCount ?? 0
    }
    if (!Array.isArray(prev.homework) && patch.homework === undefined) {
      patch.homework = []
    }
  }

  const item = await store.update('enrollments', prev.id, patch)
  if (!item) return res.status(404).json({ error: 'Олдсонгүй' })
  res.json({ ok: true, item })
})

/** Admin: attendance + homework for a course enrollment. */
app.patch('/api/admin/enrollments/:id/progress', requireAdmin, async (req, res) => {
  const prev = await store.one('enrollments', { id: req.params.id })
  if (!prev) return res.status(404).json({ error: 'Олдсонгүй' })
  if (prev.kind !== 'course') {
    return res.status(400).json({ error: 'Зөвхөн хэлний сургалтын бүртгэлд ашиглана' })
  }

  const body = req.body || {}
  const patch = { updatedAt: new Date().toISOString() }

  if (body.attendanceCount !== undefined) {
    const n = Number.parseInt(body.attendanceCount, 10)
    if (!Number.isInteger(n) || n < 0 || n > 999) {
      return res.status(400).json({ error: 'Ирцийн тоо буруу' })
    }
    patch.attendanceCount = n
  }

  // Ирц: present | late | absent | leave → log + optional message
  if (body.attendanceStatus !== undefined) {
    const status = clean(body.attendanceStatus, 20)
    if (!ATTENDANCE_STATUSES.includes(status)) {
      return res.status(400).json({ error: 'Ирцийн төлөв буруу (Ирсэн/Хоцорсон/Тасалсан/Чөлөө)' })
    }
    const sessionDate = clean(body.sessionDate, 20) || new Date().toISOString().slice(0, 10)
    const note = clean(body.note, 300)
    const log = {
      id: id(),
      enrollmentId: prev.id,
      userId: prev.userId || null,
      courseId: prev.courseId,
      status,
      sessionDate,
      note,
      createdAt: new Date().toISOString(),
    }
    await store.insert('attendanceLogs', log)
    const count = typeof prev.attendanceCount === 'number' ? prev.attendanceCount : 0
    if (status === 'present' || status === 'late') patch.attendanceCount = count + 1

    if (prev.userId) {
      const label = ATTENDANCE_STATUS_LABELS[status] || status
      await store.insert('notifications', {
        id: id(),
        userId: prev.userId,
        title: 'Ирц бүртгэгдлээ',
        body: `${prev.courseTitle || 'Анги'} · ${sessionDate} · ${label}`,
        kind: 'attendance',
        createdAt: new Date().toISOString(),
        read: false,
      }).catch(() => {})

      if (body.messageStudent) {
        const text =
          clean(body.messageText, 1000) ||
          `Сайн байна уу. Өнөөдрийн ирц: ${label}${note ? ` (${note})` : ''}.`
        await store.insert('directMessages', {
          id: id(),
          fromRole: 'teacher',
          fromUserId: 'teacher',
          toUserId: prev.userId,
          courseId: prev.courseId,
          text,
          createdAt: new Date().toISOString(),
        }).catch(() => {})
      }
    }
  }

  if (body.homework !== undefined) {
    patch.homework = normalizeHomework(body.homework)
  }

  if (body.addHomework) {
    const title = clean(
      typeof body.addHomework === 'string' ? body.addHomework : body.addHomework.title,
      120,
    )
    if (!title) return res.status(400).json({ error: 'Даалгаврын нэр оруулна уу' })
    const list = normalizeHomework(prev.homework)
    list.push({
      id: id(),
      title,
      hint: clean(typeof body.addHomework === 'object' ? body.addHomework.hint : '', 160),
      status: 'pending',
      note: '',
      updatedAt: new Date().toISOString(),
    })
    patch.homework = list
  }

  if (body.homeworkId && body.homeworkStatus) {
    if (!HW_STATUSES.includes(body.homeworkStatus)) {
      return res.status(400).json({ error: 'Даалгаврын төлөв буруу' })
    }
    const list = normalizeHomework(prev.homework)
    const idx = list.findIndex((h) => h.id === clean(body.homeworkId, 40))
    if (idx < 0) return res.status(404).json({ error: 'Даалгавар олдсонгүй' })
    list[idx] = {
      ...list[idx],
      status: body.homeworkStatus,
      updatedAt: new Date().toISOString(),
    }
    patch.homework = list
  }

  const item = await store.update('enrollments', prev.id, patch)
  if (!item) return res.status(404).json({ error: 'Олдсонгүй' })
  res.json({
    ok: true,
    item,
    homeworkSummary: homeworkSummary(item.homework),
  })
})

/** Student: mark own homework done / pending. */
app.patch('/api/me/enrollments/:id/homework/:hwId', async (req, res) => {
  const user = await authUser(req)
  if (!user) return res.status(401).json({ error: 'Нэвтэрнэ үү' })

  const prev = await store.one('enrollments', { id: req.params.id })
  if (!prev || prev.userId !== user.id) {
    return res.status(404).json({ error: 'Бүртгэл олдсонгүй' })
  }

  const status = clean(req.body?.status, 20)
  if (!HW_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'Төлөв буруу' })
  }

  const list = normalizeHomework(prev.homework)
  const idx = list.findIndex((h) => h.id === clean(req.params.hwId, 40))
  if (idx < 0) return res.status(404).json({ error: 'Даалгавар олдсонгүй' })

  list[idx] = { ...list[idx], status, updatedAt: new Date().toISOString() }
  const item = await store.update('enrollments', prev.id, {
    homework: list,
    updatedAt: new Date().toISOString(),
  })
  res.json({ ok: true, item, homeworkSummary: homeworkSummary(list) })
})

/** Admin: set classroom schedule (shared by all accepted students in courseId). */
app.put('/api/admin/classes/:courseId', requireAdmin, async (req, res) => {
  const courseId = clean(req.params.courseId, 60)
  const group = await upsertClassGroup(courseId, {
    schedule: req.body?.schedule,
    teacherName: req.body?.teacherName,
  })
  if (!group) return res.status(404).json({ error: 'Хөтөлбөр олдсонгүй' })
  res.json({ ok: true, group, scheduleLabel: formatSchedule(group.schedule) })
})

/**
 * Багш/админ: ангийн бүх элссэн сурагчид даалгавар тавих.
 * body: { title, hint? }
 */
app.post('/api/admin/classes/:courseId/homework', requireAdmin, async (req, res) => {
  const courseId = clean(req.params.courseId, 60)
  const course = await findCourse(store, courseId)
  if (!course) return res.status(404).json({ error: 'Хөтөлбөр олдсонгүй' })
  if (course.kind === 'country') {
    return res.status(400).json({ error: 'Зөвхөн хэлний ангид даалгавар тавина' })
  }

  const title = clean(req.body?.title, 120)
  const hint = clean(req.body?.hint, 160)
  if (!title) return res.status(400).json({ error: 'Даалгаврын нэр оруулна уу' })

  const hwId = id()
  const now = new Date().toISOString()
  const hwItem = {
    id: hwId,
    title,
    hint,
    status: 'pending',
    note: '',
    updatedAt: now,
    assignedAt: now,
  }

  const enrolled = (await store.all('enrollments', { courseId })).filter(
    (e) => e.status === 'accepted' && e.kind === 'course',
  )
  let updated = 0
  for (const e of enrolled) {
    const list = normalizeHomework(e.homework)
    list.push({ ...hwItem })
    await store.update('enrollments', e.id, {
      homework: list,
      updatedAt: now,
    })
    updated += 1
  }

  // classGroup дээр жагсаалт хадгална (админ харах)
  const group = (await store.one('classGroups', { id: courseId })) || {
    id: courseId,
    courseId,
    kind: 'course',
    courseTitle: course.title,
  }
  const bank = Array.isArray(group.homeworkBank) ? group.homeworkBank : []
  bank.unshift({ id: hwId, title, hint, createdAt: now })
  await upsertClassGroup(courseId, {
    homeworkBank: bank.slice(0, 40),
    teacherName: group.teacherName,
    schedule: group.schedule,
  })

  // Сурагчдад push (байвал)
  await pushToCourseEnrolled(courseId, {
    title: `${course.title} · шинэ даалгавар`,
    body: title + (hint ? ` — ${hint}` : ''),
    url: '/learn?tab=schedule',
  }).catch(() => null)

  res.status(201).json({ ok: true, homework: hwItem, assignedTo: updated })
})

/** Admin: push class reminder to all accepted students in a course/country. */
app.post('/api/admin/classes/:courseId/notify', requireAdmin, async (req, res) => {
  const courseId = clean(req.params.courseId, 60)
  const course = await findCourse(store, courseId)
  if (!course) return res.status(404).json({ error: 'Хөтөлбөр олдсонгүй' })

  const group = (await store.one('classGroups', { id: courseId })) || null
  const label = group?.schedule ? formatSchedule(group.schedule) : ''
  const isAuPair = course.kind === 'country'
  const title =
    clean(req.body?.title, 120) ||
    (isAuPair ? `${course.title} · уулзалт` : `${course.title} · хичээл`)
  const body =
    clean(req.body?.body, 500) ||
    (label
      ? `${label}${group?.schedule?.room ? ` · ${group.schedule.room}` : ''}${group?.teacherName ? ` · ${group.teacherName}` : ''}`
      : 'Удахгүй эхэлнэ. Апп руу орж шалгаарай.')
  const url = isAuPair ? '/countries' : '/learn?tab=myclass'

  const result = await pushToCourseEnrolled(courseId, { title, body, url })
  if (result.error) return res.status(503).json({ error: result.error })
  if (!result.tokens) {
    return res.status(400).json({ error: 'Энэ ангийн сурагчдад push token алга' })
  }
  res.json({ ok: true, ...result })
})

/** Admin: post as teacher in class chat. */
app.post('/api/admin/classes/:courseId/messages', requireAdmin, async (req, res) => {
  const courseId = clean(req.params.courseId, 60)
  const course = await findCourse(store, courseId)
  if (!course) return res.status(404).json({ error: 'Хөтөлбөр олдсонгүй' })
  const text = clean(req.body?.text, 1000)
  if (!text) return res.status(400).json({ error: 'Зурвас хоосон байна' })
  const teacherName = clean(req.body?.teacherName, 80) || 'Багш'

  const msg = {
    id: id(),
    courseId,
    userId: 'teacher',
    userName: teacherName,
    role: 'teacher',
    text,
    createdAt: new Date().toISOString(),
  }
  await store.insert('classMessages', msg)
  res.status(201).json({ ok: true, message: msg })
})

/** Admin: DM сурагч руу */
app.post('/api/admin/dm/:userId', requireAdmin, async (req, res) => {
  const toUserId = clean(req.params.userId, 60)
  const user = await store.one('users', { id: toUserId })
  if (!user) return res.status(404).json({ error: 'Сурагч олдсонгүй' })
  const text = clean(req.body?.text, 1000)
  if (!text) return res.status(400).json({ error: 'Зурвас хоосон байна' })
  const courseId = clean(req.body?.courseId, 60)
  const msg = {
    id: id(),
    fromRole: 'teacher',
    fromUserId: 'teacher',
    toUserId,
    courseId: courseId || null,
    text,
    createdAt: new Date().toISOString(),
  }
  await store.insert('directMessages', msg)
  await store.insert('notifications', {
    id: id(),
    userId: toUserId,
    title: 'Багшаас зурвас',
    body: text.slice(0, 120),
    kind: 'dm',
    createdAt: new Date().toISOString(),
    read: false,
  }).catch(() => {})
  res.status(201).json({ ok: true, message: msg })
})

/** Сурагч: өөрийн DM жагсаалт */
app.get('/api/me/dm', requireUser, async (req, res) => {
  const all = await store.all('directMessages')
  const mine = (all || [])
    .filter((m) => m.toUserId === req.user.id || m.fromUserId === req.user.id)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
  res.json({ messages: mine })
})

/** Сурагч: багш руу DM */
app.post('/api/me/dm', requireUser, async (req, res) => {
  const text = clean(req.body?.text, 1000)
  if (!text) return res.status(400).json({ error: 'Зурвас хоосон байна' })
  const courseId = clean(req.body?.courseId, 60)
  const msg = {
    id: id(),
    fromRole: 'student',
    fromUserId: req.user.id,
    toUserId: 'teacher',
    courseId: courseId || null,
    text,
    createdAt: new Date().toISOString(),
  }
  await store.insert('directMessages', msg)
  res.status(201).json({ ok: true, message: msg })
})

/** Placement оноо → A1/A2 автомат элсэлт (75+ = A2) */
app.post('/api/me/placement-assign', requireUser, async (req, res) => {
  const percent = Number(req.body?.percent)
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    return res.status(400).json({ error: 'Оноо 0–100 байна' })
  }
  const level = courseLevelFromPlacementPercent(percent)
  const catalog = await resolveCourseCatalog(store)
  const course = catalog.find(
    (c) =>
      c.kind === 'course' &&
      String(c.level || c.hsk || '')
        .replace(/^DE\s*/i, '')
        .toUpperCase()
        .startsWith(level),
  )
  if (!course) return res.status(404).json({ error: `${level} анги олдсонгүй` })

  const existing = (await store.all('enrollments', { userId: req.user.id })).find(
    (e) => e.kind === 'course' && ['pending', 'accepted', 'contacted'].includes(e.status),
  )
  if (existing) {
    return res.json({
      ok: true,
      already: true,
      level,
      enrollment: existing,
      course: { id: course.id, title: course.title, level },
    })
  }

  const enrollment = {
    id: id(),
    userId: req.user.id,
    kind: 'course',
    courseId: course.id,
    courseTitle: course.title,
    name: req.user.name,
    phone: req.user.phone,
    email: req.user.email || '',
    age: req.user.age,
    germanLevel: level.toLowerCase(),
    note: `Placement ${Math.round(percent)}% → ${level}`,
    status: 'accepted',
    attendanceCount: 0,
    homework: defaultHomework(course.id),
    placementPercent: Math.round(percent),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  await store.insert('enrollments', enrollment)

  // Бүлгийн чат руу нэвтрэх = accepted enrollment (автомат)
  await store.insert('notifications', {
    id: id(),
    userId: req.user.id,
    title: `${level} ангид орлоо`,
    body: `${course.title} · бүлгийн чат болон хуваарь нээгдлээ`,
    kind: 'class_assign',
    createdAt: new Date().toISOString(),
    read: false,
  }).catch(() => {})

  // Ангийн бүлэгт мэдэгдэл
  await store.insert('classMessages', {
    id: id(),
    courseId: course.id,
    userId: 'system',
    userName: 'Систем',
    role: 'system',
    text: `${req.user.name} ${level} ангид нэгдлээ.`,
    createdAt: new Date().toISOString(),
  }).catch(() => {})

  res.status(201).json({
    ok: true,
    level,
    enrollment,
    course: { id: course.id, title: course.title, level },
  })
})

/** Визний тов / мэдэгдэл */
app.post('/api/admin/users/:id/visa-appointment', requireAdmin, async (req, res) => {
  const user = await store.one('users', { id: req.params.id })
  if (!user) return res.status(404).json({ error: 'Хэрэглэгч олдсонгүй' })
  const when = clean(req.body?.when, 80)
  const place = clean(req.body?.place, 120)
  const note = clean(req.body?.note, 300)
  if (!when) return res.status(400).json({ error: 'Тов (огноо/цаг) оруулна уу' })

  const visa = {
    when,
    place,
    note,
    updatedAt: new Date().toISOString(),
  }
  const updated = await store.update('users', user.id, {
    visaAppointment: visa,
    programStage: Math.max(Number(user.programStage) || 1, 4),
    updatedAt: new Date().toISOString(),
  })
  await store.insert('notifications', {
    id: id(),
    userId: user.id,
    title: 'Визний тов',
    body: `${when}${place ? ` · ${place}` : ''}${note ? ` — ${note}` : ''}`,
    kind: 'visa',
    createdAt: new Date().toISOString(),
    read: false,
  }).catch(() => {})

  res.json({ ok: true, user: adminUser(updated), visaAppointment: visa })
})

/** Cron-friendly: notify classes starting within the next `withinHours` (default 2). */
app.post('/api/admin/notify-upcoming-classes', requireAdmin, async (req, res) => {
  const withinHours = Math.min(12, Math.max(1, Number(req.body?.withinHours) || 2))
  const groups = await store.all('classGroups')
  const results = []
  for (const group of groups) {
    if (!isClassSoon(group.schedule, withinHours * 60 * 60 * 1000)) continue
    const label = formatSchedule(group.schedule)
    const isAuPair = group.kind === 'country'
    const result = await pushToCourseEnrolled(group.courseId, {
      title: isAuPair ? `${group.courseTitle} · уулзалт` : `${group.courseTitle} · хичээл эхэлнэ`,
      body: `${label}${group.schedule?.room ? ` · ${group.schedule.room}` : ''}`,
      url: isAuPair ? '/countries' : '/learn?tab=myclass',
    })
    results.push({ courseId: group.courseId, ...result })
  }
  res.json({ ok: true, withinHours, notified: results.length, results })
})

/**
 * Admin → хүүхдүүд рүү мэдэгдэл.
 * audience: all | students | aupair | user (userId шаардлагатай)
 * In-app хадгална; push token байвал FCM илгээнэ.
 */
app.post('/api/admin/notify', requireAdmin, async (req, res) => {
  const title = clean(req.body?.title, 120)
  const body = clean(req.body?.body, 500)
  const url = clean(req.body?.url, 200)
  const userId = clean(req.body?.userId, 80)
  const audience = clean(req.body?.audience, 20) || (userId ? 'user' : 'all')
  if (!title || !body) {
    return res.status(400).json({ error: 'Гарчиг болон мессеж оруулна уу' })
  }
  if (!['all', 'students', 'aupair', 'user'].includes(audience)) {
    return res.status(400).json({ error: 'Хүлээн авагч буруу (all|students|aupair|user)' })
  }
  if (audience === 'user' && !userId) {
    return res.status(400).json({ error: 'Хэрэглэгч сонгоно уу' })
  }

  const allUsers = await store.all('users')
  const enrollments = await store.all('enrollments')
  const acceptedByUser = new Map()
  for (const e of enrollments) {
    if (e.status !== 'accepted' || !e.userId) continue
    const list = acceptedByUser.get(e.userId) || []
    list.push(e)
    acceptedByUser.set(e.userId, list)
  }

  let users = []
  if (audience === 'user') {
    users = allUsers.filter((u) => u.id === userId)
    if (!users.length) return res.status(404).json({ error: 'Хэрэглэгч олдсонгүй' })
  } else if (audience === 'students') {
    users = allUsers.filter((u) =>
      (acceptedByUser.get(u.id) || []).some((e) => e.kind === 'course'),
    )
  } else if (audience === 'aupair') {
    users = allUsers.filter(
      (u) =>
        u.inProgram || (acceptedByUser.get(u.id) || []).some((e) => e.kind === 'country'),
    )
  } else {
    users = allUsers
  }

  if (!users.length) {
    return res.status(400).json({ error: 'Энэ бүлэгт хэрэглэгч алга' })
  }

  const now = new Date().toISOString()
  const batchId = crypto.randomUUID()

  // Broadcast нэг бичлэг (all/students/aupair) эсвэл user бүрт
  if (audience === 'user') {
    await store.insert('notifications', {
      id: crypto.randomUUID(),
      batchId,
      userId: users[0].id,
      audience: 'user',
      title,
      body,
      url: url || '',
      createdAt: now,
    })
  } else {
    await store.insert('notifications', {
      id: crypto.randomUUID(),
      batchId,
      audience,
      title,
      body,
      url: url || '',
      createdAt: now,
    })
  }

  const tokens = users.flatMap((u) => (u.pushTokens || []).map((t) => t.token)).filter(Boolean)
  let push = { sent: 0, failed: 0, tokens: tokens.length }
  if (tokens.length) {
    const result = await sendPushToTokens(tokens, { title, body, url: url || undefined })
    if (result.error) {
      push = { ...push, error: result.error, sent: 0 }
    } else {
      push = { ...push, ...result }
    }
  }

  res.json({
    ok: true,
    recipients: users.length,
    inApp: true,
    ...push,
  })
})

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Олдсонгүй' })
})

app.use((err, _req, res, _next) => {
  console.error(err)
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Серверийн алдаа гарлаа' })
})

export default app
