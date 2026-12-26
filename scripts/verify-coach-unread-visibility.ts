/**
 * New client messages must name the client and every unread chat must reach the coach, oldest first.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  coachClientDisplayName,
  coachClientMessageNotificationTitle,
} from '../src/lib/coach-chat-attention'

assert.equal(coachClientDisplayName('Ashwani', 'a@example.com'), 'Ashwani')
assert.equal(coachClientDisplayName('  ', 'ashwani@example.com'), 'ashwani@example.com')
assert.equal(coachClientDisplayName(null, null), 'A client')
assert.equal(coachClientMessageNotificationTitle('Ashwani', 'voice'), 'Ashwani sent a voice message')
assert.equal(coachClientMessageNotificationTitle('Ashwani', 'image'), 'Ashwani sent a photo')
assert.equal(coachClientMessageNotificationTitle('Ashwani', 'text'), 'Ashwani sent a message')

const chatSrc = readFileSync(resolve('src/lib/coach-chat.ts'), 'utf8')
assert.match(chatSrc, /coachClientMessageNotificationTitle/)
assert.match(chatSrc, /loadClientDisplayName/)
assert.doesNotMatch(chatSrc, /title: 'New client message'/)
assert.match(chatSrc, /started a conversation/)

const queueSrc = readFileSync(resolve('src/lib/coach-work-queue.ts'), 'utf8')
assert.match(queueSrc, /if \(safeA !== safeB\) return safeA - safeB/)
assert.match(queueSrc, /fetchAllRows/)

const chatListSrc = readFileSync(resolve('src/lib/coach-chat.ts'), 'utf8')
assert.match(chatListSrc, /fetchAllRows/)
assert.doesNotMatch(chatListSrc, /\.in\('id', clientIds\)/)
assert.doesNotMatch(chatListSrc, /\.in\('user_id', clientIds\)/)

const dashSrc = readFileSync(resolve('src/app/coach/dashboard/page.tsx'), 'utf8')
assert.ok(
  dashSrc.indexOf('<CoachConversationsSection') < dashSrc.indexOf('<CoachWorkQueuePanel'),
  'dashboard must render conversations before the work queue'
)

console.log('✓ new client messages name the client and unread chats are listed oldest first')
