// Loaded only by the synthetic browser test's local Next server. All upstream IO is intercepted.
const fs = require('node:fs')
const dayOffset = (day, offset) => new Date(Date.parse(day) + offset * 86400000).toISOString().slice(0, 10)
globalThis.fetch = async (input, init) => {
  const url = new URL(input.url ?? input)
  const mode = fs.readFileSync(process.env.DASHBOARD_FIXTURE_MODE, 'utf8')
  if (url.hostname === 'redis.invalid') {
    const cmd = JSON.parse(init?.body ?? await input.text())
    const result = mode === 'disconnected' ? null : JSON.stringify({accessToken:'synthetic-access',refreshToken:null,expiresAt:Date.now()+3600000,updatedAt:1})
    return Response.json(Array.isArray(cmd[0]) ? cmd.map(() => ({result})) : {result})
  }
  if (url.hostname !== 'api.ouraring.com') throw Error('Unexpected synthetic fixture request')
  const day = dayOffset(url.searchParams.get('end_date'), -1)
  const partial = mode === 'partial'
  const doc = {
    daily_readiness: [{day,score:86,temperature_deviation:0.2}],
    daily_sleep: partial ? [] : [{day,score:91}],
    sleep: [{day,type:'long_sleep',average_hrv:62,lowest_heart_rate:48,total_sleep_duration:26400,
      average_breath:partial ? null : 14.5,efficiency:93,awake_time:1500,light_sleep_duration:14400,rem_sleep_duration:partial ? null : 6600,deep_sleep_duration:5400}],
    daily_activity: [4,7,5,8,6,7,9].flatMap((v,i) => partial && i % 3 === 0 ? [] : [{
      day:dayOffset(day,i-6),steps:v*1042,active_calories:100*v,total_calories:1500+v*124,score:89,
    }]),
  }
  return Response.json({data:doc[url.pathname.split('/').pop()]})
}
