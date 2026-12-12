import 'server-only'
import {assertTrainingAccess, type TrainingPrincipal} from './auth'
import {getTrainingDatabase} from './database'
import {localTrainingDate,moveTrainingDate} from './context-models'
import {strategicContext} from './strategy'
import type {BodyMeasurement} from './models'

export async function readPerformance(principal:TrainingPrincipal, period:string, view:string, database=getTrainingDatabase, now=()=>new Date()) {
  assertTrainingAccess(principal,'training.read')
  return database().transaction(principal.subject, async tx=>{
    const {rows:[athlete]}=await tx.query<{id:string;time_zone:string}>(
      'SELECT id,time_zone FROM stunna.athletes WHERE auth0_sub=$1',[principal.subject])
    if(!athlete) return {block:null,measurements:[],exercises:[],start:undefined,today:undefined}
    const today=localTrainingDate(now(),athlete.time_zone)
    const {active}=await strategicContext(tx,athlete.id,today)
    const block=active?.strategy ?? null
    const noBlock=period==='block' && !block
    const start=period==='block'?block?.startsOn:period==='all'?null:moveTrainingDate(today,-27)
    const exercises=view==='strength' ? (await tx.query<{key:string}>(`SELECT DISTINCT key FROM (
      SELECT exercise_key AS key FROM stunna.exercise_benchmarks WHERE athlete_id=$1
      UNION ALL SELECT a.prescription_snapshot->'exercises'->((o->>'exercise')::int)->>'key'
      FROM stunna.actual_sessions a CROSS JOIN LATERAL jsonb_array_elements(a.prescription_snapshot->'occurrences') o
      JOIN stunna.session_entries e ON e.session_id=a.id AND e.athlete_id=a.athlete_id
      AND e.occurrence_id::text=o->>'id'
      WHERE a.athlete_id=$1 AND ((o->>'type'='exercise' AND e.kind='strength_set')
        OR (o->>'type'='interval' AND e.kind='interval'))) observed WHERE key IS NOT NULL ORDER BY key`,[athlete.id])).rows : []
    const primary=['bench-press','barbell-bench-press','back-squat','standing-overhead-press','barbell-row','romanian-deadlift','front-squat','conventional-deadlift','barbell-hip-thrust','pull-ups','dips']
    function rank(key:string){
      const anchor=block?.plan.evidenceReferences.includes(key)
      const index=primary.indexOf(key)
      return anchor ? -1 : index<0 ? primary.length : index
    }
    exercises.sort((a,b)=>rank(a.key)-rank(b.key)||a.key.localeCompare(b.key))
    const rows=view==='body' && !noBlock ? (await tx.query<BodyMeasurement>(`SELECT id,kind,value,unit,measured_at,time_zone,source,revision
      FROM stunna.body_measurements WHERE athlete_id=$1
      AND ($2::date IS NULL OR (measured_at AT TIME ZONE time_zone)::date >= $2)
      AND (measured_at AT TIME ZONE time_zone)::date <= $3
      ORDER BY (measured_at AT TIME ZONE time_zone)::date,measured_at,id`,[athlete.id,start,today])).rows : []
    const last:Partial<Record<BodyMeasurement['kind'],string>>={}
    if(view==='body' && !noBlock && start && new Set(rows.map(m=>m.kind)).size<2){
      const previous=await tx.query<{kind:BodyMeasurement['kind'];day:string}>(`SELECT kind,
        max((measured_at AT TIME ZONE time_zone)::date)::text AS day
        FROM stunna.body_measurements WHERE athlete_id=$1 AND (measured_at AT TIME ZONE time_zone)::date < $2
        GROUP BY kind`,[athlete.id,start])
      for(const row of previous.rows)last[row.kind]=row.day
    }
    return {block,measurements:rows,exercises,start:start??undefined,today,last}
  })
}
