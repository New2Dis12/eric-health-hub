import {StrengthHistory} from './strength-history'
import {notFound,redirect} from 'next/navigation'
import {getWebSubject} from '@/lib/web-auth'
import {readPerformance} from '@/lib/training/performance'
import {localTrainingDate} from '@/lib/training/context-models'
import type {BodyMeasurement} from '@/lib/training/models'
import styles from './performance.module.css'

export const dynamic='force-dynamic'
function MeasurementChart({rows,weight}:{rows:BodyMeasurement[];weight:boolean}){
  const unit=weight?'kg':'cm'
  const points=rows.map(row=>({id:row.id,date:localTrainingDate(new Date(row.measured_at),row.time_zone),
    value:Number(row.value)*(row.unit==='lb'?0.45359237:row.unit==='in'?2.54:1)}))
  if(!points.length)return <p>No measurements in this period.</p>
  const first=points[0],last=points[points.length-1]
  const times=points.map(p=>Date.parse(p.date)),values=points.map(p=>p.value)
  const low=values.reduce((a,b)=>Math.min(a,b)),high=values.reduce((a,b)=>Math.max(a,b))
  const start=times.reduce((a,b)=>Math.min(a,b)),end=times.reduce((a,b)=>Math.max(a,b))
  return <><p>Latest <b>{last.value.toFixed(1)} {unit}</b> · Baseline {first.value.toFixed(1)} {unit}</p>
    <p>Period change {points.length>1?(last.value-first.value).toFixed(1)+' '+unit:'—'}</p>
    <svg viewBox="0 0 320 100" role="img" aria-label={'Dated measurements in '+unit}>{points.map((p,i)=>
      <circle key={p.id} cx={8+304*(times[i]-start)/(end-start||1)} cy={high===low?50:92-84*(p.value-low)/(high-low)} r="3" fill="currentColor"><title>{p.date} · {p.value.toFixed(1)} {unit}</title></circle>)}</svg>
    <details><summary>Measurement history</summary>{rows.slice().reverse().map(row=><p key={row.id}>{localTrainingDate(new Date(row.measured_at),row.time_zone)} · {Number(row.value)} {row.unit}</p>)}</details></>
}
export default async function Performance({searchParams}:{searchParams:Promise<{view?:string;range?:string;exercise?:string}>}){
  if(process.env.STUNNA_ENABLED!=='true')notFound()
  const subject=await getWebSubject()
  if(!subject)redirect('/auth/login?returnTo=%2Fapp%2Fperformance')
  const {view,range,exercise}=await searchParams
  const period=range==='all'||range==='block'?range:'four'
  const principal={subject,scopes:['training.read'] as const,source:'browser' as const}
  const {block,measurements,exercises,start,today}=await readPerformance(principal,period,view??'')
  return <main className={styles.page}><nav><a href="/app">Training</a> <a href="/app/performance">Performance</a> <a href="/">Health</a></nav>
    {view==='strength'?<><h1>Strength</h1><form><input type="hidden" name="view" value="strength"/><label>Exercise <input name="exercise" type="search" list="movements" defaultValue={exercise}/></label><datalist id="movements">{exercises.map(m=><option key={m.key} value={m.key}/>)}</datalist><label>Period <select name="range" defaultValue={period}><option value="four">Four weeks</option><option value="block">Current block</option><option value="all">All history</option></select></label><button>Show performance</button></form>
    {period==='block'&&!block?<p>No current strategic block.</p>:exercise&&exercises.some(m=>m.key===exercise)?<StrengthHistory principal={principal} exercise={exercise} from={start} to={today}/>:<p>{exercises.length?'Select a recorded exercise.':'No recorded exercise history.'}</p>}</>:view==='body'?<><h1>Body composition</h1><nav aria-label="Time range">{[['four','Four weeks'],['block','Current block'],['all','All history']].map(([key,title])=><a key={key} aria-current={key===period?'page':undefined} href={'?view=body&range='+key}>{title}</a>)}</nav>
    {period==='block'&&!block&&<p>No current strategic block.</p>}
    {(['weight','waist'] as const).map(kind=><section key={kind}><h2>{kind==='weight'?'Bodyweight':'Waist circumference'}</h2><MeasurementChart weight={kind==='weight'} rows={measurements.filter(m=>m.kind===kind)}/></section>)}</>:
    <><h1>Performance</h1><section><h2>Current training block</h2>{block?.plan.title??'No current strategic block.'}</section>
    <section><a href="?view=strength">Strength</a></section>{['Cardiovascular','Training load','Recovery'].map(name=><section key={name}><h2>{name}</h2>Unavailable</section>)}
    <section><a href="?view=body">Body composition</a></section></>}</main>
}
