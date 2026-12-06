import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SquarePen } from 'lucide-react'
import { BotSheet } from './BotDialogs'
import type { Bot } from '../types'
import type { HermesClient } from '../lib/hermes'
import { downloadTemplate, exportBotTemplate, loadBotProfile, previewBotProfile, saveBotProfile, saveBotAvatar } from '../lib/bot-profile'
import { BOT_COLORS, BOT_SHAPES, canonicalShape } from '../lib/bot-create'
import { sanitizeAvatarImage } from '../lib/avatar-image'
import { BotAvatar, avatarColor, avatarShape } from './BotAvatar'
import { AvatarImagePicker } from './AvatarImagePicker'

export interface SavedBotAvatar {
  color: string
  shape: string
  image?: string
}

interface BotEditDialogProps {
  bot: Bot
  client: HermesClient | null
  demo?: boolean
  onClose: () => void
  onSaved: (avatar?: SavedBotAvatar) => void
  onNotice: (message: string) => void
}

export function BotEditDialog({ bot, client, demo = false, onClose, onSaved, onNotice }: BotEditDialogProps) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [soul, setSoul] = useState('')
  const [previousSoul, setPreviousSoul] = useState('')
  const [toolsets, setToolsets] = useState('')
  const [previousToolsets, setPreviousToolsets] = useState('')
  const [modelLabel, setModelLabel] = useState(bot.model || '')
  const [diff, setDiff] = useState<Array<{ kind: string; text: string }>>([])
  const [showDiff, setShowDiff] = useState(false)
  const [color, setColor] = useState(() => bot.avatar?.color || avatarColor(bot) || BOT_COLORS[0].value)
  const [shape, setShape] = useState(() => canonicalShape(avatarShape(bot)) as typeof BOT_SHAPES[number])
  const [customImage, setCustomImage] = useState<string | undefined>(() => sanitizeAvatarImage(bot.avatar?.image))

  useEffect(() => {
    if (demo) return
    void loadBotProfile(bot.slug).then((body) => {
      const enabled = body.toolsets.enabled.join(', ')
      setSoul(body.soul || '')
      setPreviousSoul(body.soul || '')
      setToolsets(enabled)
      setPreviousToolsets(enabled)
      setModelLabel(body.model.label || body.model.default || '')
    }).catch((error) => onNotice(error instanceof Error ? error.message : String(error)))
  }, [bot.slug, demo, onNotice])

  const buildToolsets = () => {
    const enabled = toolsets.split(/[,\n]/).map((item) => item.trim()).filter(Boolean)
    return { enabled, disabled: [] as string[] }
  }

  const profileDirty = !demo && (soul !== previousSoul || toolsets.trim() !== previousToolsets.trim())
  const needsPreview = profileDirty && !showDiff

  const preview = async () => {
    setBusy(true)
    try {
      const body = await previewBotProfile(bot.slug, { soul, previousSoul, toolsets: buildToolsets() })
      setDiff(body.preview.soul)
      setShowDiff(true)
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    setBusy(true)
    try {
      if (profileDirty) {
        await saveBotProfile(bot.slug, { soul, previousSoul, toolsets: buildToolsets() }, true)
      }
      if (client) {
        await saveBotAvatar(client, bot, { color, shape, image: customImage ?? null })
      }
      onSaved({ color, shape, ...(customImage ? { image: customImage } : {}) })
      onClose()
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const doExport = async () => {
    try {
      const data = await exportBotTemplate(bot.slug)
      downloadTemplate(`${bot.slug}-template.json`, data)
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const previewBot: Bot = {
    ...bot,
    avatar: { color, shape, ...(customImage ? { image: customImage } : {}) },
  }

  return (
    <BotSheet
      title={t('botEdit.title', { name: bot.name })}
      icon={<SquarePen size={18} />}
      busy={busy}
      onCancel={onClose}
      onSubmit={(event) => {
        event.preventDefault()
        void (needsPreview ? preview() : save())
      }}
    >
      <p className="settings-hint">{t('botEdit.hint')}</p>
      <div className="bot-edit-preview" aria-label={t('newBot.preview')} role="group">
        <BotAvatar bot={previewBot} size={56} />
        <div className="bot-edit-preview-copy">
          <strong>{bot.name}</strong>
          <span>{t('newBot.profileHint', { slug: bot.slug })}</span>
        </div>
      </div>
      <div className="bot-edit-look" aria-label={t('botEdit.look')}>
        <div className="new-bot-colors" role="radiogroup" aria-label={t('newBot.color')}>
          {BOT_COLORS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="radio"
              aria-checked={color === entry.value}
              aria-label={t(`newBot.colors.${entry.id}`)}
              title={t(`newBot.colors.${entry.id}`)}
              onClick={() => setColor(entry.value)}
            >
              <span className="new-bot-swatch" style={{ background: entry.value }} />
            </button>
          ))}
        </div>
        <div className="new-bot-shapes" role="radiogroup" aria-label={t('newBot.shape')}>
          {BOT_SHAPES.map((entry) => (
            <button
              key={entry}
              type="button"
              role="radio"
              aria-checked={!customImage && shape === entry}
              aria-label={t(`newBot.shapes.${entry}`)}
              title={t(`newBot.shapes.${entry}`)}
              onClick={() => {
                setShape(entry)
                setCustomImage(undefined)
              }}
            >
              <BotAvatar bot={{ ...bot, avatar: { color, shape: entry } }} size={26} />
            </button>
          ))}
        </div>
        <AvatarImagePicker
          value={customImage}
          onChange={setCustomImage}
          demo={demo}
          disabled={busy}
        />
      </div>
      {!demo && (
        <>
          <label>
            <strong>{t('botEdit.model')}</strong>
            <input value={modelLabel} readOnly />
          </label>
          <label>
            <strong>{t('botEdit.toolsets')}</strong>
            <input value={toolsets} onChange={(event) => setToolsets(event.target.value)} placeholder={t('botEdit.toolsetsPlaceholder')} />
          </label>
          <label>
            <strong>{t('botEdit.soul')}</strong>
            <textarea value={soul} onChange={(event) => setSoul(event.target.value)} rows={8} />
          </label>
          {showDiff && (
            <pre className="bot-edit-diff" aria-label={t('botEdit.diff')}>
              {diff.map((line, index) => (
                <div key={index} className={line.kind === 'add' ? 'diff-add' : line.kind === 'remove' ? 'diff-remove' : ''}>{line.text || ' '}</div>
              ))}
            </pre>
          )}
          <div className="bot-edit-actions">
            <button type="button" disabled={busy} onClick={() => void doExport()}>{t('botEdit.export')}</button>
            {showDiff && <button type="button" disabled={busy} onClick={() => setShowDiff(false)}>{t('botEdit.back')}</button>}
          </div>
          <p className="settings-hint">{showDiff ? t('botEdit.confirmHint') : t('botEdit.previewHint')}</p>
        </>
      )}
      <div className="request-actions">
        <button type="button" onClick={onClose} disabled={busy}>{t('botEdit.cancel')}</button>
        <button type="submit" className="is-primary" disabled={busy} aria-busy={busy}>
          {busy ? t('botEdit.saving') : needsPreview ? t('botEdit.review') : t('botEdit.save')}
        </button>
      </div>
    </BotSheet>
  )
}
