import { weekLabel, estimateDuration } from '../../lib/training/planning'
import { legacyOverview } from '../../lib/training/legacy-overview'
import { TrainingCalendar } from '../../app/app/training-calendar'
import type { TrainingContext } from '../../lib/training/context'
import { trainingWeek } from '../../lib/training/context-models'
import { WorkoutPreview } from "../../app/app/workout-preview";
import { SessionStart } from "../../app/app/session-start";
import { createRoot } from "react-dom/client";
import { PlayerView, WorkoutPlayer } from "../../app/app/workout-player";
import shell from "../../app/app/stunna.module.css";
import type { WorkoutSession } from "../../lib/training/session";
import type { LogInput, SessionResults } from "../../lib/training/logging-models";
import { metricTarget, type MetricTarget, type Segment } from "../../lib/training/context-models";

const target = (metric: MetricTarget["metric"], unit: MetricTarget["unit"], min: number, max = min) =>
  metricTarget.parse({ metric, unit, range: { min, max } });
const interval = (modality: Segment["modality"], durationSeconds: number | null, targets: MetricTarget[]): Segment =>
  ({ phase: "work", modality, label: "Work", durationSeconds, targets, rpe: null });
const bike = interval("bike", 90, [target("power", "W", 120, 160), target("cycling_cadence", "rpm", 75, 90), target("resistance", "level", 12, 18)]);
const run = interval("run", 90, [target("speed", "mph", 5.4, 5.6), target("incline", "%", 0.5, 2.5)]);
const row = interval("row", null, [target("distance", "m", 400), target("rowing_split", "sec/500m", 165.5, 175.5), target("stroke_rate", "spm", 20, 22)]);

function session(name: string, segment: Segment, finalized = false): WorkoutSession {
  const occurrences: NonNullable<WorkoutSession["snapshot"]>["occurrences"] = [{ id: "exercise", key: "exercise", exercise: 0, type: "exercise" }];
  for (let repeat = 0; repeat < 3; repeat++) {
    for (let i = 0; i < 2; i++) occurrences.push({ id: `${repeat}:${i}`, key: "exercise", exercise: 0, type: "interval", block: 0, repeat, segment: i });
  }
  return {
    id: name, revision: 1, status: finalized ? "completed" : "in_progress", startedAt: "2026-01-01", prescriptionRevision: 1,
    snapshot: {
      title: name, purpose: "Synthetic layout fixture", kind: segment.modality === "row" ? "other" : segment.modality, overview: null, occurrences,
      exercises: [{
        key: "exercise", name, sets: null, reps: null, durationSeconds: null, target: null, restSeconds: null, notes: null,
        ...(segment.modality === "run" ? { warmups: [{ ...segment, phase: "warmup", durationSeconds: 3540 }] } : {}),
        intervalBlocks: [{ repeat: 3, segments: [segment, { ...segment, label: "Easy recovery", phase: "recovery", durationSeconds: segment.modality === "row" ? 90 : 75, targets: [] }] }],
      }],
    },
  };
}
const steady = session("Synthetic steady bike", bike);
steady.snapshot!.exercises[0].intervalBlocks = undefined;
steady.snapshot!.exercises[0].durationSeconds = 600;
steady.snapshot!.exercises[0].targets = bike.targets;
const runSession = session("Synthetic intervals run", run);
runSession.snapshot!.occurrences.push({ id: "warmup", key: "exercise", exercise: 0, type: "warmup", segment: 0 });
const finalizedBike = session("Synthetic intervals bike", bike, true);
finalizedBike.snapshot!.exercises[0].loadBasis = "unverified";
const workouts = [runSession, session("Synthetic intervals row", row), finalizedBike, steady];
const result = (workout: WorkoutSession): SessionResults =>
  ({ sessionId: workout.id, status: workout.status, sessionRevision: 1, notes: "", notesRevision: 0, entries: [], nextOffset: null });

