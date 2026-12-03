import { useCallback, useEffect, useState } from 'react'
import { api } from '../../api'
import { confirmDialog } from '../../native'

const EMPTY = {
  title: '',
  excerpt: '',
  body: '',
  tag: 'Мэдээ',
  image: '',
  ctaTo: '',
  ctaLabel: '',
  published: true,
  notify: false,
}

const CTA_PRESETS = [
  { to: '', label: '' },
  { to: '/learn', label: 'Сургалт харах' },
  { to: '/countries', label: 'Au Pair улсууд' },
  { to: '/learn?tab=test', label: 'Түвшин тест өгөх' },
  { to: '/shop', label: 'Дэлгүүр' },
  { to: '/me/help', label: 'Холбоо барих' },
]

function toForm(item) {
  return {
    ...EMPTY,
    title: item.title || '',
    excerpt: item.excerpt || '',
    body: (item.body || []).join('\n\n'),
    tag: item.tag || 'Мэдээ',
    image: item.image || '',
    ctaTo: item.cta?.to || '',
    ctaLabel: item.cta?.label || '',
    published: item.published !== false,
  }
}

/** Admin: write, edit, hide and push news without a deploy. */
export default function AdminNews({ adminKey, onError }) {
  const [items, setItems] = useState(null)
  const [tags, setTags] = useState(['Мэдээ'])
  const [editing, setEditing] = useState(null) // null | 'new' | id
  const [form, setForm] = useState(EMPTY)
  const [busy, setBusy] = useState(false)
  const [ok, setOk] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await api.adminNews(adminKey)
      setItems(res.items || [])
      if (res.tags?.length) setTags(res.tags)
    } catch (err) {
      onError(err.message)
      setItems([])
    }
  }, [adminKey, onError])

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
    setBusy(true)
    setOk('')
    try {
      const payload = { ...form }
      delete payload.notify
      const res =
        editing === 'new'
          ? await api.adminCreateNews(adminKey, payload)
          : await api.adminUpdateNews(adminKey, editing, payload)
      let msg = editing === 'new' ? 'Мэдээ нийтлэгдлээ' : 'Хадгаллаа'
      if (form.notify && res.item?.published !== false) {
        const sent = await api.adminNotify(adminKey, {
          title: res.item.title,
          body: res.item.excerpt || res.item.title,
          url: `/news/${res.item.id}`,
          audience: 'all',
        })
        msg += ` · мэдэгдэл ${sent.recipients} хүнд`
      }
      setOk(msg)
      setEditing(null)
      await load()
    } catch (err) {
      onError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function remove(item) {
    const yes = await confirmDialog(`"${item.title}" мэдээг устгах уу? Буцаах боломжгүй.`, {
      title: 'Мэдээ устгах',
      okTitle: 'Устгах',
    })
    if (!yes) return
    setBusy(true)
    try {
      await api.adminDeleteNews(adminKey, item.id)
      if (editing === item.id) setEditing(null)
      await load()
    } catch (err) {
      onError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function toggleStatic(item) {
    setBusy(true)
    try {
      await api.adminHideStaticNews(adminKey, item.id, !item.hidden)
      await load()
    } catch (err) {
      onError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function togglePublished(item) {
    setBusy(true)
    try {
      await api.adminUpdateNews(adminKey, item.id, { published: item.published === false })
      await load()
    } catch (err) {
      onError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="anews">
      <div className="anews__head">
        <p>
          Энд нийтэлсэн мэдээ app-ын Нүүр (баннер), Мэдээ хуудсанд шууд гарна. Хамгийн сүүлийн мэдээ
          хамгийн дээр.
        </p>
        {editing ? null : (
          <button type="button" className="btn btn-primary" onClick={startNew}>
            + Шинэ мэдээ
          </button>
        )}
      </div>

      {ok ? <div className="alert alert-ok">{ok}</div> : null}

      {editing ? (
        <form className="anews-form" onSubmit={save}>
          <h3>{editing === 'new' ? 'Шинэ мэдээ' : 'Мэдээ засах'}</h3>
          <label>
            Гарчиг *
            <input required maxLength={120} value={form.title} disabled={busy} onChange={set('title')} />
          </label>
          <div className="anews-form__row">
            <label>
              Ангилал
              <select value={form.tag} disabled={busy} onChange={set('tag')}>
                {tags.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Товч (жагсаалтад харагдана)
              <input maxLength={200} value={form.excerpt} disabled={busy} onChange={set('excerpt')} />
            </label>
          </div>
          <label>
            Агуулга * <small>— догол мөр бүрийг шинэ мөрөөр</small>
            <textarea required rows={7} maxLength={5000} value={form.body} disabled={busy} onChange={set('body')} />
          </label>
          <label>
            Зургийн холбоос (https://…)
            <input
              type="url"
              inputMode="url"
              placeholder="https://images.unsplash.com/…"
              value={form.image}
              disabled={busy}
              onChange={set('image')}
            />
          </label>
          {form.image ? (
            <img className="anews-form__preview" src={form.image} alt="" onError={(e) => (e.currentTarget.style.display = 'none')} />
          ) : null}
          <label>
            Товч (CTA)
            <select
              value={form.ctaTo}
              disabled={busy}
              onChange={(e) => {
                const p = CTA_PRESETS.find((c) => c.to === e.target.value) || CTA_PRESETS[0]
                setForm((f) => ({ ...f, ctaTo: p.to, ctaLabel: p.label }))
              }}
            >
              {CTA_PRESETS.map((c) => (
                <option key={c.to || 'none'} value={c.to}>
                  {c.to ? `${c.label} (${c.to})` : 'Товчгүй'}
                </option>
              ))}
            </select>
          </label>
          <label className="anews-form__check">
            <input type="checkbox" checked={form.published} disabled={busy} onChange={set('published')} />
            Нийтлэх (унтраавал ноорог болж хадгалагдана)
          </label>
          <label className="anews-form__check">
            <input type="checkbox" checked={form.notify} disabled={busy || !form.published} onChange={set('notify')} />
            Бүх хэрэглэгчид push мэдэгдэл илгээх
          </label>
          <div className="anews-form__actions">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Хадгалж байна…' : editing === 'new' ? 'Нийтлэх' : 'Хадгалах'}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setEditing(null)}>
              Болих
            </button>
          </div>
        </form>
      ) : null}

      {items === null ? (
        <p className="admin-empty">Ачаалж байна…</p>
      ) : (
        <ul className="anews-list">
          {items.map((item) => {
            const isStatic = item.source === 'static'
            const off = isStatic ? item.hidden : item.published === false
            return (
              <li key={item.id} className={off ? 'is-off' : ''}>
                {item.image ? <img src={item.image} alt="" loading="lazy" /> : <span className="anews-list__ph" />}
                <div className="anews-list__body">
                  <span className="anews-list__meta">
                    <em>{item.tag}</em> {item.dateLabel}
                    {isStatic ? <b>Үндсэн</b> : null}
                    {off ? <b className="is-off">{isStatic ? 'Нуусан' : 'Ноорог'}</b> : null}
                  </span>
                  <strong>{item.title}</strong>
                  <small>{item.excerpt}</small>
                  <div className="anews-list__actions">
                    {isStatic ? (
                      <button type="button" disabled={busy} onClick={() => toggleStatic(item)}>
                        {item.hidden ? 'Харуулах' : 'Нуух'}
                      </button>
                    ) : (
                      <>
                        <button type="button" disabled={busy} onClick={() => startEdit(item)}>
                          Засах
                        </button>
                        <button type="button" disabled={busy} onClick={() => togglePublished(item)}>
                          {item.published === false ? 'Нийтлэх' : 'Ноорог болгох'}
                        </button>
                        <button type="button" className="is-danger" disabled={busy} onClick={() => remove(item)}>
                          Устгах
                        </button>
                      </>
                    )}
                    <a href={`/news/${item.id}`} target="_blank" rel="noreferrer">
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
