'use client'

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type WheelEvent } from 'react'
import type { CallRequest, CallRequestStatus, ConversationMessage } from '@/types/database'
import { readApiJson } from '@/lib/api-response'
import { formatMessageTime } from '@/lib/coach-chat-ui'
import { isCheckinSystemMessage, isWeeklyCheckinSystemMessage } from '@/lib/checkin-chat'
import { VoicePlayer } from '@/components/chat/VoicePlayer'
import { VoiceRecorder } from '@/components/chat/VoiceRecorder'
import { CoachReplyRatingPrompt } from '@/components/chat/CoachReplyRating'
import { StorageImage } from '@/components/ui/StorageImage'
import { PhotoGalleryViewer, type GalleryPhoto } from '@/components/journey/PhotoGalleryViewer'
import { motionClass } from '@/lib/motion'
import { playNotificationSound, prepareNotificationSound } from '@/lib/notification-sound'
import { useSupabaseRealtimeRefresh } from '@/hooks/useSupabaseRealtime'
import {
  getCoachResponseTarget,
  type CoachResponseTarget,
} from '@/lib/chat-response-target'
import {
  COACH_RESPONSE_TARGET_HOURS,
  formatNextCoachWorkingHours,
  getCoachWorkingHoursStatus,
} from '@/lib/coach-working-hours'
import { CHAT_AFTER_ENROLLMENT_MESSAGE } from '@/lib/chat-availability'
import { isAutoDeliveryCoach } from '@/lib/coach-delivery-policy'
import { Check, CheckCheck, ImageIcon, Send, Smile } from 'lucide-react'

/** WhatsApp-like dark palette (client portal) */
const waDark = {
  bg: '#0b141a',
  pattern: '#0b141a',
  header: '#1f2c33',
  incoming: '#202c33',
  outgoing: '#005c4b',
  text: '#e9edef',
  textMuted: '#aebac1',
  meta: '#ffffffb3',
  metaOutgoing: '#ffffffb3',
  tick: '#53bdeb',
  tickSent: '#ffffffb3',
  inputBar: '#1f2c34',
  input: '#2a3942',
  send: '#00a884',
  systemBg: '#182229',
  systemText: '#aebac1',
  danger: '#ea4335',
  dangerBg: '#3a1d1d',
}

/**
 * Coach portal light theme paints incoming bubbles white via --bg-card.
 * Pair that with dark text so client replies stay readable.
 */
const waCoach = {
  ...waDark,
  incoming: '#ffffff',
  incomingText: '#111b21',
  metaIncoming: 'rgba(17,27,33,0.55)',
}

/** Injected with the JS bundle so a cached globals.css cannot leave light-on-white text. */
const COACH_INCOMING_BUBBLE_CSS = `
.coach-chat-thread .coach-incoming-readable {
  background-color: #ffffff !important;
  color: #111b21 !important;
  border: 1px solid rgba(24,24,27,0.12) !important;
}
.coach-chat-thread .coach-incoming-readable .coach-chat-bubble-text {
  color: #111b21 !important;
  -webkit-text-fill-color: #111b21 !important;
}
.coach-chat-thread .coach-incoming-readable .coach-chat-bubble-meta {
  color: rgba(17,27,33,0.55) !important;
}
`

/** Module styles always use the dark chat chrome; incoming contrast is overridden per-viewer. */
const wa = waDark

type CoachChatThreadProps = {
  conversationId: string
  coachId: string
  viewer: 'client' | 'coach'
  initialMessages?: ConversationMessage[]
  readOnly?: boolean
  /** Coach-only: message ids picked for plan assist. */
  selectedMessageIds?: ReadonlySet<string>
  onToggleMessageSelect?: (messageId: string) => void
  onMessagesChange?: (messages: ConversationMessage[]) => void
  selectionHint?: string
}

function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  return `${hours}h ${minutes}m ${seconds}s`
}

function messagesVisuallyEqual(a: ConversationMessage[], b: ConversationMessage[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]
    const right = b[i]
    if (
      left.id !== right.id ||
      left.read_at !== right.read_at ||
      left.content !== right.content ||
      left.media_url !== right.media_url ||
      left.message_type !== right.message_type
    ) {
      return false
    }
  }
  return true
}

function dayKeyOf(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toDateString()
}

function dayLabelOf(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''

  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)

  if (date.toDateString() === today.toDateString()) return 'Today'
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday'

  const sameYear = date.getFullYear() === today.getFullYear()
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  })
}

