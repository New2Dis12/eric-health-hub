import { getWebSubject } from '@/lib/web-auth'
import { chicagoDay, readDashboard, selectDay } from '@/lib/oura-dashboard'
import { HealthDashboard } from '@/components/health-dashboard'

export const dynamic = 'force-dynamic'

export default async function HomePage({ searchParams }: { searchParams: Promise<{ oura?: string; date?: string }> }) {
  let subject: string | null = null
  try { subject = await getWebSubject() } catch { /* Fail closed until configured. */ }
  if (!subject) {
    return <main className="mx-auto max-w-4xl px-6 py-16"><h1>Private Health Hub</h1><p>Sign in with your authorized account to view your data.</p><a href="/auth/login">Sign in</a></main>
  }
  const query = await searchParams
  const today = chicagoDay(new Date())
  const data = await readDashboard(selectDay(query.date, today), today)
  return <HealthDashboard data={data} callback={query.oura} stunna={process.env.STUNNA_ENABLED === 'true'} />
}
