'use client'
import {useRef,useState} from 'react'
import {localTrainingDate} from '@/lib/training/context-models'
import type {SourceResult} from '@/lib/training/source-evidence-models'
import styles from './stunna.module.css'

type Source={file:string}|{activityId:number;date:string}
type Choice={id:number;name:string;start:string|null;seconds:number|null;origin:string}
type Preview={provider:string;id:string;origin:string;start:string;seconds:number;hash:string;sport:string;hasHeartRate?:boolean;avgHeartRate?:number;measurements?:string[]}
type Picked={source:Source;preview:Preview;key:string}
function compatible(a:Preview,b:Preview){
  const x=Date.parse(a.start),y=Date.parse(b.start)
  const overlap=Math.min(x+a.seconds*1000,y+b.seconds*1000)-Math.max(x,y)
  return Math.abs(x-y)<=300000 && overlap>=750*Math.max(a.seconds,b.seconds)
}
function details(p:Preview){
  if(p.avgHeartRate)return 'Average heart rate '+p.avgHeartRate+' bpm'
  if(p.hasHeartRate)return 'Heart-rate samples'
  if(p.measurements?.length)return p.measurements.map(x=>x.replace(/([A-Z])/g,' $1').toLowerCase()).join(' · ')
  return 'Timing only'
}
type Session={session:string;revision:number}