// Exercise the real completion panels, not only the inner PlayerView layout.
const strengthSession: WorkoutSession = {
  id: "Synthetic completion strength", revision: 1, status: "in_progress",
  startedAt: "2026-01-01", prescriptionRevision: 1,
  snapshot: {
    title: "Synthetic completion strength", purpose: "Synthetic completion flow",
    kind: "strength", overview: null,
    occurrences: [{ id: "strength-occurrence", key: "synthetic-lift", exercise: 0, type: "exercise" }],
    exercises: [{
      key: "synthetic-lift", name: "Synthetic lift", sets: 2, reps: 5,
      durationSeconds: 90, target: null, restSeconds: 60, notes: null,
      warmups: [
        { phase: "warmup", modality: "other", label: "Three minutes of gentle movement with controlled repetitions and comfortable motion",
          durationSeconds: 180, targets: [], rpe: null },
        { phase: "warmup", modality: "strength", label: "Practice the movement slowly before the working sets",
          durationSeconds: null, targets: [], rpe: null,
          strength: { sets: 1, reps: 8, durationSeconds: null, target: { value: 5, unit: "lb" }, loadBasis: "total" } },
      ],
    }],
  },
};
const server = new Map<string, SessionResults>([
  ...workouts.map(workout => [workout.id, result(workout)] as const),
  [strengthSession.id, { ...result(strengthSession), notes: "Synthetic saved overall notes" }],
]);
const probe = { attempts: 0, keys: [] as string[] };
Object.assign(globalThis, { __issue34CompletionProbe: probe });
globalThis.fetch = async (url, init) => {
  if (init?.method === "POST") {
    const command = JSON.parse(String(init.body)) as { sessionId: string; idempotencyKey: string; sessionRpe:number };
    if (command.sessionId !== strengthSession.id) return Response.json({}, { status: 403 });
    probe.attempts++;
    probe.keys.push(command.idempotencyKey);
    if (probe.attempts === 1) return Response.json({ error: "Synthetic ambiguous reply" }, { status: 503 });
    const saved = server.get(strengthSession.id)!;
    server.set(strengthSession.id, { ...saved, status: "completed", sessionRevision: 2, sessionRpe: command.sessionRpe });
    return Response.json({ actualSessionId: strengthSession.id, sessionRevision: 2 });
  }
  if(String(url).startsWith('/api/training/sources?')) return Response.json({candidates:[],status:'unavailable',reason:'Synthetic empty list',sessionRevision:1,evidenceRevision:0})
  const sessionId = new URL(String(url), location.origin).searchParams.get("session");
  const saved = sessionId && server.get(sessionId);
  return saved ? Response.json(saved) : Response.json({}, { status: 404 });
};

// Isolated browser acceptance adapter. Session storage emulates a durable synthetic
// results endpoint across navigation; service/security tests exercise real local SQL.
const query=new URLSearchParams(location.search);
const flow=structuredClone(strengthSession);
flow.id="synthetic-accordion";
const snapshot=flow.snapshot!;
snapshot.title="Strength and conditioning";
snapshot.exercises[0]={...snapshot.exercises[0],name:"Single-arm half-kneeling overhead press",sets:1,reps:null,repsRange:{min:6,max:8},restSeconds:150,rpe:{min:7.5,max:8.5},loadBasis:"per_hand"};
snapshot.exercises.push({...snapshot.exercises[0],key:"hold",name:"Side plank hold",sets:2,repsRange:undefined,durationSeconds:45,rpe:undefined,warmups:[]},
  {...steady.snapshot!.exercises[0],key:"ride",name:"Bike cooldown",durationSeconds:180});
