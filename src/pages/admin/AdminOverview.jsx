import { useMemo } from 'react'
import { STATUS_LABELS } from '../../data'

const DAY = 24 * 60 * 60 * 1000

function since(iso, days) {
  const t = new Date(iso || 0).getTime()
  return Number.isFinite(t) && Date.now() - t < days * DAY
}

function ago(iso) {
  const t = new Date(iso || 0).getTime()
  if (!Number.isFinite(t) || !t) return ''
  const mins = Math.max(1, Math.round((Date.now() - t) / 60000))
  if (mins < 60) return `${mins} мин`
  const h = Math.round(mins / 60)
  if (h < 24) return `${h} цаг`
  return `${Math.round(h / 24)} өдөр`
}

const mnt = (n) => `₮${Number(n || 0).toLocaleString('en-US')}`

/**
 * Landing tab: what needs attention now, plus a short activity feed.
 * Every tile jumps to the tab where the admin can act on it.
 */
export default function AdminOverview({ data, onGo }) {
  const s = useMemo(() => {
    const enrollments = data.enrollments || []
    const contacts = data.contacts || []
    const orders = data.orders || []
    const users = data.users || []
    const isCountry = (e) => e.kind === 'country'
    const paidLike = enrollments.filter((e) => e.status === 'paid' || e.status === 'accepted')

    const activity = [
      ...enrollments.map((e) => ({
        id: `e-${e.id}`,
        tab: isCountry(e) ? 'aupair-req' : 'course-req',
        kind: isCountry(e) ? 'Au Pair' : 'Сургалт',
        who: e.name,
        what: e.courseTitle || e.courseId,
        status: STATUS_LABELS.enrollments[e.status] || e.status,
        at: e.updatedAt || e.createdAt,
      })),
      ...contacts.map((c) => ({
        id: `c-${c.id}`,
        tab: 'contacts',
        kind: 'Холбоо',
        who: c.name,
        what: c.message || c.interest || '',
        status: STATUS_LABELS.contacts[c.status] || c.status,
        at: c.updatedAt || c.createdAt,
      })),
      ...orders.map((o) => ({
        id: `o-${o.id}`,
        tab: 'orders',
        kind: 'Захиалга',
        who: o.name,
        what: (o.items || []).map((i) => i.name).join(', '),
        status: STATUS_LABELS.orders[o.status] || o.status,
        at: o.updatedAt || o.createdAt,
      })),
    ]
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
      .slice(0, 8)

    return {
      waitingPay: enrollments.filter((e) => e.status === 'pending_payment').length,
      newCourse: enrollments.filter((e) => !isCountry(e) && e.status === 'pending').length,
      newAupair: enrollments.filter((e) => isCountry(e) && e.status === 'pending').length,
      newContacts: contacts.filter((c) => c.status === 'pending').length,
      newOrders: orders.filter((o) => o.status === 'pending').length,
      pendingDocs: data.program?.pendingDocs || 0,
      revenue: paidLike.reduce((n, e) => n + (Number(e.amountMnt) || 0), 0),
      revenue30: paidLike
        .filter((e) => since(e.paidAt || e.updatedAt || e.createdAt, 30))
        .reduce((n, e) => n + (Number(e.amountMnt) || 0), 0),
      seats: paidLike.filter((e) => !isCountry(e)).length,
      users: users.length,
      users7: users.filter((u) => since(u.createdAt, 7)).length,
      inProgram: data.program?.enrolled || 0,
      activity,
    }
  }, [data])

  const todo = [
    { n: s.waitingPay, label: 'Төлбөр хүлээж буй', tab: 'course-req', tone: 'red' },
    { n: s.newCourse, label: 'Шинэ сургалтын хүсэлт', tab: 'course-req', tone: 'red' },
    { n: s.newAupair, label: 'Шинэ Au Pair хүсэлт', tab: 'aupair-req', tone: 'red' },
    { n: s.pendingDocs, label: 'Шалгах баримт', tab: 'program', tone: 'amber' },
    { n: s.newContacts, label: 'Холбоо барих', tab: 'contacts', tone: 'amber' },
    { n: s.newOrders, label: 'Шинэ захиалга', tab: 'orders', tone: 'amber' },
  ]
  const open = todo.filter((t) => t.n > 0)

  return (
    <div className="aov">
      <section className="aov-block">
        <h2 className="aov-title">Шуурхай</h2>
        <div className="aov-todo">
          <button type="button" className="aov-todo__item aov-todo__item--amber" onClick={() => onGo('courses')}>
            <strong>+</strong>
            <span>Сургалт нэмэх / засах</span>
            <i aria-hidden>→</i>
          </button>
          <button type="button" className="aov-todo__item aov-todo__item--amber" onClick={() => onGo('news')}>
            <strong>+</strong>
            <span>Мэдээ нэмэх</span>
            <i aria-hidden>→</i>
          </button>
        </div>
      </section>

      <section className="aov-block">
        <h2 className="aov-title">Хийх ажил</h2>
        {open.length ? (
          <div className="aov-todo">
            {open.map((t) => (
              <button
                key={t.label}
                type="button"
                className={`aov-todo__item aov-todo__item--${t.tone}`}
                onClick={() => onGo(t.tab)}
              >
                <strong>{t.n}</strong>
                <span>{t.label}</span>
                <i aria-hidden>→</i>
              </button>
            ))}
          </div>
        ) : (
          <p className="aov-clear">Бүх хүсэлт шийдэгдсэн байна ✓</p>
        )}
      </section>

      <section className="aov-block">
        <h2 className="aov-title">Үзүүлэлт</h2>
        <div className="aov-kpis">
          <div>
            <span>Нийт орлого</span>
            <strong>{mnt(s.revenue)}</strong>
            <small>Сүүлийн 30 хоног: {mnt(s.revenue30)}</small>
          </div>
          <div>
            <span>Баталгаажсан суудал</span>
            <strong>{s.seats}</strong>
            <small>сургалтын</small>
          </div>
          <button type="button" onClick={() => onGo('users')}>
            <span>Хэрэглэгч</span>
            <strong>{s.users}</strong>
            <small>+{s.users7} энэ 7 хоногт</small>
          </button>
          <button type="button" onClick={() => onGo('program')}>
            <span>Au Pair хөтөлбөрт</span>
            <strong>{s.inProgram}</strong>
            <small>идэвхтэй</small>
          </button>
        </div>
      </section>

      <section className="aov-block">
        <h2 className="aov-title">Сүүлийн үйлдэл</h2>
        {s.activity.length ? (
          <ul className="aov-feed">
            {s.activity.map((a) => (
              <li key={a.id}>
                <button type="button" onClick={() => onGo(a.tab)}>
                  <em>{a.kind}</em>
                  <span className="aov-feed__main">
                    <strong>{a.who || 'Нэргүй'}</strong>
                    <small>{a.what}</small>
                  </span>
                  <span className="aov-feed__side">
                    <b>{a.status}</b>
                    <small>{ago(a.at)}</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="aov-clear">Одоогоор үйлдэл алга.</p>
        )}
      </section>
    </div>
  )
}
