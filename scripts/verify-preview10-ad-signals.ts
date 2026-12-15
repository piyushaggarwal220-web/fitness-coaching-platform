import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { previewAdFunnelSource, previewAdLandingPath, PREVIEW10_AD_PATH } from '../src/lib/analytics/ad-landing'
import { buildMetaContactEvent } from '../src/lib/analytics/meta-contact'
import { metaIdsFromCookieHeader } from '../src/lib/analytics/meta-attribution'
import { createMetaBrowserEventId } from '../src/lib/analytics/meta-pixel'
import { isMetaEventId } from '../src/lib/analytics/meta-signal'

const root = resolve(__dirname, '..')
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8')

assert.equal(previewAdLandingPath('/preview10'), '/preview10')
assert.equal(previewAdLandingPath('/preview10/extra'), null)
assert.equal(previewAdFunnelSource(PREVIEW10_AD_PATH), 'preview10')

const eventId = createMetaBrowserEventId('p10call')
assert.equal(isMetaEventId(eventId), true)

const phone = '9876543210'
const phoneHash = createHash('sha256').update('919876543210').digest('hex')
const event = buildMetaContactEvent({
  eventId,
  phone,
  eventSourceUrl: 'https://app.lurvox.in/preview10?fbclid=drop',
  fbp: 'fb.1.111.browser',
  fbc: 'fb.1.222.click',
  clientIpAddress: '203.0.113.8',
  clientUserAgent: 'Mozilla/5.0',
  eventTime: 1_700_000_000,
})
assert.ok(event)
assert.equal(event.event_name, 'Contact')
assert.equal(event.event_id, eventId)
assert.equal(event.event_source_url, 'https://app.lurvox.in/preview10')
assert.equal(event.custom_data.content_name, 'Call request')
assert.equal(event.custom_data.content_category, '/preview10')
assert.deepEqual(event.user_data.ph, [phoneHash])
assert.equal(event.user_data.fbp, 'fb.1.111.browser')
assert.equal(event.user_data.fbc, 'fb.1.222.click')
assert.equal(JSON.stringify(event).includes(phone), false)

assert.equal(
  buildMetaContactEvent({
    eventId: 'bad id',
    phone,
    eventSourceUrl: 'https://app.lurvox.in/preview10',
  }),
  null
)
assert.equal(
  buildMetaContactEvent({
    eventId,
    phone,
    eventSourceUrl: 'https://evil.example/preview10',
  }),
  null
)
assert.equal(
  buildMetaContactEvent({
    eventId,
    phone,
    eventSourceUrl: 'https://app.lurvox.in/checkout',
  }),
  null
)
assert.equal(
  buildMetaContactEvent({
    eventId,
    eventSourceUrl: 'https://app.lurvox.in/preview10',
  }),
  null
)

assert.deepEqual(metaIdsFromCookieHeader('_fbp=fb.1.1.abc; _fbc=fb.1.2.CLICK'), {
  fbp: 'fb.1.1.abc',
  fbc: 'fb.1.2.CLICK',
})
assert.deepEqual(metaIdsFromCookieHeader('_fbp=not-a-click'), { fbp: null, fbc: null })

const storefront = read('src/components/landing/Preview10Storefront.tsx')
assert.match(storefront, /Request a call/)
assert.match(storefront, /talk-to-a-coach/)
assert.doesNotMatch(storefront, /Message on Instagram/)
assert.doesNotMatch(storefront, /ig\.me\/m\//)
assert.match(storefront, /source="preview10"/)
assert.match(storefront, /landingPath=\{LANDING\}/)

const route = read('src/app/api/public/talk-to-a-coach/route.ts')
assert.match(route, /sendMetaContact\(/)
assert.match(route, /previewAdLandingPath\(body\.source_path\)/)
assert.match(route, /isMetaEventId\(body\.meta_event_id\)/)
assert.match(route, /contactSignal/)

const checkoutLink = read('src/components/analytics/CheckoutFunnelLink.tsx')
assert.match(checkoutLink, /checkoutHrefWithAttribution\(plan, landingPath\)/)
assert.match(checkoutLink, /currentTarget\.href = checkoutHrefWithAttribution/)
assert.match(checkoutLink, /router\.push\(next\)/)
assert.match(checkoutLink, /persistMetaClickIdsFromLocation\(\)/)

const checkout = read('src/app/checkout/page.tsx')
assert.match(checkout, /PREVIEW10_AD_PATH/)
assert.match(checkout, /queueMetaPurchase\(\{/)
assert.match(checkout, /eventID: `razorpay_\$\{payload\.razorpay_payment_id\}`/)
assert.match(checkout, /landingPath: adLandingPath/)

const createOrder = read('src/app/api/payment/create-order/route.ts')
assert.match(createOrder, /previewAdLandingPath\(body\.landingPath\)/)
assert.match(createOrder, /notes\.landing_path = landingPath/)
assert.match(createOrder, /razorpayMetaNotes\(body\)/)

const complete = read('src/lib/payments/complete-checkout-payment.ts')
assert.match(complete, /sendMetaPurchase\(/)
assert.match(complete, /previewAdLandingPath\(orderNotes\.landing_path\)/)
assert.match(complete, /previewAdLandingPath\(input\.landingPath\)/)

const conversions = read('src/lib/analytics/meta-conversions.ts')
assert.match(conversions, /return `razorpay_\$\{paymentId\}`/)

console.log('preview10 ad signals ok')
