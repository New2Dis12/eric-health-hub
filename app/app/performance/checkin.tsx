'use client'

import { useEffect, useState } from 'react'
import { displayValue, type Command, type Review } from '@/lib/training/checkin-prototype'
import s from './checkin.module.css'

const key = 'stunna.local.checkin.ref'
type Mode = Extract<Command, { op: 'approve' }>['scenario']
export function Checkin({
  today,
  exchange,
}: {
  today: string
  exchange: (command: Command) => Promise<Review | null>
}) {
  const [date, setDate] = useState(today)
  const [waist, setWaist] = useState('')
  const [draft, setDraft] = useState<Review | null>(null)
  const [busy, setBusy] = useState(true)
  const [message, setMessage] = useState('')
  const [mode, setMode] = useState<Mode>('complete')
  const [choice, setChoice] = useState<number>()
  const [solo, setSolo] = useState(false)
  const matches = draft?.matches
  const chosen = matches?.length === 1 ? matches[0] : matches?.find((x) => x.at === choice)
  const time = (at: number) =>
    new Date(at).toLocaleTimeString('en-US', {
      timeZone: draft?.zone,
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      fractionalSecondDigits: 3,
      timeZoneName: 'short',
    })
  const unavailable = 'Check-in unavailable or expired. Retry from this page.'

  useEffect(() => {
    let active = true
    async function restore() {
      try {
        const ref = sessionStorage.getItem(key)
        if (!ref) return
        const result = await exchange({ op: 'read', ref })
        if (!active) return
        if (!result) {
          sessionStorage.removeItem(key)
          setMessage(unavailable)
          return
        }
        setDate(result.date)
        setWaist(String(result.waist))
        setDraft(result)
      } catch {
        if (active) setMessage(unavailable)
      } finally {
        if (active) setBusy(false)
      }
    }
    void restore()
    return () => {
      active = false
    }
  }, [exchange])
  useEffect(() => {
    if (!draft) return
    const timer = setTimeout(
      () => {
        setDraft(null)
        setMessage(unavailable)
      },
      Math.max(0, draft.expires - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [draft])

  async function run(cmd: Command, waistOnly = false) {
    if (busy) return
    setBusy(true)
    setMessage('')
    setChoice(undefined)
    setSolo(false)
    try {
      let result = await exchange(cmd)
      if (cmd.op === 'cancel') {
        sessionStorage.removeItem(key)
        setDraft(null)
        if (waistOnly) setSolo(true)
        return
      }
      if (cmd.op === 'approve' || cmd.op === 'deny') result = await exchange({ op: 'read', ref: cmd.ref })
      if (!result) throw Error()
      sessionStorage.setItem(key, result.ref)
      setDraft(result)
    } catch {
      setDraft(null)
      setMessage(unavailable)
    } finally {
      setBusy(false)
    }
  }
  const begin = () => run({ op: 'begin', date, waist: Number(waist) })
  const valid = Number(waist) > 0 && Number(waist) <= 200 && !!date && date <= today
  return (
    <section className={s.box} aria-label="Body check-in">
      <span className={s.tag}>Local prototype · Sample data</span>
      <h2>Body check-in</h2>
      <p>Nothing is saved. Use test values only.</p>
      <fieldset disabled={busy}>
        {!draft && !solo && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void begin()
            }}
          >
            <div className={s.inputs}>
              <label>
                Waist (in)
                <input
                  type="number"
                  inputMode="decimal"
                  min="0.01"
                  max="200"
                  step="any"
                  required
                  placeholder="Inches"
                  value={waist}
                  onChange={(e) => setWaist(e.target.value)}
                />
              </label>
              <label>
                Check-in date
                <input
                  type="date"
                  max={today}
                  required
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
            </div>
            <button className={s.primary} disabled={!valid}>
              Find weigh-in
            </button>
            <button type="button" disabled={!valid} onClick={() => setSolo(true)}>
              Review waist only
            </button>
          </form>
        )}
        {(draft || solo) && (
          <p>
            {date} · Waist {waist} in
          </p>
        )}
        {solo && (
          <>
            <h3>Waist-only review</h3>
            <button onClick={() => setSolo(false)}>Back to check-in</button>
          </>
        )}
        {draft && (
          <>
            {!draft.denied && !matches && (
              <>
                <h3>Simulate iPhone approval</h3>
                <label>
                  Shortcut example
                  <select value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
                    <option value="complete">Single weigh-in</option>
                    <option value="multiple">Two weigh-ins</option>
                    <option value="partial">Missing lean mass</option>
                    <option value="empty">No matching weight</option>
                    <option value="conflict">Conflicting weights</option>
                  </select>
                </label>
                <button
                  className={s.primary}
                  onClick={() => run({ op: 'approve', ref: draft.ref, approved: true, scenario: mode })}
                >
                  Allow simulated return
                </button>
                <button onClick={() => run({ op: 'deny', ref: draft.ref })}>Deny</button>
              </>
            )}
            <div role="status">
              {draft.denied && 'Access declined. Your waist entry is still here.'}
              {matches?.length === 0 && 'No Weight Gurus reading on this date.'}
              {matches && matches.length > 1 && (
                <>
                  <h3>Choose a weigh-in</h3>
                  {matches.map((x) => (
                    <button key={x.at} aria-pressed={x === chosen} onClick={() => setChoice(x.at)}>
                      {time(x.at)} · {displayValue(x.weight)}
                    </button>
                  ))}
                </>
              )}
              {chosen && !chosen.weight && 'Conflicting weights at this time. No match selected.'}
              {chosen?.weight && (
                <>
                  <h3>Weight Gurus · {time(chosen.at)}</h3>
                  <dl>
                    {[
                      ['Weight', displayValue(chosen.weight)],
                      ['Body fat', displayValue(chosen.fat)],
                      ['BMI', displayValue(chosen.bmi)],
                      ['Lean body mass', displayValue(chosen.lean)],
                    ].map(([name, value]) => (
                      <div key={name}>
                        <dt>{name}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                </>
              )}
            </div>
            {(matches || draft.denied) && <button onClick={begin}>Retry</button>}
            <button onClick={() => run({ op: 'cancel', ref: draft.ref }, true)}>Review waist only</button>
            <button onClick={() => run({ op: 'cancel', ref: draft.ref })}>Cancel</button>
          </>
        )}
        {message && <p role="alert">{message}</p>}
      </fieldset>
    </section>
  )
}
