import 'server-only'
import { headers } from 'next/headers'
import { requireBrowserSubject, requireSameOrigin } from '@/lib/private-api'
import { createSimulator } from '@/lib/training/checkin-prototype'
import { Checkin } from './checkin'

const simulate = createSimulator()
function enabled(host: string | null) {
  return (
    process.env.NODE_ENV === 'development' &&
    !process.env.VERCEL &&
    process.env.DATABASE_URL === 'postgresql://localhost/synthetic' &&
    process.env.STUNNA_ENABLED === 'true' &&
    process.env.STUNNA_LOCAL_CHECKIN === 'true' &&
    !!host &&
    /^localhost(:[0-9]+)?$/.test(host) &&
    process.env.APP_BASE_URL === 'http://' + host
  )
}

export async function localCheckin(today: string, zone: string) {
  if (!enabled((await headers()).get('host'))) return null
  async function exchange(raw: unknown) {
    'use server'
    const h = await headers()
    if (!enabled(h.get('host')) || h.has('authorization')) return null
    try {
      requireSameOrigin(new Request(process.env.APP_BASE_URL!, { headers: h }))
      return simulate(await requireBrowserSubject(), zone, raw)
    } catch {
      return null
    }
  }
  return <Checkin today={today} exchange={exchange} />
}
