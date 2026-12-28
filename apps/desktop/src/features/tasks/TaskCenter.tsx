import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { formatBytes } from "../../format";
import { multitask } from "./multitask";
import { cancelParkedProduction, cancelProduction, isProductionActive, loadParkedProductions, loadProductions, MAX_ACTIVE_PRODUCTIONS, pauseProduction, resumeParkedProduction, subscribeParkedProductions, subscribeProductions, type AiProduction } from "../ai-edit/production";
import { Activity, CheckCircle2, ChevronDown, CircleAlert, Clock3, LoaderCircle, Terminal, X, XCircle } from "lucide-react";

type TaskKind = "hyperframes" | "local-ai" | "download" | "import" | "trim" | "transcription" | "translation" | "export" | "installation" | "materials" | "dependencies" | "voice";
type TaskStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
type TaskEvent = { type:"started"|"queued"|"progress"|"completed"|"failed"|"cancelled"; schedulerId?:string; id:string; kind:TaskKind; title:string; message:string; timestamp:number; progress?:number|null; log?:string };
type TaskRecord = { schedulerId?:string; id:string; kind:TaskKind; title:string; status:TaskStatus; progress:number|null; message:string; logs:string[]; updatedAt:number; activityState?:string; activitySource?:string; inactiveSeconds?:number; processAlive?:boolean };
type ProgressPayload = { projectId:string; status?:string; stage?:string; percent?:number; message:string };
type ResourceProgressPayload = { resourceId:string; status?:"running"|"completed"|"failed"; percent?:number; message:string };
type DependencyQueuePayload = { taskKind?:string; taskTitle?:string; status?:string; progress?:number|null; current?:string; completed?:number; total?:number; downloadedBytes?:number; speedBytesPerSecond?:number; error?:string|null; failedDependencies?:string[]; results?:Array<{id?:string;status?:string;message?:string;path?:string}>; logs?:Array<{channel?:string;message?:string}>; activityState?:string; activitySource?:string; inactiveSeconds?:number; processAlive?:boolean };

const EVENT = "nova:task-center";
const clock = () => new Date().toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit",second:"2-digit"});
const labels:Record<TaskKind,string> = {hyperframes:"HyperFrames","local-ai":"IA local",download:"Download",import:"Importação",trim:"Recorte",transcription:"Transcrição",translation:"Tradução",export:"Exportação",installation:"Instalação",materials:"Materiais",dependencies:"Biblioteca de dependências",voice:"Preparação de voz"};

export function publishTaskEvent(event:TaskEvent) {
  window.dispatchEvent(new CustomEvent<TaskEvent>(EVENT,{detail:event}));
}
/** Multitarefas: leves em paralelo; pesadas (exportação, transcrição,
 *  alinhamento word-by-word, HyperFrames) em fila serial 1 por vez. */
export async function runTrackedTask<T>(kind:TaskKind,title:string,action:(report:(message:string,progress?:number|null,log?:string)=>void)=>Promise<T>):Promise<T> {
  const id=crypto.randomUUID();
  const report=(message:string,progress:number|null=null,log?:string)=>publishTaskEvent({type:"progress",id,kind,title,message,progress,log,timestamp:Date.now()});
  const lightSave = kind==="export" && /^(salvar|save)/i.test(title);
  const handle = multitask.submit({ kind, title, lane: lightSave ? "light" : undefined,
    onQueued: info => publishTaskEvent({type:"queued",id,schedulerId:info.id,kind,title,
      message:`Na fila do processamento pesado (${info.queuePosition}ª) — as outras criações seguem.`,timestamp:Date.now()}),
    onStart: info => publishTaskEvent({type:"started",id,schedulerId:info.id,kind,title,message:"Preparando tarefa...",timestamp:Date.now()}),
  }, () => action(report));
  try { const result=await handle.promise; publishTaskEvent({type:"completed",id,kind,title,message:"Tarefa concluída com sucesso.",timestamp:Date.now()}); return result; }
  catch(error) { const cancelled = (error as {code?:string})?.code==="TASK_CANCELLED";
    publishTaskEvent({type:cancelled?"cancelled":"failed",id,kind,title,message:cancelled?"Cancelada na fila.":error instanceof Error?error.message:String(error),timestamp:Date.now()}); throw error; }
}
export const cancelQueuedTask = (schedulerId: string) => multitask.cancel(schedulerId);

