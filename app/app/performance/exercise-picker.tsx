'use client'
import { useRef, useState } from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'
import s from './performance.module.css'

export function ExercisePicker({
  options,
  selected,
  range,
}: {
  options: { key: string; name: string }[]
  selected?: string
  range: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const toggle = useRef<HTMLButtonElement>(null)
  const results = options.filter((o) => o.name.toLowerCase().includes(query.trim().toLowerCase()))
  function close() {
    setQuery('')
    setOpen(false)
    toggle.current?.focus()
  }
  return (
    <div
      className={s.picker}
      onKeyDown={(event) => {
        if (event.key === 'Escape') close()
      }}
    >
      <button
        type="button"
        ref={toggle}
        aria-expanded={open}
        aria-controls="exercise-list"
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span>{options.find((o) => o.key === selected)?.name ?? 'Choose exercise'}</span>
        <span className={s.chevron} aria-hidden>
          <ChevronDown size={20} />
        </span>
      </button>
      <div id="exercise-list" className={s.menu} hidden={!open}>
        {open && (
          <label>
            <Search size={18} aria-hidden />
            <input
              autoFocus
              type="search"
              aria-label="Search exercises"
              placeholder="Search exercises"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        )}
        <nav aria-label="Exercises">
          {results.map((o) => (
            <a
              key={o.key}
              href={'?' + new URLSearchParams({ view: 'strength', exercise: o.key, range })}
              aria-current={selected === o.key ? 'page' : undefined}
            >
              {o.name}
              {selected === o.key && <Check size={18} aria-hidden />}
            </a>
          ))}
          {!results.length && <p role="status">No matching exercises.</p>}
        </nav>
      </div>
    </div>
  )
}
