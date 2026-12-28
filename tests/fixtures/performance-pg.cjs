// Injected only into the local synthetic Next process. All dates relative to UTC today.
const pg = require('pg')
const fs = require('node:fs')
const day = (ago) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10)
const event = (ago, hour = 12) => new Date(day(ago) + 'T' + hour + ':00:00Z')
const keys = [
  'bench-press',
  'barbell-bench-press',
  'incline-barbell-press',
  'back-squat',
  'standing-ohp',
  'ohp',
  'barbell-front-squat',
  'barbell-row-final',
  'indoor-row',
  'bike',
  'treadmill-run',
  'barbell-hip-thrust',
  'barbell-row',
  'rdl',
  'pull-ups',
  'loaded-carry',
  'hamstring-stretch',
  'side-plank',
]
function sets(key) {
  if (key === 'front-squat')
    return [
      {
        observed: event(5),
        id: 'anchor',
        category: 'benchmark',
        label: key,
        source: 'reviewed_import',
        timePrecision: 'standardized_noon',
        details: {
          comparisonContext: 'Front squat on ' + day(8),
          verificationStatus: 'unverified',
          performance: {},
        },
      },
    ]
  const rows = [1, 4, 9, 13, 16, 21, 27, 28, 38, 50].map((ago, i) => ({
    observed: event(ago),
    id: 'set-' + i,
    category: 'strength_set',
    label: 'Workout ' + (10 - i) + ' · Main lift',
    source: 'browser',
    details: {
      sessionStatus:'completed',sessionId: 'session' + i,
      purpose: 'Development work if recovery permits',
      occurrenceId: 'one',
      setOrdinal: 1,
      equipment: 'Barbell',
      comparisonContext: 'Week ' + (10 - i) + ' • ' + day(ago),
      recordedAt: event(0),
      revision: 2,
      actual: {
        load: {
          basis: 'total',
          value: [205, 92, 195, 200, 190, 84, 190, 185, 180, 175][i],
          unit: [1, 5].includes(i) ? 'kg' : 'lb',
        },
        reps: 6,
        rpe: key === 'romanian-deadlift' ? null : 8,
        ...(key !== 'romanian-deadlift' && { rpeScale: 'lifting-rpe-rir' }),
        source: 'user_reported',
      },
    },
  }))
  if (key === 'bench-press') {
    rows[6] = {
      observed:event(27), id:'legacy', category:'benchmark', label:'barbell-bench-press',
      source:'reviewed_import',sourceReference:'table:row7:noon',timePrecision:'standardized_noon',
      details:{verificationStatus:'verified',performance:{
        version:'actual-v1',originalKey:'barbell-bench-press',exposure:'legacy',ordinal:1,
        status:'completed',precision:'exact',equipment:'Barbell',context:'training',anchor:'chicago-noon',
        revision:1,set:{reps:6,rir:2,rpe:null,load:{value:190,unit:'lb',basis:'total'}}
      }}
    }
    const second = structuredClone(rows[0])
    second.id = 'second'
    second.details.setOrdinal = 2
    second.details.actual.load.value = 195
    const variant = structuredClone(rows[0])
    variant.id = 'variant'
    variant.details.occurrenceId = 'dumbbells'
    variant.details.equipment = 'Dumbbells'
    variant.details.actual.load = { basis: 'per_hand', value: 60, unit: 'lb' }
    const unknown = structuredClone(rows[2])
    unknown.id = 'unknown'
    unknown.details.setOrdinal = 2
    delete unknown.details.actual.rpeScale
    rows.splice(3, 0, unknown)
    rows.splice(1, 0, second, variant)
  }
  if (key === 'back-squat') {
    return Array.from({ length: 55 }, (_, i) => ({
      ...rows[0],
      id: 'squat-' + i,
      observed: event(i + 1),
      details: { ...rows[0].details, sessionId: 'squat-session-' + i },
    }))
  }
  return rows
}
pg.Pool.prototype.connect = async () => ({
  release() {},
  async query(sql, values = []) {
    const mode = fs.readFileSync(process.env.DASHBOARD_FIXTURE_MODE, 'utf8')
    let rows = []
    if (sql.includes('rolbypassrls'))
      rows = [{ rolsuper: false, rolbypassrls: false, owns_training_tables: false }]
    else if (sql.includes('FROM stunna.athletes')) rows = [{ id: 'fixture', time_zone: 'UTC' }]
    else if (sql.includes('FROM blocks WHERE'))
      rows =
        mode === 'no-block'
          ? []
          : [
              {
                id: '2f6f1314-73bd-4b44-883d-66b82b75b273',
                strategy: {
                  startsOn: day(20),
                  endsOn: day(-14),
                  status: 'active',
                  plan: { title: 'Strength foundation', objectives:'Build strength', baseline:'Starting observations', evidenceReferences: ['bench-press'] },
                },
              },
            ]
    else if (sql.includes('WITH slots AS')) rows = [
      {planned:day(6),kind:'strength',purpose:'Training',done:day(6),actualKind:'strength'},
      {planned:day(-1),kind:'run',purpose:'Running'},
    ]
    else if (sql.includes('WITH weekly AS')) rows = [{handoff:{
      reviewedWeekStartsOn:day(13),observations:['Steady work'],constraintsAndIntent:[],questionsOrEvidenceGaps:[],assessment:'Reviewed week',
      approvedDecisions:[{action:'hold',nextExposure:'Next session',rationale:'Review'}],pendingIdeas:['Unapproved option']
    }}]
    else if (sql.includes("context->>'action'='assess'")) rows = [{date:day(10),assessment:'First review'}]
    else if (sql.includes('has_table_privilege')) rows=[{available:true}]
    else if (sql.includes('SELECT id,performed_at AS at,performance')) rows=[31,22,16,10,6,3].map((ago,i)=>({
      id:'actual'+i,at:event(ago),verification_status:'verified',performance:{
        version:'actual-v1',originalKey:i%2?'track-running':'outdoor-run',exposure:'run'+i,ordinal:1,status:'completed',precision:'exact',
        context:'event',equipment:'Outdoor track',anchor:'recorded',revision:1,
        cardio:{sport:'run',phase:'whole',protocol:'time trial',continuous:true,effort:'near-maximal',environment:'outdoor'},
        interval:{rpe:null,metrics:[{metric:'duration',value:[1580,1500,1480,1495,1442,1420][i],unit:'s'},{metric:'distance',value:4.97,unit:'km'}]}
      }
    }))
    else if (sql.includes('AS entries') && sql.includes('AS records')) {
      const sport=values[3]
      rows=sport==='run'?[]:[25,18,12,5,1].map((ago,i)=>{
        const at=event(ago),time=s=>new Date(+at+s*1000).toISOString()
        return {id:'ride'+i,at,report_day:day(ago),kind:sport,status:'completed',entries:[],records:[{
          sourceId:String(300+i),recording:{origin:'peloton_import'},contentSha256:'hash'+i,modality:sport,
          startField:'session.startTime',startUtc:time(0),endUtc:time(300),
          summary:Object.entries({elapsedSeconds:300,timerSeconds:300,distanceMeters:sport==='bike'?2500:1000+i*50,avgPowerWatts:140+i*6,avgCadenceCyclesPerMinute:sport==='row'?24:80}).map(([field,value])=>({field,value})),
          coverage:{sampleIntervalSeconds:1},laps:[],sensors:{columns:['timestampUtc','powerWatts'],units:['UTC','W'],samples:Array.from({length:301},(_,n)=>[time(n),130+i*8+(n<40?75:0)])}
        }]}
      })
    }
    else if (sql.includes('SELECT DISTINCT key')) rows = keys.map((key) => ({ key }))
    else if (sql.includes('FROM stunna.body_measurements')) {
      if (sql.includes('DISTINCT ON (kind)')) rows = ['weight','waist'].map((kind,i)=>({
        kind,id:'previous'+kind,measured_at:event(mode==='empty'?38:28),time_zone:'UTC',value:i?35:191,unit:i?'in':'lb'
      }))
      else
        rows = ['weight', 'waist'].flatMap((kind, i) =>
          [49, 38, 26, 21, 15, 9, 6, 2]
            .map((ago, n) => ({
              id: kind + n,
              kind,
              unit: i ? (n % 2 ? 'in' : 'cm') : n % 2 ? 'lb' : 'kg',
              value:
                (i ? [35, 34.8, 34.6, 34.1, 34.3, 34, 33.8, 33.6] : [194, 192, 190, 188, 189, 187, 185, 184])[
                  n
                ] * (n % 2 ? 1 : i ? 2.54 : 0.45359237),
              measured_at: event(ago),
              time_zone: 'UTC',
              source: 'manual',
            }))
            .filter(
              (row) =>
                (mode !== 'empty' || row.measured_at < event(30)) &&
                (!values[1] || row.measured_at.toISOString().slice(0, 10) >= values[1]),
            ),
        )
    } else if (sql.includes('WITH current_sets'))
      rows = sets(values[1])
        .map(r => ({...r, report_day: r.observed.toISOString().slice(0, 10)}))
        .filter((r) => !values[2] || r.observed.toISOString().slice(0, 10) >= values[2])
        .filter((r) => !values[3] || r.observed.toISOString().slice(0, 10) <= values[3])
        .slice(values[6], values[6] + values[5])
    else if (sql.includes('FROM stunna.planned_sessions') || sql.includes('FROM stunna.training_blocks'))
      rows = []
    else if (!['BEGIN', 'ROLLBACK', 'COMMIT'].includes(sql) && !sql.includes('set_config'))
      throw Error('Unexpected fixture query')
    if (sql.includes('FROM blocks WHERE') && sql.includes('ORDER BY') && !sql.includes('LIMIT 2')) {
      rows.push({id:'ac592624-92e6-4d96-ae0a-6064c6026001',strategy:{
        startsOn:day(78),endsOn:day(21),status:'closed',aar:'Completed review',
        plan:{title:'Previous phase',objectives:'Prior objectives',baseline:'Earlier observations'},
      }})
    }
    return { rows }
  },
})