snapshot.occurrences.push({id:"hold",key:"hold",exercise:1,type:"exercise"},{id:"ride",key:"ride",exercise:2,type:"exercise"});
if(query.get("flow")?.startsWith("sets-")){
  snapshot.exercises=[{...snapshot.exercises[0],sets:3,repsRange:undefined,rpe:undefined,restSeconds:null,durationSeconds:null,
    workingSets:[{ordinal:1,reps:12,target:{value:0,unit:"lb"},restSeconds:0},
      {ordinal:2,reps:10,target:{value:15,unit:"lb"},rpe:{min:6,max:7}},
      {ordinal:3,restSeconds:90,repsRange:{min:7,max:8},target:{value:10,unit:"kg"},rpe:{min:7,max:8}}]}];
  snapshot.occurrences=snapshot.occurrences.filter(o=>o.exercise===0);
}
if (query.get("flow")?.startsWith("sets-pair-")) {
  const press = {...snapshot.exercises[0], name:"Press", workingSets:snapshot.exercises[0].workingSets?.map(row=>({...row,restSeconds:120})), notes:"Keep wrists stacked"};
  const row = {...press, key:"row", name:"Row", sets:2, reps:8, workingSets:undefined,
    restSeconds:75, target:{value:20, unit:"lb" as const}, notes:"Pause at the top", warmups:[]};
  snapshot.exercises = [{...press, supersetPositions:[1,2]}, row, press, {...row,key:"wide-row",name:"Wide row"}];
  snapshot.occurrences.push(
    {id:"row",key:"row",exercise:1,type:"exercise"},
    {id:"second-press",key:press.key,exercise:2,type:"exercise"},
    {id:"wide-row",key:"wide-row",exercise:3,type:"exercise"});
}
if(query.get("flow")==="preview-run") flow.snapshot=runSession.snapshot
if(query.get("flow")==="preview-mobility") {
  snapshot.kind="mobility"
  snapshot.title="Mobility demo"
  snapshot.exercises=[{key:"stretch",name:"Stretch",sets:1,reps:null,durationSeconds:120,sideSeconds:60,restSeconds:null,target:null,notes:"Move gently"}]
  snapshot.occurrences=[{id:"stretch",key:"stretch",exercise:0,type:"exercise"}]
}
let flowStarted=false
let previewRevision=1
if(query.has("flow")) {
  const key="synthetic-61-"+query.get("flow");
  const state=JSON.parse(sessionStorage.getItem(key)??"null")??{started:false,data:result(flow),receipts:{},keys:[],loseSet:!query.get("flow")?.startsWith("sets-"),staleNote:true};
  flowStarted=state.started
  if(state.conflict){previewRevision=2;snapshot.title="Revised practice"}
  const persist=()=>sessionStorage.setItem(key,JSON.stringify(state));
  globalThis.fetch=async(url,init)=>{
    const current:SessionResults=state.data;
    const session={...flow,revision:current.sessionRevision,status:current.status};
    if(init?.method!=="POST") return Response.json(String(url).includes("/sources")?{candidates:[]}:
      String(url).includes("/session")?{workout:state.started?session:null}:current);
    const cmd=JSON.parse(String(init.body));
    if(cmd.operation==="start_workout"){
      if(query.get("flow")==="preview-conflict" && cmd.expectedPrescriptionRevision===1){
        state.conflict=true;persist();return Response.json({},{status:409})
      }
      state.started=true;persist();return Response.json({workout:session})
    }
    state.keys.push(cmd.idempotencyKey);
    if(state.receipts[cmd.idempotencyKey]) {persist();return Response.json(state.receipts[cmd.idempotencyKey])}
    const item:LogInput["item"]=cmd.item;
    if(item?.kind==="workout_note" && state.staleNote) {
      state.staleNote=false; current.notes="Synthetic newer note";current.notesRevision++;current.sessionRevision++;persist();
      return Response.json({},{status:409})
    }
    if(cmd.expectedSessionRevision!==current.sessionRevision) return Response.json({},{status:409});
    if(cmd.operation==="complete_workout") {current.status="completed";current.sessionRpe=cmd.sessionRpe}
    else if(item.kind==="workout_note"){current.notes=item.notes;current.notesRevision++}
    else if(item.kind==="mobility_check"){
      const previous=current.entries.find(e=>e.kind===item.kind)
      const checks=previous && "checks" in previous.value?[...previous.value.checks]:[false,false]
      checks[item.index]=item.checked
      current.entries=[{id:crypto.randomUUID(),item_key:item.kind,kind:item.kind,occurrence_id:item.occurrenceId,set_ordinal:0,
        revision:cmd.expectedItemRevision+1,session_revision:current.sessionRevision+1,value:{checks},
        before_value:previous?.value??null,actor_sub:"synthetic",source:"browser",reason:"fixture",recorded_at:"synthetic"}]
    }
    else if(item.kind==="exercise_note" || item.kind==="strength_set" || item.kind==="set_count") {
      const ordinal=item.kind==="strength_set"?item.setOrdinal:0;
      const existing=current.entries.find(e=>e.kind===item.kind && e.occurrence_id===item.occurrenceId && e.set_ordinal===ordinal);
      if((existing?.revision??0)!==cmd.expectedItemRevision) return Response.json({},{status:409});
      current.entries=current.entries.filter(e=>e!==existing);
      current.entries.push({id:crypto.randomUUID(),item_key:item.kind,kind:item.kind,occurrence_id:item.occurrenceId,set_ordinal:ordinal,
        revision:cmd.expectedItemRevision+1,session_revision:current.sessionRevision+1,value:item.kind==="strength_set"?item.actual:item.kind==="set_count"?{count:item.count}:{notes:item.notes},
        before_value:existing?.value??null,actor_sub:"synthetic",source:"browser",reason:"fixture",recorded_at:"synthetic"})
    }
    current.sessionRevision++;
    const receipt={actualSessionId:flow.id,sessionRevision:current.sessionRevision};
    state.receipts[cmd.idempotencyKey]=receipt;
    if(item?.kind==="mobility_check" && !state.lostCheck){state.lostCheck=true;persist();return Response.json({},{status:503})}
    if(item?.kind==="set_count" && !state.lostAdjustment){state.lostAdjustment=true;persist();return Response.json({},{status:503})}
    if(item?.kind==="strength_set" && state.loseSet) {state.loseSet=false;persist();return Response.json({},{status:503})}
    persist();return Response.json(receipt)
  }
}
const mode=query.get("cycling");
const sample=session("Cycling intervals",bike,query.get("status")==="finalized");
const example=sample.snapshot!.exercises[0];
example.warmups=["Easy spin","Build","Pickup"].map(label=>({...bike,phase:"warmup",label,durationSeconds:1400,targets:[]}));
example.intervalBlocks=[{repeat:12,segments:[{...bike,durationSeconds:150,targets:[target("power","W",225.5,250.5),
  ...(["rpm","both"].includes(mode??"")?[target("cycling_cadence","rpm",95,105)]:[]),
  ...(["res","both"].includes(mode??"")?[target("resistance","%",52.5,57.5)]:[])]},
  {...bike,phase:"recovery",label:"Recovery",durationSeconds:60,targets:mode==="both"?[target("resistance","%",0)]:[]}]}];
