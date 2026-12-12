import { Activity, ArrowUpRight, BedDouble, Check, ChevronLeft, ChevronRight, Footprints, Heart, Moon, RefreshCw, Thermometer, Timer, Wind, Zap } from 'lucide-react'
import type { DashboardData } from '@/lib/oura-dashboard'
import { ConnectionStatus } from './connection-status'
import s from './health-dashboard.module.css'

const fmt = (n: number | null) => n === null ? '—' : n.toLocaleString('en-US')
function duration(seconds: number | null) {
  if (seconds === null) return '—'
  const minutes = Math.round(seconds / 60)
  if (seconds > 0 && minutes === 0) return '<1m'
  return minutes >= 60 ? Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm' : minutes + 'm'
}
function dateText(day: string, options: Intl.DateTimeFormatOptions) {
  return new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { ...options, timeZone: 'UTC' })
}
const dateLink = (day: string) => '/?date=' + day
const stageColors = ['#edb889', '#8ac5e6', '#a8a3ed', '#6282b9']
const stageNames = ['Awake', 'Light', 'REM', 'Deep']

function Ring({ value, label, color }: { value: number | null; label: string; color: string }) {
  return <section className={s.ringCard}><h2>{label}</h2><div className={s.ring} role="img"
    aria-label={label + ': ' + (value === null ? 'unavailable' : value + ' out of 100')}>
    <svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="44" fill="none" stroke="#294237" strokeWidth="6" />
      {value !== null && value > 0 && <circle cx="50" cy="50" r="44" fill="none" pathLength="100" stroke={color} strokeWidth="6" strokeLinecap="round" strokeDasharray={value + ' 100'} transform="rotate(-90 50 50)" />}</svg>
    <span><strong>{fmt(value)}</strong><small>/ 100</small></span></div></section>
}

function WeekChart({ data, kind }: { data: DashboardData; kind: 'steps' | 'total' }) {
  const max = Math.max(1, ...data.week.map(d => d[kind] ?? 0))
  const average = kind === 'steps' ? data.stepsAverage : data.caloriesAverage
  return <><div className={s.chart}>{data.week.map(d => {
    const value = d[kind]
    const breakdown = kind === 'total' && d.nonActive !== null && d.active !== null
    const label = d.date + ': ' + (value === null ? 'unavailable' : fmt(value) + (kind === 'steps' ? ' steps' : ' kcal')) +
      (kind === 'total' && value !== null ? breakdown ? ', active ' + d.active + ', non-active ' + d.nonActive : ', breakdown unavailable' : '') +
      (d.date === data.today ? ', partial day' : '')
    return <div key={d.date} role="img" title={label} aria-label={label} className={d.date === data.day ? s.selected : undefined}>
      <div className={s.track}>{value === null ? <small>—</small> : value === 0 ? <small>0</small> :
        <div className={s.column} style={{ height: (value / max * 100) + '%', background: kind === 'steps' ? undefined : breakdown ? 'var(--orange)' : '#87978e' }}>
          {breakdown && <i style={{ height: ((d.active ?? 0) / value * 100) + '%' }} />}</div>}</div>
      <small>{dateText(d.date, { weekday: 'narrow' })}</small></div>
  })}</div>
  <p className={s.average}>7-day average · <strong>{fmt(average.value)}</strong> {kind === 'steps' ? 'steps' : 'kcal'} / completed day</p>
  <small>{data.week[0].date} – {data.day} · {average.count} completed {average.count === 1 ? 'day' : 'days'} with data</small></>
}

