import React,{useRef,useEffect,useState} from 'react';
import * as pdfjs from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.mjs?url';
import {supabase} from './supabaseClient';
pdfjs.GlobalWorkerOptions.workerSrc=worker;

/** Client-side PDF.js drawing. Normalized overlay coordinates are positioned by the parent. */
export function PdfCanvas({sheetId,version,page}){
 const canvas=useRef(null);const [error,setError]=useState('');
 useEffect(()=>{if(!sheetId)return;let cancelled=false,renderJob=null,pdf=null;const abort=new AbortController();
 (async()=>{try{setError('');const {data:{session}}=await supabase.auth.getSession();const token=session?.access_token;
 if(!token)throw new Error('Please sign in');const base=import.meta.env.VITE_API_BASE_URL||'';
 const url=base+'/api/sheets/'+encodeURIComponent(sheetId)+'/download'+(version?'?version='+version:'');
 const response=await fetch(url,{headers:{Authorization:'Bearer '+token},signal:abort.signal});if(!response.ok)throw new Error('PDF download failed');
 const bytes=new Uint8Array(await response.arrayBuffer());pdf=await pdfjs.getDocument({data:bytes}).promise;
 if(cancelled)return;const selected=await pdf.getPage(page+1);const viewport=selected.getViewport({scale:1.65});const c=canvas.current;if(!c)return;
 c.width=Math.ceil(viewport.width);c.height=Math.ceil(viewport.height);renderJob=selected.render({canvasContext:c.getContext('2d'),canvas:c,viewport});await renderJob.promise;
 }catch(e){if(!cancelled&&e.name!=='AbortError'&&e.name!=='RenderingCancelledException')setError(e.message)}})();
 return()=>{cancelled=true;abort.abort();renderJob?.cancel();pdf?.destroy().catch(()=>{})};},[sheetId,version,page]);
 return <>{error?<div role="alert" className="pdf-error">{error}</div>:null}<canvas ref={canvas} aria-label="Construction PDF drawing" style={{display:'block',width:'100%',height:'auto'}}/></>;
}
export function SecureImage({photoId,alt}){
 const [url,setUrl]=useState('');useEffect(()=>{let active=true,blobUrl='';(async()=>{try{const {data:{session}}=await supabase.auth.getSession();const base=import.meta.env.VITE_API_BASE_URL||'';const res=await fetch(base+'/api/photos/'+photoId+'/image',{headers:{Authorization:'Bearer '+session?.access_token}});if(!res.ok)throw new Error('Image unavailable');blobUrl=URL.createObjectURL(await res.blob());if(active)setUrl(blobUrl)}catch{}})();return()=>{active=false;if(blobUrl)URL.revokeObjectURL(blobUrl)}},[photoId]);return <img src={url} alt={alt||'Task photo'}/>;
}
