'use client'
import { RecoveryFit } from './recovery-fit'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { localTrainingDate } from '@/lib/training/context-models'
import styles from './stunna.module.css'

type Option = { id:string; revision:number; title:string; scheduledAt:string|null }

export function RecoveryForm({date}:{date:string}) {
  const [open,setOpen]=useState(false)
  return open ? <Entry date={date} close={()=>setOpen(false)} /> :
    <button type="button" className={styles.recoveryButton} onClick={()=>setOpen(true)}>+ Log recovery</button>
}

function Entry({date,close}:{date:string;close:()=>void}) {
  const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone
  const today=localTrainingDate(new Date(),timeZone)
  const [day,setDay]=useState(date)
  const [picker,setPicker]=useState(0)
  const [choices,setChoices]=useState<Option[]|null>(null)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [retry,setRetry]=useState(false)
  const [saved,setSaved]=useState<{session:string;revision:number}>()
  const startRef=useRef<HTMLInputElement>(null)
  const minutesRef=useRef<HTMLInputElement>(null)
  const edited=useRef({start:false,minutes:false})
  function fill(instant?:string,seconds?:number,explicit=false) {
    if(saved || !startRef.current || !minutesRef.current)return
    const when=instant?new Date(instant):null
    const target=when?localTrainingDate(when,timeZone):day
    if(target!==day){
      if(!explicit)return
      setChoices(null)
      setDay(target)
    }
    if(explicit || !edited.current.start)startRef.current.value=when?when.toTimeString().slice(0,5):''
    if(explicit || !edited.current.minutes)minutesRef.current.value=seconds?String(Math.max(1,Math.round(seconds/60))):''
  }
  const [fitBusy,setFitBusy]=useState(false)
  const [reload,setReload]=useState(0)
  const pending=useRef<string|null>(null)
  const sending=useRef(false)
  useEffect(()=>{
    const controller=new AbortController()
    setChoices(null)
    setError('')
    if (!day || day>today) return
    fetch('/api/training/recovery?date='+encodeURIComponent(day),{cache:'no-store',signal:controller.signal})
      .then(async r=>{
        if (!r.ok) throw Error()
        const data=await r.json()
        if (data.date!==day || !Array.isArray(data.plans)) throw Error()
        if (!controller.signal.aborted) setChoices(data.plans)
      }).catch(()=>{if (!controller.signal.aborted) setError('Could not verify this date. Check your calendar or retry.')})
    return ()=>controller.abort()
  },[day,reload,today])
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending.current || fitBusy || saved || !choices) return
    if (!pending.current) {
      const form=new FormData(event.currentTarget)
      const clock=String(form.get('start'))
      const start=new Date(day+'T'+clock)
      const minutes=Number(form.get('minutes'))
      if (!Number.isFinite(start.getTime()) || start.toTimeString().slice(0,5)!==clock ||
          start.getTime()+minutes*60000>Date.now()) {
        setError('Check the local start time. The activity must already be finished.')
        return
      }
      const plan=choices.find(p=>p.id===form.get('plan'))
      if (choices.length && !plan && form.get('plan')!=='separate') return
      pending.current=JSON.stringify({
        operation:'log_recovery',idempotencyKey:crypto.randomUUID(),reason:'Owner logged completed recovery',
        date:day,timeZone,startedAt:start.toISOString(),minutes,activity:form.get('activity'),
        sessionRpe:Number(form.get('effort')),classTitle:form.get('title'),notes:form.get('notes'),
        plan:plan ? {id:plan.id,revision:plan.revision} : null,
      })
    }
    sending.current=true
    setBusy(true)
    setError('')
    try {
      const response=await fetch('/api/training',{method:'POST',headers:{'Content-Type':'application/json'},body:pending.current})
      if ([400,403,409,413].includes(response.status)) {
        const body=await response.json()
        pending.current=null
        setRetry(false)
        setError(body.error || 'Check the date and selected plan.')
        return
      }
      if (!response.ok) throw Error()
      const receipt=await response.json()
      if (!receipt.plannedSessionId || !receipt.actualSessionId || !receipt.recovery) throw Error()
      const read=await fetch('/api/training/session?workout='+receipt.plannedSessionId,{cache:'no-store'})
      if (!read.ok) throw Error()
      const current=(await read.json()).workout
      if (current?.id!==receipt.actualSessionId || current.status!=='completed' ||
          current.completedAt!==receipt.completedAt) throw Error()
      setRetry(false)
      setSaved({session:current.id,revision:current.revision})
    } catch {
      setRetry(true)
      setError('Save unconfirmed. Retry this same entry safely or check the calendar.')
    } finally {
      sending.current=false
      setBusy(false)
    }
  }
  return <form onSubmit={submit} className={styles.recovery} aria-label="Log recovery">
    {!saved && <fieldset disabled={busy || retry || fitBusy}>
      <legend>Log recovery</legend>
      <label>Date<input type="date" required min="1901-01-01" max={today} value={day} onChange={e=>{setChoices(null);setPicker(n=>n+1);fill();setDay(e.target.value)}} /></label>
      {day>today ? <p>Choose today or an earlier date.</p> : choices===null && !error && day ? <p>Checking plans…</p> : null}
      {!!choices?.length && <label>Link to a mobility workout?
        <select key={day} name="plan" required defaultValue="">
          <option value="" disabled>Choose a plan or log separately</option>
          {choices.map((p,i)=><option key={p.id} value={p.id}>{i+1}. {p.title}{p.scheduledAt?' · '+new Date(p.scheduledAt).toLocaleTimeString():''}</option>)}
          <option value="separate">Log separately</option>
        </select>
      </label>}
      <label>Activity<select name="activity" required defaultValue="">
        <option value="" disabled>Select activity</option>
        {['Yoga','Mobility','Stretching','Other recovery'].map(a=><option key={a}>{a}</option>)}
      </select></label>
      <label>Start time · {timeZone}<input type="time" name="start" ref={startRef} onInput={()=>{edited.current.start=true}} required /></label>
      <label>Minutes<input type="number" inputMode="numeric" required name="minutes" ref={minutesRef} onInput={()=>{edited.current.minutes=true}} min="1" max="1440" /></label>
      <label>Session RPE<select required name="effort" defaultValue="">
        <option value="" disabled>Select effort</option>
        {Array.from({length:21},(_,i)=><option key={i}>{i/2}</option>)}
      </select></label>
      <label>Source / class title (optional)<input name="title" maxLength={120} /></label>
      <label>Notes (optional)<textarea name="notes" maxLength={3600} /></label>
    </fieldset>}
    {saved && <div role="status">Recovery saved · {day} <a href={'/app?date='+day}>View updated calendar</a></div>}
    <RecoveryFit key={picker} onTiming={fill} day={day} session={saved} locked={busy||retry} onBusy={setFitBusy}/>
    {!saved && <>
    {error && <p role="alert">{error}</p>}
    {error && !retry && <button type="button" onClick={()=>setReload(i=>i+1)}>Refresh plans</button>}
    <button type="submit" disabled={!choices || busy || fitBusy} className={styles.startWorkout}>{busy?'Saving…':retry?'Retry save':'Save recovery'}</button>
    {retry ? <a href={'/app?date='+day}>Check calendar</a> : <button type="button" disabled={busy} onClick={close}>Cancel</button>}
    </>}
  </form>
}
