import { useCallback, useEffect, useState } from 'react'
import { api } from '../../api'
import { confirmDialog } from '../../native'
import ImageField from '../../components/admin/ImageField'

const EMPTY = {
  title: '',
  subtitle: '',
  lang: 'de',
  level: 'A1',
  mode: 'Танхим',
  priceMnt: '',
  seats: '14',
  hours: '',
  duration: '',
  startDate: '',
  classTime: '',
  badge: '',
  description: '',
  points: '',
  image: '',
  enrolling: true,
}

const LANG_LABEL = { de: 'Герман', en: 'Англи' }

function toForm(item) {
  return {
    title: item.title || '',
    subtitle: item.subtitle || '',
    lang: item.lang || 'de',
    level: String(item.level || item.hsk || 'A1').replace(/^DE\s*/i, ''),
    mode: item.mode || 'Танхим',
    priceMnt: item.priceMnt != null ? String(item.priceMnt) : '',
    seats: item.seats != null ? String(item.seats) : '',
    hours: item.hours != null ? String(item.hours) : '',
    duration: item.duration || '',
    startDate: item.startDate || '',
    classTime: item.classTime || '',
    badge: item.badge || '',
    description: item.description || '',
    points: Array.isArray(item.points) ? item.points.join('\n') : item.points || '',
    image: item.image || '',
    enrolling: item.enrolling !== false,
  }
}

function money(n) {
  const v = Number(n)
  if (!Number.isFinite(v) || v <= 0) return 'Үнэ байхгүй'
  return `₮${v.toLocaleString('en-US')}`
}

/**
 * Admin CMS: add / edit / hide / delete language courses.
 * Large type, guided steps — meant for non-technical / older operators.
 */
