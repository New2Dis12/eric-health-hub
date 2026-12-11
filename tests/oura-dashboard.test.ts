import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import { chicagoDay, dashboardModel, readDashboard, readRecoveryRange, selectDay, shiftDay, type Collections } from '../lib/oura-dashboard'

afterEach(() => mock.restoreAll())
const day = '2026-01-02'
const getToken = async () => ({ status: 'ok' as const, accessToken: 'synthetic' })
const ok = (docs: Record<string, unknown>[] = []) => ({ status: 200, docs })

test('Chicago day keys survive midnight, DST and year boundaries; invalid and future dates default to today', () => {
  assert.equal(chicagoDay(new Date('2026-01-01T05:59Z')), '2025-12-31')
  assert.equal(chicagoDay(new Date('2026-11-01T05:01Z')), '2026-11-01')
  assert.equal(chicagoDay(new Date('2026-03-08T08:01Z')), '2026-03-08')
  assert.equal(shiftDay('2026-01-01', -1), '2025-12-31')
  for (const invalid of ['2025-02-29', '2027-01-01', 'invalid', ['2026-01-01']]) assert.equal(selectDay(invalid, day), day)
  assert.equal(selectDay('2026-01-01', day), '2026-01-01')
})

test('only selected-day daily scores and deterministic longest main sleep; absolute zero and signed temperatures survive', () => {
  const data: Collections = {
    daily_readiness: ok([{day,score:0,temperature_deviation:-0.25}]), daily_sleep: ok([{day:'2026-01-01',score:100}]),
    sleep: ok([{day,type:'short_sleep',total_sleep_duration:5000,average_hrv:90},
      {day,id:'b',type:'long_sleep',total_sleep_duration:4200,average_hrv:50},
      {day,id:'a',type:'long_sleep',total_sleep_duration:4200,lowest_heart_rate:44,average_hrv:0,awake_time:20,light_sleep_duration:3000,rem_sleep_duration:-20,efficiency:101}]),
    daily_activity: ok([{day:'2025-12-31',steps:0,total_calories:0,active_calories:0},
      {day:'2026-01-01',steps:20,total_calories:150,active_calories:151},
      {day:'2026-01-01',steps:20,total_calories:150,active_calories:151},
      {day,steps:900,total_calories:100,active_calories:25}]),
  }
  const d = dashboardModel(day,day,data)
  assert.equal(d.week.length,7)
  assert.deepEqual(d.stepsAverage,{value:10,count:2})
  assert.deepEqual(d.caloriesAverage,{value:75,count:2})
  assert.deepEqual(d.week.map(v => v.nonActive),[null,null,null,null,0,null,75])
  assert.equal(d.sleep,null)
  assert.deepEqual([d.temperature,d.hrv,d.resting,d.efficiency,d.duration,d.readiness],[-0.25,0,44,null,4200,0])
  assert.deepEqual(d.stages,[20,3000,null,null])
  assert.deepEqual(dashboardModel(day,'2026-01-03',data).stepsAverage,{value:307,count:3})
})

test('bounded paginated reads retry transient failures, refresh denied reads once and preserve independent results', async () => {
  let tokens = 0, attempts = 0
  mock.method(globalThis,'fetch', async (input: URL, init: RequestInit) => {
    assert.equal(init.cache,'no-store')
    assert.equal(input.searchParams.get('start_date'),'2025-12-27')
    assert.equal(input.searchParams.get('end_date'),'2026-01-03')
    if (input.pathname.endsWith('/daily_readiness')) return new Response('',{status:401})
    if (input.pathname.endsWith('/daily_sleep')) { attempts++; return new Response('', {status:503}) }
    if (input.pathname.endsWith('/daily_activity')) return Response.json(input.searchParams.has('next_token') ?
      {data:[{day,steps:0}]} : {data:[{day:'2026-01-01',steps:180}],next_token:'page2'})
    return Response.json({data:[]})
  })
  const d = await readDashboard(day,day,async options => { if (++tokens === 2) assert.equal(options?.forceRefresh,true); return getToken() })
  assert.equal(tokens,2)
  assert.equal(attempts,2)
  assert.equal(d.status,'refresh_failed')
  assert.equal(d.week[6].steps,0)
  assert.deepEqual(d.stepsAverage,{count:1,value:180})
  assert.ok(d.checkedAt)
  assert.ok(!JSON.stringify(d).includes('synthetic'))
})

test('disconnected reads skip provider, pagination cycles fail closed and all-failed check has no success time', async () => {
  const fetch = mock.method(globalThis,'fetch',async () => Response.json({data:[],next_token:'repeat'}))
  const disconnected = await readDashboard(day,day,async () => ({status:'not_connected'}))
  assert.equal(fetch.mock.callCount(),0)
  assert.equal(disconnected.checkedAt,null)
  const failed = await readDashboard(day,day,getToken)
  assert.equal(failed.status,'partial')
  assert.equal(failed.checkedAt,null)
  assert.equal(fetch.mock.callCount(),8)
})

test('historical range uses one provider window and preserves missing days and zero after pagination', async () => {
  let requests=0
  mock.method(globalThis,'fetch',async (url:URL)=>{
    requests++
    assert.equal(url.searchParams.get('start_date'),'2025-12-31')
    assert.equal(url.searchParams.get('end_date'),'2026-01-03')
    if(url.pathname.endsWith('/daily_sleep') && !url.searchParams.has('next_token'))
      return Response.json({data:[{day:'2025-12-31',score:79}],next_token:'next'})
    return Response.json({data:[{day,score:0}]})
  })
  const result=await readRecoveryRange('2025-12-31',day,day,getToken)
  assert.deepEqual(result.days.map(d=>d.sleepScore),[79,null,0])
  assert.equal(requests,5)
  for(const [start,end] of [['2025-12-01',day],[day,'2026-01-03'],[day,'2026-01-01'],['bad',day]])
    await assert.rejects(readRecoveryRange(start,end,day,getToken))
  assert.equal(requests,5)
})