export function CoachChatThread({
  conversationId,
  coachId,
  viewer,
  initialMessages = [],
  readOnly = false,
  selectedMessageIds,
  onToggleMessageSelect,
  onMessagesChange,
  selectionHint,
}: CoachChatThreadProps) {
  const canSelectMessages =
    viewer === 'coach' && typeof onToggleMessageSelect === 'function' && selectedMessageIds != null
  const palette = viewer === 'coach' ? waCoach : waDark
  const incomingText = viewer === 'coach' ? waCoach.incomingText : waDark.text
  const incomingMeta = viewer === 'coach' ? waCoach.metaIncoming : waDark.meta
  const [messages, setMessages] = useState<ConversationMessage[]>(initialMessages)
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [loading, setLoading] = useState(initialMessages.length === 0)
  const [peerTyping, setPeerTyping] = useState(false)
  const [localCoachTyping, setLocalCoachTyping] = useState(false)
  const awaitingCoachSinceRef = useRef<number | null>(null)
  const [peerOnline, setPeerOnline] = useState(false)
  const [peerLastSeenAt, setPeerLastSeenAt] = useState<string | null>(null)
  const [serverResponseTarget, setServerResponseTarget] = useState<CoachResponseTarget | null>(null)
  const [callRequests, setCallRequests] = useState<CallRequest[]>([])
  const [callRequestBusy, setCallRequestBusy] = useState(false)
  const [now, setNow] = useState(0)
  const [error, setError] = useState('')
  const [imagePreview, setImagePreview] = useState<{ file: File; url: string } | null>(null)
  const [gallery, setGallery] = useState<{ photos: GalleryPhoto[]; index: number } | null>(null)
  const threadRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const lastPeerMessageIdRef = useRef<string | null>(null)
  const typingDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sendingRef = useRef(false)
  const stickToBottomRef = useRef(true)
  const animatedIdsRef = useRef<Set<string>>(new Set(initialMessages.map((m) => m.id)))
  const historyReadyRef = useRef(initialMessages.length > 0)
  const fetchSeqRef = useRef(0)
  const fetchAbortRef = useRef<AbortController | null>(null)
  const activeConversationRef = useRef(conversationId)

  useEffect(() => {
    activeConversationRef.current = conversationId
    fetchAbortRef.current?.abort()
    fetchAbortRef.current = null
    fetchSeqRef.current += 1
    setMessages(initialMessages)
    setLoading(initialMessages.length === 0)
    setError('')
    historyReadyRef.current = initialMessages.length > 0
    animatedIdsRef.current = new Set(initialMessages.map((m) => m.id))
    lastPeerMessageIdRef.current = null
    // Only reset when the room changes — parent may pass a fresh initialMessages array each render.
  }, [conversationId]) // eslint-disable-line react-hooks/exhaustive-deps -- conversationId is the room boundary

  useEffect(() => {
    onMessagesChange?.(messages)
  }, [messages, onMessagesChange])

  const fetchMessages = useCallback(async (markRead = true) => {
    const requestConversationId = conversationId
    fetchAbortRef.current?.abort()
    const controller = new AbortController()
    fetchAbortRef.current = controller
    const seq = ++fetchSeqRef.current

    const res = await fetch(
      `/api/chat/messages?conversationId=${requestConversationId}${markRead ? '' : '&peek=1'}`,
      {
        credentials: 'include',
        signal: controller.signal,
      }
    ).catch((err: unknown) => {
      if (err instanceof DOMException && err.name === 'AbortError') return null
      throw err
    })
    if (!res) return
    if (seq !== fetchSeqRef.current || activeConversationRef.current !== requestConversationId) {
      return
    }

    const parsed = await readApiJson<{
      messages?: ConversationMessage[]
      peerTyping?: boolean
      callRequests?: CallRequest[]
      bookingPolicy?: unknown
      peerLastSeenAt?: string | null
      responseTarget?: CoachResponseTarget | null
      error?: string
    }>(res)
    if (seq !== fetchSeqRef.current || activeConversationRef.current !== requestConversationId) {
      return
    }
    if (!parsed.ok) {
      setError(parsed.error)
      setLoading(false)
      return
    }
    if (parsed.data.messages) {
      const incoming = parsed.data.messages
      const latestPeer = [...incoming].reverse().find((m) => m.sender_type !== viewer)
      const latestPeerId = latestPeer?.id ?? 'none'
      if (lastPeerMessageIdRef.current !== null && latestPeer && lastPeerMessageIdRef.current !== latestPeerId) {
        playNotificationSound()
      }
      lastPeerMessageIdRef.current = latestPeerId
      setMessages((prev) => {
        const temps = prev.filter((m) => m.id.startsWith('temp-'))
        const serverIds = new Set(incoming.map((m) => m.id))
        // Keep only temps that don't already have a server twin by id reconciliation
        // (send path swaps temp → server id). Soft content match only as fallback.
        const consumedTemps = new Set<string>()
        const merged = incoming.map((msg) => {
          const matchedTemp = temps.find((temp) => {
            if (consumedTemps.has(temp.id)) return false
            if (temp.sender_type !== msg.sender_type) return false
            if (temp.media_url && temp.media_url === msg.media_url) return true
            if (!temp.content || !msg.content) return false
            if (temp.content !== msg.content) return false
            // Soften identical-message mis-merge: only match the newest unmatched temp
            // within a short window, and skip if another server msg already claimed it.
            const dt = Math.abs(
              new Date(msg.created_at).getTime() - new Date(temp.created_at).getTime()
            )
            return dt < 15_000
          })
          if (matchedTemp) {
            consumedTemps.add(matchedTemp.id)
            animatedIdsRef.current.add(msg.id)
          }
          return msg
        })
        const leftoverTemps = temps.filter(
          (temp) => !consumedTemps.has(temp.id) && !serverIds.has(temp.id)
        )
        const next = leftoverTemps.length ? [...merged, ...leftoverTemps] : merged
        if (!historyReadyRef.current) {
          next.forEach((m) => animatedIdsRef.current.add(m.id))
          historyReadyRef.current = true
        }
        if (messagesVisuallyEqual(prev, next)) return prev
        return next
      })
      setLoading(false)
    }
    if (typeof parsed.data.peerTyping === 'boolean') setPeerTyping(parsed.data.peerTyping)
    if (parsed.data.callRequests) setCallRequests(parsed.data.callRequests)
    if ('peerLastSeenAt' in parsed.data) setPeerLastSeenAt(parsed.data.peerLastSeenAt ?? null)
    if ('responseTarget' in parsed.data) setServerResponseTarget(parsed.data.responseTarget ?? null)
  }, [conversationId, viewer])

  useEffect(() => {
    prepareNotificationSound()
    if (initialMessages.length > 0) {
      // Seeded from the parent page — only refresh metadata (calls, presence, unread).
      queueMicrotask(() => void fetchMessages(false))
      return
    }
    queueMicrotask(() => void fetchMessages())
  }, [fetchMessages, initialMessages.length])

  useSupabaseRealtimeRefresh({
    channelName: `chat:${conversationId}`,
    subscriptions: [
      { event: '*', table: 'conversation_messages', filter: `conversation_id=eq.${conversationId}` },
      { event: 'UPDATE', table: 'coach_conversations', filter: `id=eq.${conversationId}` },
      { event: '*', table: 'call_requests', filter: `conversation_id=eq.${conversationId}` },
    ],
    onRefresh: fetchMessages,
    pollIntervalMs: 15_000,
    presence: {
      key: `${viewer}:${conversationId}`,
      payload: { role: viewer, onlineAt: new Date().toISOString() },
      onSync: (state) => {
        const peerRole = viewer === 'client' ? 'coach' : 'client'
        const present = Object.values(state)
          .flat()
          .some((entry) => (entry as { role?: string }).role === peerRole)
        setPeerOnline(present)
      },
      heartbeat: () => fetch('/api/chat/presence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ conversationId }),
      }).then(() => undefined),
    },
  })

  // The API computes this from the complete conversation, so the clock stays
  // anchored even when the visible thread only contains the latest 100 messages.
  const responseTarget = serverResponseTarget ?? getCoachResponseTarget(messages)
  const responseDeadline = responseTarget?.deadline ?? null

  useEffect(() => {
    if (viewer !== 'client' || !responseDeadline) return
    const initialTick = window.setTimeout(() => setNow(Date.now()), 0)
    const tickMs = responseDeadline - Date.now() > 5 * 60_000 ? 5_000 : 1_000
    const timer = window.setInterval(() => setNow(Date.now()), tickMs)
    return () => {
      window.clearTimeout(initialTick)
      window.clearInterval(timer)
    }
  }, [responseDeadline, viewer])

  const activeCallRequest = callRequests.find(
    (request) => request.status === 'requested' || request.status === 'scheduled'
  )

  const updateCallRequest = async (status: CallRequestStatus) => {
    if (!activeCallRequest || callRequestBusy) return
    setCallRequestBusy(true)
    setError('')
    try {
      const res = await fetch('/api/chat/call-requests', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          requestId: activeCallRequest.id,
          status,
        }),
      })
      const parsed = await readApiJson<{ request?: CallRequest }>(res)
      if (!parsed.ok) throw new Error(parsed.error)
      await fetchMessages(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update call request')
    } finally {
      setCallRequestBusy(false)
    }
  }

  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return

    const updateViewport = () => {
      const raw = Math.max(0, window.innerHeight - vv.height - vv.offsetTop)
      const coarsePointer = window.matchMedia('(pointer: coarse)').matches
      const narrowViewport = window.innerWidth < 900
      // Desktop browsers can report spurious visualViewport offsets; only lift chat when a keyboard is likely open.
      const offset = coarsePointer || narrowViewport ? raw : raw > 120 ? raw : 0
      document.documentElement.style.setProperty('--chat-vv-offset', `${offset}px`)
    }

    vv.addEventListener('resize', updateViewport)
    vv.addEventListener('scroll', updateViewport)
    updateViewport()
    return () => {
      vv.removeEventListener('resize', updateViewport)
      vv.removeEventListener('scroll', updateViewport)
      document.documentElement.style.removeProperty('--chat-vv-offset')
    }
  }, [])

  const scrollThreadToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = threadRef.current
    if (!el) return
    if (behavior === 'smooth') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
      return
    }
    el.scrollTop = el.scrollHeight
  }, [])

  useLayoutEffect(() => {
    const el = threadRef.current
    if (!el || !stickToBottomRef.current) return
    const pin = () => {
      if (!stickToBottomRef.current) return
      scrollThreadToBottom('auto')
    }
    pin()
    const frame = window.requestAnimationFrame(pin)
    const observer = new ResizeObserver(pin)
    for (const child of Array.from(el.children)) observer.observe(child)
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [messages, imagePreview, peerTyping, localCoachTyping, scrollThreadToBottom])

  useEffect(() => {
    const since = awaitingCoachSinceRef.current
    if (since == null) return
    const replied = messages.some(
      (msg) =>
        msg.sender_type === 'coach' &&
        !msg.id.startsWith('temp-') &&
        new Date(msg.created_at).getTime() >= since - 1500
    )
    if (!replied) return
    awaitingCoachSinceRef.current = null
    setLocalCoachTyping(false)
  }, [messages])

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      for (const msg of messages) animatedIdsRef.current.add(msg.id)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [messages])

  const handleThreadScroll = () => {
    const el = threadRef.current
    if (!el) return
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    stickToBottomRef.current = distanceFromBottom < 100
  }

  const forwardWheelToThread = (event: WheelEvent) => {
    const el = threadRef.current
    if (!el) return
    const target = event.target
    if (target instanceof Node && (target === el || el.contains(target))) return
    el.scrollTop += event.deltaY
    event.preventDefault()
  }

  const keepComposerFocus = () => {
    if (readOnly) return
    // Send button / disabled textarea steals caret; restore after paint.
    requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true })
    })
  }

  const sendMessage = async (opts?: { messageType?: string; mediaUrl?: string; mediaDurationSeconds?: number; content?: string }) => {
    if (sendingRef.current) return
    const content = opts?.content ?? (opts?.mediaUrl ? input : input.trim())
    if (!content && !opts?.mediaUrl) return

    const optimistic: ConversationMessage = {
      id: `temp-${Date.now()}`,
      conversation_id: conversationId,
      sender_type: viewer,
      sender_id: viewer === 'client' ? 'self' : coachId,
      message_type: (opts?.messageType as ConversationMessage['message_type']) ?? 'text',
      content: content || null,
      media_url: opts?.mediaUrl ?? null,
      media_duration_seconds: opts?.mediaDurationSeconds ?? null,
      read_at: null,
      created_at: new Date().toISOString(),
    }

    sendingRef.current = true
    stickToBottomRef.current = true
    setMessages((prev) => [...prev, optimistic])
    setSending(true)
    setError('')
    setInput('')
    setImagePreview(null)
    keepComposerFocus()

    try {
      const res = await fetch('/api/chat/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          conversationId,
          content: content || undefined,
          messageType: opts?.messageType ?? 'text',
          mediaUrl: opts?.mediaUrl,
          mediaDurationSeconds: opts?.mediaDurationSeconds,
        }),
      })
      const parsed = await readApiJson<{
        success?: boolean
        error?: string
        message?: ConversationMessage
      }>(res)
      if (!parsed.ok) throw new Error(parsed.error)

      const serverMessage = parsed.data.message
      if (serverMessage?.id) {
        animatedIdsRef.current.add(serverMessage.id)
        setMessages((prev) => {
          const withoutTemp = prev.filter((m) => m.id !== optimistic.id)
          if (withoutTemp.some((m) => m.id === serverMessage.id)) return withoutTemp
          return [...withoutTemp, serverMessage]
        })
      } else {
        setMessages((prev) => prev.filter((m) => m.id !== optimistic.id))
      }
      if (viewer === 'client' && isAutoDeliveryCoach(coachId)) {
        awaitingCoachSinceRef.current = Date.now()
        setLocalCoachTyping(true)
      }
      // Refresh metadata / peer state without relying on fuzzy temp matching
      await fetchMessages(false)
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== optimistic.id))
      setError(err instanceof Error ? err.message : 'Send failed')
      if (!opts?.mediaUrl) setInput(content)
    } finally {
      sendingRef.current = false
      setSending(false)
      keepComposerFocus()
    }
  }

  const handleTyping = () => {
    if (typingDebounceRef.current) clearTimeout(typingDebounceRef.current)
    typingDebounceRef.current = setTimeout(() => {
      fetch('/api/chat/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ conversationId, typing: true }),
      }).catch(() => {})
    }, 280)
  }

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (imagePreview) URL.revokeObjectURL(imagePreview.url)
    setImagePreview({ file, url: URL.createObjectURL(file) })
    e.target.value = ''
  }

  const uploadAndSendImage = async () => {
    if (!imagePreview || sendingRef.current) return
    const { createClient } = await import('@/lib/supabase/client')
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return

    sendingRef.current = true
    setSending(true)
    setError('')

    try {
      const path = `${user.id}/${conversationId}/${Date.now()}_${imagePreview.file.name}`
      const { error: uploadError } = await supabase.storage.from('chat-images').upload(path, imagePreview.file)
      if (uploadError) {
        setError(uploadError.message)
        return
      }

      sendingRef.current = false
      await sendMessage({ messageType: 'image', mediaUrl: path })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Image upload failed')
    } finally {
      if (sendingRef.current) {
        sendingRef.current = false
        setSending(false)
      }
      keepComposerFocus()
    }
  }

  useEffect(() => () => {
    if (imagePreview) URL.revokeObjectURL(imagePreview.url)
  }, [imagePreview])

  useEffect(() => () => {
    if (typingDebounceRef.current) clearTimeout(typingDebounceRef.current)
  }, [])

  // Grow the composer with the draft, capped by the textarea's maxHeight.
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [input])

  /**
   * Day chips and run boundaries, so the thread reads as grouped conversation
   * instead of an undifferentiated stack of bubbles.
   */
  const rows = useMemo(() => {
    const runKey = (msg: ConversationMessage) =>
      msg.sender_type === 'system' || msg.message_type === 'system' ? 'system' : msg.sender_type

    return messages.map((msg, index) => {
      const dayKey = dayKeyOf(msg.created_at)
      const prev = index > 0 ? messages[index - 1] : null
      const next = index + 1 < messages.length ? messages[index + 1] : null
      const startsDay = !prev || dayKeyOf(prev.created_at) !== dayKey

      return {
        msg,
        dateLabel: startsDay ? dayLabelOf(msg.created_at) : null,
        isRunStart: startsDay || !prev || runKey(prev) !== runKey(msg),
        isRunEnd: !next || runKey(next) !== runKey(msg) || dayKeyOf(next.created_at) !== dayKey,
      }
    })
  }, [messages])

  const peerLabel = viewer === 'client' ? 'Coach' : 'Client'
  const showSend = input.trim().length > 0 || Boolean(imagePreview)
  const remainingMs = responseDeadline && now > 0 ? responseDeadline - now : null
  const workingHours = now > 0 ? getCoachWorkingHoursStatus(new Date(now)) : null
  const presenceText = peerOnline
    ? `${peerLabel} is online`
    : peerLastSeenAt
      ? `${peerLabel} last online ${new Date(peerLastSeenAt).toLocaleString('en-IN', {
          dateStyle: 'medium',
          timeStyle: 'short',
        })}`
      : `${peerLabel} is offline`

  return (
    <div className="coach-chat-thread wa-chat" style={styles.wrapper} onWheel={forwardWheelToThread}>
      {viewer === 'coach' ? (
        <style dangerouslySetInnerHTML={{ __html: COACH_INCOMING_BUBBLE_CSS }} />
      ) : null}
      <div style={styles.contextBar}>
        <span style={{ color: peerOnline ? '#53d769' : wa.textMuted }}>{presenceText}</span>
        {canSelectMessages && selectedMessageIds.size > 0 ? (
          <span style={{ color: '#ea580c', fontWeight: 700 }}>
            {selectedMessageIds.size} selected for plan edit
          </span>
        ) : canSelectMessages && selectionHint ? (
          <span style={{ color: wa.textMuted }}>{selectionHint}</span>
        ) : null}
      </div>

      {viewer === 'client' && remainingMs !== null && workingHours?.isOpen && (
        <div style={{
          ...styles.responseTarget,
          color: remainingMs > 0 ? wa.textMuted : '#ffb4a9',
        }}>
          {remainingMs > 0
            ? `Coach response target: ${formatDuration(remainingMs)} remaining`
            : `Coach response target is overdue by ${formatDuration(Math.abs(remainingMs))}`}
          {' '}· This is a service target, not an emergency or absolute guarantee.
          {(responseTarget?.unansweredCount ?? 0) > 1 && ' Additional messages do not restart the timer.'}
        </div>
      )}

      {viewer === 'client' && responseTarget && workingHours && !workingHours.isOpen && (
        <div style={styles.responseTarget}>
          Coach working hours are 9:00 AM to 6:00 PM. Please wait until{' '}
          {formatNextCoachWorkingHours(new Date(now))}. The {COACH_RESPONSE_TARGET_HOURS}-hour response countdown
          starts or resumes during working hours.
        </div>
      )}

      {viewer === 'coach' && activeCallRequest && (
        <div style={styles.callRequestPanel}>
          <strong>Weekly call: {activeCallRequest.status}</strong>
          <p style={{ margin: '8px 0 0', fontSize: 13, color: wa.textMuted }}>
            Client booked this from Home. Call when ready — do not set a time.
          </p>
          <button type="button" onClick={() => void updateCallRequest('completed')} disabled={callRequestBusy} style={styles.callAction}>Complete</button>
          <button type="button" onClick={() => void updateCallRequest('declined')} disabled={callRequestBusy} style={styles.callAction}>Decline</button>
          <button type="button" onClick={() => void updateCallRequest('cancelled')} disabled={callRequestBusy} style={styles.callAction}>Cancel</button>
        </div>
      )}

      <div
        ref={threadRef}
        className="coach-chat-messages wa-chat-messages"
        style={styles.thread}
        onScroll={handleThreadScroll}
      >
        <div style={styles.wallpaper} aria-hidden />

        {loading && (
          <div style={styles.skeletonWrap}>
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                style={{
                  height: 44,
                  width: i % 2 === 0 ? '62%' : '48%',
                  alignSelf: i % 2 === 0 ? 'flex-end' : 'flex-start',
                  borderRadius: 8,
                  backgroundColor: i % 2 === 0 ? palette.outgoing : palette.incoming,
                  opacity: 0.55,
                }}
              />
            ))}
          </div>
        )}

        {!loading && messages.length === 0 && (
          <div style={styles.empty}>
            <div style={styles.emptyCard}>
              Private coaching messages stay between you and your coach in this workspace.
              Send a text, photo, or voice note to start.
            </div>
          </div>
        )}

        {rows.map(({ msg, dateLabel, isRunStart, isRunEnd }) => {
          const isMine =
            (viewer === 'client' && msg.sender_type === 'client') ||
            (viewer === 'coach' && msg.sender_type === 'coach')
          const isSystem = msg.sender_type === 'system' || msg.message_type === 'system'
          const shouldAnimate = historyReadyRef.current && !animatedIdsRef.current.has(msg.id)

          const dateChip = dateLabel ? (
            <div key={`day-${msg.id}`} style={styles.dateChipRow}>
              <span style={styles.dateChip}>{dateLabel}</span>
            </div>
          ) : null

          if (isSystem) {
            // Weekly check-in dumps must never appear in chat (client or coach).
            // Hide legacy rows too — new weekly submits no longer post here;
            // coaches review them on /coach/checkin/[id] with the AI draft.
            if (isWeeklyCheckinSystemMessage(msg.content)) {
              return null
            }
            const isCheckin = isCheckinSystemMessage(msg.content)
            return (
              <Fragment key={msg.id}>
                {dateChip}
                <div
                  className={`${isCheckin ? 'coach-chat-checkin' : 'coach-chat-system'}${shouldAnimate ? ` ${motionClass.messageEnter}` : ''}`}
                  style={isCheckin ? styles.checkinSystemMsg : styles.systemMsg}
                >
                  {isCheckin ? (
                    <pre style={styles.checkinContent}>{msg.content}</pre>
                  ) : (
                    msg.content
                  )}
                </div>
              </Fragment>
            )
          }

          const selectable =
            canSelectMessages &&
            !msg.id.startsWith('temp-') &&
            Boolean(msg.content?.trim() || msg.media_url)
          const selected = selectable && selectedMessageIds.has(msg.id)

          return (
            <Fragment key={msg.id}>
            {dateChip}
            <div
              className={
                shouldAnimate
                  ? (isMine ? motionClass.messageEnterMine : motionClass.messageEnterTheirs)
                  : undefined
              }
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: isMine ? 'flex-end' : 'flex-start',
                maxWidth: '100%',
                paddingInline: 4,
                // Extra air only between runs, so a burst from one sender reads as one block.
                marginTop: isRunStart && !dateLabel ? 8 : 0,
              }}
            >
              <div
                className={
                  isMine
                    ? 'coach-chat-bubble-mine'
                    : viewer === 'coach'
                      ? 'coach-chat-bubble-other coach-incoming-readable'
                      : 'coach-chat-bubble-other'
                }
                role={selectable ? 'button' : undefined}
                tabIndex={selectable ? 0 : undefined}
                aria-pressed={selectable ? selected : undefined}
                aria-label={
                  selectable
                    ? selected
                      ? 'Remove this message from the plan edit'
                      : 'Use this message for the plan edit'
                    : undefined
                }
                onClick={
                  selectable
                    ? (event) => {
                        const target = event.target as HTMLElement | null
                        if (target?.closest('button, a, input, label, audio, video')) return
                        onToggleMessageSelect?.(msg.id)
                      }
                    : undefined
                }
                onKeyDown={
                  selectable
                    ? (event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          onToggleMessageSelect?.(msg.id)
                        }
                      }
                    : undefined
                }
                ref={(el) => {
                  if (!el || isMine || viewer !== 'coach') return
                  // Beat any cached light-theme rule that pairs white bubbles with WA light text.
                  el.style.setProperty('background-color', '#ffffff', 'important')
                  el.style.setProperty('color', '#111b21', 'important')
                }}
                style={{
                  ...(isMine ? styles.bubbleMine : styles.bubbleOther),
                  // Only the closing bubble of a run keeps the tail corner.
                  ...(isRunEnd ? null : { borderRadius: 8 }),
                  ...(!isMine
                    ? {
                        backgroundColor: palette.incoming,
                        color: incomingText,
                      }
                    : null),
                  ...(msg.message_type === 'image' ? { padding: 4 } : null),
                  ...(selectable
                    ? {
                        cursor: 'pointer',
                        outline: selected ? '2px solid #ea580c' : '2px solid transparent',
                        outlineOffset: 2,
                        boxShadow: selected
                          ? '0 0 0 3px rgba(234, 88, 12, 0.22)'
                          : '0 1px 0.5px rgba(0,0,0,0.18)',
                      }
                    : null),
                }}
              >
                {selected ? (
                  <span
                    aria-hidden
                    style={{
                      position: 'absolute',
                      top: -8,
                      ...(isMine ? { left: -8 } : { right: -8 }),
                      width: 20,
                      height: 20,
                      borderRadius: 999,
                      background: '#ea580c',
                      color: '#fff',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      boxShadow: '0 1px 2px rgba(0,0,0,0.25)',
                      zIndex: 2,
                    }}
                  >
                    <Check size={12} strokeWidth={3} />
                  </span>
                ) : null}
                {msg.message_type === 'voice' && msg.media_url ? (
                  <div className="coach-chat-voice">
                    <VoicePlayer
                      url={msg.media_url}
                      conversationId={conversationId}
                      duration={msg.media_duration_seconds ?? undefined}
                      fromCoach={msg.sender_type === 'coach'}
                      lightBubble={viewer === 'coach' && !isMine}
                    />
                  </div>
                ) : msg.message_type === 'image' && msg.media_url ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      const img = e.currentTarget.querySelector('img')
                      const previewUrl = img?.currentSrc || img?.src || undefined
                      const imageMsgs = messages.filter(
                        (m) => m.message_type === 'image' && Boolean(m.media_url)
                      )
                      const photos: GalleryPhoto[] = imageMsgs.map((m) => ({
                        url: m.media_url!,
                        label: 'Chat photo',
                        bucket: 'chat-images',
                        previewUrl: m.id === msg.id ? previewUrl : undefined,
                      }))
                      const index = Math.max(
                        0,
                        imageMsgs.findIndex((m) => m.id === msg.id)
                      )
                      setGallery({ photos, index })
                    }}
                    style={{
                      display: 'block',
                      width: '100%',
                      padding: 0,
                      border: 'none',
                      background: 'none',
                      cursor: 'zoom-in',
                    }}
                    aria-label="Open image"
                  >
                    <StorageImage
                      bucket="chat-images"
                      src={msg.media_url}
                      alt="Shared"
                      style={styles.image}
                    />
                  </button>
                ) : (
                  <div
                    className="coach-chat-bubble-text"
                    ref={(el) => {
                      if (!el || isMine || viewer !== 'coach') return
                      el.style.setProperty('color', '#111b21', 'important')
                      el.style.setProperty('-webkit-text-fill-color', '#111b21', 'important')
                    }}
                    style={{
                      fontSize: 14.5,
                      lineHeight: 1.4,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      color: isMine ? palette.text : incomingText,
                    }}
                  >
                    {msg.content}
                  </div>
                )}
                <div
                  className="coach-chat-bubble-meta"
                  ref={(el) => {
                    if (!el || isMine || viewer !== 'coach') return
                    el.style.setProperty('color', 'rgba(17,27,33,0.55)', 'important')
                  }}
                  style={{ ...styles.meta, color: isMine ? palette.metaOutgoing : incomingMeta }}
                >
                  <span>{formatMessageTime(msg.created_at)}</span>
                  {isMine && (
                    <span style={{ display: 'inline-flex', marginLeft: 2, color: msg.read_at ? palette.tick : palette.tickSent }}>
                      {msg.read_at ? <CheckCheck size={14} strokeWidth={2.5} /> : <Check size={14} strokeWidth={2.5} />}
                    </span>
                  )}
                </div>
              </div>
            </div>
            {viewer === 'client' &&
              msg.sender_type === 'coach' &&
              isRunEnd &&
              !msg.id.startsWith('temp-') && (
                <div style={{ alignSelf: 'flex-start', maxWidth: '78%', paddingInline: 4, marginTop: 4 }}>
                  <CoachReplyRatingPrompt messageId={msg.id} coachId={coachId} />
                </div>
              )}
            </Fragment>
          )
        })}

        {(peerTyping || localCoachTyping) && (
          <div className={motionClass.messageEnterTheirs} style={styles.typingRow}>
            <div style={styles.typingBubble}>
              <span style={styles.typingDot} />
              <span style={{ ...styles.typingDot, animationDelay: '0.15s' }} />
              <span style={{ ...styles.typingDot, animationDelay: '0.3s' }} />
            </div>
            <span style={styles.typingLabel}>{peerLabel} is typing</span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {error && <div className={motionClass.shake} style={styles.error}>{error}</div>}

      {readOnly && (
        <div style={{ ...styles.error, background: 'rgba(255, 98, 0, 0.12)', color: '#ffb07a', border: 'none' }}>
          {CHAT_AFTER_ENROLLMENT_MESSAGE}
        </div>
      )}

      {imagePreview && (
        <div style={styles.imagePreviewBar}>
          <img src={imagePreview.url} alt="Preview" style={styles.previewThumb} />
          <button
            type="button"
            onClick={() => { URL.revokeObjectURL(imagePreview.url); setImagePreview(null) }}
            style={styles.previewCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void uploadAndSendImage()}
            disabled={sending}
            style={styles.previewSend}
          >
            Send
          </button>
        </div>
      )}

      <div className="coach-chat-input-bar" style={styles.inputBar}>
        <div style={styles.composer}>
          <span style={styles.composerIcon} aria-hidden>
            <Smile size={22} color={wa.textMuted} />
          </span>
          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            onChange={(e) => { setInput(e.target.value); handleTyping() }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                if (readOnly) return
                if (imagePreview) void uploadAndSendImage()
                else void sendMessage()
              }
            }}
            placeholder={readOnly ? 'View only — sending is off' : 'Message'}
            className="coach-chat-input"
            style={styles.input}
            // Never disable while sending — that drops the caret and forces a re-tap.
            disabled={readOnly}
          />
          {!readOnly && (
            <>
              <input type="file" accept="image/*" onChange={handleImageSelect} style={{ display: 'none' }} id={`chat-image-${conversationId}`} />
              <label htmlFor={`chat-image-${conversationId}`} style={styles.attachBtn} aria-label="Attach image">
                <ImageIcon size={22} color={wa.textMuted} />
              </label>
            </>
          )}
        </div>

        {readOnly ? null : showSend ? (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (imagePreview) void uploadAndSendImage()
              else void sendMessage()
            }}
            disabled={sending || (!input.trim() && !imagePreview)}
            className="btn-press"
            style={styles.sendBtn}
            aria-label="Send"
          >
            <Send size={18} fill="currentColor" />
          </button>
        ) : (
          <div style={styles.micWrap}>
            <VoiceRecorder
              conversationId={conversationId}
              onSent={() => void fetchMessages()}
              onError={setError}
            />
          </div>
        )}
      </div>

      {gallery ? (
        <PhotoGalleryViewer
          photos={gallery.photos}
          initialIndex={gallery.index}
          bucket="chat-images"
          onClose={() => setGallery(null)}
        />
      ) : null}
    </div>
  )
}

