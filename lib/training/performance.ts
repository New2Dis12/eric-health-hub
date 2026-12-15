import {canonicalKey} from './identity'
import {currentMeasurement,currentBenchmark,measurementReview,normalizedMeasurement,reviewedSets} from './effective-history'
import 'server-only'
import {assertTrainingAccess, type TrainingPrincipal} from './auth'
import {getTrainingDatabase} from './database'
import {localTrainingDate,moveTrainingDate} from './context-models'
import {strategicContext} from './strategy'
import type {BodyMeasurement} from './models'

// Limit only the picker. Shared history and reconciliation retain every movement.
const predictorKeys = [
  'bench-press', 'incline-barbell-press', 'back-squat', 'front-squat',
  'romanian-deadlift', 'standing-overhead-press', 'barbell-row',
]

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
    const keys=view==='strength' ? (await tx.query<{key:string}>(`SELECT DISTINCT key FROM (
      SELECT exercise_key AS key FROM stunna.exercise_benchmarks b WHERE athlete_id=$1 AND ${currentBenchmark}
      UNION ALL SELECT a.prescription_snapshot->'exercises'->((o->>'exercise')::int)->>'key'
      FROM stunna.actual_sessions a CROSS JOIN LATERAL jsonb_array_elements(a.prescription_snapshot->'occurrences') o
      JOIN (SELECT session_id,occurrence_id,kind FROM stunna.session_entries WHERE athlete_id=$1
        UNION ALL SELECT session_id,(patch->>'occurrenceId')::uuid,'strength_set' FROM (${reviewedSets}) patches WHERE patch ? 'actual') e ON e.session_id=a.id
      AND e.occurrence_id::text=o->>'id'
      WHERE a.athlete_id=$1 AND ((o->>'type'='exercise' AND e.kind='strength_set')
        OR (o->>'type'='interval' AND e.kind='interval'))) observed WHERE key IS NOT NULL ORDER BY key`,[athlete.id])).rows : []
    const observed = new Set(keys.map(({key}) => canonicalKey(key)))
    const exercises = predictorKeys.filter(key => observed.has(key)).map(key => ({ key }))
    const rows=view==='body' && !noBlock ? (await tx.query<BodyMeasurement>(`SELECT id,kind,value,unit,measured_at,time_zone,source,revision,${measurementReview} AS review,${normalizedMeasurement} AS normalized
      FROM stunna.body_measurements m WHERE athlete_id=$1 AND ${currentMeasurement}
      AND ($2::date IS NULL OR (measured_at AT TIME ZONE time_zone)::date >= $2)
      AND (measured_at AT TIME ZONE time_zone)::date <= $3
      ORDER BY (measured_at AT TIME ZONE time_zone)::date,measured_at,id`,[athlete.id,start,today])).rows : []
    const last:Partial<Record<BodyMeasurement['kind'],string>>={}
    const prior=view==='body' && !noBlock && start ? (await tx.query<BodyMeasurement>(`SELECT DISTINCT ON (kind) id,kind,value,unit,measured_at,time_zone,source,revision,${measurementReview} AS review,${normalizedMeasurement} AS normalized
        FROM stunna.body_measurements m WHERE athlete_id=$1 AND ${currentMeasurement} AND (measured_at AT TIME ZONE time_zone)::date < $2
        ORDER BY kind,(measured_at AT TIME ZONE time_zone)::date DESC, measured_at DESC,id DESC`,[athlete.id,start])).rows:[]
    for(const row of prior)last[row.kind]=localTrainingDate(new Date(row.measured_at),row.time_zone)
    return {block,measurements:rows,exercises,start:start??undefined,today,last,prior}
  })
}