export default function TaskCenter({ inline = false }: { inline?: boolean } = {}) {
 const [tasks,setTasks]=useState<TaskRecord[]>([]);
 const [open,setOpen]=useState(false);
 const [cancelBusy,setCancelBusy]=useState(false);
 const [productions,setProductions]=useState<AiProduction[]>(()=>loadProductions());
 useEffect(()=>subscribeProductions(setProductions),[]);
 const activeProductionsList=productions.filter(isProductionActive);
 const production=activeProductionsList[0]??null;
 const [parked,setParked]=useState<AiProduction[]>(()=>loadParkedProductions());
 useEffect(()=>subscribeParkedProductions(setParked),[]);
 const suspendedList=[...productions.filter(p=>p.status==="suspended"),...parked.filter(p=>!productions.some(x=>x.id===p.id))];
 const [clockNow,setClockNow]=useState(Date.now());
 const activeEventKinds=useRef(new Set<TaskKind>());
 const activeCount=useMemo(()=>tasks.filter(t=>t.status==="running"||t.status==="queued").length,[tasks])+activeProductionsList.length;
 // Relógio de 1s só quando o painel está aberto e há tarefa ativa (antes
 // re-renderizava o TaskCenter inteiro a cada segundo, mesmo fechado/ocioso).
 useEffect(()=>{if(!open||activeCount===0)return;setClockNow(Date.now());const timer=window.setInterval(()=>setClockNow(Date.now()),1000);return()=>window.clearInterval(timer);},[open,activeCount]);
 useEffect(()=>{
  const handle=(raw:Event)=>{const event=(raw as CustomEvent<TaskEvent>).detail;if(!event)return;
   setTasks(current=>{
    if(event.type==="started"||event.type==="queued"){const rec:TaskRecord={id:event.id,schedulerId:event.schedulerId,kind:event.kind,title:event.title,status:event.type==="queued"?"queued":"running",progress:null,message:event.message,logs:[clock()+"  "+event.message],updatedAt:event.timestamp};return [rec,...current.filter(t=>t.id!==event.id)].slice(0,15);}
    if(event.type==="progress"){const prev=current.find(task=>task.id===event.id);const nextProgress=event.progress==null?prev?.progress:Math.max(0,Math.min(100,event.progress));if(prev&&!event.log&&prev.message===event.message&&prev.progress===nextProgress)return current;return current.map(task=>task.id!==event.id?task:{...task,progress:nextProgress??task.progress,message:event.message,updatedAt:event.timestamp,logs:event.log?[...task.logs,clock()+"  "+event.log].slice(-80):task.logs});}
    const status:TaskStatus=event.type==="completed"?"completed":event.type==="cancelled"?"cancelled":"failed";
    return current.map(task=>task.id!==event.id?task:{...task,status,progress:status==="completed"?100:task.progress,message:event.message,updatedAt:event.timestamp,logs:[...task.logs,clock()+"  "+event.message].slice(-80)});
   });
   if(event.type==="started"||event.type==="queued"){activeEventKinds.current.add(event.kind);setOpen(true);}
   else if(event.type!=="progress")activeEventKinds.current.delete(event.kind);
  };
  window.addEventListener(EVENT,handle);return()=>window.removeEventListener(EVENT,handle);
 },[]);
 useEffect(()=>{
  let disposed=false;let unlisteners:Array<()=>void>=[];
  const update=(kind:TaskKind,progress:number|null,message:string,status?:string)=>{
   const terminal=status==="completed"||status==="done"||progress===100;
   const failed=status==="failed"||status==="error";
   if(!activeEventKinds.current.has(kind)&&!terminal&&!failed){activeEventKinds.current.add(kind);setOpen(true);}
   if(terminal||failed)activeEventKinds.current.delete(kind);
   setTasks(current=>{
    const index=current.findIndex(t=>t.kind===kind&&t.status==="running");
    const now=Date.now();
    if(index<0){
     const title:Record<TaskKind,string>={hyperframes:"HyperFrames (render motion)","local-ai":"IA local (rascunho)",download:"Download de mídia",import:"Importação de mídia",trim:"Recorte de vídeo",transcription:"Transcrição",translation:"Tradução",export:"Exportação",installation:"Instalação de recurso",materials:"Processamento de Materiais",dependencies:"Biblioteca de dependências",voice:"Preparação de voz"};
     const created:TaskRecord={id:crypto.randomUUID(),kind,title:title[kind],status:failed?"failed":terminal?"completed":"running",progress:progress==null?(terminal?100:null):Math.max(0,Math.min(100,progress)),message,logs:[clock()+"  "+message],updatedAt:now};
     return [created,...current].slice(0,15);
    }
    const prev=current[index];const nextProgress=terminal?100:progress==null?prev.progress:Math.max(0,Math.min(100,progress));const nextStatus=failed?"failed":terminal?"completed":prev.status;
    if(prev.message===message&&prev.progress===nextProgress&&prev.status===nextStatus)return current;
    return current.map((t,i)=>i!==index?t:{...t,status:nextStatus,progress:nextProgress,message,updatedAt:now,logs:t.logs[t.logs.length-1]?.endsWith(message)?t.logs:[...t.logs,clock()+"  "+message].slice(-80)});
   });
  };
  Promise.all([
   listen<ProgressPayload>("media-task-progress",e=>{const p=e.payload;update("download",p.percent??null,p.message,p.status);}),
   listen<{percent?:number|null;status?:string;speed?:string;eta?:string}>("youtube-download-progress",e=>{const p=e.payload;const message=[p.status==="completed"?"Download finalizado.":"Baixando vídeo...",p.speed,p.eta?"Restante: "+p.eta:""].filter(Boolean).join(" · ");update("download",p.percent??null,message,p.status==="completed"?"completed":p.status);}),
   listen<ProgressPayload>("transcription-progress",e=>{const p=e.payload;update("transcription",p.percent??null,p.message,p.status);}),
   listen<ProgressPayload>("translation-progress",e=>{const p=e.payload;update("translation",p.percent??null,p.message,p.status);}),
   listen<ProgressPayload>("export-progress",e=>{const p=e.payload;update("export",p.percent??null,p.message||"Renderizando mídia...",p.status);}),
   listen<ResourceProgressPayload>("resource-install-progress",e=>{const p=e.payload;update("installation",p.percent??null,(p.resourceId==="ffmpeg"?"FFmpeg + FFprobe":p.resourceId)+": "+p.message,p.status);})
  ]).then(items=>{if(disposed)items.forEach(fn=>fn());else unlisteners=items;}).catch(error=>console.error("Falha ao acompanhar processamentos:",error));
  return()=>{disposed=true;unlisteners.forEach(fn=>fn());};
 },[]);
 useEffect(()=>{
  let disposed=false;
  let timeout:number|undefined;
  let inFlight=false;
  let terminalHandled=false;
  let wasActive=false;
  let nextDelay=4000;
  const poll=async()=>{
   if(inFlight||disposed)return;
   // Janela oculta: não invoca o backend; retoma em até 5s ao voltar.
   if(document.hidden){timeout=window.setTimeout(poll,5000);return;}
   inFlight=true;nextDelay=4000;
   try{
    const payload=await invoke<DependencyQueuePayload>("nova_dependency_queue_status");
    if(disposed)return;
    if(payload.taskKind==="audio")return;
    const rawStatus=payload.status??"idle";
    const active=["queued","installing","cancelling"].includes(rawStatus);
    nextDelay=active?1000:4000;
    if(rawStatus==="idle"){wasActive=false;return;}
    if(active&&!wasActive)setOpen(true);
    wasActive=active;
    if(!active&&terminalHandled)return;
    if(active)terminalHandled=false;
    else terminalHandled=true;
    const status:TaskStatus=active?"running":rawStatus==="completed"?"completed":rawStatus==="cancelled"?"cancelled":"failed";
    const progress=typeof payload.progress==="number"&&Number.isFinite(payload.progress)?Math.max(0,Math.min(100,payload.progress)):status==="completed"?100:null;
    const details=[payload.current||"Preparando a biblioteca de dependências"];
    if(typeof payload.completed==="number"&&typeof payload.total==="number"&&payload.total>0)details.push(`${payload.completed}/${payload.total} dependências`);
    if(typeof payload.downloadedBytes==="number")details.push(`${formatBytes(payload.downloadedBytes)} baixados`);
    if(typeof payload.speedBytesPerSecond==="number"&&payload.speedBytesPerSecond>0)details.push(`${formatBytes(payload.speedBytesPerSecond)}/s`);
    const message=details.join(" · ");
    const now=Date.now();
    setTasks(current=>{
     const id="nova-dependencies";
     const previous=current.find(task=>task.id===id);
     const logs=previous?.logs??[];
     const progressLog=logs[logs.length-1]?.endsWith(message)?[]:[clock()+"  "+message];
     const liveLogs=(payload.logs??[])
      .filter(entry=>typeof entry.message==="string"&&entry.message.trim().length>0)
      .map(entry=>(entry.channel==="stderr"?"STDERR: ":"LOG: ")+entry.message!.trim());
     const resultLogs=(payload.results??[])
      .filter(result=>result.status==="error")
      .map(result=>{const dependencyId=result.id??"dependência desconhecida";const detail=result.message??"O instalador não forneceu detalhes do erro.";return "FALHA ["+dependencyId+"]\n"+detail;});
     const failureLog=payload.error?.trim()?[`DIAGNÓSTICO COMPLETO\n${payload.error.trim()}`]:[];
     const additions=[...progressLog,...liveLogs,...resultLogs,...failureLog].filter(line=>!logs.includes(line));
     // Sem mudança visível, mantém a referência: nada de re-render a cada poll.
     const inactiveChanged=typeof payload.inactiveSeconds==="number"&&Math.abs((previous?.inactiveSeconds??-999)-payload.inactiveSeconds)>=5;
     if(previous&&!additions.length&&!inactiveChanged&&previous.status===status&&previous.progress===progress&&previous.message===message&&previous.activityState===payload.activityState&&previous.processAlive===payload.processAlive)return current;
     const nextLogs=[...logs,...additions].slice(-80);
     const task:TaskRecord={id,kind:"dependencies",title:"Biblioteca de dependências",status,progress,message,logs:nextLogs,updatedAt:now,activityState:payload.activityState,activitySource:payload.activitySource,inactiveSeconds:payload.inactiveSeconds,processAlive:payload.processAlive};
     return [task,...current.filter(item=>item.id!==id)].slice(0,15);
    });
   }catch(error){
    console.error("Falha ao consultar a fila de dependências:",error);
   }finally{
    inFlight=false;
    if(!disposed)timeout=window.setTimeout(poll,nextDelay);
   }
  };
  void poll();
  return()=>{disposed=true;if(timeout!==undefined)window.clearTimeout(timeout);};
 },[]);
 if(typeof window==="undefined")return null;
 const cancelDependencyTask=async()=>{
  if(cancelBusy)return;
  setCancelBusy(true);
  try{
   await invoke("cancel_nova_dependency_queue");
   setTasks(current=>current.map(task=>task.id!=="nova-dependencies"?task:{...task,message:"Solicitação de cancelamento enviada ao processo...",logs:[...task.logs,clock()+"  Solicitação de cancelamento enviada."].slice(-80),updatedAt:Date.now()}));
  }catch(error){
   setTasks(current=>current.map(task=>task.id!=="nova-dependencies"?task:{...task,message:"Não foi possível cancelar: "+String(error),logs:[...task.logs,clock()+"  Falha ao solicitar cancelamento: "+String(error)].slice(-80),updatedAt:Date.now()}));
  }finally{setCancelBusy(false);}
 };
 const clear=()=>setTasks(current=>current.filter(t=>t.status==="running"||t.status==="queued"));
 return <div className={"nova-task-center" + (inline ? " is-inline" : "")}>
  <button className={"nova-task-trigger"+(activeCount?" is-active":"")} onClick={()=>setOpen(v=>!v)} aria-expanded={open}>
   {activeCount?<LoaderCircle className="nova-spin" size={16}/>:<Activity size={16}/>}<span>Processamentos</span>{activeCount>0&&<b>{activeCount}</b>}
  </button>
  {open&&<section className="nova-task-panel" role="dialog" aria-label="Central de processamento">
   <header className="nova-task-header"><div><span className="nova-task-kicker">NOVA GENERATOR</span><h3>Central de processamento</h3><small>{activeCount?activeCount+" tarefa(s) em andamento":"Acompanhe suas tarefas recentes"}</small></div><button className="nova-task-close" onClick={()=>setOpen(false)} title="Fechar"><X size={17}/></button></header>
   <div className="nova-task-list">{activeProductionsList.map(prod=><article className="nova-task-card task-running" key={prod.id}><div className="nova-task-card-head"><span className="nova-task-icon"><LoaderCircle className="nova-spin" size={15}/></span><div><b>Produção{prod.projectName?": "+prod.projectName:""}</b><small>{prod.status==="waiting_agent"?"Esperando o agente":prod.status==="paused"?"Pausada":"Em andamento"} · {prod.stage} · {activeProductionsList.length}/{MAX_ACTIVE_PRODUCTIONS} simultâneas</small></div>{prod.percent!=null&&<strong>{Math.round(prod.percent)}%</strong>}</div><div className="nova-task-track"><i className={prod.percent==null?"indeterminate":""} style={{width:(prod.percent??28)+"%"}}/></div><p className="nova-task-message">{prod.message}</p><button className="nova-task-cancel" onClick={()=>pauseProduction(prod.id)}>Pausar esta</button><button className="nova-task-cancel" onClick={()=>cancelProduction(false,prod.id)}>Encerrar esta</button></article>)}{suspendedList.map(p=><article className="nova-task-card" key={p.id}><div className="nova-task-card-head"><span className="nova-task-icon"><Clock3 size={15}/></span><div><b>Produção pausada{p.projectName?": "+p.projectName:""}</b><small>Estado preservado · {p.stage}</small></div></div><p className="nova-task-message">{p.message}</p><button className="nova-task-cancel" onClick={()=>resumeParkedProduction(p.id)}>Retomar</button><button className="nova-task-cancel" onClick={()=>{if(productions.some(x=>x.id===p.id))cancelProduction(false,p.id);else cancelParkedProduction(p.id);}}>Encerrar</button></article>)}{tasks.length===0&&activeProductionsList.length===0&&suspendedList.length===0?<div className="nova-task-empty"><Clock3 size={24}/><b>Nenhuma tarefa recente</b><span>Downloads, transcrições, traduções, Materiais e exportações aparecerão aqui.</span></div>:
    tasks.map(task=><article className={"nova-task-card task-"+task.status} key={task.id}>
     <div className="nova-task-card-head"><span className="nova-task-icon">{task.status==="running"?<LoaderCircle className="nova-spin" size={15}/>:task.status==="completed"?<CheckCircle2 size={15}/>:task.status==="cancelled"?<XCircle size={15}/>:<CircleAlert size={15}/>}</span><div><b>{task.title}</b><small>{labels[task.kind]} · {task.status==="queued"?"Na fila (pesado)":task.status==="running"?"Em andamento":task.status==="completed"?"Concluída":task.status==="cancelled"?"Cancelada":"Falhou"}</small></div>{task.progress!=null&&<strong>{Math.round(task.progress)}%</strong>}</div>
     <div className="nova-task-track"><i className={task.progress==null&&task.status==="running"?"indeterminate":""} style={{width:task.progress==null?(task.status==="completed"?"100%":"28%"):task.progress+"%"}}/></div>
     <p className="nova-task-message">{task.message}</p>
     {task.status==="running"&&(()=>{const inactive=task.id==="nova-dependencies"&&typeof task.inactiveSeconds==="number"?task.inactiveSeconds:Math.max(0,Math.floor((clockNow-task.updatedAt)/1000));const state=task.id==="nova-dependencies"?(task.activityState??"unknown"):inactive>=120?"possible_stall":inactive>=20?"waiting":"active";return <div className={"nova-task-activity activity-"+state}><span className="nova-task-activity-dot"/><span>{state==="possible_stall"?"Possível travamento · sem atualização observável":state==="waiting"?"Aguardando atualização do processo":state==="cancelling"?"Cancelamento em andamento":state==="active"?"Atividade recente":task.processAlive===false?"Processo não está ativo":"Monitorando atividade"}</span>{task.activitySource&&<small>{task.activitySource}</small>}<small>{inactive}s sem atualização</small>{task.processAlive===true&&<small>Aplicativo ativo</small>}</div>;})()}
     {task.status==="queued"&&task.schedulerId&&<button className="nova-task-cancel" onClick={()=>cancelQueuedTask(task.schedulerId!)}>Cancelar da fila</button>}
     {task.id==="nova-dependencies"&&task.status==="running"&&<button className="nova-task-cancel" onClick={()=>void cancelDependencyTask()} disabled={cancelBusy||task.activityState==="cancelling"}>{cancelBusy||task.activityState==="cancelling"?"Cancelando...":"Cancelar processamento"}</button>}
     <details className="nova-task-logs" open={task.status!=="completed"}><summary><Terminal size={13}/> Detalhes e diagnóstico <span>{task.logs.length}</span><ChevronDown className="nova-task-chevron" size={13}/></summary><div>{task.logs.map((line,i)=><p key={task.id+"-"+i}>{line}</p>)}</div></details>
    </article>)}
   </div>
   <footer className="nova-task-footer"><button onClick={clear} disabled={tasks.every(t=>t.status==="running"||t.status==="queued")}>Limpar concluídas</button><span>As tarefas continuam enquanto você trabalha.</span></footer>
  </section>}
 </div>;
}