if(mode==="both"){
  const [work,recovery]=example.intervalBlocks[0].segments
  example.intervalBlocks[0]={repeat:6,segments:[{...work,label:"Hard"},recovery,{...work,label:"Moderate"},recovery]}
}
if(mode==="cadence-only") example.intervalBlocks[0].segments[0].targets=[target("cycling_cadence","rpm",80,90)]
if(mode==="targetless") example.intervalBlocks[0].segments[0].targets=[]
if(mode==="cues"){
  example.warmups[0].label="Easy spin with relaxed shoulders and a light grip on the handlebars"
  example.intervalBlocks[0].segments[0].label="Stay seated and gradually build cadence during the final ten seconds"
  example.intervalBlocks[0].segments[0].rpe={min:4,max:6}
}
if(mode==="wide"){
  example.intervalBlocks[0].segments[0].targets=[target("power","W",123456.789,987654.321),
    target("cycling_cadence","rpm",123.456789,234.567891),target("resistance","%",12.3456789,98.7654321)]
}
example.intervalBlocks.push({repeat:1,segments:[{...bike,phase:"cooldown",label:"Gradually ease off",durationSeconds:300,targets:[]}]});
if (mode==="polish") {
  example.intervalBlocks[0].segments[0].label="Maintain smooth pedal strokes";
  example.intervalBlocks[1].segments=[
    {...bike,phase:"cooldown",label:"Easy",durationSeconds:60,targets:[target("power","W",65,85)]},
    {...bike,phase:"cooldown",label:"Cooldown below 65 W",durationSeconds:120,targets:[target("power","W",0,64)]}
  ];
}
const sport=query.get("phase");
const phased=sport==="run" || sport==="row" || sport==="bike";
const base=sport==="run"?run:sport==="row"?row:bike;
const preview=session(({run:"Running",row:"Rowing",bike:"Cycling"}[sport??""]??"Cardio")+" intervals",base,query.get("status")==="finalized");
if(phased){
  const ex=preview.snapshot!.exercises[0];
  const easy=sport==="run"?[target("speed","mph",4),target("incline","%",0)]:
    sport==="row"?[target("stroke_rate","spm",18)]:[target("power","W",100)];
  ex.warmups=[{...base,label:sport==="run"?"Easy jog":sport==="bike"?"Easy spin":"Easy row",phase:"warmup",durationSeconds:240,targets:easy}];
  const recovery:Segment={...base,phase:"recovery",label:"Easy recovery",durationSeconds:60,targets:[]};
  const hard:Segment={...base,label:sport==="bike"?"Hard effort @ 120–160 W · RPE 8":"Hard effort",durationSeconds:120,rpe:{min:7,max:8}};
  const moderate:Segment={...base,label:"Moderate effort",durationSeconds:90,targets:easy};
  ex.intervalBlocks=[{repeat:2,segments:[hard,recovery,moderate,recovery]},
    {repeat:1,segments:[{...base,label:"Ease off",phase:"cooldown",durationSeconds:180,targets:easy}]}];
}
// Isolate runner-specific cases from the unchanged cross-sport fixtures.
const layout=query.get("labels")
if(sport==="run" && layout){
  const ex=preview.snapshot!.exercises[0]
  const easy=[target("speed","mph",4),target("incline","%",0)]
  const step=(phase:Segment["phase"],label:string,durationSeconds:number,targets=easy):Segment=>
    ({...run,phase,label,durationSeconds,targets})
  ex.warmups=[step("warmup","00:00–02:00 Walk",120),step("warmup","02:00 - 05:00: Easy jog",180)]
  const dense=layout==="dense"
  const work=step("work","Work",120,[target("speed","mph",6,7)])
  const rest=step("recovery","Recovery",60)
  const last=step("work","Work",120,dense?
    [target("speed","mph",10.25,11.75),target("pace","sec/mi",310,340),target("incline","%",0.75,12.5)]:work.targets)
  const repeats=layout==="long"?9:2
  const end=repeats===9?"36:00–39:00":"15:00–18:00"
  ex.intervalBlocks=[
    {repeat:repeats,segments:[work,rest]},
    {repeat:1,segments:[step("transition","Walk",60),last,rest,step("cooldown","Walk ("+end+")",180)]},
  ]
}
function weeklyFixture(published:boolean): TrainingContext {
  const timed=query.has('timed')
  const date='2026-11-10'
  const title='B7W2'
  const cards=[
    ['mobility','Hip mobility','Move through a comfortable range.','Prepare for the next lower-body session.','Gentle',15],
    ['strength','Upper A','Build pressing strength.','Progress the main lifts without rushing.','RPE 7–8',45],
    ['run','Easy intervals','Keep each repeat relaxed.','Accumulate aerobic work between harder days.','Easy',30],
  ] as const
  const purpose='B7W2 — Easy intervals — Keep each repeat relaxed. RPE 3–4. Detailed prescription pending.'
  const legacy=legacyOverview(purpose,title)
  const estimate=estimateDuration({kind:'run',title:legacy.title!,block:title},[22,27].map((min,i)=>({
    id:String(i),kind:'run',title:'B6W1 Easy intervals — '+(3+i)+' × 6 min',block:'Block 6 Week 1',seconds:min*60})))
  return {date,today:'2026-11-09',timeZone:'UTC',preferences:{showPrevious:false,trainingFocus:null},
    selectedWeek:{label:weekLabel(title),methodology:{weeklyStructure:[{weekday:2,slots:['Run','Upper A','Hip mobility']}],progressionRules:[]}},
    workouts:[],weeklyHandoffs:[],hasMoreWorkouts:false,strategicBlocks:{active:null,priorCloseout:null,weeklyHandoffs:[]},
    calendar:trainingWeek(date).map(day=>({date:day,workoutCount:day===date?3:0})),
    dateOnlyWorkouts:cards.map(([kind,name,objective,rationale,intensity,minutes])=>({
      id:kind,kind,purpose:kind==='run'?purpose:objective,trainingDate:date,scheduledAt:null,block:{title,goal:'Weekly focus',methodology:null},
      ...(kind==='run'?{estimate}:{intent:{title:title+' — '+name,objective,rationale,intensity,expectedDurationMinutes:{min:minutes,max:minutes}}}),
      ...(kind==='strength' && {estimate:{minutes,samples:3}}),
      ...(query.has('cancel') && kind==='strength' && {cancelled:true}),
      prescription:query.has('split') && kind!=='strength'?{
        revision:1,title:name,reason:'Approved',approvedAt:date,source:'manual',approvalNote:null,overview:null,
        exercises:[{position:1,key:'flow',name:'Timed movement',sets:null,reps:null,durationSeconds:180,restSeconds:null,target:null,notes:null,previous:null}]
      }:published && kind==='strength'?{
        revision:1,title:title+' — '+name+(timed?' + 4 min mobility':''),reason:'Approved prescription',approvedAt:date,source:'manual',approvalNote:null,
        overview:{expectedDurationMinutes:{min:50,max:55},rationale:timed?'Press plus 4 min mobility (50–55 min total). Keep control.':null,rpe:null},
        exercises:[{position:1,key:'press',name:'Bench press',sets:3,reps:6,durationSeconds:null,restSeconds:120,
          target:null,notes:null,previous:null,adjustments:[{condition:'If fatigued',action:'Reduce the load'}]},
          ...(timed?[{position:2,key:'cat-cow',name:'Cat cow',sets:4,reps:null,durationSeconds:60,restSeconds:null,target:null,notes:'Breathe evenly',previous:null}]:[]),
          ...(query.has('embedded')?[{position:2,key:'hip-mobility',name:'Hip flow',sets:null,reps:null,durationSeconds:300,restSeconds:null,target:null,notes:'Move slowly',previous:null}]:[])]
      }:null,
    })),
  }
}
if(query.has('calendar'))globalThis.fetch=async()=>Response.json({workout:null})
if(query.has('recovery')){
  let pending:string|undefined,attachment:string|undefined
  const linked=new Set<string>()
  globalThis.fetch=async(url,init)=>{
    if(String(url).includes('/recovery/fit')){
      const command=JSON.parse(String(init?.body))
      if(command.action==='list')return Response.json({choices:[{id:47,name:'Synthetic flow',origin:'peloton_import'},{id:48,name:'Synthetic watch',origin:'garmin_device'},{id:49,name:'Previous day',origin:'garmin_device'}]})
      const watch=command.source.activityId===48
      const hash=watch?'watch':'class'
      if(command.action==='preview')return Response.json({provider:command.source.file?'fit_upload':'garmin',id:watch?'48':'47',sport:'yoga',
        origin:watch?'garmin_device':'peloton_import',hash,start:command.source.activityId===49?new Date('2026-11-09T23:55').toISOString():new Date('2026-11-10T'+(watch?'08:01':'08:00')).toISOString(),
        seconds:1200,avgHeartRate:watch?100:null})
      if(command.session!=='saved'||command.revision!==1||command.confirmedHash!==hash||!command.idempotencyKey)
        return new Response('',{status:400})
      if(linked.has(hash)&&attachment!==init?.body)throw Error('Changed retry key')
      linked.add(hash)
      if(!attachment && (innerWidth===375||linked.size===2)){
        attachment=String(init?.body);throw Error('Synthetic lost recording response')
      }
      return Response.json({evidenceId:hash})
    }
    if(String(url).includes('/results?session=saved'))return Response.json({sessionId:'saved',sourceResult:{evidence:[...linked].map(hash=>({
      id:hash,evidence:{summary:[],contentSha256:hash,provider:'garmin',startUtc:'2026-11-10T08:00:00Z'}
    }))}})
    if(String(url).includes('/recovery?')) return Response.json({date:'2026-11-10',plans:[
      {id:'first',revision:1,title:'Synthetic morning flow'},
      {id:'second',revision:0,title:'Synthetic second session with a long activity description on a small screen'},
    ]})
    if(init?.method==='POST'){
      const body=String(init.body), command=JSON.parse(body)
      if(command.plan?.id!=='second' || command.minutes!==20 || command.sessionRpe!==1.5 ||
        command.activity!=='Yoga' || !command.idempotencyKey || pending && body!==pending) return new Response('',{status:400})
      if(!pending){pending=body;throw Error('Synthetic lost response')}
      return Response.json({plannedSessionId:'second',actualSessionId:'saved',completedAt:'2026-11-10T08:20:00Z',recovery:{minutes:20}})
    }
    return Response.json({workout:pending && String(url).endsWith('workout=second') ?
      {id:'saved',revision:1,status:'completed',completedAt:'2026-11-10T08:20:00Z'}:null})
  }
}
if(query.has('effort'))globalThis.fetch=async(url)=>Response.json(String(url).includes('/sources')?
  {sessionRevision:1,evidenceRevision:0,status:'needs_confirmation',candidates:[{activityId:910,name:'Morning run',modality:'run',
    origin:'garmin_device',startUtc:'2026-11-10T12:00:00Z',durationSeconds:1800,distanceMeters:null,compatible:true,linked:false}]}:
  result(preview))
