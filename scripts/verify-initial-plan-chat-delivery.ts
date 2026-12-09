/**
 * Guard: first auto-coach plan delivery must post the plan-ready note in coach chat.
 * Run: npx tsx scripts/verify-initial-plan-chat-delivery.ts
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
  plansSrc.includes('ensurePiyushInitialPlanChatMessage'),
  'activatePlan must call ensurePiyushInitialPlanChatMessage on first auto-coach delivery'
)
assert.ok(
  plansSrc.includes('!isUpdate') || plansSrc.includes('else if (!options?.digitalAutoPublish)'),
  'chat note must be gated to first (non-update) coaching deliveries'
)

const deliverySrc = readFileSync(join(root, 'src/lib/piyush-initial-plan-delivery.ts'), 'utf8')
assert.ok(
  deliverySrc.includes('ensurePiyushInitialPlanChatMessage'),
  'deliverPiyushInitialPlan must ensure chat message'
)
assert.ok(
  !deliverySrc.includes('getOrCreateConversation'),
  'inline chat posting should live in piyush-initial-plan-chat only'
)

const chatSrc = readFileSync(join(root, 'src/lib/piyush-initial-plan-chat.ts'), 'utf8')
assert.ok(chatSrc.includes('sendChatMessage'), 'chat helper must send via coach chat')
assert.ok(chatSrc.includes('.eq(\'content\''), 'chat helper must be idempotent on message content')

console.log('verify-initial-plan-chat-delivery: ok')
