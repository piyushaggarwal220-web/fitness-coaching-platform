/**
 * Guard: first auto-coach plan delivery must post the plan-ready note in coach chat.
 * Run: npx tsx scripts/verify-initial-plan-chat-delivery.ts
 *
 * Note: do not call ensure from plans.ts — that module is imported by client pages.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PIYUSH_INITIAL_PLAN_DELIVERY_MESSAGE } from '../src/lib/piyush-initial-plan-chat'

assert.ok(
  PIYUSH_INITIAL_PLAN_DELIVERY_MESSAGE.includes('Your initial plan is ready'),
  'delivery message must mention initial plan ready'
)
assert.ok(
  PIYUSH_INITIAL_PLAN_DELIVERY_MESSAGE.includes('tell me here'),
  'delivery message must invite chat edits'
)

const root = join(__dirname, '..')
const plansSrc = readFileSync(join(root, 'src/lib/plans.ts'), 'utf8')
assert.ok(
  !plansSrc.includes('piyush-initial-plan-chat'),
  'plans.ts must not import chat helper (client bundle / server-only)'
)

const deliverySrc = readFileSync(join(root, 'src/lib/piyush-initial-plan-delivery.ts'), 'utf8')
assert.ok(
  deliverySrc.includes('ensurePiyushInitialPlanChatMessage'),
  'deliverPiyushInitialPlan must ensure chat message'
)

const orphanSrc = readFileSync(join(root, 'src/lib/piyush-initial-plan-auto.ts'), 'utf8')
assert.ok(
  orphanSrc.includes('ensurePiyushInitialPlanChatMessage'),
  'orphan repair must ensure chat message'
)

const resolveSrc = readFileSync(join(root, 'src/lib/coach-work-queue-resolve.ts'), 'utf8')
assert.ok(
  resolveSrc.includes('ensurePiyushInitialPlanChatMessage'),
  'work-queue initial_plan resolve must ensure chat message'
)

const publishSrc = readFileSync(join(root, 'src/app/api/coach/ai-draft/publish/route.ts'), 'utf8')
assert.ok(
  publishSrc.includes('ensurePiyushInitialPlanChatMessage'),
  'coach publish must ensure chat message on first delivery'
)

const chatSrc = readFileSync(join(root, 'src/lib/piyush-initial-plan-chat.ts'), 'utf8')
assert.ok(chatSrc.includes("import 'server-only'"), 'chat helper must be server-only')
assert.ok(chatSrc.includes('sendChatMessage'), 'chat helper must send via coach chat')
assert.ok(chatSrc.includes(".eq('content'"), 'chat helper must be idempotent on message content')

console.log('verify-initial-plan-chat-delivery: ok')