function label(origin?:string){
  return origin==='peloton_import'?'Peloton':origin==='garmin_device'?'Garmin':'FIT'
}
function timing(start:string|null,seconds?:number|null){
  return [start && new Date(start).toLocaleString(),seconds && Math.round(seconds/60)+' min'].filter(Boolean).join(' · ')
}
async function request(data:unknown){
  const response=await fetch('/api/training/recovery/fit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
  if(!response.ok) {
    const message=response.status===401?'Sign in again to load recordings.':
      response.status>=500?'Recording unavailable. Retry or use a local FIT file.':(await response.json()).error
    throw Error(message)
  }
  return response.json()
}

export function RecoveryFit({day,session,result,locked=false,onBusy,onTiming}:{
  onTiming?:(start?:string,seconds?:number,explicit?:boolean)=>void
  day:string;session?:Session;result?:SourceResult;locked?:boolean;onBusy?:(value:boolean)=>void
}) {
  const [choices,setChoices]=useState<Choice[]>()
  const [pending,setPending]=useState<Picked[]>([])
  const [truncated,setTruncated]=useState(false)
  const [listDay,setListDay]=useState('')
  const preferred=(rows:Picked[])=>(rows.find(r=>r.preview.origin==='garmin_device')??rows[0])?.preview
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone
  const primary=preferred(pending)
  const suggestion=primary && localTrainingDate(new Date(primary.start),zone)!==day?primary:undefined
  function select(next:Picked[]){
    setPending(next)
    if(session)return
    const p=preferred(next)
    if(p && localTrainingDate(new Date(p.start),zone)!==day)return
    onTiming?.(p?.start,p?.seconds)
  }
  const [saved,setSaved]=useState(result?.evidence??[])
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [open,setOpen]=useState(false)
  const running=useRef(false)
  async function run(work:()=>Promise<void>){
    if(running.current||locked)return
    running.current=true
    setBusy(true);onBusy?.(true);setError('')
    try{await work()}
    catch(e){setError(e instanceof Error && !(e instanceof TypeError)?e.message:'Check the connection and retry.')}
    finally{setBusy(false);onBusy?.(false);running.current=false}
  }
  async function preview(source:Source){
    const data=await request({action:'preview',source})
    if(pending.some(r=>r.preview.hash===data.hash)||saved.some(r=>r.evidence.contentSha256===data.hash))
      throw Error('This recording is already selected or attached.')
    const first=pending[0]?.preview
    const other=first?.origin??saved[0]?.evidence.recording?.origin
    if((first||saved.length) && !(other==='garmin_device' && data.origin==='peloton_import'||other==='peloton_import' && data.origin==='garmin_device'))
      throw Error('Choose one verified Garmin and one Peloton recording. Remove a selection to replace it.')
    if(first && !compatible(first,data))
      throw Error('Times conflict: '+timing(data.start,data.seconds)+'. Remove the first selection to switch recordings.')
    select([...pending,{source,preview:data,key:crypto.randomUUID()}])
  }
  async function upload(file:File){
    if(!/\.fit$/i.test(file.name)||!file.size||file.size>1048576)throw Error('Choose a .fit file up to 1 MiB.')
    const bytes=new Uint8Array(await file.arrayBuffer())
    let binary=''
    for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
    await preview({file:btoa(binary)})
  }
  async function attachOne(item:Picked){
    if(!session)return
    const receipt=await request({action:'attach',...session,source:item.source,confirmedHash:item.preview.hash,idempotencyKey:item.key})
    const response=await fetch('/api/training/results?session='+session.session,{cache:'no-store'})
    if(!response.ok)throw Error('Recording unconfirmed. Retry to verify.')
    const data=await response.json()
    const result:SourceResult=data.sourceResult
    if(data.sessionId!==session.session || !result?.evidence.some(row=>row.id===receipt.evidenceId &&
        row.evidence.contentSha256===item.preview.hash))throw Error('Recording unconfirmed. Retry to verify.')
    setSaved(result.evidence)
    setPending(prev=>prev.filter(r=>r.key!==item.key))
  }
  async function attach(){
    for(const item of pending)await attachOne(item)
    setOpen(false)
  }

  return <div className={styles.fit}>
    {saved.map(({id,evidence:e})=><p role="status" key={id}>Attached · {e.provider==='garmin'?'Synced':'Uploaded'} {label(e.recording?.origin)} · {timing(e.startUtc,e.summary.find(m=>m.field==='elapsedSeconds')?.value)}</p>)}
    {saved.length<2 && !open && <button type="button" disabled={locked} onClick={()=>setOpen(true)}>Add FIT recording (optional)</button>}
    {open && <fieldset disabled={locked||busy}>
      <legend>FIT recording</legend>
      {pending.map(item=><div className={styles.fit} key={item.key}>
        <strong>{label(item.preview.origin)} · {item.preview.sport} · {item.preview.provider==='garmin'?'Synced #'+item.preview.id:'Phone file'}</strong>
        <p>{timing(item.preview.start,item.preview.seconds)}</p>
        <p>{details(item.preview)}</p>
        <button type="button" onClick={()=>{select(pending.filter(p=>p!==item));setError('')}}>Remove {label(item.preview.origin)}</button>
      </div>)}
      {!session && suggestion && <button type="button" onClick={()=>{
        onTiming?.(suggestion.start,suggestion.seconds,true);setChoices(undefined)
      }}>Use recording date and time · {timing(suggestion.start,suggestion.seconds)}</button>}
      {!!pending.length && (session ?
        <button type="button" onClick={()=>run(attach)}>{pending.length===2?'Confirm both recordings':'Confirm attachment'}</button> :
        <p>Save recovery first, then confirm {pending.length===2?'both recordings':'this recording'}.</p>)}
      {pending.length+saved.length<2 && <>
        <button type="button" onClick={()=>run(async()=>{
          const data=await request({action:'list',date:day})
          setChoices(data.choices);setTruncated(!!data.truncated);setListDay(day)
        })}>Find synced recordings</button>
        {listDay===day && choices?.length===0 && <p>No nearby recordings found.</p>}
        {listDay===day && truncated && <p>Only the first 60 nearby activities were checked. You can choose a file below.</p>}
        {listDay===day && choices?.filter(c=>!pending.some(r=>'activityId' in r.source && r.source.activityId===c.id)).map(c=>
          <button type="button" key={c.id} onClick={()=>run(()=>preview({activityId:c.id,date:day}))}>
            {label(c.origin)} · {c.name} · {timing(c.start,c.seconds)}
          </button>)}
        <label>Choose .fit from Files (up to 1 MiB)<input type="file" accept=".fit" onChange={event=>{
          const file=event.target.files?.[0]
          event.target.value=''
          if(file)void run(()=>upload(file))
        }}/></label>
      </>}
      {busy && <p role="status">Checking recording…</p>}
      {error && <p role="alert">{session?'Recovery saved. ':''}{error}</p>}
      <button type="button" onClick={()=>{setOpen(false);setChoices(undefined);if(pending.length)select([]);setError('')}}>Cancel recording</button>
    </fieldset>}
  </div>
}
