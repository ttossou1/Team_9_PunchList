import React,{useRef,useEffect,useState} from 'react';
import * as pdfjs from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.mjs?url';
import {supabase} from './supabaseClient';
pdfjs.GlobalWorkerOptions.workerSrc=worker;

/** Client-side PDF.js drawing. Normalized overlay coordinates are positioned by the parent.
 *  Downloads once per sheet/version/page, then re-renders whenever the displayed width changes
 *  (window resize, zoom, phone rotation) at devicePixelRatio so it stays sharp on HiDPI screens. */
export function PdfCanvas({sheetId,version,page}){
 const canvas=useRef(null);const [error,setError]=useState('');const [pg,setPg]=useState(null);const [width,setWidth]=useState(0);const [tries,setTries]=useState(0);const [drawn,setDrawn]=useState(false);
 useEffect(()=>{if(!sheetId)return;let cancelled=false,pdf=null;const abort=new AbortController();setPg(null);setDrawn(false);
 (async()=>{try{setError('');const {data:{session}}=await supabase.auth.getSession();const token=session?.access_token;
 if(!token)throw new Error('Please sign in');const base=import.meta.env.VITE_API_BASE_URL||'';
 const url=base+'/api/sheets/'+encodeURIComponent(sheetId)+'/download'+(version?'?version='+version:'');
 const response=await fetch(url,{headers:{Authorization:'Bearer '+token},signal:abort.signal});if(!response.ok)throw new Error('PDF download failed');
 const bytes=new Uint8Array(await response.arrayBuffer());pdf=await pdfjs.getDocument({data:bytes}).promise;
 if(cancelled)return;const selected=await pdf.getPage(page+1);if(!cancelled)setPg(selected);
 }catch(e){if(!cancelled&&e.name!=='AbortError')setError(e.message)}})();
 return()=>{cancelled=true;abort.abort();pdf?.destroy().catch(()=>{})};},[sheetId,version,page,tries]);
 useEffect(()=>{const c=canvas.current;if(!c)return;let timer=0;const read=()=>setWidth(Math.round(c.getBoundingClientRect().width));read();
 if(typeof ResizeObserver==='undefined'){window.addEventListener('resize',read);return()=>window.removeEventListener('resize',read)}
 const ro=new ResizeObserver(()=>{clearTimeout(timer);timer=setTimeout(read,120)});ro.observe(c);return()=>{clearTimeout(timer);ro.disconnect()};},[]);
 useEffect(()=>{if(!pg||!width)return;let job=null,dead=false;
 (async()=>{try{const base=pg.getViewport({scale:1});const dpr=Math.min(window.devicePixelRatio||1,3);
 let scale=width*dpr/base.width;const maxSide=4096,maxPx=16e6;
 scale=Math.min(scale,maxSide/base.width,maxSide/base.height,Math.sqrt(maxPx/(base.width*base.height)));
 const vp=pg.getViewport({scale});const buf=document.createElement('canvas');buf.width=Math.ceil(vp.width);buf.height=Math.ceil(vp.height);
 job=pg.render({canvasContext:buf.getContext('2d'),canvas:buf,viewport:vp});await job.promise;if(dead)return;
 const c=canvas.current;if(!c)return;c.width=buf.width;c.height=buf.height;c.getContext('2d').drawImage(buf,0,0);setDrawn(true);
 }catch(e){if(!dead&&e.name!=='RenderingCancelledException')setError(e.message)}})();
 return()=>{dead=true;job?.cancel()};},[pg,width]);
 return <>{error?<div role="alert" className="pdf-error">{error} <button type="button" className="btn tiny" onClick={()=>setTries(n=>n+1)}>Retry</button></div>:!drawn?<div role="status" className="pdf-loading"><span className="spinner" aria-hidden="true"/>Loading drawing…</div>:null}<canvas ref={canvas} aria-label="Construction PDF drawing" style={{display:'block',width:'100%',height:'auto'}}/></>;
}
export function SecureImage({photoId,alt}){
 const [url,setUrl]=useState('');useEffect(()=>{let active=true,blobUrl='';(async()=>{try{const {data:{session}}=await supabase.auth.getSession();const base=import.meta.env.VITE_API_BASE_URL||'';const res=await fetch(base+'/api/photos/'+photoId+'/image',{headers:{Authorization:'Bearer '+session?.access_token}});if(!res.ok)throw new Error('Image unavailable');blobUrl=URL.createObjectURL(await res.blob());if(active)setUrl(blobUrl)}catch{}})();return()=>{active=false;if(blobUrl)URL.revokeObjectURL(blobUrl)}},[photoId]);return <img src={url} alt={alt||'Task photo'}/>;
}