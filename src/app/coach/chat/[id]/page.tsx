'use client'

import { Suspense, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { Copy, Phone, Sparkles, UserRound } from 'lucide-react'
import { CoachShell } from '@/components/ui/CoachShell'
import { CoachChatThread } from '@/components/chat/CoachChatThread'
import { CoachChatAssistPanel } from '@/components/coach/CoachChatAssistPanel'
import { coachPageStyles as styles } from '@/lib/coach-page-styles'
import { readApiJson } from '@/lib/api-response'
import { getPlanTierTheme, isEnrollmentCodeClient } from '@/lib/client-plan-tier'
import type { AccessSource } from '@/lib/entitlements'
import { safeInternalPath } from '@/lib/safe-navigation'
import { colors } from '@/lib/coach-theme'
import type { CoachConversation, ConversationMessage } from '@/types/database'

function resolveChatBackHref(returnToRaw: string | null): { href: string; label: string } {
  const href = safeInternalPath(returnToRaw, '/coach/chat')
  if (href.startsWith('/coach/queue')) {
    return { href: '/coach/queue', label: 'Back to queue' }
  }
  if (href.startsWith('/coach/dashboard')) {
    return { href: '/coach/dashboard', label: 'Back to dashboard' }
  }
  return { href: '/coach/chat', label: 'Back to conversations' }
}

function CoachChatDetailInner() {
  const params = useParams()
  const router = useRouter()
  const searchParams = useSearchParams()
  const conversationId = params.id as string
  const back = resolveChatBackHref(searchParams.get('returnTo'))
  const [conversation, setConversation] = useState<CoachConversation | null>(null)
  const [messages, setMessages] = useState<ConversationMessage[]>([])
  const [clientName, setClientName] = useState('')
  const [clientPhone, setClientPhone] = useState<string | null>(null)
  const [activePlanId, setActivePlanId] = useState<string | null>(null)
  const [planSlug, setPlanSlug] = useState<string | null>(null)
  const [accessSource, setAccessSource] = useState<AccessSource | null>(null)
  const [copyHint, setCopyHint] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [loadStatus, setLoadStatus] = useState<number | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [selectedMessageIds, setSelectedMessageIds] = useState<Set<string>>(() => new Set())

  const toggleMessageSelect = useCallback((messageId: string) => {
    setSelectedMessageIds((current) => {
      const next = new Set(current)
      if (next.has(messageId)) next.delete(messageId)
      else if (next.size < 40) next.add(messageId)
      return next
    })
  }, [])

  const clearMessageSelection = useCallback(() => {
    setSelectedMessageIds(new Set())
  }, [])

  useEffect(() => {
    setSelectedMessageIds(new Set())
  }, [conversationId])

  useEffect(() => {
    let active = true
    const load = async () => {
      setLoading(true)
      setLoadError('')
      setLoadStatus(null)
      const delays = [0, 350, 900]
      for (let attempt = 0; attempt < delays.length; attempt += 1) {
        if (delays[attempt]) await new Promise((resolve) => setTimeout(resolve, delays[attempt]))
        try {
          const [detailResponse, messageResponse] = await Promise.all([
            fetch(`/api/chat/conversations/${conversationId}`, {
              credentials: 'include',
              cache: 'no-store',
            }),
            fetch(`/api/chat/messages?conversationId=${conversationId}`, {
              credentials: 'include',
              cache: 'no-store',
            }),
          ])

          const detail = await readApiJson<{
            conversation?: CoachConversation
            viewer?: 'client' | 'coach'
            client?: { name?: string; phone?: string | null }
            activePlanId?: string | null
            plan_slug?: string | null
            access_source?: AccessSource | null
          }>(detailResponse)

          if (!detail.ok) {
            const retryable = detailResponse.status >= 500 && attempt < delays.length - 1
            if (retryable) continue
            if (!active) return
            setLoadStatus(detailResponse.status)
            setLoadError(detail.error)
            setLoading(false)
            return
          }
          if (!detail.data.conversation || detail.data.viewer !== 'coach') {
            if (!active) return
            setLoadStatus(403)
            setLoadError('Coach access to this conversation was not confirmed.')
            setLoading(false)
            return
          }

          const messageResult = await readApiJson<{ messages?: ConversationMessage[] }>(messageResponse)
          if (!messageResult.ok) {
            const retryable = messageResponse.status >= 500 && attempt < delays.length - 1
            if (retryable) continue
            if (!active) return
            setLoadStatus(messageResponse.status)
            setLoadError(messageResult.error)
            setLoading(false)
            return
          }

          if (!active) return
          setConversation(detail.data.conversation)
          setClientName(detail.data.client?.name ?? 'Client')
          const phone = detail.data.client?.phone?.trim()
          setClientPhone(phone || null)
          setActivePlanId(detail.data.activePlanId ?? null)
          setPlanSlug(detail.data.plan_slug ?? null)
          setAccessSource(detail.data.access_source ?? null)
          const nextMessages = messageResult.data.messages ?? []
          setMessages(nextMessages)
          setSelectedMessageIds((current) => {
            if (current.size === 0) return current
            const ids = new Set(nextMessages.map((message) => message.id))
            const kept = new Set([...current].filter((id) => ids.has(id)))
            return kept.size === current.size ? current : kept
          })
          setLoading(false)
          return
        } catch {
          if (attempt < delays.length - 1) continue
          if (!active) return
          setLoadStatus(500)
          setLoadError('Chat could not be loaded right now. Please check your connection and retry.')
          setLoading(false)
        }
      }
    }
    queueMicrotask(() => void load())
    return () => { active = false }
  }, [conversationId, reloadKey])

  const copyPhone = async () => {
    if (!clientPhone) return
    try {
      await navigator.clipboard.writeText(clientPhone)
      setCopyHint('Copied')
      window.setTimeout(() => setCopyHint(''), 2000)
    } catch {
      setCopyHint('Copy failed')
      window.setTimeout(() => setCopyHint(''), 2000)
    }
  }

  const openEditPlanWithAi = () => {
    if (!conversation) return
    if (activePlanId) {
      router.push(`/coach/plan/${activePlanId}?ai=1`)
      return
    }
    router.push(`/coach/client/${conversation.client_id}/generate-plan`)
  }

  if (loading) {
    return <CoachShell loading narrow fullHeight />
  }

  if (!conversation) {
    return (
      <CoachShell narrow>
        <div style={{ ...styles.emptyText, display: 'grid', gap: 12 }}>
          <strong>
            {loadStatus === 404
              ? 'Conversation not found.'
              : loadStatus === 403
                ? 'You do not have access to this conversation.'
                : 'Chat is temporarily unavailable.'}
          </strong>
          <span>{loadError}</span>
          {(loadStatus === null || loadStatus >= 500 || loadStatus === 401) && (
            <button
              type="button"
              onClick={() => setReloadKey((value) => value + 1)}
              style={phoneStyles.copyBtn}
            >
              Retry
            </button>
          )}
          <Link href={back.href} style={{ color: colors.accent }}>{back.label}</Link>
        </div>
      </CoachShell>
    )
  }

  const phoneBlock = (
    <div style={phoneStyles.row}>
      <Phone size={14} color={colors.textMuted} />
      {clientPhone ? (
        <>
          <a href={`tel:${clientPhone.replace(/\s+/g, '')}`} style={phoneStyles.number}>
            {clientPhone}
          </a>
          <button type="button" onClick={() => void copyPhone()} style={phoneStyles.copyBtn} aria-label="Copy phone number">
            <Copy size={14} />
            {copyHint || 'Copy'}
          </button>
        </>
      ) : (
        <span style={phoneStyles.missing}>No phone on file</span>
      )}
    </div>
  )

  const editPlanBtn = (
    <button type="button" onClick={openEditPlanWithAi} style={phoneStyles.editAiBtn}>
      <Sparkles size={14} />
      Regenerate plan with AI
    </button>
  )

  const profileLink = (
    <Link href={`/coach/client/${conversation.client_id}`} style={phoneStyles.profileBtn}>
      <UserRound size={14} />
      View profile
    </Link>
  )

  const tier = getPlanTierTheme(planSlug)
  const enrollment = isEnrollmentCodeClient(accessSource)

  return (
    <CoachShell narrow fullHeight>
      <div className="coach-chat-detail">
        <div
          className="coach-chat-detail-header"
          style={{ borderLeft: `4px solid ${tier.stripe}`, paddingLeft: 10 }}
        >
          <Link href={back.href} className="coach-chat-detail-back" aria-label={back.label}>
            ←
          </Link>
          <div style={{ minWidth: 0, flex: 1 }}>
            <h1 style={{ margin: 0 }}>{clientName}</h1>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
              <span
                style={{
                  padding: '1px 8px',
                  borderRadius: 999,
                  fontSize: 10,
                  fontWeight: 700,
                  background: tier.chipBg,
                  color: tier.chipText,
                  border: `1px solid ${tier.chipBorder}`,
                }}
              >
                {tier.label}
              </span>
              {enrollment && (
                <span style={{ fontSize: 9, fontWeight: 600, color: colors.textMuted, letterSpacing: '0.04em' }}>
                  enrollment code
                </span>
              )}
            </div>
            {phoneBlock}
            <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {profileLink}
              {editPlanBtn}
            </div>
          </div>
        </div>

        <div className="coach-chat-detail-desktop-title">
          <div className="coach-chat-detail-desktop-bar">
            <h1 style={{ ...styles.title, fontSize: '1.15rem', margin: 0 }}>{clientName}</h1>
            <div className="coach-chat-detail-desktop-phone">{phoneBlock}</div>
            <div className="coach-chat-detail-desktop-actions">
              {profileLink}
              {editPlanBtn}
            </div>
          </div>
        </div>

        <div className="coach-chat-detail-split">
          <div className="coach-chat-detail-viewport">
            <CoachChatThread
              conversationId={conversation.id}
              coachId={conversation.coach_id}
              viewer="coach"
              initialMessages={messages}
              selectedMessageIds={selectedMessageIds}
              onToggleMessageSelect={toggleMessageSelect}
              onMessagesChange={setMessages}
              selectionHint="Tap a message to use it for plan edit"
            />
          </div>
          <CoachChatAssistPanel
            conversationId={conversation.id}
            selectedMessageIds={selectedMessageIds}
            messages={messages}
            onClearSelection={clearMessageSelection}
          />
        </div>
      </div>
    </CoachShell>
  )
}

export default function CoachChatDetailPage() {
  return (
    <Suspense fallback={<CoachShell loading narrow fullHeight />}>
      <CoachChatDetailInner />
    </Suspense>
  )
}

const phoneStyles: Record<string, React.CSSProperties> = {
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
    flexWrap: 'wrap',
    minWidth: 0,
  },
  number: {
    fontSize: 14,
    fontWeight: 600,
    color: colors.textPrimary,
    textDecoration: 'none',
    letterSpacing: '0.01em',
  },
  copyBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '4px 10px',
    minHeight: 32,
    borderRadius: 8,
    border: `1px solid ${colors.borderSubtle}`,
    background: colors.bgElevated,
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
  missing: {
    fontSize: 13,
    color: colors.textMuted,
  },
  editAiBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    border: `1px solid ${colors.accent}`,
    background: colors.accentMuted,
    color: colors.accent,
    borderRadius: 999,
    padding: '6px 12px',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  profileBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    border: `1px solid ${colors.borderSubtle}`,
    background: colors.bgElevated,
    color: colors.textPrimary,
    borderRadius: 999,
    padding: '6px 12px',
    fontSize: 13,
    fontWeight: 600,
    textDecoration: 'none',
    whiteSpace: 'nowrap',
  },
}
