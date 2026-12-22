import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save as saveFile } from "@tauri-apps/plugin-dialog";
import { CheckCircle2, Download, FileImage, Film, FolderInput, LoaderCircle, Music2, Scissors, Video, X, Play, Clock3 } from "lucide-react";
import "./MediaWorkspace.css";
import { runTrackedTask } from "../tasks/TaskCenter";
import MediaEditor from "./MediaEditor";
import AiEditPanel, { useAiEdit } from "../ai-edit/AiEditPanel";
import { applyMediaOps } from "../ai-edit/ops-domains";
import { loadProduction, newProduction, saveProduction, subscribeProduction, updateProduction, type AiProduction } from "../ai-edit/production";
import { loadAgentRequests, pendingFromList, subscribeAgentRequests, type AgentRequest } from "../ai-edit/agent-requests";
import { loadIhubSend, sendPackageToIhub, subscribeIhubSend } from "../ihub/ihub";
import type { IhubDidactics, IhubSendState } from "../ihub/didactics";

type Asset = { id:string; name:string; kind:string; sizeBytes:number; source:string; relativePath:string; durationMs?:number|null; sourceVideoId?:string|null; sourceStartMs?:number|null; sourceEndMs?:number|null };
type Inspection = { videoId:string; url:string; title:string; channel?:string|null; durationMs?:number|null; thumbnail?:string|null; qualities:number[] };
type Cache = { videoId:string; title:string; durationMs?:number|null; reused:boolean };
type Progress = { projectId:string; status:string; percent:number; message:string };
const time = (ms?:number|null) => ms == null ? "--:--" : String(Math.floor(ms/60000)).padStart(2,"0") + ":" + String(Math.floor(ms/1000%60)).padStart(2,"0");
const size = (n:number) => n < 1048576 ? Math.round(n/1024) + " KB" : (n/1048576).toFixed(1) + " MB";

