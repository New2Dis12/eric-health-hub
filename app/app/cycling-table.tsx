import { Fragment, useId, useLayoutEffect, useMemo, useRef } from 'react'
import type { SessionSnapshot } from '@/lib/training/session'
import type { MetricTarget, Segment } from '@/lib/training/context-models'
import { durationClock } from '@/lib/training/duration'
import styles from './player.module.css'

const phaseNames = {warmup:'Warm-up', work:'Main Set', recovery:'Main Set', cooldown:'Cooldown', transition:'Transition'}
const codeNames = {W:'Work', R:'Recovery', H:'Hard', M:'Moderate'} as const
type Prefix = keyof typeof codeNames
function explicitIntensity(label:string) {
  const match=/^(hard|moderate)(?: (?:work|effort|interval))?$/i.exec(label.trim())
  return match ? (match[1].toLowerCase()==='hard'?'H':'M') : null
}
const metricOrder = ['power','cycling_cadence','resistance'] as const
type Metric = typeof metricOrder[number]
type Step = Pick<Segment,'phase'|'label'|'durationSeconds'|'targets'|'rpe'>
type Block = NonNullable<SessionSnapshot['exercises'][number]['intervalBlocks']>[number]
type Row = Step & {block?:Block; ordinal:number; start:number|null; end:number|null}
type Section = {name:string; rows:Row[]; duration:number|null}

function sectionsOf(snapshot:SessionSnapshot) {
  const sections:Section[] = []
  const counts:Partial<Record<Step['phase'],number>> = {}
  let clock:number|null = 0
  for (const exercise of snapshot.exercises) {
    const steadyTargets = [...(exercise.targets ?? [])]
    if (exercise.target && (exercise.target.unit==='mph' || exercise.target.unit==='km/h'))
      steadyTargets.push({metric:'speed',unit:exercise.target.unit,range:{min:exercise.target.value,max:exercise.target.value}})
    const steady:Step = {phase:'work',label:exercise.name,durationSeconds:exercise.durationSeconds,
      targets:steadyTargets,rpe:exercise.rpe ?? null}
    const blocks = exercise.intervalBlocks ?? []
    const steps = [
      ...(exercise.warmups ?? []).map(step=>({step,block:undefined})),
      ...(blocks.length ? blocks.flatMap(block=>Array.from({length:block.repeat},()=>
        block.segments.map(step=>({step,block}))).flat()) : [{step:steady,block:undefined}])
    ]
    for (const {step,block} of steps) {
      const name = phaseNames[step.phase]
      let section = sections.at(-1)
      if (!section || section.name!==name) {
        section={name,rows:[],duration:0}
        sections.push(section)
      }
      const ordinal=(counts[step.phase] ?? 0)+1
      counts[step.phase]=ordinal
      const start:number|null=clock
      clock=start!==null && step.durationSeconds!==null ? start+step.durationSeconds : null
      section.rows.push({...step,block,ordinal,start,end:clock})
      section.duration=section.duration!==null && step.durationSeconds!==null ? section.duration+step.durationSeconds : null
    }
  }
  if (sections.length===1 && sections[0].rows.length===1 && sections[0].rows[0].phase==='work')
    sections[0].name='Steady Ride'
  else if (sections.length===1 && snapshot.exercises.every(e=>!e.warmups?.length && !e.intervalBlocks?.length))
    sections[0].name='Ride prescription'
  return sections
}

function rangeText(t:MetricTarget) {
  return t.range ? (t.range.min===t.range.max ? String(t.range.min) : t.range.min+'–'+t.range.max) : 'Unspecified'
}
function clockRange(start:number|null,end:number|null) {
  return [start,end].map(value=>value===null?'—':durationClock(value)).join('–')
}

