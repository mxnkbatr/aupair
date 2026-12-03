import { Capacitor } from '@capacitor/core'
import { social } from './data'

const ENV_API = import.meta.env.VITE_API_URL?.replace(/\/$/, '')
/** Bundled Capacitor shell cannot use relative `/api` — hit the deployed origin. */
const NATIVE_API_ORIGIN = 'https://aupair-app.vercel.app'

/**
 * Web: `/api` (Vite proxy / Express).
 * Native: `VITE_API_URL` or production Vercel origin.
 */
const API_ORIGIN = ENV_API || (Capacitor.isNativePlatform() ? NATIVE_API_ORIGIN : '')
const API_BASE = API_ORIGIN ? `${API_ORIGIN}/api` : '/api'
const TIMEOUT_MS = 15000

const TOKEN_STORAGE = 'aupair-token'
const ADMIN_EMAIL_STORAGE = 'aupair-admin-email'

export const OFFLINE_MESSAGE = `Сервертэй холбогдож чадсангүй. Интернэтээ шалгаад дахин оролдоно уу, эсвэл ${social.phone} утсаар холбогдоно уу.`

export function setAdminEmail(email) {
  try {
    if (email) sessionStorage.setItem(ADMIN_EMAIL_STORAGE, String(email).trim())
    else sessionStorage.removeItem(ADMIN_EMAIL_STORAGE)
  } catch {
    /* ignore */
  }
}

/** After app login as admin phone — reuse password as admin API key. */
export function seedAdminSession({ phone, password }) {
  const digits = String(phone || '').replace(/\D/g, '')
  const local = digits.length === 11 && digits.startsWith('976') ? digits.slice(3) : digits
  setAdminEmail(local || phone)
  try {
    if (password) sessionStorage.setItem('aupair-admin-key', String(password))
  } catch {
    /* ignore */
  }
}

export function getAdminEmail() {
  try {
    return sessionStorage.getItem(ADMIN_EMAIL_STORAGE) || ''
  } catch {
    return ''
  }
}

function adminHeaders(key) {
  return {
    'x-admin-key': key,
    'x-admin-email': getAdminEmail(),
  }
}

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_STORAGE) || ''
  } catch {
    return ''
  }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE, token)
    else localStorage.removeItem(TOKEN_STORAGE)
  } catch {
    // storage unavailable (private mode)
  }
  mirrorToken(token)
}

/**
 * Native only: WKWebView can purge localStorage, so the token is mirrored to
 * Capacitor Preferences (Keychain/UserDefaults-backed). localStorage stays the sync source of truth.
 */
function mirrorToken(token) {
  if (!Capacitor.isNativePlatform()) return
  import('@capacitor/preferences')
    .then(({ Preferences }) =>
      token
        ? Preferences.set({ key: TOKEN_STORAGE, value: token })
        : Preferences.remove({ key: TOKEN_STORAGE }),
    )
    .catch(() => {})
}

/** Call once before first render: restores the token from Preferences if localStorage lost it. */
export async function hydrateToken() {
  if (!Capacitor.isNativePlatform() || getToken()) return
  try {
    const { Preferences } = await import('@capacitor/preferences')
    const { value } = await Preferences.get({ key: TOKEN_STORAGE })
    if (value) localStorage.setItem(TOKEN_STORAGE, value)
  } catch {
    // preferences unavailable
  }
}

async function request(path, options = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  const token = getToken()
  let res
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
      signal: controller.signal,
    })
  } catch {
    throw new Error(OFFLINE_MESSAGE)
  } finally {
    clearTimeout(timer)
  }

  const data = await res.json().catch(() => null)
  if (!res.ok || data === null) {
    const error = new Error(data?.error || OFFLINE_MESSAGE)
    error.status = res.status
    throw error
  }
  return data
}

function post(path, payload, headers) {
  return request(path, { method: 'POST', body: JSON.stringify(payload), headers })
}

