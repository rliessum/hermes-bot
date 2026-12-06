import { useEffect, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { Bot } from '../types'
import { BotAvatar, avatarColor, statusLabel } from './BotAvatar'
import { useAppConfig } from '../lib/app-config'
import { useSettings } from '../lib/settings'
import { backgroundSummary, effectiveStatus } from '../lib/background'
import { sanitizeAvatarImage } from '../lib/avatar-image'

/** `standby`: no turn, but subagents or background processes still run. Calm and static, never animated. */
export type AvatarPhase = 'working' | 'standby' | 'done' | 'idle'

export const avatarPhase = (bot: Bot): AvatarPhase => {
  const status = effectiveStatus(bot)
  if (status === 'working' || status === 'thinking') return 'working'
  return status === 'standby' ? 'standby' : status === 'done' ? 'done' : 'idle'
}

const reducedMotionQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null

/** macOS “Reduce motion” or the app setting: static avatar, the status stays written out. */
export function useReducedMotion() {
  const { reduceMotion } = useSettings()
  const [reduced, setReduced] = useState(() => reducedMotionQuery?.matches ?? false)
  useEffect(() => {
    if (!reducedMotionQuery) return
    const update = () => setReduced(reducedMotionQuery.matches)
    reducedMotionQuery.addEventListener('change', update)
    return () => reducedMotionQuery.removeEventListener('change', update)
  }, [])
  return reduced || reduceMotion
}

interface LiveAvatarProps {
  bot: Bot
  size?: number
  showStatus?: boolean
}

/**
 * Live avatar: at rest, the crisp SVG avatar; at work, the bot’s animation if it has one (or the avatar
 * fidgeting) with a halo in its color; at the end of the turn, its celebration. Standing by: the still avatar
 * inside a calm ring, never animated. You see at a glance who is working.
 */
export function LiveAvatar({ bot, size = 36, showStatus = false }: LiveAvatarProps) {
  useTranslation() // re-render when the language changes: the alt text comes from the global instance
  const phase = avatarPhase(bot)
  const [failedSource, setFailedSource] = useState('')
  const reducedMotion = useReducedMotion()
  const { animatedBots } = useAppConfig()
  const hasCustomImage = Boolean(sanitizeAvatarImage(bot.avatar?.image))
  const source = `/animations/${bot.slug}-${phase}.webp`
  const animated = !hasCustomImage && (phase === 'working' || phase === 'done') && !reducedMotion && animatedBots.includes(bot.slug) && failedSource !== source
  const color = avatarColor(bot)
  // A black halo would look like a botched shadow: black/white bots take the accent color.
  const glow = color === 'var(--avatar-contrast)' || color === '#000000' ? 'var(--accent)' : color
  const style = { width: size, height: size, '--avatar-color': color, '--avatar-glow': glow } as CSSProperties
  return (
    <span className={`live-avatar is-${phase} ${animated ? 'is-animated' : ''} ${hasCustomImage ? 'has-custom-image' : ''}`} style={style} title={phase === 'standby' ? backgroundSummary(bot.background) : undefined}>
      {phase === 'working' && <span className="live-avatar-halo" aria-hidden="true" />}
      {animated ? (
        <img
          key={source}
          className={`live-avatar-motion ${color === 'var(--avatar-contrast)' ? 'is-contrast' : ''}`}
          src={source}
          width={size}
          height={size}
          alt={`${bot.name}, ${statusLabel(effectiveStatus(bot))}`}
          draggable={false}
          onError={() => setFailedSource(source)}
        />
      ) : (
        <BotAvatar bot={bot} size={size} showStatus={showStatus} />
      )}
    </span>
  )
}