export default function AdminCourses({ adminKey, onError }) {
  const [items, setItems] = useState(null)
  const [meta, setMeta] = useState({ levels: ['A1', 'A2', 'B1', 'B2'], langs: ['de', 'en'], modes: ['Танхим'] })
  const [editing, setEditing] = useState(null) // null | 'new' | id
  const [form, setForm] = useState(EMPTY)
  const [busy, setBusy] = useState(false)
  const [ok, setOk] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await api.adminCourses(adminKey)
      setItems(res.items || [])
      setMeta({
        levels: res.levels || meta.levels,
        langs: res.langs || meta.langs,
        modes: res.modes || meta.modes,
      })
    } catch (err) {
      onError(err.message)
      setItems([])
    }
  }, [adminKey, onError]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    load()
  }, [load])

  const set = (k) => (e) => {
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value
    setForm((f) => ({ ...f, [k]: v }))
  }

  function startNew() {
    setForm(EMPTY)
    setEditing('new')
    setOk('')
  }

  function startEdit(item) {
    setForm(toForm(item))
    setEditing(item.id)
    setOk('')
  }

  async function save(e) {
    e.preventDefault()
    if (!form.title.trim()) {
      onError('Сургалтын нэрээ бичнэ үү')
      return
    }
    setBusy(true)
    setOk('')
    try {
      const payload = {
        ...form,
        priceMnt: form.priceMnt === '' ? 0 : Number(form.priceMnt),
        seats: form.seats === '' ? null : Number(form.seats),
        hours: form.hours === '' ? null : Number(form.hours),
      }
      if (editing === 'new') {
        await api.adminCreateCourse(adminKey, payload)
        setOk('Сургалт нэмэгдлээ · апп дээр шууд харагдана')
      } else {
        await api.adminUpdateCourse(adminKey, editing, payload)
        setOk('Хадгаллаа')
      }
      setEditing(null)
      await load()
    } catch (err) {
      onError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function remove(item) {
    const yes = await confirmDialog(
      item.isStatic
        ? `"${item.title}" сургалтыг аппаас нуух уу? (үндсэн сургалт — буцааж харуулж болно)`
        : `"${item.title}" сургалтыг бүрмөсөн устгах уу?`,
      { title: item.isStatic ? 'Сургалт нуух' : 'Сургалт устгах', okTitle: item.isStatic ? 'Нуух' : 'Устгах' },
    )
    if (!yes) return
    setBusy(true)
    try {
      await api.adminDeleteCourse(adminKey, item.id)
      if (editing === item.id) setEditing(null)
      setOk(item.isStatic ? 'Нуулаа' : 'Устгалаа')
      await load()
    } catch (err) {
      onError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function toggleHidden(item) {
    setBusy(true)
    try {
      await api.adminHideStaticCourse(adminKey, item.id, !item.hidden)
      await load()
    } catch (err) {
      onError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function resetOverride(item) {
    const yes = await confirmDialog(`"${item.title}"-ийн засварласан мэдээллийг анхны байдалд буцаах уу?`, {
      title: 'Анхны байдал',
      okTitle: 'Буцаах',
    })
    if (!yes) return
    setBusy(true)
    try {
      await api.adminResetCourse(adminKey, item.id)
      if (editing === item.id) setEditing(null)
      setOk('Анхны байдалд буцаалаа')
      await load()
    } catch (err) {
      onError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function toggleEnroll(item) {
    setBusy(true)
    try {
      await api.adminUpdateCourse(adminKey, item.id, {
        ...toForm(item),
        enrolling: !item.enrolling,
        priceMnt: item.priceMnt || 0,
        seats: item.seats,
        hours: item.hours,
      })
      await load()
    } catch (err) {
      onError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="acourse">
      <div className="acourse__head">
        <p>
          Энд нэмсэн сургалт аппын <strong>Сурах</strong> хуудас дээр шууд гарна. Зургийг утаснаасаа
          сонгоод, нэр · үнэ · элсэлтийг өөрчилж болно.
        </p>
        {editing ? null : (
          <button type="button" className="btn btn-primary acourse__add" onClick={startNew}>
            + Шинэ сургалт нэмэх
          </button>
        )}
      </div>

      {ok ? <div className="alert alert-ok">{ok}</div> : null}

      {editing ? (
        <form className="acourse-form" onSubmit={save}>
          <h3>{editing === 'new' ? '1. Шинэ сургалт' : 'Сургалт засах'}</h3>
          <p className="acourse-form__guide">Доорх талбаруудыг дээрээс нь бөглөнө. Одтой (*) заавал.</p>

          <fieldset className="acourse-form__block" disabled={busy}>
            <legend>Үндсэн мэдээлэл</legend>
            <label>
              Сургалтын нэр *
              <input
                required
                maxLength={80}
                value={form.title}
                placeholder="Ж: Герман хэл A1"
                onChange={set('title')}
              />
            </label>
            <label>
              Товч тайлбар
              <input
                maxLength={120}
                value={form.subtitle}
                placeholder="Ж: Эрчимжүүлсэн · ном багтсан"
                onChange={set('subtitle')}
              />
            </label>
            <div className="acourse-form__row">
              <label>
                Хэл
                <select value={form.lang} onChange={set('lang')}>
                  {meta.langs.map((l) => (
                    <option key={l} value={l}>
                      {LANG_LABEL[l] || l}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Түвшин
                <select value={form.level} onChange={set('level')}>
                  {meta.levels.map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Хэлбэр
                <select value={form.mode} onChange={set('mode')}>
                  {meta.modes.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </fieldset>

          <fieldset className="acourse-form__block" disabled={busy}>
            <legend>Үнэ · суудал · цаг</legend>
            <div className="acourse-form__row">
              <label>
                Үнэ (₮)
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1000}
                  value={form.priceMnt}
                  placeholder="990000"
                  onChange={set('priceMnt')}
                />
              </label>
              <label>
                Суудлын тоо
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={200}
                  value={form.seats}
                  placeholder="14"
                  onChange={set('seats')}
                />
              </label>
              <label>
                Нийт цаг
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  value={form.hours}
                  placeholder="128"
                  onChange={set('hours')}
                />
              </label>
            </div>
            <div className="acourse-form__row">
              <label>
                Эхлэх өдөр
                <input type="date" value={form.startDate} onChange={set('startDate')} />
              </label>
              <label>
                Хичээлийн цаг
                <input
                  value={form.classTime}
                  placeholder="15:00–18:15"
                  onChange={set('classTime')}
                />
              </label>
              <label>
                Хугацаа
                <input
                  value={form.duration}
                  placeholder="10 долоо хоног"
                  onChange={set('duration')}
                />
              </label>
            </div>
          </fieldset>

          <fieldset className="acourse-form__block" disabled={busy}>
            <legend>Зураг</legend>
            <ImageField
              value={form.image}
              disabled={busy}
              onChange={(image) => setForm((f) => ({ ...f, image }))}
              label="Сургалтын зураг"
              hint="Том товч дарж утасны цомноос сонгоно"
            />
          </fieldset>

          <fieldset className="acourse-form__block" disabled={busy}>
            <legend>Дэлгэрэнгүй</legend>
            <label>
              Тайлбар
              <textarea
                rows={4}
                maxLength={2000}
                value={form.description}
                placeholder="Сургалтын тухай товч…"
                onChange={set('description')}
              />
            </label>
            <label>
              Онцлох зүйлс <small>— мөр бүрт нэг</small>
              <textarea
                rows={4}
                maxLength={2000}
                value={form.points}
                placeholder={'Эхлэх: 2027.01.25\nНом сурах бичиг багтсан'}
                onChange={set('points')}
              />
            </label>
            <label>
              Тэмдэг (badge)
              <input maxLength={40} value={form.badge} placeholder="Элсэлт нээлттэй" onChange={set('badge')} />
            </label>
            <label className="acourse-form__switch">
              <input type="checkbox" checked={form.enrolling} onChange={set('enrolling')} />
              <span>
                <strong>Элсэлт нээлттэй</strong>
                <small>Асаавал хэрэглэгч бүртгүүлж QPay төлөх боломжтой</small>
              </span>
            </label>
          </fieldset>

          <div className="acourse-form__actions">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Хадгалж байна…' : editing === 'new' ? 'Нэмэх · хадгалах' : 'Хадгалах'}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => setEditing(null)}
            >
              Болих
            </button>
          </div>
        </form>
      ) : null}

      {items === null ? (
        <p className="admin-empty">Ачаалж байна…</p>
      ) : items.length === 0 ? (
        <p className="admin-empty">Сургалт алга. Дээрх товчоор нэмнэ үү.</p>
      ) : (
        <ul className="acourse-list">
          {items.map((item) => {
            const off = item.hidden || item.enrolling === false
            return (
              <li key={item.id} className={off ? 'is-off' : ''}>
                {item.image ? (
                  <img src={item.image} alt="" loading="lazy" />
                ) : (
                  <span className="acourse-list__ph" />
                )}
                <div className="acourse-list__body">
                  <span className="acourse-list__meta">
                    <em>
                      {LANG_LABEL[item.lang] || item.lang} · {item.level || item.hsk}
                    </em>
                    {item.isStatic ? <b>Үндсэн</b> : <b>Шинэ</b>}
                    {item.source === 'override' ? <b>Зассан</b> : null}
                    {item.hidden ? <b className="is-off">Нуусан</b> : null}
                    {!item.hidden && item.enrolling === false ? (
                      <b className="is-off">Элсэлт хаалттай</b>
                    ) : null}
                  </span>
                  <strong>{item.title}</strong>
                  <small>
                    {money(item.priceMnt)} · суудал {item.seats ?? '—'}
                    {item.startDate ? ` · ${item.startDate}` : ''}
                  </small>
                  <div className="acourse-list__actions">
                    {item.hidden ? (
                      <button type="button" disabled={busy} onClick={() => toggleHidden(item)}>
                        Харуулах
                      </button>
                    ) : (
                      <>
                        <button type="button" disabled={busy} onClick={() => startEdit(item)}>
                          Засах
                        </button>
                        <button type="button" disabled={busy} onClick={() => toggleEnroll(item)}>
                          {item.enrolling === false ? 'Элсэлт нээх' : 'Элсэлт хаах'}
                        </button>
                        {item.source === 'override' ? (
                          <button type="button" disabled={busy} onClick={() => resetOverride(item)}>
                            Анхны байдал
                          </button>
                        ) : null}
                        {item.isStatic ? (
                          <button type="button" disabled={busy} onClick={() => toggleHidden(item)}>
                            Нуух
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="is-danger"
                            disabled={busy}
                            onClick={() => remove(item)}
                          >
                            Устгах
                          </button>
                        )}
                      </>
                    )}
                    <a href={`/learn/course/${item.id}`} target="_blank" rel="noreferrer">
                      Харах ↗
                    </a>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
