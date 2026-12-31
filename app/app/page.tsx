import { TrainingCalendar, dateLink } from './training-calendar'
import { notFound } from 'next/navigation'
import { getWebSubject } from '@/lib/web-auth'
import { getTrainingContext, type TrainingContext } from '@/lib/training/context'
import styles from './stunna.module.css'
import { trainingService } from '@/lib/training/service'
import { workoutId } from '@/lib/training/session'
import { WorkoutPreview } from './workout-preview'
import { WorkoutPlayer } from './workout-player'
import { contextInput } from '@/lib/training/context-models'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Stunna', robots: { index: false, follow: false } }

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return <main className={styles.shell}><div className={styles.content}>
    <p className={styles.eyebrow}>Stunna</p><h1>{title}</h1>{children}
  </div></main>
}

export default async function StunnaPage({ searchParams }: { searchParams: Promise<{ date?: string | string[]; player?: string | string[] }> }) {
  if (process.env.STUNNA_ENABLED !== 'true') notFound()
  let subject: string | null = null
  try { subject = await getWebSubject() } catch {
    return <Notice title="Stunna is unavailable"><p>Browser authentication is unavailable.</p></Notice>
  }
  if (!subject) return <Notice title="Private training workspace">
    <a className={styles.button} href="/auth/login?returnTo=%2Fapp">Sign in to Health Hub</a>
  </Notice>

  const { date, player } = await searchParams
  const input = contextInput.safeParse({ date })
  if (!input.success) return <Notice title="Invalid training date">
    <a className={styles.button} href="/app">Return to today</a>
  </Notice>

  if (player !== undefined) {
    if (!workoutId.safeParse(player).success) notFound()
    const returnHref = dateLink(input.data.date)
    let workout, preview
    try {
      const principal = {subject, scopes:['training.read'], source:'browser'} as const
      const service = trainingService()
      workout = await service.workout(principal, player)
      if (!workout) preview = await service.preview(principal, player)
    } catch {
      return <Notice title="Saved session unavailable"><a href={returnHref}>Return to calendar</a></Notice>
    }
    if (preview && typeof player === 'string') return <main className={styles.shell}><div className={styles.content}>
      <WorkoutPreview key={player+'-'+preview.revision} workoutId={player} plan={preview} returnHref={returnHref} />
    </div></main>
    if (!workout) return <Notice title="Saved session unavailable"><a href={returnHref}>Return to calendar</a></Notice>
    return <main className={styles.shell}><div className={styles.content}>
      <WorkoutPlayer key={workout.id} workout={workout} returnHref={returnHref} />
    </div></main>
  }

  let context: TrainingContext
  try {
    context = await getTrainingContext({ subject, scopes: ['training.read'], source: 'browser' }, { date: input.data.date }, 0)
  } catch {
    return <Notice title="Training plan unavailable">
      <p>The saved plan could not be loaded.</p><a className={styles.button} href={dateLink(input.data.date)}>Retry</a>
    </Notice>
  }

  return <TrainingCalendar context={context} />
}