export const api = {
  getCourses: () => request('/courses'),
  getCourse: (id) => request(`/courses/${id}`),
  enroll: (payload) => post('/enrollments', payload),
  checkEnrollmentPayment: (id, payload = {}) =>
    request(`/enrollments/${id}/check-payment`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  adminEnrollmentPayment: (key, id, payload) =>
    request(`/admin/enrollments/${id}/payment`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
      headers: adminHeaders(key),
    }),
  contact: (payload) => post('/contacts', payload),
  order: (payload) => post('/orders', payload),
  register: (payload) => post('/auth/register', payload),
  login: (payload) => post('/auth/login', payload),
  me: () => request('/me'),
  updateMe: (payload) => request('/me', { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteMe: () => request('/me', { method: 'DELETE' }),
  submitProgramDoc: (key, payload) =>
    request(`/me/program-docs/${key}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  registerPushToken: (payload) =>
    request('/me/push-token', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getNews: () => request('/news'),
  adminData: (key) => request('/admin/data', { headers: adminHeaders(key) }),
  adminNews: (key) => request('/admin/news', { headers: adminHeaders(key) }),
  adminCreateNews: (key, payload) =>
    request('/admin/news', { method: 'POST', body: JSON.stringify(payload), headers: adminHeaders(key) }),
  adminUpdateNews: (key, id, payload) =>
    request(`/admin/news/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
  adminDeleteNews: (key, id) =>
    request(`/admin/news/${encodeURIComponent(id)}`, { method: 'DELETE', headers: adminHeaders(key) }),
  adminHideStaticNews: (key, id, hidden) =>
    request(`/admin/news-static/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ hidden }),
      headers: adminHeaders(key),
    }),
  adminCourses: (key) => request('/admin/courses', { headers: adminHeaders(key) }),
  adminCreateCourse: (key, payload) =>
    request('/admin/courses', {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
  adminUpdateCourse: (key, id, payload) =>
    request(`/admin/courses/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
  adminDeleteCourse: (key, id) =>
    request(`/admin/courses/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: adminHeaders(key),
    }),
  adminHideStaticCourse: (key, id, hidden) =>
    request(`/admin/courses-static/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ hidden }),
      headers: adminHeaders(key),
    }),
  adminResetCourse: (key, id) =>
    request(`/admin/courses/${encodeURIComponent(id)}/reset`, {
      method: 'POST',
      body: JSON.stringify({}),
      headers: adminHeaders(key),
    }),
  adminNotify: (key, payload) =>
    request('/admin/notify', {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
  adminSetStatus: (key, collection, id, status) =>
    request(`/admin/${collection}/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
      headers: adminHeaders(key),
    }),
  adminUpdateEnrollment: (key, id, payload) =>
    request(`/admin/enrollments/${id}/assign`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
  adminEnrollmentProgress: (key, id, payload) =>
    request(`/admin/enrollments/${id}/progress`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
  adminSetProgram: (key, userId, payload) =>
    request(`/admin/users/${userId}/program`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
  adminReviewDoc: (key, userId, docKey, payload) =>
    request(`/admin/users/${userId}/program-docs/${docKey}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
  markHomework: (enrollmentId, hwId, status) =>
    request(`/me/enrollments/${enrollmentId}/homework/${hwId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  getClass: (courseId) => request(`/me/classes/${courseId}`),
  getClassMessages: (courseId) => request(`/me/classes/${courseId}/messages`),
  postClassMessage: (courseId, text) =>
    request(`/me/classes/${courseId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  adminSetClass: (key, courseId, payload) =>
    request(`/admin/classes/${courseId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
  adminNotifyClass: (key, courseId, payload = {}) =>
    request(`/admin/classes/${courseId}/notify`, {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
  adminClassMessage: (key, courseId, payload) =>
    request(`/admin/classes/${courseId}/messages`, {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
  adminAssignHomework: (key, courseId, payload) =>
    request(`/admin/classes/${courseId}/homework`, {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
  placementAssign: (payload) =>
    request('/me/placement-assign', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getDm: () => request('/me/dm'),
  postDm: (payload) =>
    request('/me/dm', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  adminDm: (key, userId, payload) =>
    request(`/admin/dm/${userId}`, {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
  adminVisaAppointment: (key, userId, payload) =>
    request(`/admin/users/${userId}/visa-appointment`, {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: adminHeaders(key),
    }),
}
