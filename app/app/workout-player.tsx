"use client";
import { workingSetLabel } from "@/lib/training/workout-summary";
import { withoutRpe, hasNumericTarget, enablesColumn, steadyMetrics, formattedTarget, showRange } from "./cardio-target";
import { CardioPhaseTable } from "./cardio-phase-table";
import { intent } from "@/lib/training/cardio/context";
import { standaloneCardio } from "@/lib/training/standalone-cardio";
import { RecoveryFit } from "./recovery-fit";
import { localTrainingDate } from "@/lib/training/context-models";
import { WorkoutSourceResults } from "./workout-source-results";
import { type CSSProperties, createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { WorkoutSession } from "@/lib/training/session";
import type {
  LogInput,
  LogEntry,
  SessionResults,
} from "@/lib/training/logging-models";
import type { MetricTarget, Segment } from "@/lib/training/context-models";
import {
  loadPlayerResults,
  savePlayerItem,
  PlayerError,
  proposedReps,
  strengthExercise,
  rpeOptions,
  validateStrengthDraft,
  completionSummary,
  workingCount,
  completePlayerWorkout,
} from "@/lib/training/player-client";
import { mobilityRows } from '@/lib/training/mobility-bouts'
import { durationClock as elapsed, durationWords, instructionDurations } from '@/lib/training/duration';
import styles from "./player.module.css";

type Item = LogInput["item"];
type Save = (
  item: Item,
  revision: number,
  command: React.MutableRefObject<unknown>,
) => Promise<void>;
const optionalNumber = (value: string) => (value === "" ? null : Number(value));
type ActualLoad = NonNullable<Extract<Item, { kind: "strength_set" }>["actual"]["load"]>;
const loadBases: readonly ActualLoad["basis"][] = ["total", "per_hand", "added", "bodyweight"];
const showLoad = (load: { value: number; unit: string }) =>
  load.unit === "lb" ? String(load.value) : `${load.value} ${load.unit}`;

type DraftAction = {label:string; submit:()=>Promise<string | undefined>; reveal:()=>void}
const Drafts = createContext<Map<string,DraftAction> | null>(null)
function useDraftAction(key:string, dirty:boolean, action:DraftAction) {
  const registry=useContext(Drafts)
  useLayoutEffect(()=>{
    if (dirty) registry?.set(key,action)
    return ()=>{ registry?.delete(key) }
  })
}

function RpeInput({ label, value, onChange, disabled, required }: {
  label: string; value: string; onChange: (value: string) => void; disabled?: boolean; required?: boolean;
}) {
  return <label>{label}{required && " · Required to finish"}
    <select value={value} required={required} aria-describedby={required && !value ? "session-effort-help" : undefined}
      disabled={disabled} onChange={event => onChange(event.target.value)}>
      <option value="">Not entered</option>
      {value && !rpeOptions.includes(value) && <option value={value}>Saved {value}</option>}
      {rpeOptions.map(option => <option key={option}>{option}</option>)}
    </select>
  </label>;
}

function SetRow({
  occurrence,
  exerciseName,
  ordinal,
  prescriptionLabel, extra, outside,
  reps,
  target,
  basis,
  expanded,
  onExpand,
  onCollapse,
  saved,
  disabled,
  busy,
  resultsUnavailable,
  save,
  changed,
}: {
  occurrence: string;
  exerciseName: string;
  ordinal: number;
  prescriptionLabel?: string; extra?: boolean; outside?: boolean;
  reps: number | null;
  target: { value: number; unit: string } | null;
  basis?: string;
  expanded: boolean;
  onExpand: () => void;
  onCollapse: () => void;
  saved?: LogEntry;
  disabled: boolean;
  busy: boolean;
  resultsUnavailable: boolean;
  save: Save;
  changed: (key: string, dirty: boolean) => void;
}) {
  const actual =
    saved?.kind === "strength_set" && "reps" in saved.value
      ? saved.value
      : undefined;
  const plannedLoad = target && (target.unit === "kg" || target.unit === "lb") ? target : null;
  const validBasis = loadBases.find((option) => option === basis);
  const proposedLoad = plannedLoad?.unit === "lb" && validBasis ? { ...plannedLoad, basis: validBasis } : null;
  const defaultLoad = saved ? actual?.load : proposedLoad;
  const exceptionalBasis = actual?.load && actual.load.basis !== (validBasis ?? "total")
    ? actual.load.basis.replaceAll("_", " ") : null;
  const fromSaved = (): { reps: string; load: string; unit: ActualLoad["unit"]; basis: ActualLoad["basis"]; rpe: string } => ({
    reps:
      actual?.reps == null
        ? saved
          ? ""
          : String(reps ?? "")
        : String(actual.reps),
    load: defaultLoad ? String(defaultLoad.value) : "",
    unit: actual?.load?.unit ?? "lb",
    basis: actual?.load?.basis ?? validBasis ?? "total",
    rpe: actual?.rpe == null ? "" : String(actual.rpe),
  });
  const [draft, setDraft] = useState(fromSaved);
  const [dirty, setDirty] = useState(false);
  const [writeConflict, setWriteConflict] = useState(false);
  const revision = saved?.revision ?? 0;
  const [draftRevision, setDraftRevision] = useState(revision);
  const conflict = writeConflict || (dirty && draftRevision !== revision);
  const [status, setStatus] = useState(
    saved ? "Saved · Logged" : "",
  );
  const pending = useRef<unknown>(null);
  const edited=useRef(new Set<string>());
  const key = `${occurrence}:${ordinal}`;
  useEffect(() => {
    if (!dirty) {
      setDraft(fromSaved());
      setStatus(
        saved ? "Saved · Logged" : "",
      );
    }
  }, [saved, dirty]);
  function update(field: "reps" | "load" | "rpe", value: string) {
    edited.current.add(field);
    if (!dirty) setDraftRevision(revision);
    setDraft((d) => ({ ...d, [field]: value }));
    setDirty(true);
    changed(key, true);
    pending.current = null;
    setStatus("Unsaved");
  }
  function discard() {
    edited.current.clear();
    pending.current = null;
    setWriteConflict(false);
    setDirty(false);
    setDraft(fromSaved());
    setStatus(saved ? "Saved · Logged" : "");
    changed(key, false);
    onCollapse();
  }
  async function submit(automatic=false):Promise<string|undefined> {
    if (disabled || (!automatic && busy) || resultsUnavailable) return "Saved results unavailable";
    if (outside) return "Restore the removed set or cancel this draft";
    const values={...draft};
    if (automatic && !saved && !pending.current) {
      if (!edited.current.has("reps")) values.reps="";
      if (!edited.current.has("load")) values.load="";
    }
    // An already-sent command may be replayed byte-for-byte. A new command
    // cannot use a revision the user has not accepted for this draft.
    if (conflict && !pending.current) return "Review changed server values";
    if (!pending.current && values.reps === "" && values.load === "" && values.rpe === "") {
      setStatus("Use Edit to enter a value before logging.");
      onExpand();
      return "Enter reps, load or RPE, or cancel this set";
    }
    if (!pending.current) {
      const validationError = validateStrengthDraft(draft.reps, draft.load);
      if (validationError) {
        setStatus(validationError);
        onExpand();
        return validationError;
      }
    }
    const baseRevision = dirty ? draftRevision : revision;
    setDraftRevision(baseRevision);
    setDirty(true);
    changed(key, true);
    setStatus("Saving…");
    try {
      await save(
        {
          kind: "strength_set",
          occurrenceId: occurrence,
          setOrdinal: ordinal,
          actual: {
            reps: optionalNumber(values.reps),
            load:
              values.load === ""
                ? null
                : {
                    value: Number(values.load),
                    unit: values.unit,
                    basis: values.basis,
                  },
            ...(values.rpe && (edited.current.has("rpe") || actual?.rpeScale) ? {rpeScale:"lifting-rpe-rir" as const} : {}),
            ...(actual?.rir != null && !edited.current.has("rpe") ? {rir:actual.rir} : {}),
            rpe: optionalNumber(values.rpe),
            source: "user_reported",
          },
        },
        baseRevision,
        pending,
      );
      edited.current.clear();
      setDirty(false);
      changed(key, false);
      pending.current = null;
      setWriteConflict(false);
      setStatus("Saved · Logged");
      onCollapse();
    } catch (e) {
      if (e instanceof PlayerError && e.kind === "conflict") {
        setWriteConflict(true);
        onExpand();
      }
      setStatus(
        e instanceof PlayerError && e.kind === "conflict"
          ? "Conflict — draft retained. Review the current server values before retrying."
          : e instanceof PlayerError && e.kind === "access"
            ? "Access unavailable. Sign in and reopen this workout."
            : "Failed — retry safely",
      );
      setDirty(true);
      changed(key, true);
      return "Set save unverified. Review the draft and retry.";
    }
  }
  useDraftAction(key,dirty,{label:exerciseName+" · set "+ordinal,submit:()=>submit(true),reveal:()=>{
    onExpand();
    if(typeof requestAnimationFrame!=="undefined") requestAnimationFrame(()=>document.getElementById("field-"+key)?.querySelector("input")?.focus());
  }})
  return (
    <fieldset id={"field-"+key} className={styles.set} disabled={disabled || busy} aria-label={`Set ${ordinal}`}>
      <div className={styles.strengthRow}>
        {saved ? (
          <span className={styles.checked} role="img" aria-label="Logged">✓</span>
        ) : disabled ? (
          <span aria-label="Read only">—</span>
        ) : (
          <button
            className={styles.logBubble}
            type="button"
            aria-label={`${pending.current ? "Retry Log Set" : "Log Set"} ${ordinal}`}
            disabled={conflict && !pending.current}
            onClick={()=>submit()}
          ><span aria-hidden="true" /></button>
        )}
        <span>{ordinal}</span>
        <span>{saved ? (actual?.load ? `${showLoad(actual.load)}${exceptionalBasis ? ` (${exceptionalBasis})` : ""}` : "—") :
          dirty ? (draft.load === "" ? "—" : showLoad({ value: Number(draft.load), unit: draft.unit })) :
          (plannedLoad ? `${showLoad(plannedLoad)}${proposedLoad ? "" : " target only"}` : "—")}</span>
        <span>{(saved ? actual?.reps : dirty ? optionalNumber(draft.reps) : reps) ?? "—"}</span>
        {disabled ? <span>—</span> : (
          <button type="button" className={styles.editSet} aria-expanded={expanded} onClick={onExpand}>Edit</button>
        )}
      </div>
      {extra && <small>Extra set</small>}
      {disabled && !saved && <small>Unrecorded</small>}
      {outside && <small role="alert">Set removed elsewhere. Restore it or cancel this draft.</small>}
      {prescriptionLabel && <small>Prescribed · {prescriptionLabel}</small>}
      {saved && actual?.rpe != null && <small>Actual RPE {actual.rpe}</small>}
      {expanded && !disabled && (
        <div className={styles.editor}>
          <div className={styles.fields}>
            <label>
              Reps
              <input
                inputMode="numeric"
                type="number"
                min="0"
                max="500"
                step="1"
                value={draft.reps}
                onChange={(e) => update("reps", e.target.value)}
              />
            </label>
            <label>
              {`Load (${draft.unit})`}
              <input
                inputMode="decimal"
                type="number"
                min="0"
                max="2000"
                step="any"
                value={draft.load}
                onChange={(e) => update("load", e.target.value)}
              />
            </label>
            <small>Set lifting RPE: 10 means no reps in reserve, 8 means two.</small>
            <RpeInput label="Actual RPE (optional)" value={draft.rpe} onChange={value => update("rpe", value)} />
          </div>
          {conflict && !resultsUnavailable && (
            <DraftConflict
              keep={() => {
                pending.current = null;
                setWriteConflict(false);
                setDraftRevision(revision);
                setStatus("Unsaved · ready to save against the current value");
              }}
              discard={discard}
            />
          )}
          <button type="button" disabled={resultsUnavailable || (conflict && !pending.current)} onClick={()=>submit()}>
            {pending.current ? "Retry previous save" : "Save"}
          </button>{" "}
          <button type="button" onClick={discard}>Cancel</button>
        </div>
      )}
      <small role="status" className={styles.setStatus}>
        {conflict && resultsUnavailable
          ? "Conflict — draft retained. Retry read to load current server values."
          : conflict && !expanded ? "Conflict · open Edit to resolve" : status}
      </small>
    </fieldset>
  );
}
function DraftConflict({ keep, discard }: { keep: () => void; discard: () => void }) {
  return (
    <div>
      <p role="status">Conflict — the saved value changed. Review it before saving your draft.</p>
      <button type="button" onClick={keep}>Keep my draft</button>
      <button type="button" onClick={discard}>Use server value</button>
    </div>
  );
}
function Note({
  title,
  initial,
  revision,
  item,
  disabled,
  busy,
  save,
  changed,
  identity,
  fieldLabel,
  reveal,
}: {
  title: string;
  initial: string;
  revision: number;
  item:
    { kind: "exercise_note"; occurrenceId: string } | { kind: "workout_note" };
  disabled: boolean;
  busy: boolean;
  save: Save;
  changed: (key: string, dirty: boolean) => void;
  identity: string;
  fieldLabel:string;
  reveal:()=>void;
}) {
  const [draft, setDraft] = useState(initial),
    [dirty, setDirty] = useState(false),
    [status, setStatus] = useState("Saved");
  const pending = useRef<unknown>(null);
  // The legacy observation command can change overall notes without a
  // workout-note entry revision. Compare the authoritative text as well.
  const [base, setBase] = useState({ revision, text: initial });
  const conflict = dirty && (base.revision !== revision || base.text !== initial);
  useEffect(() => {
    if (!dirty) setDraft(initial);
  }, [initial, dirty]);
  async function submit():Promise<string|undefined> {
    if (conflict && !pending.current) return "Review changed server notes";
    if (!pending.current && (draft===initial || (!initial && !draft.trim()))) {
      setDirty(false); changed(identity,false); setStatus("Saved"); return;
    }
    const draftBase = dirty ? base : { revision, text: initial };
    setBase(draftBase);
    setDirty(true);
    changed(identity, true);
    setStatus("Saving…");
    try {
      await save({ ...item, notes: draft }, draftBase.revision, pending);
      pending.current = null;
      setDirty(false);
      changed(identity, false);
      setStatus("Saved");
    } catch (e) {
      setDirty(true);
      changed(identity, true);
      setStatus(
        e instanceof PlayerError && e.kind === "conflict"
          ? "Conflict — server notes refreshed. Draft retained. Review and retry."
          : e instanceof PlayerError && e.kind === "access"
            ? "Access unavailable. Sign in and reopen."
            : "Failed — retry safely",
      );
      return "Notes save unverified. Review the draft and retry.";
    }
  }
  useDraftAction(identity,dirty,{label:fieldLabel,submit,reveal})
  return (
    <fieldset id={'field-'+identity} className={styles.note} disabled={disabled || busy}>
      <label>
        {title}
        <textarea
          maxLength={4000}
          rows={3}
          value={draft}
          onChange={(e) => {
            if (!dirty) setBase({ revision, text: initial });
            setDraft(e.target.value);
            setDirty(true);
            changed(identity, true);
            pending.current = null;
            setStatus("Unsaved");
          }}
        />
      </label>
      {dirty && (conflict || initial !== draft) && (
        <p>Current server notes: {initial || "Empty"}</p>
      )}
      {conflict && (
        <DraftConflict
          keep={() => {
            pending.current = null;
            setBase({ revision, text: initial });
            setStatus("Unsaved · ready to save against the current value");
          }}
          discard={() => {
            pending.current = null;
            setDirty(false);
            changed(identity, false);
            setStatus("Saved");
          }}
        />
      )}
      <button type="button" disabled={conflict && !pending.current} onClick={() => void submit()}>
        {conflict && pending.current ? "Retry previous save" : "Save Notes"}
      </button>
      <p role="status">{status}</p>
    </fieldset>
  );
}
type CardioRow = { label: string; duration: number | null; targets: MetricTarget[] };
const cardioKinds = ["run", "bike", "row", "ski", "swim"];
const cardioColumns = {
  run: [["speed", "Speed", 1], ["pace", "Pace", 1], ["incline", "Incline", .8]],
  bike: [["power", "Output", 58], ["cycling_cadence", "RPM", 34], ["resistance", "Resistance", 68]],
  row: [["distance", "Distance", 56], ["stroke_rate", "SPM", 41], ["rowing_split", "Split /500m", 64]],
  other: [],
} as const;

function cardioLayout(kind: string, rows: CardioRow[], segments: Segment[]) {
  const sports = new Set(segments.map(({ modality }) => modality).filter(modality => cardioKinds.includes(modality)));
  if (sports.size > 1) return "other";
  const [sport] = sports;
  if (sport) return sport === "run" || sport === "bike" || sport === "row" ? sport : "other";
  if (kind === "run" || kind === "bike" || kind === "row") return kind;
  if (kind !== "other") return "other";
  const metrics = rows.flatMap(({ targets }) => targets.map(({ metric }) => metric));
  if (metrics.includes("rowing_split") || metrics.includes("stroke_rate")) return "row";
  if (metrics.includes("cycling_cadence") || metrics.includes("resistance")) return "bike";
  if (metrics.includes("incline")) return "run";
  return "other";
}

function CardioRows({ rows, clockStart, intervals, layout }: {
  rows: CardioRow[]; clockStart: number | null; intervals: boolean; layout: keyof typeof cardioColumns;
}) {
  let clock = clockStart;
  const numeric = rows.flatMap(row => row.targets.filter(hasNumericTarget));
  const definitions = cardioColumns[layout];
  const columns: {metric: MetricTarget["metric"] | "other"; label: string; weight: number}[] =
    definitions.filter(([metric]) => numeric.some(t => t.metric === metric && enablesColumn(t)))
      .map(([metric, label, weight]) => ({metric, label, weight}));
  const extra = (target: MetricTarget) => !definitions.some(([metric]) => target.metric === metric);
  const [time, segment] = layout === "bike" ? [61, 64] : layout === "row" ? [56, 68] : [1.1, 1.2];
  if (numeric.some(extra)) columns.push({metric:"other", label:"Target", weight:segment});
  const mphHeader = numeric.filter(t => t.metric === "speed").every(t => t.unit === "mph");
  const tracks = [time, segment, ...columns.map(c => c.weight)].map(w => `minmax(0, ${w}fr)`).join(" ");
  return (
    <div role="table" aria-label="Prescribed cardio" data-cardio={layout}
      style={{"--cardio-columns": tracks} as CSSProperties}>
      <div className={styles.cardioRow} role="row">
        <span role="columnheader">Time</span>
        <span role="columnheader">Segment</span>
        {columns.map(({label: column}) => column === "Speed" && mphHeader ? (
          <span role="columnheader" aria-label="Speed (mph)" key={column}>
            Speed<span className={styles.cardioUnit}>{" (mph)"}</span>
          </span>
        ) : <span role="columnheader" key={column}>{column}</span>)}
      </div>
      {rows.map(({ label, duration, targets }, index) => {
        const start: number | null = clock;
        const end: number | null = start === null || duration === null ? null : start + duration;
        const range = intervals && start !== null && end !== null;
        const time = duration === null ? "" : range ? `${elapsed(start)}–${elapsed(end)}` : elapsed(duration);
        clock = end;
        return (
          <div className={styles.cardioRow} role="row" key={index}>
            <span role="cell" className={styles.clock} aria-label={time ? `${range ? "Planned elapsed range" : "Prescribed segment duration"} ${time}` : undefined}>{time}</span>
            <span role="cell">{layout === "other" ? label : withoutRpe(label)}</span>
            {columns.map(({metric}) => <span role="cell" key={metric}>{targets
              .filter(t => hasNumericTarget(t) && (metric === "other" ? extra(t) : t.metric === metric))
              .map(t => metric === "other" ? t.metric.replaceAll("_", " ") + " " + formattedTarget(t)
                : formattedTarget(t, metric === "speed" && mphHeader || ["cycling_cadence","stroke_rate","rowing_split"].includes(metric)))
              .join(" · ")}</span>)}
          </div>
        );
      })}
    </div>
  );
}

function segmentRow(segment: Segment, label = segment.label): CardioRow {
  return { label, duration: segment.durationSeconds, targets: segment.targets };
}
// Only explicit pinned cardio modalities/targets imply pending device evidence.
// Duration, warmups and interval structure alone also describe strength work.
export function hasCardioExercise(workout: WorkoutSession): boolean {
  const snapshot = workout.snapshot;
  if (!snapshot) return false;
  if (cardioKinds.includes(snapshot.kind)) return true;
  return snapshot.exercises.some((exercise) => {
    const segments = [
      ...(exercise.warmups ?? []),
      ...(exercise.intervalBlocks ?? []).flatMap((block) => block.segments),
    ];
    if (segments.some((segment) => cardioKinds.includes(segment.modality))) return true;
    if (strengthExercise(snapshot.kind, exercise)) return false;
    if (exercise.target && (exercise.target.unit === "mph" || exercise.target.unit === "km/h")) return true;
    return (exercise.targets ?? []).some((target) =>
      ["speed", "pace", "distance", "power", "rowing_split", "stroke_rate",
        "cycling_cadence", "incline", "resistance"].includes(target.metric));
  });
}

function SetControls({id,name,count,planned,logged,dirty,revision,busy,save,changed,reveal}:{
  id:string; name:string; planned:number; count:number; logged:LogEntry[]; dirty:boolean;
  revision:number; busy:boolean; save:Save;
  changed:(key:string,value:boolean)=>void; reveal:()=>void;
}) {
  const pending=useRef<unknown>(null)
  const [retry,setRetry]=useState<number|null>(null)
  const [message,setMessage]=useState("")
  const key="count:"+id
  const blocked=count===1 ? "Keep at least one set." :
    logged.some(e=>e.set_ordinal===count) ? "The last set is saved." :
    dirty ? "Save or cancel the last draft before removing it." : ""
  useDraftAction(key,retry!==null,{label:name,submit:async()=>"Retry the set change first.",reveal})
  async function adjust(next:number) {
    setMessage("")
    try {
      await save({kind:"set_count",occurrenceId:id,count:next},revision,pending)
      pending.current=null
      changed(key,false)
      setRetry(null)
    } catch(e) {
      const conflict=e instanceof PlayerError && e.kind==="conflict"
      setMessage(conflict ? "Session changed. Review the current sets." : "Set change unverified. Retry before continuing.")
      setRetry(conflict ? null : next)
      changed(key,!conflict)
    }
  }
  return <div className={styles.adjust} role="group" aria-label={name+" working sets"}>
      {retry!==null ? <button type="button" disabled={busy} onClick={()=>void adjust(retry)}>Retry set change</button> :
        <div className={styles.adjustButtons}>
          <button type="button" aria-label={"Remove set from "+name} disabled={busy||!!blocked}
            onClick={()=>void adjust(count-1)}>− Set</button>
          <button type="button" aria-label={(count<planned?"Restore set to ":"Add set to ")+name}
            disabled={busy||count>=50} onClick={()=>void adjust(count+1)}>{count<planned?"+ Restore":"+ Set"}</button>
        </div>}
      {blocked && <small>{blocked}</small>}
      {count>=50 && <small>Maximum 50 working sets.</small>}
      {message && <p role="alert">{message}</p>}
  </div>
}

function MobilityCheck({row,save,busy,disabled,changed}:{
  row:ReturnType<typeof mobilityRows>[number];save?:Save;busy:boolean;disabled:boolean;
  changed?:(key:string,dirty:boolean)=>void
}) {
  const pending=useRef<unknown>(null)
  const [message,setMessage]=useState("")
  const label=row.label+(row.seconds?" "+elapsed(row.seconds).replace(/^0/,""):"")
  const key=row.id+"-"+row.index
  async function toggle(){
    if(!save || busy || disabled) return
    setMessage("Saving…")
    try {
      await save(row.interval ? {kind:"execution_check",occurrenceId:row.id,checked:!row.checked}
        : {kind:"mobility_check",occurrenceId:row.id,index:row.index,checked:!row.checked},row.revision,pending)
      pending.current=null
      changed?.(key,false)
      setMessage("Saved")
    } catch {
      changed?.(key,!!pending.current)
      setMessage(pending.current?"Save unverified. Tap to retry.":"Workout changed. Review and retry.")
    }
  }
  return <div>
    {disabled ? <p>{save && (row.checked?"✓ ":"○ ")}{label}</p> :
    <button type="button" className={styles.mobilityCheck} aria-pressed={row.checked}
      aria-label={row.exercise.name+" "+label} disabled={busy} onClick={()=>void toggle()}>
      <span aria-hidden="true">{row.checked?"✓":"○"}</span> {label}
    </button>}
    {message && <small role="status">{message}</small>}
  </div>
}

export function PlayerView({
  preview,
  workout,
  data,
  busy,
  resultsUnavailable = false,
  save,
  changed,
  children,
}: {
  children?: React.ReactNode;
  busy: boolean;
  resultsUnavailable?: boolean;
} & ({
  preview: NonNullable<WorkoutSession["snapshot"]>;
  workout?: never;
  data?: never;
  save?: never;
  changed?: never;
} | {
  preview?: never;
  workout: WorkoutSession;
  data: SessionResults;
  save: Save;
  changed: (key: string, dirty: boolean) => void;
})) {
  // Keep a local draft mounted even if a concurrent adjustment shortens the list.
  const [draftKeys,setDraftKeys]=useState<Set<string>>(()=>new Set())
  function trackSet(key:string,dirty:boolean) {
    changed?.(key,dirty)
    setDraftKeys(previous=>{
      const next=new Set(previous)
      if(dirty) next.add(key)
      else next.delete(key)
      return next
    })
  }
  const warmupName = useId();
  const [expandedSet, setExpandedSet] = useState<string | null>(null);
  const [open,setOpen]=useState<Set<number>>(()=>new Set([0]));
  const drafts=useContext(Drafts);
  const [noteError,setNoteError]=useState("");
  function reveal(index:number) { setOpen(current=>new Set(current).add(index)); }
  async function toggle(index:number,ids:string[]) {
    if (!open.has(index)) {reveal(index);return;}
    for (const id of ids) {
      const note=drafts?.get(id)
      const failure=await note?.submit()
      if (failure) { setNoteError(note!.label+" · "+failure);note!.reveal();return }
    }
    setNoteError("")
    setOpen(current=>{const next=new Set(current);next.delete(index);return next})
  }
  const snapshot = preview ?? workout?.snapshot;
  if (!snapshot)
    return <p>Legacy session — prescription not pinned. Read only.</p>;
  const sport=standaloneCardio(snapshot);
  const disabled = !!preview || data?.status === "completed";
  const progress=workout && completionSummary(workout,data);
  const entries=data?.entries ?? [];
  const mobility=snapshot.kind==="mobility"
  const rows=mobility?mobilityRows(snapshot,entries):[]
  const minutes=preview?.overview?.expectedDurationMinutes;
  const total=preview?.exercises.reduce((sum,e)=>sum+(strengthExercise(snapshot.kind,e)?e.sets??0:0),0);
  let clockStart: number | null = 0;
  // Position is local to this pinned revision. It only controls presentation.
  // Keep every editor and note keyed by its own actual occurrence.
  const leaders = new Map<number, number>();
  snapshot.exercises.forEach((exercise, index) => {
    exercise.supersetPositions?.forEach(position => leaders.set(position - 1, index));
  });
  const members = snapshot.exercises.map((exercise, index) => {
    const panel = leaders.get(index) ?? index;
    const grouped = leaders.has(index);
    const occurrence = snapshot.occurrences.find(
      (o) => o.exercise === index && o.type === "exercise",
    );
    if (!occurrence) return null;
    const note = entries.find(
      (e) =>
        e.kind === "exercise_note" && e.occurrence_id === occurrence.id,
    );
    const strength = strengthExercise(snapshot.kind, exercise);
    const warmups = exercise.warmups ?? [];
    const blocks = exercise.intervalBlocks ?? [];
    const steadyTargets = steadyMetrics(exercise);
    const phaseCount: Record<string, number> = {};
    const intervalRow = (segment: Segment) => {
      const phase = { warmup: "Warm-up", work: "Work", recovery: "Recovery", cooldown: "Cool-down", transition: "Transition" }[segment.phase];
      const number = phaseCount[phase] = (phaseCount[phase] ?? 0) + 1;
      return segmentRow(segment, segment.phase === "work" || segment.phase === "recovery" || number > 1
        ? `${phase} ${number}` : phase);
    };
    const warmupRows = warmups.map(segment => blocks.length ? intervalRow(segment) : segmentRow(segment));
    const steadyRow = { label: exercise.name, duration: exercise.durationSeconds, targets: steadyTargets };
    const cardioRows = sport || (strength && !blocks.length) ? [] : [
      ...warmupRows,
      ...(blocks.length ? blocks.flatMap(block =>
        Array.from({ length: block.repeat }, () => block.segments.map(intervalRow)).flat(),
      ) : [steadyRow]),
    ];
    const layout = blocks.length
      ? cardioLayout(snapshot.kind, cardioRows, [...warmups, ...blocks.flatMap(block => block.segments)])
      : cardioLayout(snapshot.kind, [steadyRow], []);
    const warmupLayout = cardioLayout(snapshot.kind, warmupRows, warmups);
    const separateWarmups = !blocks.length && warmupRows.length > 0 && warmupLayout !== layout;
    const start = clockStart;
    for (const row of cardioRows) {
      clockStart = clockStart === null || row.duration === null ? null : clockStart + row.duration;
    }
    const logged=entries.filter(e=>e.kind==="strength_set" && e.occurrence_id===occurrence.id)
    const planned=exercise.sets ?? 0
    const activeCount=data ? workingCount(data,occurrence.id,planned) : planned
    const visible=Math.max(activeCount,...Array.from(draftKeys).filter(k=>k.startsWith(occurrence.id+":")).map(k=>Number(k.split(":")[1])))
    const setSummary = !preview && strength && planned > 0 && (
      <div className={styles.setSummary} aria-live="polite">
        {planned} prescribed · {logged.length} of {activeCount} logged
        {activeCount < planned && <> · {planned - activeCount} omitted</>}
        {activeCount > planned && <> · {activeCount - planned} extra</>}
      </div>
    );
    const controls=!preview && strength && planned>0 && !disabled && <SetControls id={occurrence.id} name={exercise.name}
      planned={planned} count={activeCount} logged={logged} dirty={draftKeys.has(occurrence.id+":"+activeCount)}
      revision={entries.find(e=>e.kind==="set_count" && e.occurrence_id===occurrence.id)?.revision??0}
      busy={busy} save={save} changed={changed} reveal={()=>reveal(panel)} />
    const segments=snapshot.occurrences.filter(o=>o.exercise===index && (o.type==="interval" || o.type==="warmup"))
    const segmentsSaved=!!segments.length && segments.every(o=>entries.some(e=>e.occurrence_id===o.id &&
      (e.kind==="interval" || (e.kind==="execution_check" && "checked" in e.value && e.value.checked))))
    const complete=strength ? !!exercise.sets && Array.from({length:activeCount},(_,i)=>logged.some(e=>e.set_ordinal===i+1)).every(Boolean) : segmentsSaved
    const reps=exercise.repsRange ? showRange(exercise.repsRange) : exercise.reps
    const dose=reps!=null ? String(reps) : exercise.durationSeconds!=null ? elapsed(exercise.durationSeconds) : null
    const work=exercise.workingSets ? exercise.workingSets.length+" sets" : exercise.sets!=null ? exercise.sets+" × "+(dose??"—") : dose ??
      (blocks.length ? blocks.reduce((sum,b)=>sum+b.repeat,0)+" rounds" : "—")
    const rpeLabels = exercise.workingSets?.map(row=>row.rpe ? showRange(row.rpe) : "—")
    const rpeLabel = rpeLabels ? (new Set(rpeLabels).size===1 ? rpeLabels[0] : "Varies") : exercise.rpe ? showRange(exercise.rpe) : "—"
    const focusField=(key:string)=>{reveal(panel); if(typeof requestAnimationFrame!=="undefined") requestAnimationFrame(()=>{
      document.getElementById("field-"+key)?.querySelector<HTMLElement>("input,textarea,button")?.focus()
    })}
    const detailName = sport && snapshot.exercises.length === 1 && exercise.name !== snapshot.title && blocks.length > 0 ? exercise.name : null;
    const rest = exercise.restSeconds !== null && <p>Rest for {durationWords(exercise.restSeconds)}</p>;
    const warmup = strength && !blocks.length && warmups.length > 0 && (
        <details key={occurrence.id} name={warmupName}>
          <summary><span>{exercise.name}</span></summary>
          <ol>
            {warmups.map((segment, i) => (
              <li key={i}>
                <p>{instructionDurations(segment.label)}</p>
                {segment.durationSeconds !== null && <p>{elapsed(segment.durationSeconds)}</p>}
                {segment.strength && <p>
                  {[
                    segment.strength.sets !== null ? `${segment.strength.sets} ${segment.strength.sets === 1 ? "set" : "sets"}` : null,
                    segment.strength.reps !== null ? `${segment.strength.reps} reps` : null,
                    segment.strength.target ? `${segment.strength.target.value} ${segment.strength.target.unit}` : null,
                  ].filter(Boolean).join(" · ")}
                </p>}
              </li>
            ))}
          </ol>
        </details>
    );
    const compact = strength && !sport && snapshot.kind === "strength";
    const intervals = exercise.workingSets?.map(row => row.restSeconds);
    const restLine = !compact || !intervals ? rest
      : intervals.every(seconds => seconds === intervals[0])
        ? intervals[0] != null && <p>Rest for {durationWords(intervals[0])}</p>
        : <p>Rest · {exercise.workingSets?.flatMap(row => row.restSeconds == null
          ? [] : [`Set ${row.ordinal} · ${durationWords(row.restSeconds)}`]).join(" · ")}</p>;
    // Preserve the original targets after the editable cells show actuals.
    const timedTarget = !preview && compact && reps != null && exercise.durationSeconds != null && <p>Duration · {durationWords(exercise.durationSeconds)}</p>;
    const targets = !preview && compact && (exercise.workingSets?.map(row => (
      <p key={row.ordinal}>Set {row.ordinal} · {workingSetLabel({
        ...row, restSeconds: undefined, rpe: rpeLabel === "Varies" || !(row.target || row.repsRange || row.reps != null || row.durationSeconds != null) ? row.rpe : undefined,
      })}</p>
    )) ?? (exercise.target && <p>Target load · {exercise.target.value} {exercise.target.unit}</p>));
    const preparation = <>
      <div className={styles.plan}>
        {strength && !compact && !exercise.workingSets && <p>
          {exercise.sets ?? "Unspecified"} sets ·{" "}
          {exercise.repsRange
            ? `${exercise.repsRange.min}–${exercise.repsRange.max}`
            : (exercise.reps ?? "Unspecified")}{" "}
          reps
        </p>}
        {!sport && restLine}
        {!compact && exercise.rpe && <p>Prescribed RPE {exercise.rpe.min}–{exercise.rpe.max}</p>}
        {(timedTarget || targets || detailName || (sport && rest) || exercise.notes || exercise.equipment || exercise.comparisonContext || !!exercise.adjustments?.length) && <details><summary>Exercise details</summary>
        {detailName && <p>{detailName}</p>}
        {sport && rest}
        {exercise.notes && <p>{instructionDurations(exercise.notes)}</p>}
        {exercise.equipment && <p>Equipment · {exercise.equipment}</p>}
        {exercise.comparisonContext && (
          <p>Comparison context · {exercise.comparisonContext}</p>
        )}
        {exercise.adjustments?.map((rule, i) => (
          <p key={i}>
            {rule.condition} · {rule.action}
            {rule.substitution &&
              ` · Alternative ${rule.substitution.name}`}
          </p>
        ))}
        {timedTarget}
        {targets}
        </details>}
        {strength && exercise.loadBasis && loadBases.some((basis) => basis !== "total" && basis === exercise.loadBasis) &&
          <p>Load convention: {exercise.loadBasis.replaceAll("_", " ")}</p>}
      </div>
      {!sport && cardioRows.length > 0 && <>
        {separateWarmups && <CardioRows rows={warmupRows} clockStart={start} intervals={false} layout={warmupLayout} />}
        <CardioRows rows={separateWarmups ? [steadyRow] : cardioRows} clockStart={start}
          intervals={blocks.length > 0} layout={layout} />
      </>}
    </>;
    const sets = strength ? Array.from({ length: visible }, (_, i) => {
      const row=exercise.workingSets?.[i]; const extra=i>=planned;
      if (preview) {
        const target = row ?? exercise;
        const reps = target.repsRange ? showRange(target.repsRange) : target.reps;
        const duration = target.durationSeconds != null ? elapsed(target.durationSeconds) : null;
        return <div className={styles.previewSet} key={i}>
          <span>{i+1}</span>
          <span>{target.target ? target.target.value+" "+target.target.unit : "—"}</span>
          <span>{[reps,duration].filter(v=>v!=null).join(" · ") || "—"}</span>
          <span>{target.rpe ? showRange(target.rpe) : "—"}</span>
        </div>;
      }
      return <SetRow
        key={occurrence.id + ":" + i}
        occurrence={occurrence.id}
        exerciseName={exercise.name}
        ordinal={i + 1}
        prescriptionLabel={compact || extra ? undefined : row ? workingSetLabel(row) : grouped ? workingSetLabel({
          ordinal: i + 1, reps: exercise.reps, repsRange: exercise.repsRange,
          durationSeconds: exercise.durationSeconds, rpe: exercise.rpe,
          restSeconds: exercise.restSeconds ?? undefined,
          target: exercise.target && (exercise.target.unit === "lb" || exercise.target.unit === "kg")
            ? { value: exercise.target.value, unit: exercise.target.unit } : undefined,
        }) : undefined}
        extra={extra} outside={i>=activeCount} reps={extra ? null : proposedReps(row ?? exercise)}
        target={extra ? null : row ? row.target ?? null : exercise.target}
        basis={exercise.loadBasis}
        expanded={expandedSet === `${occurrence.id}:${i + 1}`}
        onExpand={() => {reveal(panel);setExpandedSet(`${occurrence.id}:${i + 1}`);}}
        onCollapse={() => setExpandedSet((current) => current === `${occurrence.id}:${i + 1}` ? null : current)}
        saved={entries.find(
          (e) =>
            e.kind === "strength_set" &&
            e.occurrence_id === occurrence.id &&
            e.set_ordinal === i + 1,
        )}
        disabled={disabled}
        busy={busy}
        resultsUnavailable={resultsUnavailable}
        save={save}
        changed={trackSet}
      />;
    }) : [];
    const notes = !preview && <>
      {sport ? note && "notes" in note.value && note.value.notes && (
        <div><h5>{exercise.name} · Historical exercise note</h5><p>{note.value.notes}</p></div>
      ) : <Note
        title={grouped ? exercise.name + " · Exercise Notes" : "Exercise Notes"}
        fieldLabel={exercise.name+" · Exercise Notes"}
        reveal={()=>focusField(occurrence.id)}
        identity={occurrence.id}
        initial={note && "notes" in note.value ? note.value.notes : ""}
        revision={note?.revision ?? 0}
        item={{ kind: "exercise_note", occurrenceId: occurrence.id }}
        disabled={disabled}
        busy={busy}
        save={save}
        changed={changed}
      />}
    </>;
    const count = new Set(logged.filter(e=>e.set_ordinal>=1 && e.set_ordinal<=sets.length).map(e=>e.set_ordinal)).size;
    return { id: occurrence.id, exercise, work, rpeLabel, complete, warmup, preparation, setSummary, controls, sets, notes, count };
  });
  const warmupGroups = members.map(member => member?.warmup).filter(Boolean);
  const headings = preview ? <div className={styles.previewSet}>
    <span>Set</span><span>Load</span><span>Reps / time</span><span>RPE</span>
  </div> : (
    <div className={styles.strengthRow}>
      <span className={styles.completionHeading}>Completion</span><span>Set</span><span>Load (lb)</span><span>Reps</span><span>Edit</span>
    </div>
  );
  return (
    <div className={styles.player}>
      <header>
        <h3>{snapshot.title}</h3>

        {preview ? <div className={styles.previewMeta}>
          <strong>Preview</strong>
          {!mobility && total ? <span>{total} working {total===1?"set":"sets"}</span> : null}
          {minutes && <span>{showRange(minutes)} min</span>}
        </div> : <>
          <p>
            Pinned revision {workout.prescriptionRevision} ·{" "}
            {disabled ? "Finalized · read only" : "In progress"} · session
            revision {data.sessionRevision}
          </p>
          <p>{progress && progress.prescribed>0 && <>{progress.recorded} of {progress.adjusted ?? progress.prescribed} {mobility?"checks saved":"working sets logged"}</>}</p>
        </>}
      </header>
      {preview && children}
      {noteError && <p role="alert">{noteError}</p>}
      {mobility ? members.map(member=>member && <section className={styles.mobilityMovement} key={member.id}>
        <h4>{member.exercise.name}</h4>
        {member.exercise.notes && <p>{member.exercise.notes}</p>}
        {rows.filter(row=>row.exercise===member.exercise).map(row=>
          <MobilityCheck key={row.id+"-"+row.index} row={row} save={save} busy={busy} disabled={disabled} changed={changed}/>)}
        {!preview && <details><summary>Exercise Notes</summary>{member.notes}</details>}
      </section>) : <>
      {warmupGroups.length > 0 && (
        <section className={styles.warmups} aria-label="Prescribed warm-ups">
          <details onToggle={event => {
            const panel = event.currentTarget;
            if (!panel.open) {
              panel.querySelectorAll<HTMLDetailsElement>("details[open]").forEach(row => { row.open = false; });
            }
          }}>
            <summary><h4 className={styles.liftHeading}>Warm-up</h4></summary>
            <div className={styles.warmupList}>{warmupGroups}</div>
          </details>
        </section>
      )}
      {!sport && members.some(m => m && strengthExercise(snapshot.kind, m.exercise)) && (
        <h4 className={styles.liftHeading}>Main lifts</h4>
      )}
      {sport ? <CardioPhaseTable snapshot={snapshot} sport={sport}/> : <div className={styles.columnLabels} aria-hidden="true"><span>Exercise</span><span>Sets × reps</span><span>RPE</span><span>{preview ? null : "✓"}</span><span /></div>}
      {members.map((leader, index) => {
        if ((leaders.get(index) ?? index) !== index) return null;
        const positions = leader?.exercise.supersetPositions;
        const group = positions ? positions.map(p => members[p - 1]).filter(m => m != null) : [];
        if (!leader || (positions && group.length !== positions.length))
          return <p key={index}>Pinned exercise identity unavailable. Reopen the workout.</p>;
        const { id, exercise, work, rpeLabel, complete } = leader;
        const expanded = open.has(index);
        const rounds = Math.max(0, ...group.map(m => m.sets.length));
        return (
          <section className={styles.exercise} key={id}>
            {sport ? (snapshot.exercises.length > 1 && <h4>{exercise.name}</h4>) : positions ? (
              <button type="button" className={styles.superset} aria-expanded={expanded}
                aria-controls={"detail-"+id} disabled={busy} onClick={()=>void toggle(index,group.map(m=>m.id))}>
                <span>Superset · {preview ? rounds+" rounds" : <>{group.reduce((sum,m)=>sum+m.count,0)} of {group.reduce((sum,m)=>sum+m.sets.length,0)} sets logged</>}</span>
                <span aria-hidden="true">{expanded ? "▴" : "▾"}</span>
                {group.map(m => <span key={m.id} className={styles.member}>
                  <strong>{m.exercise.name}{m.exercise.optional ? " · Optional" : ""}</strong>
                  <span>{m.work} · RPE {m.rpeLabel} {m.complete ? "✓" : ""}</span>
                </span>)}
              </button>
            ) : <button type="button" className={styles.exerciseRow} aria-expanded={expanded}
              aria-controls={"detail-"+id} disabled={busy} onClick={()=>void toggle(index,[id])}>
              <span>{exercise.name}{exercise.optional ? " · Optional" : ""}</span>
              <span>{work}</span><span>{rpeLabel}</span>
              {preview ? <span /> : <span className={complete?styles.checked:undefined} aria-label={complete?"All working sets saved":"Unfinished"}>{complete?"✓":"○"}</span>}
              <span aria-hidden="true">{open.has(index)?"▴":"▾"}</span>
            </button>}
            <div id={"detail-"+id} hidden={!sport && !expanded}>
              {positions ? <>
                {group.map(m => <div key={m.id}>
                  <h5>{m.exercise.name}</h5>
                  {m.preparation}
                  {m.setSummary}
                </div>)}
                {Array.from({length:rounds}, (_, round) => (
                  <div key={round} className={styles.round} role="group" aria-label={"Round "+(round+1)}>
                    <h5>Round {round+1}</h5>
                    {headings}
                    {group.map(m => m.sets[round] && (
                      <div key={m.id} role="group" aria-label={m.exercise.name}>
                        <strong>{m.exercise.name}</strong>
                        {m.sets[round]}
                      </div>
                    ))}
                  </div>
                ))}
                {group.map(m => <div key={m.id}>
                  {m.controls && <h5>{m.exercise.name}</h5>}
                  {m.controls}
                  {m.notes}
                </div>)}
              </> : <>
                {leader.preparation}
                {leader.sets.length > 0 && <div aria-label="Strength sets">
                  <h5>Working sets</h5>
                  {leader.setSummary}
                  {headings}
                  {leader.sets}
                  {leader.controls}
                </div>}
                {leader.notes}
              </>}
            </div>
          </section>
        );
      })}
      </>}
      {!preview && <Note
        title={sport?"Workout Notes":"Overall Workout Notes"}
        fieldLabel={sport?"Workout Notes":"Overall Workout Notes"}
        reveal={()=>{if(typeof document!=="undefined") document.getElementById("field-overall")?.querySelector("textarea")?.focus()}}
        identity="overall"
        initial={data.notes}
        revision={data.notesRevision}
        item={{ kind: "workout_note" }}
        disabled={disabled}
        busy={busy}
        save={save}
        changed={changed}
      />}
      {!preview && children}
    </div>
  );
}
export function WorkoutPlayer({
  workout,
  onBack,
  returnHref,
}: {
  workout: WorkoutSession;
  onBack?: () => void;
  returnHref?: string;
}) {
  const [data, setData] = useState<SessionResults | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [confirming, setConfirming] = useState(false),
    [completionError, setCompletionError] = useState("");
  const [trial,setTrial]=useState("");
  const [sessionRpe, setSessionRpe] = useState("");
  const drafts=useRef(new Map<string,DraftAction>());
  const latest=useRef<SessionResults|null>(null);
  const flushing=useRef(false);
  const [batchBusy,setBatchBusy]=useState(false);
  const [failedField,setFailedField]=useState<DraftAction|null>(null);
  function accept(current:SessionResults) {latest.current=current;setData(current)}
  const dirty = useRef(new Set<string>()),
    inFlight = useRef(false),
    completionPending = useRef<unknown>(null);
  const changed = (key: string, value: boolean) => {
    if (value) dirty.current.add(key);
    else dirty.current.delete(key);
  };
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty.current.size || inFlight.current || sessionRpe !== "" && latest.current?.status !== "completed") {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [sessionRpe]);
  async function refresh() {
    try {
      const current = await loadPlayerResults(fetch, workout.id);
      accept(current);
      setError("");
      return current;
    } catch {
      setError("Saved results unavailable. Sign in or retry this read.");
      return null;
    }
  }
  async function retryRead() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await refresh();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    latest.current=null;
    setData(null);
    setSessionRpe("");
    setTrial("");
    setError("");
    setConfirming(false);
    setCompletionError("");
    completionPending.current = null;
    dirty.current.clear();
    let active = true;
    loadPlayerResults(fetch, workout.id)
      .then((result) => {
        if (active) accept(result);
      })
      .catch(() => {
        if (active) setError("Saved results unavailable. Retry or sign in.");
      });
    return () => {
      active = false;
    };
  }, [workout.id]);
  const save: Save = async (item, revision, pending) => {
    const data=latest.current;
    if (inFlight.current || !data || data.sessionId !== workout.id || data.status !== "in_progress" || error) throw new PlayerError("failed");
    inFlight.current = true;
    setBusy(true);
    pending.current ??= {
      operation: "log_workout",
      idempotencyKey: crypto.randomUUID(),
      reason: "Workout player confirmed input",
      sessionId: workout.id,
      expectedSessionRevision: data.sessionRevision,
      expectedItemRevision: revision,
      item,
    };
    try {
      const current = await savePlayerItem(fetch, workout.id, pending.current);
      // A replay may carry a different draft display. Verify what was actually sent.
      const sent=(pending.current as {item:Item}).item;
      if (sent.kind==="workout_note") {
        if(current.notesRevision<=revision) throw new PlayerError("failed");
        if(current.notes!==sent.notes) throw new PlayerError("conflict");
      } else if(sent.kind==="set_count") {
        const countEntry=current.entries.find(e=>e.kind===sent.kind && e.occurrence_id===sent.occurrenceId)
        if(!countEntry || countEntry.revision<=revision) throw new PlayerError("failed")
        if(!("count" in countEntry.value) || countEntry.value.count!==sent.count) throw new PlayerError("conflict")
      } else if(sent.kind==="exercise_note" || sent.kind==="strength_set") {
        const entry=current.entries.find(e=>e.kind===sent.kind && e.occurrence_id===sent.occurrenceId &&
          (sent.kind!=="strength_set" || e.set_ordinal===sent.setOrdinal));
        if(!entry || entry.revision<=revision) throw new PlayerError("failed");
        const v=entry.value;
        if(sent.kind==="exercise_note" ? !("notes" in v && v.notes===sent.notes) :
           !("reps" in v && v.reps===sent.actual.reps && v.rpe===sent.actual.rpe &&
             v.load?.value===sent.actual.load?.value && v.load?.basis===sent.actual.load?.basis && v.load?.unit===sent.actual.load?.unit))
          throw new PlayerError("conflict");
      }
      if (sent.kind==="mobility_check"){
        const entry=current.entries.find(e=>e.kind===sent.kind && e.occurrence_id===sent.occurrenceId)
        if (!entry || entry.revision<=revision || !("checks" in entry.value)) throw new PlayerError("failed")
        if (entry.value.checks[sent.index]!==sent.checked) throw new PlayerError("conflict")
      }
      if (item.kind === "execution_check") {
        const entry = current.entries.find((entry) => entry.kind === item.kind && entry.occurrence_id === item.occurrenceId);
        if (!entry || entry.revision <= (pending.current as { expectedItemRevision: number }).expectedItemRevision || !("checked" in entry.value)) throw new PlayerError("failed");
        if (entry.value.checked !== item.checked) {
          accept(current);
          throw new PlayerError("conflict");
        }
      }
      accept(current);
    } catch (e) {
      if (e instanceof PlayerError && e.kind === "conflict") {
        pending.current = null;
        await refresh();
      }
      throw e;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  async function flushDrafts() {
    if (flushing.current || inFlight.current) return false;
    flushing.current=true;setBatchBusy(true);setFailedField(null);setCompletionError("");
    try {
      for (const key of [...dirty.current]) {
        const field=drafts.current.get(key);
        if (!field) {setCompletionError("Draft unavailable. Review the workout before continuing.");return false}
        const failure=await field.submit();
        if (failure || dirty.current.has(key)) {
          setFailedField(field);setCompletionError(field.label+" · "+(failure??"Save unverified"));
          field.reveal();return false;
        }
      }
      return true;
    } finally {flushing.current=false;setBatchBusy(false)}
  }
  const mobility=workout.snapshot?.kind==="mobility"
  const needsEffort = !mobility && !rpeOptions.includes(sessionRpe);
  const effortHint = "Select a Session RPE to complete your workout.";
  async function complete(recordings:string|null=null) {
    if (!data || data.sessionId !== workout.id || inFlight.current || error || data.status === 'completed') return;
    if (needsEffort) { setCompletionError(effortHint); return; }
    if (!await flushDrafts()) return;
    completionPending.current ??= {
      operation: 'complete_workout', idempotencyKey: crypto.randomUUID(),
      reason: 'Athlete confirmed workout completion', sessionId: workout.id,
      expectedSessionRevision: latest.current!.sessionRevision,
      ...(sport && trial && {cardio:{sport, phase:trial==='partial'?'partial':'whole', continuous:trial!=='partial',
        ...(trial!=='partial'&&{effort:trial.split(':')[0],environment:trial.split(':')[1]})}}),
      ...(!mobility && {sessionRpe: Number(sessionRpe)}),
    };
    inFlight.current = true;
    setBusy(true);
    setCompletionError('');
    try {
      const current = await completePlayerWorkout(fetch, workout.id, completionPending.current);
      selection.current=recordings;
      accept(current);
      setConfirming(false);
      completionPending.current = null;
    } catch (e) {
      if (e instanceof PlayerError && e.kind === 'conflict') {
        completionPending.current = null;
        selection.current = null;
        setConfirming(false);
        await refresh();
      }
      setCompletionError(e instanceof PlayerError && e.kind === 'conflict'
        ? 'Workout changed or was finalized elsewhere. Review saved results before trying again.'
        : e instanceof PlayerError && e.kind === 'access'
          ? 'Completion unconfirmed. Sign in and retry the same request.'
          : 'Completion unconfirmed. Retry the same request to verify whether it was saved.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  const currentData = data?.sessionId === workout.id ? data : null;
  const summary = currentData ? completionSummary(workout, currentData) : null;
  const cardio = hasCardioExercise(workout);
  const sport = standaloneCardio(workout.snapshot);
  const selection = useRef<string | null>(null);
  async function backToOverview() {
    if (!await flushDrafts()) return;
    if (onBack) onBack();
    else window.location.assign(returnHref ?? "/app");
  }
  const backProps = { type: "button" as const, disabled: busy || batchBusy, onClick: backToOverview };
  return (
    <section aria-label="Workout player">
      <button className={styles.back} {...backProps}>Back to Overview</button>
      {error && (
        <div role="alert">
          {error}
          <button type="button" disabled={busy || batchBusy} onClick={retryRead}>Retry read</button>
        </div>
      )}
      {currentData?.recovery ? (
        <article className={styles.player}>
          <h3>{currentData.recovery.title}</h3>
          <p>Manual recovery · {currentData.recovery.minutes} min · Session RPE {currentData.sessionRpe}</p>
          <p>{new Date(workout.startedAt).toLocaleString()}</p>
          <RecoveryFit key={workout.id} day={localTrainingDate(new Date(workout.startedAt),Intl.DateTimeFormat().resolvedOptions().timeZone)}
            session={{session:workout.id,revision:currentData.sessionRevision}} result={currentData.sourceResult}/>
          {currentData.notes && <p style={{whiteSpace:"pre-wrap"}}>{currentData.notes}</p>}
        </article>
      ) : !workout.snapshot ? (
        <p>Legacy session — read only. No prescription available.</p>
      ) : currentData ? (
        <Drafts.Provider value={drafts.current}><PlayerView
          workout={workout}
          data={currentData}
          busy={busy || batchBusy || !!error || !!completionPending.current}
          resultsUnavailable={!!error}
          save={save}
          changed={changed}
        >
          {mobility ? null : currentData.status === "completed" ? (
            currentData.sessionRpe != null && <p>Session RPE: {currentData.sessionRpe}</p>
          ) : <><RpeInput required label="Session RPE" value={sessionRpe} onChange={setSessionRpe}
            disabled={busy || batchBusy || !!error || !!completionPending.current} />
            {needsEffort && <p role="status" id="session-effort-help">{effortHint}</p>}
          </>}
        </PlayerView></Drafts.Provider>
      ) : (
        <p role="status">Loading saved actuals and notes…</p>
      )}
      {currentData?.status === 'completed' ? (
        <div className={styles.finishPanel} role="status">
          <strong>Completed — workout saved</strong>
          <p>Saved actuals and notes are read only.</p>
          {cardio && <WorkoutSourceResults key={workout.id} handoff={sport ? selection : undefined} sessionId={workout.id} sessionRevision={currentData.sessionRevision} result={currentData.sourceResult} refresh={refresh} />}
        </div>
      ) : currentData && workout.snapshot && !error ? (
        <div className={styles.finishPanel}>
          {sport && sport!=='row' && intent(workout.snapshot) && <label>Actual test effort
            <select style={{display:'block',width:'100%',minHeight:44,background:'#24362e',color:'white',borderRadius:10,padding:8}}
              value={trial} onChange={event=>setTrial(event.target.value)} disabled={busy||batchBusy||!!completionPending.current}>
              <option value="">Unconfirmed / ordinary training</option>
              <option value="partial">Partial or stopped early</option>
              <option value="maximal:indoor">Indoor · continuous maximal test</option>
              {sport==='run' && <>
                <option value="near-maximal:indoor">Indoor · continuous near-maximal</option>
                <option value="maximal:outdoor">Outdoor · continuous maximal test</option>
                <option value="near-maximal:outdoor">Outdoor · continuous near-maximal</option>
              </>}
            </select>
          </label>}
          {sport ? <WorkoutSourceResults sessionId={workout.id} sessionRevision={currentData.sessionRevision} refresh={refresh}
            handoff={selection} finish={complete} needsEffort={needsEffort} finishing={busy || batchBusy} /> : !confirming ? (
            <button type="button" disabled={needsEffort || busy || batchBusy} onClick={() => {
              setCompletionError('');
              setConfirming(true);
            }}>Complete Workout</button>
          ) : (
            <div aria-label="Confirm workout completion">
              <h4>Complete Workout?</h4>
              <p>{mobility?"Saved mobility checks":"Recorded strength sets"}: {summary?.recorded ?? 0} of {summary?.adjusted ?? summary?.prescribed ?? 0}.
                Unrecorded: {summary?.unrecorded ?? 0}.</p>
              {summary?.adjusted!==undefined && <p>Originally prescribed: {summary.prescribed}. Omitted: {summary.omitted}. Extra: {summary.extra}.</p>}
              <p>Saved overall notes: {summary?.notes || 'None saved'}</p>
              {mobility?<p>Unchecked movements will stay unchecked.</p>:<p>Unrecorded sets and missing cardio device results remain unknown, not performed, skipped or zero.</p>}
              <button type="button" disabled={needsEffort || busy || batchBusy} onClick={() => void complete()}>
                {completionPending.current ? 'Retry completion / verify' : 'Confirm Complete Workout'}
              </button>{' '}
              <button type="button" disabled={busy || batchBusy} onClick={() => {
                setConfirming(false);
                setCompletionError('');
                // Keep the idempotency command after an ambiguous response.
              }}>Cancel</button>
            </div>
          )}
          {completionError && <div role="alert">{completionError}{failedField && <button type="button" onClick={failedField.reveal}>Review field</button>}</div>}
        </div>
      ) : null}
      {currentData && workout.snapshot && (
        <div className={styles.bottomNav}>
          <button className={styles.bottomBack} {...backProps}>
            <span>Back to Overview</span>
          </button>
        </div>
      )}
    </section>
  );
}