function PhaseTable({section,metrics,resUnit,mixedIntensity}:{mixedIntensity:boolean;section:Section;metrics:Metric[];resUnit:string|null}) {
  const tableId=useId()
  const ref=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    const box=ref.current
    if(!box) return
    const table=box.querySelector('table')!
    let active=true
    function fit(){
      if(!active || !box?.clientWidth || !table.offsetWidth) return
      table.style.fontSize='16px'
      for(let size=159; table.scrollWidth>box.clientWidth && size>=120; size--)
        table.style.fontSize=size/10+'px'
    }
    const observer=new ResizeObserver(fit)
    observer.observe(box)
    const details=box.closest('details')
    details?.addEventListener('toggle',fit)
    void document.fonts.ready.then(fit)
    fit()
    return ()=>{active=false;observer.disconnect();details?.removeEventListener('toggle',fit)}
  },[section])
  const block=section.rows[0].block
  const wholeRepeat=section.name==='Main Set' && block && block.repeat>1 &&
    section.rows.length===block.repeat*block.segments.length && section.rows.every(row=>row.block===block)
  const rows=section.rows.map(row=>{
    const label=row.label.trim()
    let prefix:Prefix|null=null
    if(section.name==='Main Set' && row.block){
      if(row.phase==='recovery') prefix='R'
      if(row.phase==='work') prefix=(mixedIntensity && explicitIntensity(label)) || 'W'
    }
    const segment=prefix ? prefix+row.ordinal : label || phaseNames[row.phase]+' '+row.ordinal
    const details:string[]=[]
    if(prefix && label && label.toLowerCase()!==codeNames[prefix].toLowerCase()) details.push(label)
    for(const target of row.targets){
      if(!target.range || !metrics.some(metric=>metric===target.metric))
        details.push(target.metric.replaceAll('_',' ')+' '+rangeText(target)+' '+target.unit)
    }
    if(row.rpe) details.push('RPE '+(row.rpe.min===row.rpe.max?row.rpe.min:row.rpe.min+'–'+row.rpe.max))
    return {row,label,prefix,segment,details}
  })
  const legend=[...new Set(rows.map(r=>r.prefix))].filter(p=>p!==null).map(p=>p+' = '+codeNames[p])
  return <details className={styles.bikePhase}>
    <summary><strong>{section.name}</strong><span>{clockRange(section.rows[0].start,section.rows[section.rows.length-1].end)}</span>
      <span>{section.duration!==null?durationClock(section.duration):'—'} <i aria-hidden="true"/></span></summary>
    {(wholeRepeat || legend.length>0) && <small className={styles.bikeLegend}>
      {[...(wholeRepeat?[block.repeat+' rounds']:[]),...legend].join(' · ')}
    </small>}
    <div className={styles.bikeScroll} ref={ref}><table aria-label="Prescribed cycling" data-columns={2+metrics.length}>
      <thead><tr><th>Time</th><th>Seg.</th>{metrics.map(m=><th key={m}>{m==='power'?'Output':m==='resistance'?'Res.':'RPM'}
        {m==='power'||(m==='resistance'&&resUnit)?<small>({m==='power'?'W':resUnit})</small>:null}</th>)}</tr></thead>
      <tbody>{rows.map(({row:r,label,prefix,segment,details},i)=><Fragment key={i}><tr>
        <td>{r.start!==null && r.end!==null ? clockRange(r.start,r.end) : r.durationSeconds!==null ? durationClock(r.durationSeconds) : '—'}</td>
        <td className={prefix?undefined:styles.segmentLabel} aria-describedby={details.length?tableId+'-cue-'+i:undefined}
          aria-label={prefix?segment+' · '+(label || codeNames[prefix]):undefined}>{segment}</td>
        {metrics.map(m=><td key={m}>{r.targets.filter(t=>t.metric===m && t.range).map(t=>
          rangeText(t)+(m==='resistance'&&!resUnit?' '+t.unit:'')).join(' / ')}</td>)}
      </tr>{details.length>0 && <tr><td colSpan={2+metrics.length} className={styles.segmentDetails}
        id={tableId+'-cue-'+i}>{details.join(' · ')}</td></tr>}</Fragment>)}</tbody></table></div>
  </details>
}

export function CyclingTable({snapshot}:{snapshot:SessionSnapshot}) {
  const sections=useMemo(()=>sectionsOf(snapshot),[snapshot])
  const intensities=new Set(sections.flatMap(section=>section.rows.filter(row=>row.phase==='work' && row.block).map(row=>explicitIntensity(row.label))))
  const mixedIntensity=intensities.has('H') && intensities.has('M')
  // An interval prescription may also carry exercise-wide targets. Keep their
  // scope explicit instead of silently assigning them to every segment.
  const exerciseTargets=snapshot.exercises.filter(e=>e.intervalBlocks?.length && (e.targets?.length || e.target))
  const targets=[...sections.flatMap(section=>section.rows.flatMap(row=>row.targets)),
    ...exerciseTargets.flatMap(e=>e.targets ?? [])]
  const metrics=metricOrder.filter(m=>m==='power'||targets.some(t=>t.metric===m && t.range))
  const units=new Set(targets.filter(t=>t.metric==='resistance' && t.range).map(t=>t.unit))
  return <div className={styles.bikeGrid}>
    {exerciseTargets.map((e,i)=><details key={i}><summary>{e.name} · Exercise targets</summary>
      <ul>{e.target && <li>{e.target.value} {e.target.unit}</li>}
        {e.targets?.map((t,j)=><li key={j}>{t.metric.replaceAll('_',' ')} {rangeText(t)} {t.unit}</li>)}</ul>
    </details>)}
    {sections.map((section,i)=>
    <PhaseTable mixedIntensity={mixedIntensity} key={i} section={section} metrics={metrics} resUnit={units.size===1?[...units][0]:null}/>)}</div>
}
