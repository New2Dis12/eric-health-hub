import type { Segment } from './context-models'
import type { SessionSnapshot } from './session'

// Do not infer an executable dose from free text. Keep explicitly physical
// untimed work (including transitions) distinct from equipment/travel cues.
function physical(label: string) {
  // Device commands can mention a sport without prescribing it.
  if (/^(?:start|stop|open|select|save)\b.*\b(?:recording|activity|watch|gps)\b/i.test(label)) return false
  return /\b(?:walk|jog|carry|crawl|drag|march|shuffle|push|pull|ski|cycle|hike|jump|vault|drill|sprint|pedal|stretch|climb|shuttle|lunge|burpees?|reps?|recover|rest|plank|squats?|pushups?|run|ride|row|swim|spin|mobility|warm[ -]?up|cool[ -]?down)\b|\d+\s*(?:m|km|mi|sec|min)\b/i.test(
    label,
  )
}
function logistics(label: string) {
  return (
    /\b(?:acquire|obtain|wait for|check|connect|start|stop|set[ -]?up|adjust|prepare|move|go|head|transition|switch|change|technique|focus|keep|remember)\b/i.test(
      label,
    ) &&
    /\b(?:gps|signal|watch|device|recording|garmin|location|equipment|seat|machine|outside|inside|outdoors|indoors|to|technique|posture|your)\b/i.test(
      label,
    )
  )
}

function undosed(s: Segment) {
  return s.durationSeconds == null && !s.targets?.some((t) => t.range) && !s.strength && !s.rpe
}

// Legacy snapshots must remain byte-for-byte intact. Ambiguous transitions
// still prevent single-sport classification.
export function instructionOnly(s: Segment) {
  return typeof s.label === 'string' && undosed(s) && !physical(s.label) && logistics(s.label)
}

export const supersetGuidance = 'Matching numbered exercise labels need confirmed grouping. Supply supersetPositions on the first member with consecutive one-based positions, or clarify independent exercises by removing the pairing labels.'

// This is a publication check only. Never derive or repair membership on read.
function missingPair(exercises: SessionSnapshot['exercises']) {
  const members = new Map<number, number>()
  exercises.forEach((exercise, index) => {
    exercise.supersetPositions?.forEach(position => members.set(position, index))
  })
  const labels = exercises.map(e => /^([a-z])([1-9]\d?)(?:[.):]|\s+-)?(?:\s+|$)/i.exec(e.name.trim()))
  return labels.some((label, index) => {
    const next = labels[index + 1]
    if (!label || !next || label[1].toUpperCase() !== next[1].toUpperCase() ||
        Number(next[2]) !== Number(label[2]) + 1) return false
    return !members.has(index + 1) || members.get(index + 1) !== members.get(index + 2)
  })
}

export function publishingProblem(exercises: SessionSnapshot['exercises']) {
  if (missingPair(exercises)) return supersetGuidance
  for (const e of exercises) {
    const steps = [...(e.warmups ?? []), ...(e.intervalBlocks ?? []).flatMap((b) => b.segments)]
    if (
      steps.some((s) => (undosed(s) || logistics(s.label)) && !physical(s.label)) ||
      (!steps.length && logistics(e.name) && !physical(e.name)) ||
      (!steps.length &&
        !e.sets &&
        !e.workingSets &&
        !e.reps &&
        !e.repsRange &&
        !e.target &&
        !e.targets?.some((t) => t.range) &&
        !e.durationSeconds &&
        !e.rpe &&
        !physical(e.name))
    )
      return 'Specify executable work or move guidance to exercise notes. Keep physical transitions, warmups and recovery as prescribed steps.'
  }
}