const styles: Record<string, CSSProperties> = {
  wrapper: {
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minHeight: 0,
    height: '100%',
    backgroundColor: wa.bg,
    position: 'relative',
  },
  contextBar: {
    minHeight: 42,
    padding: '6px 10px',
    backgroundColor: wa.header,
    borderBottom: '1px solid rgba(255,255,255,0.08)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    fontSize: 12,
    flexWrap: 'wrap',
    flexShrink: 0,
    position: 'sticky',
    top: 0,
    zIndex: 4,
  },
  bookCallBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    border: '1px solid rgba(255,255,255,0.18)',
    borderRadius: 999,
    background: wa.input,
    color: wa.text,
    padding: '7px 11px',
    fontSize: 12,
    cursor: 'pointer',
  },
  responseTarget: {
    padding: '7px 12px',
    backgroundColor: wa.systemBg,
    borderBottom: '1px solid rgba(255,255,255,0.08)',
    fontSize: 11.5,
    lineHeight: 1.4,
    flexShrink: 0,
  },
  callRequestPanel: {
    display: 'flex',
    alignItems: 'center',
    gap: 7,
    padding: '8px 10px',
    backgroundColor: wa.systemBg,
    color: wa.text,
    fontSize: 12,
    flexWrap: 'wrap',
    flexShrink: 0,
  },
  scheduleInput: {
    minHeight: 34,
    border: '1px solid rgba(255,255,255,0.18)',
    borderRadius: 7,
    background: wa.input,
    color: wa.text,
    padding: '4px 7px',
  },
  callAction: {
    minHeight: 34,
    border: 'none',
    borderRadius: 7,
    background: wa.send,
    color: '#fff',
    padding: '5px 9px',
    cursor: 'pointer',
    fontWeight: 600,
  },
  thread: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    overflowX: 'hidden',
    WebkitOverflowScrolling: 'touch',
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
    padding: '8px 6px 10px',
    scrollBehavior: 'auto',
    position: 'relative',
    zIndex: 1,
  },
  wallpaper: {
    position: 'absolute',
    inset: 0,
    zIndex: 0,
    pointerEvents: 'none',
    opacity: 0.06,
    backgroundImage:
      'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'120\' height=\'120\' viewBox=\'0 0 120 120\'%3E%3Cg fill=\'%23fff\' fill-opacity=\'0.9\'%3E%3Ccircle cx=\'10\' cy=\'10\' r=\'1.5\'/%3E%3Ccircle cx=\'60\' cy=\'30\' r=\'1\'/%3E%3Ccircle cx=\'100\' cy=\'70\' r=\'1.2\'/%3E%3Ccircle cx=\'30\' cy=\'90\' r=\'1\'/%3E%3Ccircle cx=\'80\' cy=\'100\' r=\'1.4\'/%3E%3C/g%3E%3C/svg%3E")',
    backgroundColor: wa.pattern,
  },
  skeletonWrap: { display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 4px', position: 'relative', zIndex: 1 },
  empty: {
    flex: 1,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    textAlign: 'center',
    padding: 24,
    position: 'relative',
    zIndex: 1,
  },
  emptyCard: {
    maxWidth: 320,
    backgroundColor: wa.systemBg,
    color: wa.systemText,
    fontSize: 13,
    lineHeight: 1.5,
    padding: '10px 14px',
    borderRadius: 8,
    boxShadow: '0 1px 1px rgba(0,0,0,0.2)',
  },
  dateChipRow: {
    display: 'flex',
    justifyContent: 'center',
    // Rides along the top edge while its day scrolls past.
    position: 'sticky',
    top: 4,
    zIndex: 3,
    margin: '10px 0 2px',
    pointerEvents: 'none',
  },
  dateChip: {
    backgroundColor: wa.systemBg,
    color: wa.systemText,
    fontSize: 11.5,
    fontWeight: 600,
    letterSpacing: '0.03em',
    textTransform: 'uppercase',
    padding: '4px 12px',
    borderRadius: 999,
    boxShadow: '0 1px 3px rgba(0,0,0,0.28)',
  },
  systemMsg: {
    textAlign: 'center',
    color: wa.systemText,
    fontSize: 12.5,
    padding: '6px 12px',
    backgroundColor: wa.systemBg,
    borderRadius: 8,
    alignSelf: 'center',
    margin: '6px 0',
    maxWidth: '85%',
    boxShadow: '0 1px 0.5px rgba(0,0,0,0.15)',
    zIndex: 1,
  },
  checkinSystemMsg: {
    alignSelf: 'center',
    width: '100%',
    maxWidth: 340,
    backgroundColor: wa.systemBg,
    borderRadius: 8,
    padding: '12px 14px',
    margin: '6px 0',
    boxShadow: '0 1px 0.5px rgba(0,0,0,0.15)',
    zIndex: 1,
  },
  checkinContent: {
    margin: 0,
    fontFamily: 'inherit',
    fontSize: 13.5,
    lineHeight: 1.5,
    color: wa.text,
    whiteSpace: 'pre-wrap',
    textAlign: 'left',
  },
  bubbleMine: {
    backgroundColor: wa.outgoing,
    color: wa.text,
    borderRadius: '8px 8px 0 8px',
    padding: '6px 8px 4px 9px',
    maxWidth: '78%',
    boxShadow: '0 1px 0.5px rgba(0,0,0,0.18)',
    position: 'relative',
  },
  bubbleOther: {
    backgroundColor: wa.incoming,
    color: wa.text,
    borderRadius: '8px 8px 8px 0',
    padding: '6px 8px 4px 9px',
    maxWidth: '78%',
    boxShadow: '0 1px 0.5px rgba(0,0,0,0.18)',
    position: 'relative',
  },
  meta: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 3,
    fontSize: 11,
    marginTop: 2,
    lineHeight: 1,
    paddingLeft: 8,
  },
  image: { maxWidth: '100%', borderRadius: 6, maxHeight: 280, display: 'block' },
  typingRow: {
    display: 'flex',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 8,
    padding: '4px 8px',
    zIndex: 1,
  },
  typingBubble: {
    display: 'flex',
    gap: 3,
    alignItems: 'center',
    backgroundColor: wa.incoming,
    borderRadius: 16,
    padding: '10px 12px',
    boxShadow: '0 1px 0.5px rgba(0,0,0,0.18)',
  },
  typingDot: {
    width: 6,
    height: 6,
    borderRadius: '50%',
    backgroundColor: wa.textMuted,
    display: 'inline-block',
    animation: 'wa-typing 1.2s infinite ease-in-out',
  },
  typingLabel: { color: wa.textMuted, fontSize: 12 },
  error: {
    backgroundColor: wa.dangerBg,
    color: wa.danger,
    padding: 10,
    borderRadius: 8,
    fontSize: 13,
    margin: '0 12px 8px',
    flexShrink: 0,
    zIndex: 2,
  },
  inputBar: {
    display: 'flex',
    gap: 8,
    alignItems: 'flex-end',
    flexShrink: 0,
    padding: '6px 8px calc(8px + env(safe-area-inset-bottom, 0px))',
    backgroundColor: wa.inputBar,
    zIndex: 2,
  },
  composer: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    backgroundColor: wa.input,
    borderRadius: 24,
    minHeight: 44,
    padding: '4px 6px 4px 10px',
  },
  composerIcon: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 32,
    height: 32,
    flexShrink: 0,
  },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 36,
    maxHeight: 132,
    padding: '8px 4px',
    border: 'none',
    borderRadius: 0,
    fontSize: 16,
    lineHeight: 1.35,
    outline: 'none',
    backgroundColor: 'transparent',
    color: wa.text,
    resize: 'none',
    overflowY: 'auto',
    fontFamily: 'inherit',
  },
  sendBtn: {
    minHeight: 44,
    minWidth: 44,
    padding: 0,
    backgroundColor: wa.send,
    color: '#fff',
    border: 'none',
    borderRadius: '50%',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    boxShadow: '0 1px 2px rgba(0,0,0,0.25)',
    transition: 'transform 120ms cubic-bezier(0.16, 1, 0.3, 1), opacity 120ms ease',
  },
  micWrap: {
    minHeight: 44,
    minWidth: 44,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  attachBtn: {
    minHeight: 36,
    minWidth: 36,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    flexShrink: 0,
  },
  imagePreviewBar: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '10px 12px',
    backgroundColor: wa.header,
    flexShrink: 0,
    zIndex: 2,
  },
  previewThumb: { width: 56, height: 56, borderRadius: 8, objectFit: 'cover' },
  previewCancel: {
    padding: '8px 12px',
    border: 'none',
    borderRadius: 20,
    background: wa.input,
    color: wa.text,
    cursor: 'pointer',
    fontSize: 13,
  },
  previewSend: {
    padding: '8px 16px',
    border: 'none',
    borderRadius: 20,
    backgroundColor: wa.send,
    color: '#fff',
    cursor: 'pointer',
    fontSize: 13,
    fontWeight: 600,
    marginLeft: 'auto',
  },
}
