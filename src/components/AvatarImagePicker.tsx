import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ImagePlus, RotateCcw, X } from 'lucide-react'
import { AvatarImageError, processAvatarFile } from '../lib/avatar-image'
import {
  deleteAvatarImage,
  loadAvatarLibrary,
  mergeLibraryWithCurrent,
  uploadAvatarImage,
  type AvatarLibraryItem,
} from '../lib/avatar-library'

interface AvatarImagePickerProps {
  value: string | undefined
  onChange: (image: string | undefined) => void
  demo: boolean
  disabled?: boolean
}

export function AvatarImagePicker({ value, onChange, demo, disabled = false }: AvatarImagePickerProps) {
  const { t } = useTranslation()
  const labelId = useId()
  const fileRef = useRef<HTMLInputElement>(null)
  const tileRefs = useRef<(HTMLButtonElement | null)[]>([])
  const [items, setItems] = useState<AvatarLibraryItem[]>([])
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void loadAvatarLibrary(demo).then((loaded) => {
      if (active) setItems(loaded)
    }).catch(() => {
      // Keep an empty library if the fetch fails.
    })
    return () => { active = false }
  }, [demo])

  const visibleItems = useMemo(() => mergeLibraryWithCurrent(items, value), [items, value])

  const handleFile = async (file: File | undefined) => {
    if (!file) return
    setUploading(true)
    setError('')
    try {
      const processed = await processAvatarFile(file)
      const saved = await uploadAvatarImage(processed, demo)
      setItems((current) => [saved, ...current.filter((entry) => entry.id !== saved.id)])
      onChange(saved.dataUrl)
    } catch (cause) {
      if (cause instanceof AvatarImageError) {
        setError(t(`avatarPicker.errors.${cause.code}`))
      } else {
        setError(t('avatarPicker.errors.upload_failed'))
      }
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const handleDelete = async (item: AvatarLibraryItem) => {
    if (disabled || uploading || item.id.startsWith('synced-')) return
    setError('')
    try {
      await deleteAvatarImage(item.id, demo)
      setItems((current) => current.filter((entry) => entry.id !== item.id))
      if (value === item.dataUrl) onChange(undefined)
    } catch {
      setError(t('avatarPicker.errors.upload_failed'))
    }
  }

  const moveFocus = (event: KeyboardEvent, index: number) => {
    if (!visibleItems.length) return
    const step = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[event.key]
    const next = step
      ? (index + step + visibleItems.length) % visibleItems.length
      : event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? visibleItems.length - 1
          : -1
    if (next < 0) return
    event.preventDefault()
    onChange(visibleItems[next].dataUrl)
    tileRefs.current[next]?.focus()
  }

  const busy = disabled || uploading

  return (
    <div className="avatar-picker">
      <span className="new-bot-label" id={labelId}>{t('avatarPicker.label')}</span>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        aria-label={t('avatarPicker.fileInput')}
        hidden
        disabled={busy}
        onChange={(event) => void handleFile(event.target.files?.[0])}
      />
      <div className="avatar-picker-bar">
        <button
          type="button"
          className="avatar-picker-btn"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
        >
          <ImagePlus size={14} aria-hidden="true" />
          <span>{uploading ? t('avatarPicker.uploading') : t('avatarPicker.upload')}</span>
        </button>
        {value && (
          <button
            type="button"
            className="avatar-picker-btn"
            disabled={busy}
            onClick={() => onChange(undefined)}
          >
            <RotateCcw size={14} aria-hidden="true" />
            <span>{t('avatarPicker.useShape')}</span>
          </button>
        )}
      </div>
      {error && <p className="avatar-picker-error" role="alert">{error}</p>}
      {visibleItems.length > 0 && (
        <div
          className="avatar-library-grid"
          role="radiogroup"
          aria-label={t('avatarPicker.library')}
          aria-labelledby={labelId}
        >
          {visibleItems.map((item, index) => {
            const selected = item.dataUrl === value
            const deletable = !item.id.startsWith('synced-')
            return (
              <div className="avatar-library-cell" key={item.id}>
                <button
                  ref={(el) => { tileRefs.current[index] = el }}
                  type="button"
                  role="radio"
                  className="avatar-library-tile"
                  aria-checked={selected}
                  aria-label={t('avatarPicker.option', { index: index + 1 })}
                  tabIndex={selected || (!value && index === 0) ? 0 : -1}
                  disabled={busy}
                  onClick={() => onChange(item.dataUrl)}
                  onKeyDown={(event) => moveFocus(event, index)}
                >
                  <img src={item.dataUrl} alt="" draggable={false} />
                </button>
                {deletable && (
                  <button
                    type="button"
                    className="avatar-library-remove"
                    aria-label={t('avatarPicker.deleteOption', { index: index + 1 })}
                    disabled={busy}
                    onClick={() => void handleDelete(item)}
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