export default function MediaWorkspace({projectId,projectName,mediaAssetId,onProjectUpdated}:{projectId:string;projectName:string;mediaAssetId?:string|null;onProjectUpdated?:()=>void}) {
 const [assets,setAssets]=useState<Asset[]>([]),[url,setUrl]=useState(""),[info,setInfo]=useState<Inspection|null>(null),[cache,setCache]=useState<Cache|null>(null);
 const [quality,setQuality]=useState(1080),[start,setStart]=useState(0),[end,setEnd]=useState(0),[busy,setBusy]=useState(false);
 const [error,setError]=useState(""),[notice,setNotice]=useState(""),[progress,setProgress]=useState<Progress|null>(null),[exporting,setExporting]=useState(false);
 const [previewUrl,setPreviewUrl]=useState(""),[trimOpen,setTrimOpen]=useState(false),[editingAsset,setEditingAsset]=useState<Asset|null>(null);
 const videoRef=useRef<HTMLVideoElement|null>(null);
 const [production,setProduction]=useState<AiProduction|null>(()=>loadProduction());
 useEffect(()=>subscribeProduction(setProduction),[]);
 const [agentRequests,setAgentRequests]=useState<AgentRequest[]>(()=>loadAgentRequests());
 useEffect(()=>subscribeAgentRequests(setAgentRequests),[]);
 const pendingRequests=pendingFromList(agentRequests,projectId);
 const [ihubSend,setIhubSend]=useState<IhubSendState>(()=>loadIhubSend());
 useEffect(()=>subscribeIhubSend(setIhubSend),[]);
 const productionRunning=useRef<string|null>(null);
 // Produção IA neste projeto: download → recorte → abre o editor, que roda
 // transcrição/alinhamento/tradução/export. Mesmos comandos da interface.
 async function runProduction(prod:AiProduction){
  if(productionRunning.current===prod.id)return;
  productionRunning.current=prod.id;
  setBusy(true);setError("");
  try{
   setUrl(prod.url);
   updateProduction({stage:"inspect",status:"running",error:null,message:"Consultando o vídeo…"});
   const inspected=await runTrackedTask("download","Consultar vídeo (IA)",()=>invoke<Inspection>("nova_inspect_youtube",{url:prod.url}));
   setInfo(inspected);setQuality(prod.quality);
   const endMs=prod.endMs??inspected.durationMs??null;
   if(endMs===null||endMs-prod.startMs<300)throw new Error("Recorte inválido para a duração do vídeo.");
   updateProduction({stage:"download",percent:1,message:`Baixando "${inspected.title}"…`});
   setProgress({projectId,status:"running",percent:1,message:"Baixando vídeo..."});
   const cached=await runTrackedTask("download","Baixar vídeo original (IA)",()=>invoke<Cache>("nova_prepare_youtube_cache",{projectId,url:inspected.url,maxHeight:prod.quality}));
   setCache(cached);
   updateProduction({stage:"trim",percent:null,message:"Recortando o trecho…",
     artifacts:[{kind:"video_original",id:cached.videoId,name:cached.title}]});
   const asset=await runTrackedTask("trim","Recortar vídeo (IA)",()=>invoke<Asset>("nova_trim_youtube_cache",{projectId,videoId:cached.videoId,startMs:prod.startMs,endMs}));
   setAssets(v=>[asset,...v.filter(a=>a.id!==asset.id)]);
   setNotice("Trecho adicionado ao projeto pela IA.");
   setProgress({projectId,status:"completed",percent:100,message:"Importação concluída."});
   const nextStage=prod.steps[0]??"done";
   updateProduction({assetId:asset.id,assetName:asset.name,stage:nextStage,
     status:prod.steps.length?"running":"completed",
     message:prod.steps.length?"Trecho pronto. Abrindo o editor para o pipeline…":"Produção concluída (sem pipeline).",
     artifacts:[{kind:"video_original",id:cached.videoId,name:cached.title},{kind:"clip",id:asset.id,name:asset.name}]});
   if(prod.steps.length)setEditingAsset(asset);
  }catch(e){
   setError(String(e));
   updateProduction({stage:"failed",status:"failed",error:String(e),message:"Falha na produção."});
  }finally{setBusy(false);productionRunning.current=null;}
 }
 useEffect(()=>{
  const prod=loadProduction();
  if(prod&&prod.status==="running"&&prod.projectId===projectId&&["inspect","create_project","download","trim"].includes(prod.stage))
   void runProduction(prod);
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[projectId]);
 // progresso do download refletido no estado publicado
 useEffect(()=>{
  if(progress&&production?.status==="running"&&production.projectId===projectId&&production.stage==="download")
   updateProduction({percent:progress.percent,message:progress.message});
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[progress]);
 const durationSeconds=(cache?.durationMs??info?.durationMs??0)/1000;
 const refresh=useCallback(async()=>{try{setAssets(await invoke<Asset[]>("list_project_media",{projectId}));}catch(e){setError(String(e));}},[projectId]);
 useEffect(()=>{void refresh();},[refresh]);
 // Mídia única do projeto (sem "arquivos vinculados"): a associada direto;
 // excedentes antigos ficam preservados como legado, fora da UI.
 const media=assets.find(a=>a.id===mediaAssetId)??assets.find(a=>a.kind==="video")??assets[0]??null;
 const legacyCount=media?assets.filter(a=>a.id!==media.id).length:0;
 useEffect(()=>{let stop:(()=>void)|undefined;let disposed=false;listen<Progress>("media-task-progress",e=>{if(e.payload.projectId===projectId)setProgress(e.payload);}).then(fn=>{if(disposed)fn();else stop=fn;}).catch(()=>{});return()=>{disposed=true;stop?.();};},[projectId]);
 // Pacote iHub em memória (mesmo payload do export_package, sem diálogo):
 // é ele que o send_to_ihub / etapa send_ihub manda para a API do iHub.
 async function buildMediaPackage():Promise<unknown>{
   const mediaAssets=await runTrackedTask("export","Preparar JSON do Editor de Mídia",async()=>Promise.all((media?[media]:[]).map(async asset=>{
    const metadata={
     asset_id:asset.id,file_name:asset.name,kind:asset.kind,size_bytes:asset.sizeBytes,
     relative_path:asset.relativePath,source:asset.source,duration_ms:asset.durationMs??null,
     source_video_id:asset.sourceVideoId??null,source_start_ms:asset.sourceStartMs??null,
     source_end_ms:asset.sourceEndMs??null
    };
    if(asset.kind!=="video")return metadata;
    const [cues,translations]=await Promise.all([
     invoke<any[]>("load_project_subtitles",{projectId,assetId:asset.id}),
     invoke<any[]>("load_project_translations",{projectId,assetId:asset.id}).catch(()=>[])
    ]);
    const editorial=await invoke<any>("load_project_editorial_result",{projectId,assetId:asset.id,cues}).catch(()=>null);
    const suggestions=Array.isArray(editorial?.suggestions)?editorial.suggestions:[];
    const captions=cues.map((cue:any,index:number)=>{
     const suggestion=suggestions.find((item:any)=>item.cue_id===cue.id);
     const lineTranslation=translations.find((item:any)=>item.id===cue.id);
     return {
      id:cue.id,order:index+1,start_ms:cue.startMs,end_ms:cue.endMs,
      language:cue.language??null,text:cue.text,word_alignment_engine:cue.wordAlignment??null,
      translation_pt:suggestion?.approved_pt??lineTranslation?.text??"",
      word_alignment:(cue.words??[]).map((word:any)=>({text:word.text,start_ms:word.startMs,end_ms:word.endMs})),
      word_translations:Array.isArray(suggestion?.word_translations)?suggestion.word_translations.map((word:any)=>({
       word_id:word.word_id,order:word.order,leading:word.leading??"",
       text:word.surface,start_ms:word.start_ms,end_ms:word.end_ms,
       translation_pt:word.pt
      })):[]
     };
    });
    return {...metadata,subtitles:{language:cues.find((cue:any)=>cue.language)?.language??null,captions}};
   })));
   if(mediaAssets.length===0)throw new Error("Este projeto ainda não tem mídia associada.");
   const assetIds=new Set<string>();
   for(const asset of mediaAssets){
    if(!asset.asset_id||assetIds.has(asset.asset_id))throw new Error("O pacote contém uma mídia sem identificador ou com identificador duplicado.");
    assetIds.add(asset.asset_id);
    const captions="subtitles" in asset ? asset.subtitles?.captions??[] : [];
    for(const caption of captions){
     if(!caption.id||!Number.isFinite(caption.start_ms)||!Number.isFinite(caption.end_ms)||caption.end_ms<=caption.start_ms)
      throw new Error("Há uma legenda com identificador ou intervalo de tempo inválido.");
     for(const word of caption.word_alignment??[]){
      if(!Number.isFinite(word.start_ms)||!Number.isFinite(word.end_ms)||word.end_ms<=word.start_ms)
       throw new Error("Há uma palavra com intervalo de sincronização inválido.");
     }
    }
   }
   return {
    contract:"nova-generator-media-editor/1.0",version:1,
    project:{id:projectId,name:projectName},
    assets:mediaAssets,
    generated_at:new Date().toISOString()
   };
 }
 // Envia pacote + didática ao iHub (draft) pelo backend Rust, que lê o
 // token do cofre — o frontend nunca vê o token depois de salvo.
 async function sendToIhub(didactics:IhubDidactics|null):Promise<IhubSendState>{
  const payload=await buildMediaPackage();
  const result=await runTrackedTask("export","Enviar lição ao iHub (rascunho)",()=>sendPackageToIhub(payload,didactics));
  const prod=loadProduction();
  if(prod&&prod.projectId===projectId)updateProduction({ihub:result});
  if(result.message&&(result.status==="created"||result.status==="duplicate"))setNotice(result.message);
  else if(result.error)setError(result.error);
  return result;
 }
 async function exportMediaPackage(pathOverride?:string|null):Promise<string|null>{
  if(exporting||busy)return null;
  setExporting(true);setError("");
  try{
   const payload=await buildMediaPackage();
   const path=pathOverride||await saveFile({title:"Exportar pacote do Editor de Mídia",defaultPath:projectName.trim().replace(/[^a-z0-9-_]+/gi,"-").toLowerCase()+"-media.json",filters:[{name:"JSON",extensions:["json"]}]});
   if(!path)return null;
   const bytes=Array.from(new TextEncoder().encode(JSON.stringify(payload,null,2)));
   await runTrackedTask("export","Exportar JSON do Editor de Mídia",()=>invoke("save_generated_json",{path,bytes}));
   setNotice("Pacote JSON do Editor de Mídia exportado.");
   return path;
  }catch(e){setError("Não foi possível exportar o pacote de mídia: "+String(e));throw e;}
  finally{setExporting(false);}
 }
 async function importLocal(){
  if(busy)return; setBusy(true); setError("");
  try{
  const selected=await open({multiple:false,directory:false,title:"Importar mídias",filters:[{name:"Mídias",extensions:["mp4","mov","mkv","webm","mp3","wav","m4a","aac","ogg","flac","jpg","jpeg","png","webp","gif"]}]});
  if(!selected)return;const paths=Array.isArray(selected)?selected:[selected];const result=await runTrackedTask("import","Importar mídias",()=>invoke<Asset[]>("nova_import_media_files",{projectId,paths}));setAssets(v=>[...result,...v]);setNotice("Mídia associada ao projeto.");onProjectUpdated?.();}catch(e){setError(String(e));}finally{setBusy(false);}
 }
 async function inspectYoutube(){if(!url.trim()||busy)return;setBusy(true);setError("");setInfo(null);setCache(null);setPreviewUrl("");try{const v=await runTrackedTask("download","Consultar vídeo do YouTube",()=>invoke<Inspection>("nova_inspect_youtube",{url}));setInfo(v);setQuality(v.qualities.find(h=>h<=1080)??v.qualities[0]??0);}catch(e){setError(String(e));}finally{setBusy(false);}}
 async function download(){
  if(!info||busy)return;setBusy(true);setError("");setProgress({projectId,status:"running",percent:1,message:"Verificando a biblioteca local do Nova..."});
  try{
   const {cache:c,path}=await runTrackedTask("download","Baixar vídeo original",async()=>{const cache=await invoke<Cache>("nova_prepare_youtube_cache",{projectId,url:info.url,maxHeight:quality});const path=await invoke<string>("nova_authorize_youtube_preview",{videoId:cache.videoId});return {cache,path};});
   setCache(c);setPreviewUrl(convertFileSrc(path));setStart(0);setEnd((c.durationMs??info.durationMs??0)/1000);setTrimOpen(true);
   setNotice(c.reused?"Vídeo original reutilizado da biblioteca local do Nova.":"Download concluído. O original foi preservado.");
  }catch(e){setError(String(e));setProgress({projectId,status:"failed",percent:0,message:String(e)});}finally{setBusy(false);}
 }
 async function createClip(){
  if(!cache||busy)return;setBusy(true);setError("");
  try{
   const asset=await runTrackedTask("trim","Recortar vídeo",()=>invoke<Asset>("nova_trim_youtube_cache",{projectId,videoId:cache.videoId,startMs:Math.round(start*1000),endMs:Math.round(end*1000)}));
   setAssets(v=>[asset,...v]);setNotice("Trecho associado ao projeto. O original permanece na biblioteca local do Nova.");onProjectUpdated?.();
   setTrimOpen(false);setCache(null);setPreviewUrl("");setInfo(null);setUrl("");
   setProgress({projectId,status:"completed",percent:100,message:"Importação concluída."});
  }catch(e){setError(String(e));}finally{setBusy(false);}
 }
 function markStart(){const current=videoRef.current?.currentTime;if(current!=null)setStart(Math.min(current,Math.max(0,end-.3)));}
 function markEnd(){const current=videoRef.current?.currentTime;if(current!=null)setEnd(Math.max(current,start+.3));}
 function closeTrim(){videoRef.current?.pause();setTrimOpen(false);}
 const mediaAi=useAiEdit({context:"media",contextId:projectId,
  state:{version:"1.0",context:"media",projectId,projectName,production,ihub:production?.ihub??ihubSend,agentRequests:pendingRequests,media:media?{id:media.id,name:media.name,kind:media.kind,durationMs:media.durationMs??null,source:media.source}:null,legacyMediaCount:legacyCount},
  onOps:async content=>{const result=applyMediaOps({assets:media?[{id:media.id,name:media.name,kind:media.kind}]:[]},content);const errors=[...result.errors];
   for(const action of result.actions){try{
    if(action.type==="import_media"){const imported=await runTrackedTask("import","Importar mídias (IA)",()=>invoke<Asset[]>("nova_import_media_files",{projectId,paths:action.paths}));setAssets(v=>[...imported,...v.filter(a=>!imported.some(i=>i.id===a.id))]);setNotice("Mídia associada ao projeto pela IA.");onProjectUpdated?.();}
    else if(action.type==="rename_media"){const updated=await invoke<Asset>("rename_project_media",{projectId,assetId:action.id,name:action.name});setAssets(v=>v.map(a=>a.id===updated.id?{...a,name:updated.name}:a));}
    else if(action.type==="open_editor"){const a=assets.find(x=>x.id===action.id);if(a)setEditingAsset(a);}
    else if(action.type==="export_package"){const path=await exportMediaPackage(action.path as string|null);if(path)updateProduction({artifacts:[...(loadProduction()?.artifacts??[]),{kind:"package",path}]});}
    else if(action.type==="send_to_ihub"){await sendToIhub(action.didactics as IhubDidactics|null);}
    else if(action.type==="import_from_url"){const prod=saveProduction({...newProduction(action as never),projectId,projectName});if(prod)await runProduction(prod);}
   }catch(e){errors.push(String(e));}}
   return{applied:result.applied,errors};}});
 return <section className="media-workspace">
  <div className="media-section-heading"><div><span className="eyebrow">MÍDIA DO PROJETO</span><h2>Vídeo</h2><p>Um projeto, um vídeo: importe um arquivo ou baixe do YouTube e recorte o trecho.</p></div><div className="media-heading-actions"><button className="secondary-button" onClick={()=>void exportMediaPackage()} disabled={busy||exporting||!media} title="Exporta somente os dados do Editor de Mídia para importação no iHub"><Download size={15}/>{exporting?"Exportando...":"Exportar para o iHub"}</button><button className="primary-button" onClick={()=>void importLocal()} disabled={busy}><FolderInput size={16}/> Importar vídeo</button></div></div>
  <AiEditPanel agentRequests={pendingRequests} title="Mídia do projeto" hint="A IA importa por link/arquivo, recorta e roda o pipeline em JSON. Um projeto, uma mídia." ai={mediaAi}/>
  {error&&<div className="media-feedback error">{error}<button onClick={()=>setError("")}><X size={14}/></button></div>}
  {notice&&<div className="media-feedback success"><CheckCircle2 size={15}/>{notice}<button onClick={()=>setNotice("")}><X size={14}/></button></div>}
  <div className="media-youtube-panel">
   <div className="media-panel-title"><span className="media-icon"><Video size={17}/></span><div><strong>Importar do YouTube</strong><small>O vídeo original fica na biblioteca de mídia do Nova Generator.</small></div></div>
   <div className="youtube-url-row"><input value={url} onChange={e=>{setUrl(e.target.value);setInfo(null);setCache(null);}} onKeyDown={e=>{if(e.key==="Enter")void inspectYoutube();}} placeholder="Cole o link do YouTube"/><button className="secondary-button" disabled={!url.trim()||busy} onClick={()=>void inspectYoutube()}>Consultar vídeo</button></div>
   {info&&!cache&&<div className="youtube-inspection">{info.thumbnail&&<img src={info.thumbnail} alt=""/>}<div className="youtube-info"><strong>{info.title}</strong><span>{info.channel??"Canal"} · {time(info.durationMs)}</span></div><label>Qualidade <select value={quality} onChange={e=>setQuality(Number(e.target.value))}><option value={0}>Melhor disponível</option>{info.qualities.map(h=><option key={h} value={h}>{h}p</option>)}</select></label><button className="primary-button" disabled={busy} onClick={()=>void download()}><Video size={15}/> Baixar / reutilizar</button></div>}
   {cache&&!trimOpen&&<div className="trim-ready"><div><strong>{cache.title}</strong><small>Vídeo original disponível para recorte · {time(cache.durationMs)}</small></div><button className="primary-button" onClick={()=>setTrimOpen(true)}><Scissors size={15}/> Abrir recorte</button></div>}
   {progress?.status==="running"&&<div className="media-progress"><div><LoaderCircle className="spin" size={14}/><span>{progress.message}</span><b>Em andamento</b></div><i><span style={{width:progress.percent+"%"}}/></i></div>}
  </div>
  {media?<div className="media-asset-list"><article className="media-asset"><span className="media-asset-icon">{media.kind==="video"?<Film size={17}/>:media.kind==="audio"?<Music2 size={17}/>:<FileImage size={17}/>}</span><div className="media-asset-info"><strong>{media.name}</strong><small>{media.kind.toUpperCase()} · {size(media.sizeBytes)} · {media.source==="youtube"?"YouTube":"Arquivo local"}</small>{media.sourceVideoId&&<small>Trecho {time(media.sourceStartMs)}–{time(media.sourceEndMs)} · ID {media.sourceVideoId}</small>}{legacyCount>0&&<small>{legacyCount} arquivo(s) antigo(s) preservado(s) fora da mídia do projeto.</small>}</div><span className="media-asset-state"><CheckCircle2 size={14}/> Mídia do projeto</span>{media.kind==="video"&&<button className="media-asset-open" onClick={()=>setEditingAsset(media)}><Play size={14}/> Abrir editor</button>}</article></div>
  :<div className="media-empty"><div><Film size={23}/></div><strong>Este projeto ainda não tem vídeo</strong><span>Importe um arquivo local ou baixe um vídeo do YouTube para recortar.</span></div>}
  {editingAsset&&<MediaEditor projectId={projectId} projectName={projectName} asset={editingAsset} onExportPackage={path=>exportMediaPackage(path)} onSendToIhub={didactics=>sendToIhub(didactics)} onProjectUpdated={onProjectUpdated} onClose={()=>{setEditingAsset(null);onProjectUpdated?.();}}/>}
  {trimOpen&&cache&&<div className="trim-modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)closeTrim();}}>
   <section className="trim-modal" role="dialog" aria-modal="true" aria-labelledby="trim-modal-title">
    <header className="trim-modal-header"><div><span className="eyebrow">EDIÇÃO DO VÍDEO ORIGINAL</span><h2 id="trim-modal-title">Escolha o trecho</h2><p>{cache.title}</p></div><button className="icon-button" title="Fechar recorte" onClick={closeTrim}><X size={18}/></button></header>
    <div className="trim-modal-body">
     <div className="trim-preview-column"><video ref={videoRef} src={previewUrl} controls playsInline preload="metadata" onLoadedMetadata={e=>{e.currentTarget.currentTime=start;}} onTimeUpdate={e=>{if(e.currentTarget.currentTime>=end&&!e.currentTarget.paused)e.currentTarget.pause();}}/><div className="trim-preview-hint"><Play size={14}/> Assista ao vídeo e marque os pontos usando o tempo atual do player.</div></div>
     <div className="trim-controls-column">
      <div className="trim-duration-card"><span>DURAÇÃO DO ORIGINAL</span><strong>{time(cache.durationMs??info?.durationMs)}</strong></div>
      <div className="trim-point"><div className="trim-point-heading"><label htmlFor="trim-start">Início do trecho</label><button type="button" onClick={markStart}>Marcar posição atual</button></div><input id="trim-start" type="number" min="0" max={durationSeconds} step=".1" value={start} onChange={e=>setStart(Math.max(0,Math.min(Number(e.target.value),end-.3)))}/></div>
      <div className="trim-point"><div className="trim-point-heading"><label htmlFor="trim-end">Fim do trecho</label><button type="button" onClick={markEnd}>Marcar posição atual</button></div><input id="trim-end" type="number" min="0" max={durationSeconds} step=".1" value={end} onChange={e=>setEnd(Math.max(start+.3,Math.min(Number(e.target.value),durationSeconds||Number(e.target.value))))}/></div>
      <div className="trim-range-modal"><label>Posição inicial<input aria-label="Ajustar início" type="range" min="0" max={durationSeconds} step=".1" value={Math.min(start,durationSeconds)} onChange={e=>setStart(Math.min(Number(e.target.value),end-.3))}/></label><label>Posição final<input aria-label="Ajustar fim" type="range" min="0" max={durationSeconds} step=".1" value={Math.min(end,durationSeconds)} onChange={e=>setEnd(Math.max(Number(e.target.value),start+.3))}/></label></div>
      <div className="trim-selected-duration"><Clock3 size={15}/><span>Duração selecionada</span><strong>{time((end-start)*1000)}</strong></div>
      {error&&<div className="media-feedback error">{error}</div>}
     </div>
    </div>
    <footer className="trim-modal-actions"><button className="secondary-button" onClick={closeTrim}>Voltar</button><button className="primary-button" disabled={busy||end-start<.3||end>durationSeconds&&durationSeconds>0} onClick={()=>void createClip()}>{busy?<LoaderCircle className="spin" size={15}/>:<Scissors size={15}/>} {busy?"Criando trecho...":"Confirmar recorte"}</button></footer>
   </section>
  </div>}
 </section>;
}