createRoot(document.querySelector("#root")!).render(
  query.has('calendar')?<TrainingCalendar context={weeklyFixture(query.get('calendar')==='1')}/>:
  query.has('effort')?<main className={shell.shell}><div className={shell.content}><WorkoutPlayer workout={preview}/></div></main>:
  mode||phased?<main className={shell.shell}><div className={shell.content}><section aria-label="Workout player"><PlayerView workout={phased?preview:sample} data={result(phased?preview:sample)} busy={false} changed={()=>{}} save={async()=>{}}/></section></div></main>:query.has("flow")?<main className={shell.shell}><div className={shell.content}><article className={shell.workout} style={{overflow:"clip"}}>
    {query.has("player")&&!flowStarted?<WorkoutPreview plan={{snapshot:flow.snapshot!,revision:previewRevision}} workoutId={flow.id} returnHref={"?flow="+query.get("flow")}/>:
    query.has("player")?<WorkoutPlayer workout={flow} returnHref={"?flow="+query.get("flow")}/>:<SessionStart workoutId={flow.id} prescriptionRevision={1}/>}
  </article></div></main>:<main className={shell.shell}><div className={shell.content}>
    {workouts.map(workout => <article className={shell.workout} key={workout.id}><div className={shell.startArea}>
      {workout.status === "completed" ? (
        <WorkoutPlayer workout={workout} onBack={() => {}} />
      ) : (
        <PlayerView workout={workout} data={result(workout)} busy={false}
          save={async () => { throw Error("Layout fixture has no write service"); }} changed={() => {}} />
      )}
    </div></article>)}
    <article className={shell.workout} data-completion-probe="strength">
      <div className={shell.startArea}>
        <WorkoutPlayer workout={strengthSession} onBack={() => {}} />
      </div>
    </article>
  </div></main>,
);
