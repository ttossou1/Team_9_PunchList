/* PunchList Studio | React / PDF.js / Supabase Auth */
import React from 'react';
import {createRoot} from 'react-dom/client';
import {supabase} from './supabaseClient';
import {PdfCanvas,SecureImage} from './PdfCanvas';
const h=React.createElement, $=id=>document.getElementById(id);
const N=(name,...args)=>h(name,...args);
const tok=()=>window.__plToken||'';
function rememberToken(v){window.__plToken=v||''}
function clearToken(){window.__plToken=''}
function api(path,options={}){
  const headers={...options.headers};if(tok())headers.Authorization='Bearer '+tok();
  if(options.body&&! (options.body instanceof FormData))headers['Content-Type']='application/json';
  return fetch((import.meta.env.VITE_API_BASE_URL||'')+'/api'+path,{...options,headers}).then(async res=>{
    if(!res.ok){let detail='Request failed ('+res.status+')';try{let e=await res.json();detail=Array.isArray(e.detail)?e.detail.map(x=>x.msg).join(', '):e.detail||detail}catch(e){};
    if(res.status===401 && path!='/auth/login')window.dispatchEvent(new Event('pl:expired'));
    throw new Error(detail)}
    const ct=res.headers.get('Content-Type')||'';return ct.includes('application/json')?res.json():res.blob();
  });
}
function qs(filters){let o=new URLSearchParams();Object.keys(filters||{}).forEach(k=>{if(filters[k]!==undefined&&filters[k]!==null&&filters[k]!=='')o.append(k,filters[k])});return o.toString()}
function cap(x){return x==='Admin'?'Administrator':x}
function fmt(d){if(!d)return '';let s=String(d);return s.replace('T',' ').slice(0,16)}
function button(text,fn,cls='btn',disabled=false,label,pressed){return h('button',{className:cls,disabled,onClick:fn,type:'button','aria-label':label,'aria-pressed':pressed},text)}
function opt(items){return items.map(o=>h('option',{key:o.value,value:o.value},o.label))}
const nav=[['Inspect','◫'],['Tasks','☷'],['Bookmarks','★'],['Reports','▤'],['Team','♧'],['Settings','⚙']];
const STATUS=['Open','In Review/Pending','Closed'];
const STATUS_ICON={'Open':'○','In Review/Pending':'◐','Closed':'✓'};
const statusClass=x=>x==='Closed'?'closed':x==='In Review/Pending'?'review':'open';
const initials=t=>{const w=(t||'').trim().split(/\s+/).filter(Boolean);return w.length>1?(w[0][0]+w[1][0]).toUpperCase():(w[0]||'').slice(0,2).toUpperCase()};
const safeHex=x=>/^#[0-9a-f]{6}$/i.test(x)?x:'#64748b';
function labeled(label,child,extra){return h('label',{className:'form-field '+(extra||'')},h('span',{className:'form-label'},label),child)}
function empty(title,text){return h('div',{className:'empty'},h('div',{className:'empty-mark'},'◇'),h('strong',null,title),h('p',null,text))}
function loadingBox(t){return h('div',{className:'empty',role:'status','aria-live':'polite'},h('div',{className:'spinner','aria-hidden':'true'}),h('strong',null,t))}
function errorBox(t,fn){return h('div',{className:'empty error',role:'alert'},h('div',{className:'empty-mark'},'!'),h('strong',null,'Something went wrong'),h('p',null,t),button('Try again',fn,'btn primary'))}
function badge(status){return h('span',{className:'status-pill '+statusClass(status)},h('span',{className:'status-symbol'},STATUS_ICON[status]),status)}
const F0={filterStatus:'',filterLocation:'',filterTag:'',filterList:'',filterCompany:'',filterType:'',filterAssignee:'',showArchive:false};
function loadFilters(pid){try{return {...F0,...JSON.parse(localStorage.getItem('pl_filters_'+pid)||'{}')}}catch(e){return {...F0}}}
function saveFilters(pid,st){try{const o={};Object.keys(F0).forEach(k=>o[k]=st[k]);localStorage.setItem('pl_filters_'+pid,JSON.stringify(o))}catch(e){}}
class App extends React.Component{
 constructor(props){super(props);this.state={loading:false,loadError:'',user:null,authEmail:'',authPassword:'',projects:[],projectId:null,overview:null,tab:'Inspect',sheetId:null,version:null,page:0,tasks:[],allTasks:[],selectedId:null,detail:null,markups:[],mode:'select',zoom:1,pin:null,draftTitle:'',draftDesc:'',draftType:'Issue',draftLocation:'',draftColor:'#64748b',draftList:'',draftAssignees:[],draftTags:[],draftWatchers:[],draftPage:0,draftFromList:false,filterStatus:'',filterLocation:'',filterTag:'',filterList:'',filterCompany:'',filterType:'',filterAssignee:'',showArchive:false,bookmarks:[],reportSheet:'',reportPhotos:true,busy:false,message:null,rectStart:null,rectEnd:null,markupText:'',modal:null};this.frame=null;this.handleDrawingDown=this.handleDrawingDown.bind(this);this.handleDrawingUp=this.handleDrawingUp.bind(this);this.changeFilters=this.changeFilters.bind(this)}
 componentDidMount(){window.addEventListener('pl:expired',()=>{clearToken();this.setState({user:null,detail:null,overview:null})});supabase.auth.getSession().then(({data})=>{if(data.session){rememberToken(data.session.access_token);this.bootstrap()}});this.authSub=supabase.auth.onAuthStateChange((_event,session)=>{rememberToken(session?.access_token||'')}).data.subscription;}
 componentWillUnmount(){this.authSub?.unsubscribe()}
 placePin(p){const page=this.state.page;this.setState({pin:p,draftTitle:'',draftDesc:'',draftType:this.state.draftFromList?'Planned Work':'Issue',draftLocation:'',draftColor:'#64748b',draftList:'',draftAssignees:[],draftWatchers:[],draftTags:[],selectedId:null,detail:null,draftPage:page})}
 layerKey(e){const s=this.state;if(s.mode!=='pin'||e.target!==e.currentTarget)return;const d={ArrowLeft:[-.02,0],ArrowRight:[.02,0],ArrowUp:[0,-.02],ArrowDown:[0,.02],Enter:[0,0]}[e.key];if(!d)return;e.preventDefault();const b=s.pin||{x:.5,y:.5},c=v=>Math.max(0,Math.min(1,v));this.placePin({x:c(b.x+d[0]),y:c(b.y+d[1])})}
 tdist(t){return Math.hypot(t[0].clientX-t[1].clientX,t[0].clientY-t[1].clientY)}
 pinchStart(e){if(e.touches.length===2){this._pd=this.tdist(e.touches);this._pz=this.state.zoom}}
 pinchMove(e){if(e.touches.length===2&&this._pd)this.setState({zoom:Math.max(.55,Math.min(2.4,this._pz*this.tdist(e.touches)/this._pd))})}
 componentDidUpdate(prev){const s=this.state;if(window.matchMedia&&window.matchMedia('(max-width:900px)').matches&&((s.selectedId&&s.selectedId!==prev.selectedId)||(s.pin&&!prev.pin)))document.querySelector('.detail-panel')?.scrollIntoView({behavior:'smooth',block:'start'})}
 notice(msg,type='success'){this.setState({message:{msg,type}});clearTimeout(this._notification);this._notification=setTimeout(()=>this.setState({message:null}),4400)}
 async run(fn){try{this.setState({busy:true});await fn();}catch(e){this.notice(e.message,'error');}finally{this.setState({busy:false})}}
 async bootstrap(){let u;try{u=await api('/auth/me')}catch(e){clearToken();this.setState({user:null});return}this.setState({user:u});await this.loadProjects()}
 async loadProjects(){this.setState({loading:true,loadError:''});try{const projects=await api('/projects');this.setState({projects});if(projects.length)await this.pickProject(projects[0].id)}catch(e){this.setState({loadError:e.message||'Could not load your projects'})}finally{this.setState({loading:false})}}
 login(e){e.preventDefault();this.run(async()=>{const {data,error}=await supabase.auth.signInWithPassword({email:this.state.authEmail,password:this.state.authPassword});if(error)throw error;rememberToken(data.session.access_token);this.setState({authPassword:''});await this.bootstrap()})}
 register(){this.run(async()=>{const email=this.state.authEmail,password=this.state.authPassword;if(!email||password.length<8)throw new Error('Enter an email and password at least 8 characters long');const name=prompt('Your display name:')||email.split('@')[0];const {data,error}=await supabase.auth.signUp({email,password,options:{data:{name}}});if(error)throw error;if(data.session){rememberToken(data.session.access_token);await this.bootstrap();}else this.notice('Account created. Check your email to confirm before signing in.')})}
 logout(){this.run(async()=>{await supabase.auth.signOut();clearToken();this.setState({user:null,projectId:null,overview:null,detail:null})})}
 async pickProject(pid){const o=await api('/projects/'+pid+'/overview');const fl=loadFilters(pid);let sheetId=o.sheets[0]?o.sheets[0].id:null;this.setState({projectId:pid,overview:o,sheetId,version:null,page:0,detail:null,selectedId:null,pin:null,tab:'Inspect',mode:'select',reportSheet:'',...fl});await this.refreshTasks(pid,fl);if(sheetId)await this.refreshMarkups(sheetId)}
 async refreshOverview(pid=this.state.projectId){if(!pid)return;let o=await api('/projects/'+pid+'/overview');this.setState({overview:o});}
 async refreshTasks(pid=this.state.projectId,fs=this.state){if(!pid)return;let f={status:fs.filterStatus,location:fs.filterLocation,tag:fs.filterTag,list_id:fs.filterList,company:fs.filterCompany,type:fs.filterType,assignee:fs.filterAssignee,archived:fs.showArchive};const [rows,allTasks,bookmarks]=await Promise.all([api('/projects/'+pid+'/tasks?'+qs(f)),api('/projects/'+pid+'/tasks?archived=false'),api('/projects/'+pid+'/bookmarks').catch(()=>[])]);this.setState({tasks:rows,allTasks,bookmarks});}
 async refreshMarkups(sid=this.state.sheetId){if(!sid)return;let rows=await api('/sheets/'+sid+'/markups');this.setState({markups:rows});}
 async pickSheet(sid){this.setState({sheetId:sid,version:null,page:0,pin:null,selectedId:null,detail:null,mode:'select'});await this.refreshMarkups(sid)}
 async pickTask(tid){if(!tid){this.setState({selectedId:null,detail:null});return}this.run(async()=>{const d=await api('/tasks/'+tid);this.setState({selectedId:tid,detail:d,mode:'select',tab:this.state.tab==='Tasks'?'Tasks':'Inspect',sheetId:d.sheet_id,page:d.pin_page,pin:null})})}
 set(key,value){this.setState({[key]:value})}
 changeFilters(field,value){this.setState({[field]:value},()=>{saveFilters(this.state.projectId,this.state);this.refreshTasks()})}
 async toggleBookmark(id){const on=this.state.bookmarks.some(b=>b.id===id);await this.run(async()=>{await api('/tasks/'+id+'/bookmark',{method:on?'DELETE':'POST'});this.setState({bookmarks:await api('/projects/'+this.state.projectId+'/bookmarks')});this.notice(on?'Bookmark removed':'Task bookmarked')})}
 filtersOn(){let s=this.state;return !!(s.filterStatus||s.filterLocation||s.filterTag||s.filterList||s.filterCompany||s.filterType||s.filterAssignee)}
 clearFilters(){this.setState({...F0,showArchive:this.state.showArchive},()=>{saveFilters(this.state.projectId,this.state);this.refreshTasks()})}
 async saveMeta(kind){const pid=this.state.projectId;let value=prompt(kind==='tags'?'Enter new tag or stamp label:':kind==='types'?'Enter custom task type:':kind==='punch_lists'?'Enter new punch list name:':'Enter location name:');if(!value||!value.trim())return;await this.run(async()=>{let obj=kind==='tags'?{label:value,category:'General',initials:value.slice(0,2).toUpperCase()}:{name:value};await api('/projects/'+pid+'/settings/'+kind,{method:'POST',body:JSON.stringify(obj)});await this.refreshOverview();this.notice('Created '+value)})}
 createProject(){let name=prompt('New construction project name:');if(!name||!name.trim())return;this.run(async()=>{let p=await api('/projects',{method:'POST',body:JSON.stringify({name})});const projects=await api('/projects');this.setState({projects});await this.pickProject(p.id);this.notice('Project created')})}
 async uploadSheet(ev,revision=false){let file=ev.target.files[0];ev.target.value='';if(!file)return;let sid=revision?this.state.sheetId:null;if(revision&&!sid)return;let name=revision?(this.selectedSheet()?.name||file.name):prompt('Drawing sheet name:',file.name.replace(/\.pdf$/i,''));if(!name)return;await this.run(async()=>{let form=new FormData();form.append('file',file);form.append('name',name);if(sid)form.append('sheet_id',sid);let d=await api('/projects/'+this.state.projectId+'/sheets',{method:'POST',body:form});await this.refreshOverview();await this.pickSheet(d.sheet_id);this.notice('PDF drawing saved ('+d.pages+' page'+(d.pages!==1?'s':'')+')')})}
 async removeSheet(){const s=this.selectedSheet();if(!s||!confirm('Remove "'+s.name+'" from the active sheet list? History stays stored.'))return;await this.run(async()=>{await api('/sheets/'+s.id,{method:'DELETE'});await this.refreshOverview();await this.pickSheet((await api('/projects/'+this.state.projectId+'/overview')).sheets[0]?.id||null);await this.refreshTasks();this.notice('Sheet removed from active project')})}
 selectedSheet(){return (this.state.overview?.sheets||[]).find(s=>s.id===this.state.sheetId)}
 imgUrl(){return ''} // PDF.js renders authenticated PDF bytes in PdfCanvas
 photoUrl(id){return ''} // Photos use authenticated SecureImage
 async versionsMenu(){if(!this.state.sheetId)return;const vs=await api('/sheets/'+this.state.sheetId+'/versions');const v=prompt('Choose PDF version: '+vs.map(x=>'v'+x.version).join(', '),'');if(!v)return;let n=Number(v.replace(/^v/i,''));if(!vs.some(x=>x.version===n)){this.notice('Unknown version','error');return}this.setState({version:n,page:0});this.notice('Viewing v'+n+' (annotations follow current sheet)')}
 point(ev){const box=ev.currentTarget.getBoundingClientRect();return {x:Math.max(0,Math.min(1,(ev.clientX-box.left)/box.width)),y:Math.max(0,Math.min(1,(ev.clientY-box.top)/box.height))}}
 handleDrawingDown(ev){if(ev.isPrimary===false||ev.target.closest('.pin-marker,.markup-chip'))return;if(this.state.mode==='rectangle'||this.state.mode==='line'){ev.preventDefault();ev.currentTarget.setPointerCapture?.(ev.pointerId);const p=this.point(ev);this.setState({rectStart:p,rectEnd:p});return}}
 handleDrawingUp(ev){if(ev.isPrimary===false)return;const {mode,rectStart,sheetId,page}=this.state;if(!sheetId)return;const p=this.point(ev);
 if((mode==='rectangle'||mode==='line')&&rectStart){const geometry={type:mode,x:rectStart.x,y:rectStart.y,w:p.x-rectStart.x,h:p.y-rectStart.y};this.setState({rectStart:null,rectEnd:null});this.run(async()=>{await api('/markups',{method:'POST',body:JSON.stringify({sheet_id:sheetId,page,geometry,color:'#d97706'})});await this.refreshMarkups();this.notice('Private markup saved. Publish it to share.')});return}
 if(mode==='text'){let text=prompt('Text for private markup:');if(!text)return;this.run(async()=>{await api('/markups',{method:'POST',body:JSON.stringify({sheet_id:sheetId,page,geometry:{type:'text',x:p.x,y:p.y,text},color:'#b45309'})});await this.refreshMarkups();this.notice('Private markup saved')});return}
 if(mode==='pin')this.placePin(p)
 }
 async createTask(){const s=this.state, sheetId=s.sheetId;if(!sheetId){this.notice('Select a construction sheet first','error');return}if(!s.draftTitle.trim()){this.notice('Enter a task title','error');return}
 await this.run(async()=>{let d=await api('/tasks',{method:'POST',body:JSON.stringify({sheet_id:sheetId,title:s.draftTitle.trim(),description:s.draftDesc,type:s.draftType,location_text:s.draftLocation,punch_list_id:s.draftList||null,pin_x:s.pin?s.pin.x:.5,pin_y:s.pin?s.pin.y:.5,pin_page:s.draftPage,color:s.draftColor,assignees:s.draftAssignees,watchers:s.draftWatchers,tags:s.draftTags})});this.setState({pin:null,mode:'select',draftFromList:false});await this.refreshTasks();await this.refreshOverview();await this.pickTask(d.id);this.notice('New task created — Open')})}
 async editTask(fields){if(!this.state.detail)return;const tid=this.state.detail.id;await this.run(async()=>{await api('/tasks/'+tid,{method:'PATCH',body:JSON.stringify(fields)});await this.pickTask(tid);await this.refreshTasks();this.notice('Task updated')})}
 async changeStatus(status){const id=this.state.detail?.id;if(!id)return;await this.run(async()=>{await api('/tasks/'+id+'/status',{method:'POST',body:JSON.stringify({status})});await this.pickTask(id);await this.refreshTasks();this.notice('Task moved to '+status)})}
 async archiveTask(){const d=this.state.detail;if(!d||!confirm((d.archived?'Restore':'Archive')+' this task?'))return;await this.run(async()=>{await api('/tasks/'+d.id+'/archive',{method:'POST',body:JSON.stringify({archived:!d.archived})});this.setState({detail:null,selectedId:null});await this.refreshTasks();this.notice(d.archived?'Task restored':'Task archived')})}
 async savePeople(kind,user_ids){let id=this.state.detail?.id;if(!id)return;await this.run(async()=>{await api('/tasks/'+id+'/'+kind,{method:'PUT',body:JSON.stringify({user_ids})});await this.pickTask(id);this.notice(kind+' updated')})}
 async saveTags(ids){let id=this.state.detail?.id;if(!id)return;await this.run(async()=>{await api('/tasks/'+id+'/tags',{method:'PUT',body:JSON.stringify({tag_ids:ids})});await this.pickTask(id);this.notice('Tags updated')})}
 async addComment(){let id=this.state.detail?.id;if(!id)return;const text=$('comment-text')?.value.trim();if(!text)return;await this.run(async()=>{await api('/tasks/'+id+'/comments',{method:'POST',body:JSON.stringify({text})});$('comment-text').value='';await this.pickTask(id);this.notice('Comment added')})}
 async uploadPhoto(ev){let file=ev.target.files[0];ev.target.value='';if(!file||!this.state.detail)return;const role=$('photo-role')?.value||'General';let form=new FormData();form.append('file',file);form.append('role',role);await this.run(async()=>{await api('/tasks/'+this.state.detail.id+'/photos',{method:'POST',body:form});await this.pickTask(this.state.detail.id);this.notice('Photo attached')})}
 async publishMarkup(id){await this.run(async()=>{await api('/markups/'+id+'/publish',{method:'POST'});await this.refreshMarkups();this.notice('Markup published to project')})}
 async exportReport(){let pid=this.state.projectId;await this.run(async()=>{const blob=await api('/projects/'+pid+'/report?'+qs({status:this.state.filterStatus,location:this.state.filterLocation,tag:this.state.filterTag,list_id:this.state.filterList,company:this.state.filterCompany,type:this.state.filterType,assignee:this.state.filterAssignee,archived:this.state.showArchive,sheet_id:this.state.reportSheet,photos:this.state.reportPhotos?'':'false'}));let href=URL.createObjectURL(blob);let a=document.createElement('a');a.href=href;a.download='Punch_List_Task_Report.pdf';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(href),10000);this.notice('Standalone PDF report downloaded')})}
 async addMember(){let name=$('member-name')?.value.trim(),email=$('member-email')?.value.trim(),password=$('member-password')?.value,role=$('member-role')?.value;if(!email)return this.notice('Enter an email','error');await this.run(async()=>{await api('/projects/'+this.state.projectId+'/members',{method:'POST',body:JSON.stringify({name,email,password,role})});await this.refreshOverview();['member-name','member-email','member-password'].forEach(x=>{if($(x))$(x).value=''});this.notice('Membership saved')})}
 async memberRole(id,role){await this.run(async()=>{await api('/projects/'+this.state.projectId+'/members/'+id,{method:'PATCH',body:JSON.stringify({role})});await this.refreshOverview();this.notice('Role updated')})}
 renderLogin(){return h('div',{className:'login-bg'},h('div',{className:'login-panel'},
  h('div',{className:'login-logo'},h('span',{className:'brand-symbol'},'▦'),' PUNCHLIST ',h('span',{className:'muted'},'STUDIO')),
  h('span',{className:'eyebrow'},'FIELD OPERATIONS / PROJECT DOCUMENTATION'),h('h1',null,'Every detail.',h('br'), 'Accounted for.'),h('p',{className:'login-intro'},'Review construction sheets, pin issues, coordinate teams, and deliver polished punch-list reports.'),
  h('form',{onSubmit:e=>this.login(e),className:'login-form'},labeled('Email',h('input',{type:'email',autoComplete:'email',required:true,value:this.state.authEmail,onChange:e=>this.set('authEmail',e.target.value)})),labeled('Password',h('input',{type:'password',autoComplete:'current-password',required:true,value:this.state.authPassword,onChange:e=>this.set('authPassword',e.target.value),placeholder:'Enter your password'})),h('button',{type:'submit',className:'btn primary wide',disabled:this.state.busy},this.state.busy?'Signing in…':'Sign in to workspace →')),
  h('div',{className:'demo-info'},h('strong',null,'Supabase account'),h('p',null,'Sign in with your Team 9 Supabase credentials, or create a new account.'),button('Create account',()=>this.register(),'btn outline wide'))),
  this.state.message?h('div',{className:'toast '+this.state.message.type,role:this.state.message.type==='error'?'alert':'status'},this.state.message.msg):null,
  h('div',{className:'login-art'},h('div',{className:'blueprint-lines'}),h('div',{className:'preview-sheet'},h('span',null,'SHERMAN HALL  /  A-401'),h('i',{className:'preview-pin'}),h('div',{className:'preview-rooms'},h('span',null,'ROOM 410'),h('span',null,'CORRIDOR'),h('span',null,'MECHANICAL'))),h('div',{className:'float-ui'},'○  OPEN ISSUE',h('strong',null,'Damaged ceiling tile'),h('span',null,'Fourth floor · Room 410'))))}
 render(){if(!this.state.user)return this.renderLogin();const s=this.state,o=s.overview,role=o?.role||'Collaborator',admin=role==='Admin',power=role!=='Collaborator';const chosen=s.projects.find(p=>p.id===s.projectId);
 return h('div',{className:'app-shell'},
 h('a',{href:'#main',className:'skip-link',onClick:e=>{e.preventDefault();document.getElementById('main')?.focus()}},'Skip to content'),
 h('aside',{className:'main-sidebar','aria-label':'Sidebar'},h('div',{className:'logo'},h('span',{className:'brand-symbol'},'▦'),h('span',null,'PUNCHLIST',h('small',null,'STUDIO'))),
 h('div',{className:'side-section-label'},'WORKSPACE'),h('div',{className:'project-select'},h('div',{className:'project-dot'},'P'),h('select',{value:s.projectId||'',onChange:e=>this.run(()=>this.pickProject(e.target.value)),title:'Select project','aria-label':'Project'},opt(s.projects.map(p=>({value:p.id,label:p.name})))),button('+',()=>this.createProject(),'mini-action',false,'Create project')),
 h('div',{className:'side-section-label'},'NAVIGATION'),h('nav',{className:'nav','aria-label':'Main'},nav.map(([name,icon])=>h('button',{key:name,className:'nav-item '+(s.tab===name?'active':''),'aria-current':s.tab===name?'page':undefined,onClick:()=>this.setState({tab:name,mode:'select',pin:null})},h('span',{className:'nav-icon','aria-hidden':'true'},icon),name,name==='Tasks'?h('span',{className:'nav-count'},o?.counts?.reduce((x,k)=>x+k.n,0)||0):name==='Bookmarks'?h('span',{className:'nav-count'},s.bookmarks.length):null))),
 h('div',{className:'sidebar-spacer'}),h('div',{className:'sidebar-tip'},h('div',{className:'small-label'},'FIELD READY'),h('strong',null,'Work from the drawings.'),h('span',null,'Select a sheet, then place an issue pin at its exact location.')),
 h('div',{className:'profile'},h('div',{className:'avatar'},s.user.name.split(' ').map(x=>x[0]).slice(0,2).join('').toUpperCase()),h('div',{className:'profile-text'},h('strong',null,s.user.name),h('small',null,cap(role))),button('↪',()=>this.logout(),'icon-button logout',false,'Sign out'))),
 h('main',{className:'workspace',id:'main',tabIndex:-1},
 h('header',{className:'topbar'},h('div',{className:'crumb'},h('span',null,'Workspace'),h('span',{className:'muted'},' / '),h('strong',null,chosen?.name||'No project selected')),h('div',{className:'top-actions'},h('span',{className:'role-tag'},'● ',role),button('＋  New task',()=>{if(role==='Collaborator'){this.notice('Task creation requires a Power Collaborator or Admin','error');return}if(!s.sheetId){this.notice('Select a sheet first','error');return}this.setState({tab:'Inspect',mode:'pin',pin:null,draftFromList:false,detail:null,selectedId:null});this.notice('Click anywhere on the drawing to place the task pin')},'btn primary',role==='Collaborator'))),
 s.loading&&!o?loadingBox('Loading your project…'):s.loadError?errorBox(s.loadError,()=>this.loadProjects()):!o?empty('Create your first project','Use the + beside the project selector to begin.'):
 h('div',{className:'main-body'},
 s.tab==='Inspect'?h('h1',{className:'sr-only'},'Inspect drawings'):null,
 s.tab==='Inspect'?this.inspectView():null,
 s.tab==='Tasks'?this.tasksView():null,
 s.tab==='Bookmarks'?this.bookmarksView():null,
 s.tab==='Reports'?this.reportsView():null,
 s.tab==='Team'?this.teamView():null,
 s.tab==='Settings'?this.settingsView():null
 )),s.message?h('div',{className:'toast '+s.message.type,role:s.message.type==='error'?'alert':'status'},s.message.type==='error'?'⚠ ':'✓ ',s.message.msg):null);
 }
 inspectView(){
   const s=this.state,o=s.overview,admin=o.role==='Admin',sheet=this.selectedSheet();
   const ts=(this.filtersOn()?s.tasks:s.allTasks).filter(t=>t.sheet_id===s.sheetId&&!t.archived&&t.pin_page===s.page);
   const ms=s.markups.filter(m=>m.page===s.page);
   const sidebar=h('aside',{className:'sheet-panel'},
     h('div',{className:'panel-head'},h('div',null,h('div',{className:'eyebrow'},'PROJECT DOCUMENTS'),h('h2',null,'Sheets')),h('span',{className:'count-chip'},o.sheets.length)),
     h('div',{className:'sheet-list'},o.sheets.map(x=>h('button',{key:x.id,className:'sheet-card '+(s.sheetId===x.id?'selected':''),onClick:()=>this.run(()=>this.pickSheet(x.id))},h('span',{className:'sheet-icon'},'▤'),h('span',{className:'sheet-name'},h('strong',null,x.name),h('small',null,'PDF · v'+(x.version||1)+' · '+x.task_count+' tasks')),h('span',{className:'sheet-caret'},'›')))),
     !o.sheets.length?empty('No drawings yet','Upload your first project PDF sheet.'):null,
     admin?h('div',{className:'upload-zone'},h('label',{className:'btn outline wide file-input'},'＋ Upload PDF sheet',h('input',{type:'file',accept:'.pdf,application/pdf',onChange:e=>this.uploadSheet(e)}))):null,
     h('div',{className:'panel-foot'},'PDF drawings and issue data are stored separately.'));
   const actions=h('div',{className:'drawing-actions'},
       button('−',()=>this.set('zoom',Math.max(.55,s.zoom-.2)),'tool-btn',false,'Zoom out'),h('span',{className:'zoom','aria-live':'polite'},Math.round(s.zoom*100)+'%'),button('+',()=>this.set('zoom',Math.min(2.4,s.zoom+.2)),'tool-btn',false,'Zoom in'),button('Reset',()=>this.set('zoom',1),'tool-btn'),
       sheet?button('Versions',()=>this.run(()=>this.versionsMenu()),'tool-btn'):null,
       sheet&&admin?h('label',{className:'tool-btn file-input'},'Revise',h('input',{type:'file',accept:'.pdf,application/pdf',onChange:e=>this.uploadSheet(e,true)})):null,
       sheet&&admin?button('Remove',()=>this.removeSheet(),'tool-btn danger-text'):null);
   const toolbar=h('div',{className:'drawing-toolbar'},h('div',{className:'drawing-title'},h('strong',null,sheet?.name||'Select a sheet'),sheet?h('span',null,'· Version '+(s.version||sheet.version||1)):null),actions);
   const modes=sheet?h('div',{className:'tool-strip'},h('span',{className:'eyebrow'},'ANNOTATE'),
      [['select','↖','Select'],['pin','●','Place issue'],['rectangle','▢','Rectangle'],['line','╱','Line'],['text','T','Text']].map(([id,icon,label])=>button(icon+' '+label,()=>{this.setState({mode:id,pin:null,rectStart:null});if(id==='pin')this.notice('Click the drawing to create a task')},'mode-btn '+(s.mode===id?'on':''),id==='pin'&&s.overview.role==='Collaborator',undefined,s.mode===id)),
      h('span',{className:'tool-hint'},s.mode==='pin'?'Click to place a pin':s.mode==='rectangle'||s.mode==='line'?'Drag on drawing to annotate':s.mode==='text'?'Click to add text':'Select a pin to view task')):null;
   const markElements=ms.map(item=>{const g=item.geometry;
     return g.type==='line'?h('svg',{key:item.id,style:{position:'absolute',inset:0,width:'100%',height:'100%',pointerEvents:'none'}},h('line',{x1:g.x*100+'%',y1:g.y*100+'%',x2:(g.x+g.w)*100+'%',y2:(g.y+g.h)*100+'%',stroke:safeHex(item.color),strokeWidth:3,strokeDasharray:item.published?'':'6 4'})):
      g.type==='rectangle'?h('div',{key:item.id,className:'drawn-markup',style:{left:(g.w<0?g.x+g.w:g.x)*100+'%',top:(g.h<0?g.y+g.h:g.y)*100+'%',width:Math.abs(g.w)*100+'%',height:Math.abs(g.h)*100+'%',border:g.type==='rectangle'?'2px solid '+safeHex(item.color):'none',borderBottom:g.type==='line'?'3px solid '+safeHex(item.color):undefined,opacity:item.published?1:.6}},item.published?'':h('span',{className:'draft-corner'},'PRIVATE')):
     h('div',{key:item.id,className:'text-markup',style:{left:g.x*100+'%',top:g.y*100+'%',color:safeHex(item.color)}},g.text,item.published?'':' [private]');});
   const pinElements=ts.map(t=>h('button',{key:t.id,title:t.title+' — '+t.status,style:{left:t.pin_x*100+'%',top:t.pin_y*100+'%',background:safeHex(t.color)},className:'pin-marker '+statusClass(t.status)+(s.selectedId===t.id?' active':''),'aria-label':t.title+', '+t.status,'aria-pressed':s.selectedId===t.id,onClick:e=>{e.stopPropagation();this.pickTask(t.id)}},initials(t.title),h('span',{className:'pin-tooltip'},t.title)));
   const imageLayer=sheet?h('div',{className:'sheet-image-layer',role:'group','aria-label':'Drawing sheet'+(s.mode==='pin'?'. Press Enter to place a pin, arrow keys to move it':''),tabIndex:0,onKeyDown:e=>this.layerKey(e),onPointerDown:this.handleDrawingDown,onPointerUp:e=>{if(s.mode==='rectangle'||s.mode==='line')this.handleDrawingUp(e)},onClick:e=>{if(s.mode==='pin'||s.mode==='text')this.handleDrawingUp(e)},style:{cursor:s.mode==='pin'||s.mode==='rectangle'||s.mode==='line'?'crosshair':'default',touchAction:s.mode==='rectangle'||s.mode==='line'?'none':'auto'}},
       h(PdfCanvas,{sheetId:s.sheetId,version:s.version,page:s.page}),...markElements,...pinElements,
       s.pin?h('div',{className:'pin-marker pending',style:{left:s.pin.x*100+'%',top:s.pin.y*100+'%'}},'+'):null):null;
   const viewer=sheet?h('div',{className:'drawing-scroll',onTouchStart:e=>this.pinchStart(e),onTouchMove:e=>this.pinchMove(e),onTouchEnd:e=>{if(e.touches.length<2)this._pd=0}},
       h('div',{className:'drawing-viewport'},h('div',{className:'drawing-transform',style:{width:'calc(min(100%,900px) * '+s.zoom+')'}},imageLayer)),
       h('div',{className:'page-switch'},button('‹',()=>this.set('page',Math.max(0,s.page-1)),'tool-btn',s.page===0,'Previous page'),h('span',null,'PAGE '+(s.page+1)),button('›',()=>this.run(async()=>{const vs=await api('/sheets/'+s.sheetId+'/versions');let v=vs.find(x=>x.version===(s.version||sheet.version));if(s.page+1>=v.pages){this.notice('Last page','error');return}this.set('page',s.page+1)}),'tool-btn',false,'Next page')),
       h('div',{className:'drawing-footer'},h('span',null,'⊙ ',ts.length,' task pins on current page'),h('span',null,'PDF · scale-independent coordinates')))
       :empty('Select a sheet','Upload or select a PDF drawing to view, annotate, and pin issues.');
   const center=h('section',{className:'drawing-section'},toolbar,modes,viewer);
   const inspector=h('aside',{className:'detail-panel','aria-label':'Task details'},s.pin?this.newTaskForm():s.detail?this.taskDetail():this.defaultInspector());
   return h('div',{className:'inspect-grid'},sidebar,center,inspector);
 }
 defaultInspector(){let s=this.state,o=s.overview;return h('div',{className:'inspector-placeholder'},h('div',{className:'eyebrow'},'INSPECTOR'),h('h2',null,'Task details'),h('p',null,'Click an issue pin on the drawing to see details, comments, photos, and assignments.'),h('div',{className:'inspector-illustration'},'⌖'),button('＋ Place a task pin',()=>{this.setState({mode:'pin',pin:null});this.notice('Click a location on the sheet')},'btn outline wide',!s.sheetId||o.role==='Collaborator'),h('div',{className:'inspector-section'},h('strong',null,'Markup visibility'),h('p',{className:'muted'},'Your private notes appear only for you. Published markups are shared with the project.'),s.markups.filter(m=>m.created_by===s.user.id&&!m.published).map(m=>h('div',{key:m.id,className:'markup-item'},'▢ Draft · Page '+(m.page+1),o.role!=='Collaborator'?button('Publish',()=>this.publishMarkup(m.id),'btn tiny'):h('span',{className:'muted'},'Private')))))}
 newTaskForm(){let s=this.state,o=s.overview;return h('div',{className:'inspector-content'},h('div',{className:'inspector-top'},h('span',{className:'eyebrow'},'NEW ISSUE'),button('✕',()=>this.setState({pin:null,mode:'select'}),'icon-button')),
 h('h2',null,'Create task'),h('p',{className:'subcopy'},'The task will be saved at the selected pin location and start in Open status.'),
 labeled('Task title',h('input',{value:s.draftTitle,onChange:e=>this.set('draftTitle',e.target.value),placeholder:'e.g. Damaged ceiling tile'})),
 labeled('Description',h('textarea',{rows:3,value:s.draftDesc,onChange:e=>this.set('draftDesc',e.target.value),placeholder:'Describe the issue and required work…'})),
 labeled('Task type',h('select',{value:s.draftType,onChange:e=>this.set('draftType',e.target.value)},opt(o.types.map(x=>({value:x.name,label:x.name}))))),
 labeled('Project location',h('input',{value:s.draftLocation,onChange:e=>this.set('draftLocation',e.target.value),placeholder:'Room number / area',list:'location-options'})),h('datalist',{id:'location-options'},opt(o.locations.map(x=>({value:x.name,label:x.name})))),
 labeled('Punch list',h('select',{value:s.draftList,onChange:e=>this.set('draftList',e.target.value)},opt([{value:'',label:'Unassigned'},...o.punch_lists.map(x=>({value:x.id,label:x.name}))]))),
 labeled('Display color',h('input',{type:'color',value:s.draftColor,onChange:e=>this.set('draftColor',e.target.value)})),
 h('div',{className:'muted small'},'This color is cosmetic. Status always has a label and symbol.'),
 h('strong',{className:'section-heading'},'Assignees · max 2'),this.checkboxMembers(s.draftAssignees,v=>{if(v.length>2){this.notice('Maximum two assignees','error');return}this.set('draftAssignees',v)}),
 h('strong',{className:'section-heading'},'Watchers · unlimited'),this.checkboxMembers(s.draftWatchers,v=>this.set('draftWatchers',v)),
 h('strong',{className:'section-heading'},'Tags & stamps'),this.checkboxTags(s.draftTags,v=>this.set('draftTags',v)),button(s.busy?'Saving…':'Create task',()=>this.createTask(),'btn primary wide',s.busy));}
 checkboxMembers(values,cb){return h('div',{className:'check-list'},(this.state.overview?.members||[]).map(m=>h('label',{key:m.id,className:'check-line'},h('input',{type:'checkbox',checked:values.includes(m.id),onChange:e=>cb(e.target.checked?[...values,m.id]:values.filter(x=>x!==m.id))}),h('span',null,m.name),h('small',null,m.role))))}
 checkboxTags(values,cb){return h('div',{className:'check-list'},(this.state.overview?.tags||[]).map(t=>h('label',{key:t.id,className:'check-line'},h('input',{type:'checkbox',checked:values.includes(t.id),onChange:e=>cb(e.target.checked?[...values,t.id]:values.filter(x=>x!==t.id))}),h('span',null,t.label),h('small',null,t.category))))}
 taskDetail(){let d=this.state.detail,role=this.state.overview.role,power=role!=='Collaborator';return h('div',{className:'inspector-content'},h('div',{className:'inspector-top'},h('span',{className:'eyebrow'},'TASK INSPECTOR'),button('✕',()=>this.pickTask(null),'icon-button')),
 h('div',{className:'task-header-row'},h('div',null,h('div',{className:'task-id'},'#'+d.id.slice(0,8).toUpperCase()),h('h2',null,d.title)),badge(d.status)),
 h('div',{className:'task-data'},[['Task type',d.type],['Location',d.location_text||'Unspecified'],['Created',fmt(d.created_at)],['Pin','('+Math.round(d.pin_x*100)+'%, '+Math.round(d.pin_y*100)+'%)']].map(([k,v])=>h('div',{key:k,className:'meta-row'},h('span',null,k),h('strong',null,v)))),
 d.description?h('p',{className:'description'},d.description):null,
 h('div',{className:'detail-divider'}),h('span',{className:'section-heading'},'WORKFLOW'),
 d.status==='Open'?button('◐ Mark In Review / Pending',()=>this.changeStatus('In Review/Pending'),'btn wide'):d.status==='In Review/Pending'?(power?button('✓ Approve & Close',()=>this.changeStatus('Closed'),'btn primary wide'):h('div',{className:'read-only'},'Only Power Collaborators or Admins can close a task.')):h('div',{className:'completed-note'},'✓ This issue has been reviewed and closed.'),
 h('div',{className:'action-row'},button(this.state.bookmarks.some(b=>b.id===d.id)?'★ Bookmarked':'☆ Bookmark',()=>this.toggleBookmark(d.id),'btn small')),
 power?h('div',{className:'action-row'},button('Edit',()=>this.set('modal','edit'),'btn small'),button(d.archived?'Restore':'Archive',()=>this.archiveTask(),'btn small')):h('div',{className:'read-only'},'Some fields are read-only for Collaborators.'),
 h('div',{className:'detail-divider'}),h('span',{className:'section-heading'},'ASSIGNEES · '+d.assignees.length+'/2'),this.checkboxMembers(d.assignees,v=>{if(v.length>2){this.notice('Maximum two assignees','error');return}this.savePeople('assignees',v)}),
 h('span',{className:'section-heading'},'WATCHERS'),this.checkboxMembers(d.watchers,v=>this.savePeople('watchers',v)),
 h('span',{className:'section-heading'},'TAGS & STAMPS'),power?this.checkboxTags(d.tags,v=>this.saveTags(v)):h('div',{className:'chip-row'},d.tags.map(id=>h('span',{key:id,className:'tag-chip'},this.state.overview.tags.find(t=>t.id===id)?.label||id))),
 h('div',{className:'detail-divider'}),h('span',{className:'section-heading'},'PHOTOS · '+d.photos.length),h('div',{className:'photo-grid'},d.photos.map(p=>h('div',{key:p.id,className:'photo-card'},h(SecureImage,{photoId:p.id,alt:p.orig_name}),h('span',null,p.role)))),h('div',{className:'photo-upload'},h('select',{id:'photo-role','aria-label':'Photo type',defaultValue:'General'},opt(['General','Before','After'].map(x=>({value:x,label:x})))),h('label',{className:'btn outline file-input'},'＋ Add photo',h('input',{type:'file',accept:'image/jpeg,image/png,image/webp',onChange:e=>this.uploadPhoto(e)}))),
 h('div',{className:'detail-divider'}),h('span',{className:'section-heading'},'COMMENTS · '+d.comments.length),h('div',{className:'comments'},d.comments.map(c=>h('div',{key:c.id,className:'comment'},h('strong',null,c.author_name),h('small',null,fmt(c.created_at)),h('p',null,c.text)))),h('textarea',{id:'comment-text',rows:3,placeholder:'Add an inspection comment…'}),button('Post comment',()=>this.addComment(),'btn outline wide'),
 sModal(this))}
 tasksView(){
   const s=this.state, rows=s.tasks;
   const headers=['Task','Status','Type','Location','Sheet','Created',''];
   const rowsUI=rows.map(t=>h('tr',{key:t.id},
     h('td',null,h('strong',null,(s.bookmarks.some(b=>b.id===t.id)?'★ ':'')+t.title),h('small',{className:'table-id'},'#'+t.id.slice(0,8))),
     h('td',{'data-label':'Status'},badge(t.status)),h('td',{'data-label':'Type'},t.type),h('td',{'data-label':'Location'},t.location_text||'—'),
     h('td',{'data-label':'Sheet'},s.overview.sheets.find(x=>x.id===t.sheet_id)?.name||'Unknown'),h('td',{'data-label':'Created'},fmt(t.created_at)),
     h('td',null,button('View →',()=>{this.set('tab','Inspect');this.pickTask(t.id)},'btn tiny'))));
   return h('div',{className:'content-pane'},
      h('div',{className:'page-header'},h('div',null,h('div',{className:'eyebrow'},'QUALITY CONTROL'),h('h1',null,'Task register'),h('p',null,'All project issues, work assignments, and review statuses.')),button('＋ New task',()=>this.setState({tab:'Inspect',mode:'pin',draftFromList:true}),'btn primary',s.overview.role==='Collaborator')),
      this.filterBar(),
      h('div',{className:'table-wrap'},h('table',{className:'data-table'},h('thead',null,h('tr',null,headers.map((x,i)=>h('th',{key:i},x||h('span',{className:'sr-only'},'Actions'))))),h('tbody',null,rowsUI))),
      rows.length?null:empty('No matching tasks','Adjust the filters or create an issue from a PDF drawing.'),
      h('div',{className:'table-footer'},rows.length+' matching records',s.showArchive?' · Archived view':' · Active view'));
 }
 filterBar(){let s=this.state,o=s.overview;return h('div',{className:'filters'},
  h('select',{'aria-label':'Filter by status',value:s.filterStatus,onChange:e=>this.changeFilters('filterStatus',e.target.value)},opt([{value:'',label:'All statuses'},...STATUS.map(x=>({value:x,label:x}))])),
  h('input',{'aria-label':'Filter by room or area',value:s.filterLocation,onChange:e=>this.changeFilters('filterLocation',e.target.value),placeholder:'Filter by room / area…'}),
  h('select',{'aria-label':'Filter by tag',value:s.filterTag,onChange:e=>this.changeFilters('filterTag',e.target.value)},opt([{value:'',label:'All tags'},...o.tags.map(x=>({value:x.id,label:x.label}))])),
  h('select',{'aria-label':'Filter by punch list',value:s.filterList,onChange:e=>this.changeFilters('filterList',e.target.value)},opt([{value:'',label:'All punch lists'},...o.punch_lists.map(x=>({value:x.id,label:x.name}))])),
  h('select',{'aria-label':'Filter by type',value:s.filterType,onChange:e=>this.changeFilters('filterType',e.target.value)},opt([{value:'',label:'All types'},...o.types.map(x=>({value:x.name,label:x.name}))])),
  h('select',{'aria-label':'Filter by assignee',value:s.filterAssignee,onChange:e=>this.changeFilters('filterAssignee',e.target.value)},opt([{value:'',label:'All assignees'},...o.members.map(x=>({value:x.id,label:x.name}))])),
  h('input',{'aria-label':'Filter by company or assignee',value:s.filterCompany,onChange:e=>this.changeFilters('filterCompany',e.target.value),placeholder:'Company / assignee…'}),
  this.filtersOn()?h('button',{className:'btn outline',onClick:()=>this.clearFilters()},'Clear filters'):null,
  h('label',{className:'archive-toggle'},h('input',{type:'checkbox',checked:s.showArchive,onChange:e=>this.changeFilters('showArchive',e.target.checked)}),'Archived'))}

 bookmarksView(){
   const s=this.state,rows=s.bookmarks;
   const rowsUI=rows.map(t=>h('tr',{key:t.id},
     h('td',null,h('strong',null,t.title),h('small',{className:'table-id'},'#'+t.id.slice(0,8))),
     h('td',{'data-label':'Status'},badge(t.status)),h('td',{'data-label':'Type'},t.type),
     h('td',{'data-label':'Sheet'},s.overview.sheets.find(x=>x.id===t.sheet_id)?.name||'Unknown'),
     h('td',null,button('View →',()=>{this.set('tab','Inspect');this.pickTask(t.id)},'btn tiny'),' ',button('Remove',()=>this.toggleBookmark(t.id),'btn tiny'))));
   return h('div',{className:'content-pane'},
     h('div',{className:'page-header'},h('div',null,h('div',{className:'eyebrow'},'SAVED'),h('h1',null,'Bookmarks'),h('p',null,'Tasks you saved for quick access. Only you can see these.'))),
     rows.length?h('div',{className:'table-wrap'},h('table',{className:'data-table'},h('thead',null,h('tr',null,['Task','Status','Type','Sheet',''].map(x=>h('th',{key:x},x)))),h('tbody',null,rowsUI))):empty('No bookmarks yet','Open a task and click Bookmark to save it here.'),
     h('div',{className:'table-footer'},rows.length+' bookmarked'));
 }
 reportsView(){let s=this.state,shown=s.reportSheet?s.tasks.filter(t=>t.sheet_id===s.reportSheet):s.tasks,total=shown.length;return h('div',{className:'content-pane'},h('div',{className:'page-header'},h('div',null,h('div',{className:'eyebrow'},'DELIVERABLES'),h('h1',null,'PDF Reports'),h('p',null,'Export professional punch-list records that open in any PDF viewer.'))),
 h('div',{className:'report-layout'},h('div',{className:'report-config'},h('div',{className:'report-kicker'},'REPORT CONFIGURATION'),h('h2',null,'Punch List Task Report'),h('p',null,'One task per page, including drawing thumbnail with pin, structured fields, and attached photos.'),this.filterBar(),h('div',{style:{display:'flex',gap:'16px',alignItems:'flex-end',margin:'0 0 8px'}},labeled('Sheet',h('select',{value:s.reportSheet,onChange:e=>this.set('reportSheet',e.target.value)},opt([{value:'',label:'All sheets'},...s.overview.sheets.map(x=>({value:x.id,label:x.name}))]))),h('label',{className:'check-line',style:{flex:'none',whiteSpace:'nowrap'}},h('input',{type:'checkbox',checked:s.reportPhotos,onChange:e=>this.set('reportPhotos',e.target.checked)}),h('span',{style:{flex:'none'}},'Include photos'))),h('div',{className:'report-summary'},h('span',null,'MATCHING TASKS'),h('strong',null,total),h('span',null,'PDF PAGES'),h('strong',null,total)),button(s.busy?'Generating…':'↓ Generate & download PDF',()=>this.exportReport(),'btn primary wide',s.busy||!total||s.overview.role==='Collaborator'),h('p',{className:'muted small'},'Only Admins and Power Collaborators can generate reports. Files are generated on demand.')),
 h('div',{className:'report-preview'},h('span',{className:'eyebrow'},'EXPORT PREVIEW'),h('div',{className:'paper'},h('div',{className:'paper-top'},'PUNCH LIST TASK REPORT'),h('h3',null,shown[0]?.title||'Inspection issue'),h('p',null,'Status · '+(shown[0]?.status||'Open')),h('div',{className:'paper-drawing'},h('span',null,'DRAWING PREVIEW'),h('span',{className:'mini-paper-pin'},'!')),h('span',{className:'paper-label'},'TASK DETAILS   /   ATTACHMENTS'),h('div',{className:'paper-lines'})),h('p',{className:'muted'},'Illustrative layout · Each exported page is generated from actual project data.'))))}
 teamView(){
  const o=this.state.overview,admin=o.role==='Admin';
  const memberRows=o.members.map(m=>h('tr',{key:m.id},h('td',null,h('strong',null,m.name)),h('td',{'data-label':'Email'},m.email),
   h('td',{'data-label':'Role'},admin&&m.id!==this.state.user.id?h('select',{'aria-label':'Role for '+m.name,value:m.role,onChange:e=>this.memberRole(m.id,e.target.value)},opt(ROLES.map(r=>({value:r,label:r})))):h('span',{className:'role-tag'},m.role))));
  const membersCard=h('div',{className:'surface-card'},h('h2',null,'Members'),h('table',{className:'data-table'},h('thead',null,h('tr',null,['Member','Email','Project role'].map(x=>h('th',{key:x},x)))),h('tbody',null,memberRows)));
  const addForm=h('div',{className:'member-form'},labeled('Display name',h('input',{id:'member-name',placeholder:'Full name'})),labeled('Email address',h('input',{id:'member-email',type:'email',placeholder:'person@company.com'})),labeled('Initial password (new users)',h('input',{id:'member-password',type:'password',placeholder:'Minimum 8 characters'})),labeled('Permission role',h('select',{id:'member-role','aria-label':'Role'},opt(ROLES.map(r=>({value:r,label:r}))))),button('Add / update member',()=>this.addMember(),'btn primary wide'));
  const addCard=h('div',{className:'surface-card'},h('h2',null,'Add a project member'),admin?addForm:h('div',{className:'read-only'},'Only Admins may manage project members.'),h('h3',null,'Permission summary'),h('p',{className:'muted small'},'Admin: full control · Power Collaborator: task editing, closure, markup publication, reports · Collaborator: comments/photos, assignments, and review submissions.'));
  return h('div',{className:'content-pane'},h('div',{className:'page-header'},h('div',null,h('div',{className:'eyebrow'},'ACCESS CONTROL'),h('h1',null,'Project team'),h('p',null,'Manage project membership and role-based permissions.'))),h('div',{className:'team-grid'},membersCard,addCard));
 }
 settingsView(){let o=this.state.overview,power=o.role!=='Collaborator';return h('div',{className:'content-pane'},h('div',{className:'page-header'},h('div',null,h('div',{className:'eyebrow'},'PROJECT CONFIGURATION'),h('h1',null,'Workspace settings'),h('p',null,'Create reusable task types, field locations, punch lists, and classification stamps.'))),h('div',{className:'settings-grid'},[['types','Task types','Issue, Planned Work, Other and custom categories',o.types],['tags','Tags & stamps','Reusable companies, trades and assets',o.tags],['locations','Project locations','Rooms, floors and zones',o.locations],['punch_lists','Named punch lists','Organize related inspection tasks',o.punch_lists]].map(([key,title,desc,rows])=>h('div',{key,className:'surface-card settings-card'},h('div',{className:'setting-head'},h('div',null,h('h2',null,title),h('p',{className:'muted small'},desc)),button('＋ Add',()=>this.saveMeta(key),'btn small',!power||(key==='types'&&o.role!=='Admin'))),h('div',{className:'chip-row'},rows.map(x=>h('span',{key:x.id,className:'tag-chip'},x.name||x.label)))))),h('div',{className:'surface-card info-card'},h('h2',null,'Business rules'),h('p',null,'Each task belongs to a sheet; starts Open; progresses through Review to Closed; has at most two assignees and unlimited watchers. Only authorized users close tasks or publish markups. Admin-only sheet management. Archived tasks remain stored; status never relies solely on color.')))}
}
function sModal(app){const s=app.state,d=s.detail;if(s.modal!=='edit'||!d)return null;
let shadow={title:d.title,description:d.description,type:d.type,location_text:d.location_text,punch_list_id:d.punch_list_id||'',color:d.color||'#64748b'};
 return h('div',{className:'modal-backdrop'},h('div',{className:'modal'},h('div',{className:'modal-header'},h('h2',null,'Edit task'),button('✕',()=>app.set('modal',null),'icon-button')),
 labeled('Task title',h('input',{defaultValue:d.title,onChange:e=>shadow.title=e.target.value})),labeled('Description',h('textarea',{rows:4,defaultValue:d.description,onChange:e=>shadow.description=e.target.value})),
 labeled('Task type',h('select',{defaultValue:d.type,onChange:e=>shadow.type=e.target.value},opt(s.overview.types.map(x=>({value:x.name,label:x.name}))))),
 labeled('Location',h('input',{defaultValue:d.location_text,onChange:e=>shadow.location_text=e.target.value})),
 labeled('Punch list',h('select',{defaultValue:d.punch_list_id||'',onChange:e=>shadow.punch_list_id=e.target.value},opt([{value:'',label:'None'},...s.overview.punch_lists.map(x=>({value:x.id,label:x.name}))]))),
 labeled('Display color',h('input',{type:'color',defaultValue:safeHex(d.color),onChange:e=>shadow.color=e.target.value})),
 h('div',{className:'modal-actions'},button('Cancel',()=>app.set('modal',null),'btn outline'),button('Save changes',()=>{app.set('modal',null);app.editTask({...shadow,punch_list_id:shadow.punch_list_id||null})},'btn primary'))))
}
const ROLES=['Admin','Power Collaborator','Collaborator'];
export {qs,fmt,initials,safeHex,statusClass,cap,loadFilters,saveFilters};
createRoot(document.getElementById('root')).render(h(App));
