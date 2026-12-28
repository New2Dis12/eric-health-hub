'use client'
import {useRef,useState} from 'react'
import type {SourceResult} from '@/lib/training/source-evidence-models'
import styles from './stunna.module.css'

type Source={file:string}|{activityId:number;date:string}
type Choice={id:number;name:string;start:string|null;seconds:number|null;origin:string}
type Preview={provider:string;id:string;origin:string;start:string;seconds:number;hash:string;sport:string}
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

export function RecoveryFit({day,session,result,locked=false,onBusy}:{
  day:string;session?:Session;result?:SourceResult;locked?:boolean;onBusy?:(value:boolean)=>void
}) {
  const [choices,setChoices]=useState<Choice[]>()
  const [pending,setPending]=useState<{source:Source;preview:Preview;key:string}>()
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
    setPending({source,preview:data,key:crypto.randomUUID()})
    setChoices(undefined)
  }
  async function upload(file:File){
    if(!/\.fit$/i.test(file.name)||!file.size||file.size>1048576)throw Error('Choose a .fit file up to 1 MiB.')
    const bytes=new Uint8Array(await file.arrayBuffer())
    let binary=''
    for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
    await preview({file:btoa(binary)})
  }
  async function attach(){
    if(!pending||!session)return
    const receipt=await request({action:'attach',...session,source:pending.source,confirmedHash:pending.preview.hash,idempotencyKey:pending.key})
    const response=await fetch('/api/training/results?session='+session.session,{cache:'no-store'})
    if(!response.ok)throw Error('Recording unconfirmed. Retry to verify.')
    const data=await response.json()
    const result:SourceResult=data.sourceResult
    if(data.sessionId!==session.session || !result?.evidence.some(row=>row.id===receipt.evidenceId &&
        row.evidence.contentSha256===pending.preview.hash))throw Error('Recording unconfirmed. Retry to verify.')
    setSaved(result.evidence);setPending(undefined);setOpen(false)
  }
  const recording=pending?.preview
  return <div className={styles.fit}>
    {saved.map(({id,evidence:e})=><p role="status" key={id}>Attached · {e.provider==='garmin'?'Synced':'Uploaded'} {label(e.recording?.origin)} · {timing(e.startUtc,e.summary.find(m=>m.field==='elapsedSeconds')?.value)}</p>)}
    {saved.length<2 && !open && <button type="button" disabled={locked} onClick={()=>setOpen(true)}>Add FIT recording (optional)</button>}
    {open && <fieldset disabled={locked||busy}>
      <legend>FIT recording</legend>
      {recording ? <>
        <p>{recording.provider==='garmin'?'Synced #'+recording.id:'Phone file'} · {label(recording.origin)} · {recording.sport}</p>
        <p>{timing(recording.start,recording.seconds)}</p>
        {session ? <button type="button" onClick={()=>run(attach)}>Confirm attachment</button> :
          <p>Save recovery first, then confirm this recording.</p>}
      </> : <>
        <button type="button" onClick={()=>run(async()=>setChoices((await request({action:'list',date:day})).choices))}>Find synced recordings</button>
        {choices?.length===0 && <p>No nearby recordings found.</p>}
        {choices?.map(c=><button type="button" key={c.id} onClick={()=>run(()=>preview({activityId:c.id,date:day}))}>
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
      <button type="button" onClick={()=>{setOpen(false);setChoices(undefined);setPending(undefined);setError('')}}>Cancel recording</button>
    </fieldset>}
  </div>
}
