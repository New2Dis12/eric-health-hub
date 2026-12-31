'use client'

import { useRef, useState } from 'react'
import type { SessionSnapshot, WorkoutSession } from '@/lib/training/session'
import { confirmStartedWorkout, SessionConflict } from '@/lib/training/session-client'
import { PlayerView, WorkoutPlayer } from './workout-player'
import styles from './player.module.css'

export function WorkoutPreview({workoutId, plan, returnHref}: {
  workoutId: string
  plan: {revision: number; snapshot: SessionSnapshot}
  returnHref: string
}) {
  const [started,setStarted] = useState<WorkoutSession | null>(null)
  const [state,setState] = useState<'ready'|'saving'|'conflict'|'retry'>('ready')
  const retry = useRef<string | null>(null)
  const pending = useRef(false)
  async function start() {
    if (pending.current || state === 'conflict') return
    pending.current = true
    setState('saving')
    try {
      retry.current ??= crypto.randomUUID()
      const current = await confirmStartedWorkout(fetch, workoutId, {
        operation:'start_workout', reason:'Start or resume workout', plannedSessionId:workoutId,
        expectedPrescriptionRevision:plan.revision, expectedSessionRevision:0, idempotencyKey:retry.current,
      })
      setStarted(current)
      window.scrollTo(0,0)
    } catch (error) {
      pending.current = false
      setState(error instanceof SessionConflict ? 'conflict' : 'retry')
    }
  }
  if (started) return <WorkoutPlayer workout={started} returnHref={returnHref} />
  const back = {type:'button' as const, disabled:state==='saving', onClick:()=>window.location.assign(returnHref)}
  return <section aria-label="Workout preview">
    <button className={styles.back} {...back}>Back to Overview</button>
    <PlayerView preview={plan.snapshot} busy={state==='saving'}>
      <div className={styles.startBar}>
        {state==='conflict' ? <>
          <p role="alert">The plan or session changed. Reload to review it before starting.</p>
          <button type="button" onClick={()=>window.location.reload()}>Reload workout</button>
        </> : <>
          <button type="button" disabled={state==='saving'} onClick={start}>
            {state==='saving'?'Starting…':state==='retry'?'Retry start':'Start Workout'}
          </button>
          <p role="status">{state==='retry'?'Start could not be confirmed. Retry safely.':'Your start time is recorded when you tap Start.'}</p>
        </>}
      </div>
    </PlayerView>
    <div className={styles.bottomNav}><button className={styles.bottomBack} {...back}><span>Back to Overview</span></button></div>
  </section>
}