export function HealthDashboard({ data: d, stunna, callback }: { data: DashboardData; stunna: boolean; callback?: string }) {
  const last = d.week[6]
  const stageTotal = d.stages.reduce<number>((a, n) => a + (n ?? 0), 0)
  const partialStages = d.stages.some(n => n === null)
  const metrics = [
    { name: 'Heart rate variability', icon: Activity, value: fmt(d.hrv), unit: 'ms' },
    { name: 'Resting HR', icon: Heart, value: fmt(d.resting), unit: 'bpm', note: 'Lowest during sleep' },
    { name: 'Sleep duration', icon: Moon, value: duration(d.duration) },
    { name: 'Respiratory rate', icon: Wind, value: fmt(d.breathing), unit: 'breaths/min' },
    { name: 'Temperature deviation', icon: Thermometer, value: (d.temperature !== null && d.temperature > 0 ? '+' : '') + fmt(d.temperature), unit: '°C' },
    { name: 'Sleep efficiency', icon: Timer, value: fmt(d.efficiency), unit: '%' },
  ]
  const needsConnect = ['refresh_failed', 'not_connected'].includes(d.status)
  const status = ({ ok: 'Connected', partial: 'Some Oura data unavailable', refresh_failed: 'Authorization needs attention', not_connected: 'Disconnected', storage_unavailable: 'Connection unavailable' } as Record<string, string>)[d.status]
  return <main className={s.shell}><div className={s.dashboard}>
    <header><div className={s.heading}><h1>Health dashboard</h1>{stunna && <a href="/app/performance">Performance</a>}{stunna && <a className={s.primary} href="/app">Open Stunna <ArrowUpRight size={15}/></a>}</div>
      <p className={s.status}><i />Oura · {status}</p>
      <div className={s.fresh}>{d.checkedAt && <>Last successful check {new Date(d.checkedAt).toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'short', timeStyle: 'short' })} CT · </>}
        <a href={dateLink(d.day)}><RefreshCw size={12}/> Refresh</a>
        {needsConnect && <> · <a href="/api/oura/authorize">{d.status === 'not_connected' ? 'Connect Oura' : 'Reconnect Oura'}</a></>}</div>
      {callback && <ConnectionStatus status={callback}/>}
      <nav className={s.date} aria-label="Measurement date"><a aria-label="Previous day" href={dateLink(d.previous)}><ChevronLeft/></a>
        <time dateTime={d.day}>{dateText(d.day, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</time>
        {d.day < d.today ? <a href={dateLink(d.next)} aria-label="Next day"><ChevronRight/></a> : <span aria-label="Next day unavailable"><ChevronRight/></span>}
        <a className={s.today} href="/">Today</a></nav></header>
    <div className={s.grid}><Ring label="Readiness" value={d.readiness} color="var(--lime)"/><Ring label="Sleep score" value={d.sleep} color="#8ac5e6"/></div>
    <div className={s.grid}>{metrics.map(({ name, value, unit, note, icon: Icon }) => <section className={s.metric} key={name}><Icon size={17}/><h2>{name}</h2><strong>{value} <small>{unit}</small></strong>{note && <small>{note}</small>}</section>)}</div>
    <section className={s.card}><h2><BedDouble/> Sleep stages</h2>
      {stageTotal > 0 && <div className={s.stack} aria-hidden="true">{d.stages.map((n,i) => n !== null && n > 0 && <i key={i} style={{ flex: n, background: stageColors[i] }}/>)}</div>}
      {partialStages && <small>{stageTotal ? 'Partial · reported stages only' : 'Stage breakdown unavailable'}</small>}
      <div className={s.legend}>{stageNames.map((name,i) => <div key={name}><small><b style={{ background: stageColors[i] }}/>{name}</small><strong>{duration(d.stages[i])}</strong></div>)}</div></section>
    <section className={s.card}><h2><Footprints/> Steps</h2><div className={s.big}>{fmt(last.steps)}</div>
      {d.day === d.today && <small>Today’s activity may be incomplete.</small>}<WeekChart kind="steps" data={d}/></section>
    <section className={s.card}><h2><Zap/> Total calories burned</h2><div className={s.big}>{fmt(last.total)} <small>kcal</small></div>
      <small>Estimated expenditure{d.day === d.today ? ' · partial day' : ''}</small>
      {last.nonActive !== null && last.total !== null && last.total > 0 && <div className={s.stack}><i style={{ flex: last.active ?? 0, background: 'var(--green)' }}/><i style={{ flex: last.nonActive, background: 'var(--orange)' }}/></div>}
      {last.nonActive === null && <p>Breakdown unavailable</p>}
      <div className={s.legend}><div><small><b style={{background:'var(--green)'}}/>Active</small><strong>{fmt(last.active)} kcal</strong></div><div><small><b style={{background:'var(--orange)'}}/>Calculated non-active</small><strong>{fmt(last.nonActive)} kcal</strong></div></div></section>
    <section className={s.card}><h2>Seven-day expenditure</h2><div className={s.legend}><small><b style={{ background: 'var(--green)' }}/>Active</small><small><b style={{ background: 'var(--orange)' }}/>Non-active</small></div>
      {d.week.some(day => day.total !== null && day.nonActive === null) && <small>Gray bars show totals with unavailable breakdowns.</small>}<WeekChart kind="total" data={d}/></section>
    {last.score !== null && <p className={s.secondary}><Check size={15}/> Activity score <strong>{last.score} / 100</strong></p>}
    <details className={s.card}><summary>Connection &amp; diagnostics</summary>
      <p>Oura · {status}</p><a href="/api/oura/authorize">{needsConnect ? 'Connect Oura' : 'Reconnect Oura'}</a>
      {d.checks.map(c => <p key={c.name}>{c.name} · {c.status === 200 ? 'Available' : c.status ? 'Unavailable (' + c.status + ')' : 'Unchecked'}</p>)}
      <p>Missing measurements appear as —.</p><a href="/auth/logout">Sign out</a></details>
  </div></main>
}
