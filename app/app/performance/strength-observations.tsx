import type {TrainingHistoryItem} from '@/lib/training/history'
import {intervalActual,strengthActual} from '@/lib/training/logging-models'
import {benchmarkPerformance} from '@/lib/training/context-models'
import {estimateWorkingSet,selectCurve} from '@/lib/training/strength-estimate'

type Point={date:string;value:number;id:string;exposure:string}
type Series={variant:string;label:string;unit:string;estimated:boolean;points:Point[]}

export function StrengthObservations({exercise,records}:{exercise:string;records:TrainingHistoryItem[]}){
  const series=new Map<string,Series>()
  const reasons=new Map<string,string>()
  for(const record of records){
    const {details}=record
    const exposure=JSON.stringify([details.sessionId,details.occurrenceId])
    function add(label:string,unit:string,value:number,basis:string,estimated=false){
      const identity=[exercise,record.label,details.equipment,details.comparisonContext,basis]
      const key=JSON.stringify([...identity,label,unit])
      const line=series.get(key)??{variant:JSON.stringify(identity),label:[label,...identity.slice(1)].filter(Boolean).join(' · '),unit,estimated,points:[]}
      const point={date:record.date,value,id:record.id,exposure}
      if(estimated){
        const index=line.points.findIndex(p=>p.exposure===exposure)
        if(index<0)line.points.push(point)
        else if(value>line.points[index].value)line.points[index]=point
      }else line.points.push(point)
      series.set(key,line)
    }
    if(record.category==='interval'){
      const result=intervalActual.safeParse(details.actual)
      if(result.success)for(const m of result.data.metrics){
        if(m.value!=null && (m.metric==='duration' || m.metric==='distance'))
          add('Recorded '+m.metric,m.unit,m.value,'interval')
      }
      continue
    }
    if(record.category==='benchmark'){
      const result=benchmarkPerformance.safeParse(details.performance)
      if(result.success){
        const b=result.data
        if(b.durationSeconds!=null)add('Recorded duration','s',b.durationSeconds,'benchmark')
        if(b.target && ['kg','lb'].includes(b.target.unit))add('Recorded load',b.target.unit,b.target.value,'benchmark · load basis unspecified')
        if(b.reps!=null)add('Recorded repetitions','reps',b.reps,'benchmark')
        for(const metric of b.targets??[]){
          if(metric.metric==='distance' && metric.range?.min===metric.range?.max && metric.range)
            add('Recorded distance',metric.unit,metric.range.min,'benchmark')
        }
      }
      continue
    }
    const parsed=strengthActual.safeParse(details.actual)
    if(!parsed.success)continue
    const {load,reps,rpe,rpeScale,rir}=parsed.data
    const basis=load?.basis??'Unknown load basis'
    const curve=selectCurve(exercise,details.equipment)
    const effort=rir!=null?{scale:'rir' as const,value:rir}:rpe!=null&&rpeScale?{scale:rpeScale,value:rpe}:null
    const recovery=/\b(recovery|deload)\b/i.test(String(details.purpose??''))
    const conflict=rir!=null && rpeScale && rpe!=null && rir!==10-rpe
    const estimate=recovery||conflict?null:estimateWorkingSet(curve,reps,load,effort)
    if(estimate)add('Estimated 1RM',estimate.load.unit,estimate.value,basis,true)
    reasons.set(record.id,estimate?`nuzzo-rir-v1 · ${curve} · ${estimate.adjustment.effectiveReps} effective reps · ${estimate.value.toFixed(1)} ${estimate.load.unit}`:
      recovery?'Recovery exposure':conflict?'Conflicting recorded reserve':!curve?'Movement uses recorded progression':!effort?'Recorded reserve unavailable':'Outside eligible load or repetition range')
    if(reps!=null)add('Completed repetitions','reps',reps,basis)
    if(load && load.basis!=='bodyweight')add('External load',load.unit,load.value,basis)
  }
  const estimates=new Set([...series.values()].filter(line=>line.estimated).map(line=>line.variant))
  return <section><h2>{exercise.replaceAll('-',' ')}</h2>
    {Array.from(series.values()).filter(line=>line.estimated||!estimates.has(line.variant)).sort((a,b)=>Number(b.estimated)-Number(a.estimated)).map(line=>{
      const points=line.points,last=points[0],first=points[points.length-1]
      const start=Date.parse(first.date),end=Date.parse(last.date)
      const best=points.reduce((max,p)=>Math.max(max,p.value),0)
      const low=points.reduce((min,p)=>Math.min(min,p.value),best)
      const delta=last.value-first.value
      return <figure key={line.label+line.unit}><figcaption>{line.label} ({line.unit})</figcaption>
        {line.estimated&&<p>Latest <strong>{last.value.toFixed(1)} {line.unit}</strong> · Best {best.toFixed(1)}<br/>
          Baseline {first.value.toFixed(1)} · Period change {points.length>1?`${delta.toFixed(1)} ${line.unit} (${(100*delta/first.value).toFixed(1)}%)`:'—'}</p>}
        <svg viewBox="0 0 300 84" role="img" aria-label={line.label}><path d="M6 6V78H294" fill="none" stroke="currentColor" opacity=".25"/>{points.map(p=><circle key={p.id}
          cx={6+288*(Date.parse(p.date)-start)/(end-start||1)} cy={best===low?42:78-72*(p.value-low)/(best-low)} r="3" fill="currentColor">
          <title>{p.date} · {p.value.toFixed(1)} {line.unit}</title></circle>)}</svg>
        <small>{first.date} – {last.date} · Scale {low.toFixed(1)}–{best.toFixed(1)} {line.unit}</small></figure>
    })}
    <details><summary>Workout History</summary>{records.map(record=>{
      const parsed=strengthActual.safeParse(record.details.actual)
      const set=parsed.success?parsed.data:null
      const interval=record.category==='interval'?intervalActual.safeParse(record.details.actual):null
      return <article key={record.id}><h3>{record.date} · {record.label}</h3>
        {set?<><p>Set {String(record.details.setOrdinal)} · {set.reps??'Unknown'} reps · {set.load?set.load.value+' '+set.load.unit+' ('+set.load.basis+')':'Load unknown'} · RPE {set.rpe??'unknown'}{set.rir!=null?' · RIR '+set.rir:''}</p><small>{reasons.get(record.id)}</small></>:
          interval?.success?<p>Recorded interval · {interval.data.metrics.filter(m=>m.value!=null).map(m=>m.metric+' '+m.value+' '+m.unit).join(' · ')} · RPE {interval.data.rpe??'unknown'}</p>:
          <p>Benchmark · {Object.entries((record.details.performance??{}) as object).filter(([,v])=>v!=null).map(([k,v])=>k+' '+(typeof v==='object'?JSON.stringify(v):v)).join(' · ')}</p>}
        {typeof record.details.plannedSessionId==='string'&&<a href={'/app?date='+record.date+'&player='+encodeURIComponent(record.details.plannedSessionId)}>Open source workout</a>}
        <p><small>{[record.details.equipment,record.details.comparisonContext,record.sourceReference??record.id].filter(Boolean).join(' · ')}</small></p>
      </article>
    })}</details></section>
}
