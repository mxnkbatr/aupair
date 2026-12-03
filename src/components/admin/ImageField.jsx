import { useRef, useState } from 'react'

const MAX_EDGE = 1400
const JPEG_QUALITY = 0.72

/**
 * Elderly-friendly image picker: big buttons, gallery upload, preview, clear.
 * Compresses camera/gallery files to a JPEG data URL (no URL copy-paste needed).
 */
export default function ImageField({
  value,
  onChange,
  disabled,
  label = 'Зураг',
  hint = 'Утасны зургийн цомноос сонгоно',
}) {
  const inputRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [showUrl, setShowUrl] = useState(false)

  async function onFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setErr('Зөвхөн зураг сонгоно уу')
      return
    }
    setBusy(true)
    setErr('')
    try {
      const dataUrl = await compressImage(file)
      onChange(dataUrl)
    } catch {
      setErr('Зураг уншиж чадсангүй. Өөр зураг оролдоно уу')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="aimg">
      <div className="aimg__label">
        <strong>{label}</strong>
        <small>{hint}</small>
      </div>

      {value ? (
        <div className="aimg__preview-wrap">
          <img
            className="aimg__preview"
            src={value}
            alt=""
            onError={(e) => {
              e.currentTarget.style.display = 'none'
              setErr('Зураг харагдахгүй байна')
            }}
          />
        </div>
      ) : (
        <button
          type="button"
          className="aimg__empty"
          disabled={disabled || busy}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? 'Бэлдэж байна…' : '📷 Зураг сонгох'}
        </button>
      )}

      <div className="aimg__btns">
        <button
          type="button"
          className="btn btn-primary"
          disabled={disabled || busy}
          onClick={() => inputRef.current?.click()}
        >
          {value ? 'Зураг солих' : 'Зураг нэмэх'}
        </button>
        {value ? (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={disabled || busy}
            onClick={() => {
              onChange('')
              setErr('')
            }}
          >
            Зураг устгах
          </button>
        ) : null}
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        disabled={disabled || busy}
        onChange={onFile}
      />

      <button
        type="button"
        className="aimg__link-toggle"
        disabled={disabled}
        onClick={() => setShowUrl((v) => !v)}
      >
        {showUrl ? 'Холбоос нуух' : 'Интернэт холбоосоор оруулах (дэлгэрэнгүй)'}
      </button>
      {showUrl ? (
        <input
          type="url"
          inputMode="url"
          placeholder="https://…"
          value={value?.startsWith('data:') ? '' : value || ''}
          disabled={disabled || busy}
          onChange={(e) => {
            setErr('')
            onChange(e.target.value)
          }}
        />
      ) : null}

      {err ? <p className="aimg__err">{err}</p> : null}
    </div>
  )
}

function compressImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('read'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('img'))
      img.onload = () => {
        const scale = Math.min(1, MAX_EDGE / Math.max(img.width, img.height))
        const w = Math.max(1, Math.round(img.width * scale))
        const h = Math.max(1, Math.round(img.height * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject(new Error('canvas'))
          return
        }
        ctx.drawImage(img, 0, 0, w, h)
        resolve(canvas.toDataURL('image/jpeg', JPEG_QUALITY))
      }
      img.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}
