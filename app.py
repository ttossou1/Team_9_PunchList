"""PunchList Studio - desktop-first React/FastAPI local reference implementation.

The supplied SDD specifies Node/Express + Supabase for production. This runnable
local build uses SQLite and a Python service, keeping equivalent API/service
boundaries; see README.md for the production migration plan.
"""
from __future__ import annotations
import os, io, hmac, json, uuid, time, base64, secrets, hashlib, sqlite3, mimetypes
from pathlib import Path
from datetime import datetime, timezone
from contextlib import contextmanager
from typing import Optional
from fastapi import FastAPI, HTTPException, Depends, Header, File, UploadFile, Form, Query, Body
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
import fitz
from PIL import Image, UnidentifiedImageError
from reportlab.pdfgen import canvas
from reportlab.lib.colors import HexColor, Color

ROOT = Path(__file__).resolve().parent
DBPATH = Path(os.getenv('PUNCHLIST_DB', ROOT/'data'/'punchlist.sqlite3'))
UPLOADS = Path(os.getenv('PUNCHLIST_UPLOADS', ROOT/'uploads'))
UPLOADS.mkdir(parents=True,exist_ok=True); DBPATH.parent.mkdir(parents=True,exist_ok=True)
MAX_UPLOAD = 30 * 1024 * 1024
ROLES = ('Admin','Power Collaborator','Collaborator')
STATUSES = ('Open','In Review/Pending','Closed')
app = FastAPI(title='PunchList Studio API',version='0.9.0')

SCHEMA = '''
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS memberships(project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,role TEXT NOT NULL CHECK(role IN ('Admin','Power Collaborator','Collaborator')),PRIMARY KEY(project_id,user_id));
CREATE TABLE IF NOT EXISTS sheets(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),name TEXT NOT NULL,removed INTEGER NOT NULL DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sheet_versions(id TEXT PRIMARY KEY,sheet_id TEXT NOT NULL REFERENCES sheets(id),version INTEGER NOT NULL CHECK(version>0),relpath TEXT NOT NULL,orig_name TEXT NOT NULL,pages INTEGER NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP,UNIQUE(sheet_id,version));
CREATE TABLE IF NOT EXISTS punch_lists(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),name TEXT NOT NULL,UNIQUE(project_id,name));
CREATE TABLE IF NOT EXISTS locations(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),name TEXT NOT NULL,UNIQUE(project_id,name));
CREATE TABLE IF NOT EXISTS task_types(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),name TEXT NOT NULL,UNIQUE(project_id,name));
CREATE TABLE IF NOT EXISTS tags(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),label TEXT NOT NULL,category TEXT DEFAULT 'General',initials TEXT DEFAULT '',UNIQUE(project_id,label));
CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,sheet_id TEXT NOT NULL REFERENCES sheets(id),title TEXT NOT NULL CHECK(length(trim(title))>0),type TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'Open' CHECK(status IN ('Open','In Review/Pending','Closed')),location_text TEXT DEFAULT '',punch_list_id TEXT REFERENCES punch_lists(id),pin_x REAL NOT NULL CHECK(pin_x>=0 AND pin_x<=1),pin_y REAL NOT NULL CHECK(pin_y>=0 AND pin_y<=1),pin_page INTEGER NOT NULL DEFAULT 0 CHECK(pin_page>=0),color TEXT DEFAULT '#64748b',archived INTEGER NOT NULL DEFAULT 0,description TEXT DEFAULT '',created_by TEXT REFERENCES users(id),created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS task_assignees(task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,user_id TEXT REFERENCES users(id),PRIMARY KEY(task_id,user_id));
CREATE TABLE IF NOT EXISTS task_watchers(task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,user_id TEXT REFERENCES users(id),PRIMARY KEY(task_id,user_id));
CREATE TABLE IF NOT EXISTS task_tags(task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,tag_id TEXT REFERENCES tags(id),PRIMARY KEY(task_id,tag_id));
CREATE TABLE IF NOT EXISTS comments(id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,author_id TEXT NOT NULL REFERENCES users(id),text TEXT NOT NULL CHECK(length(trim(text))>0),created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS photos(id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,uploaded_by TEXT REFERENCES users(id),relpath TEXT NOT NULL,orig_name TEXT NOT NULL,mime TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'General' CHECK(role IN ('General','Before','After')),created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS markups(id TEXT PRIMARY KEY,sheet_id TEXT NOT NULL REFERENCES sheets(id),created_by TEXT NOT NULL REFERENCES users(id),page INTEGER DEFAULT 0,geometry TEXT NOT NULL,color TEXT DEFAULT '#d97706',published INTEGER NOT NULL DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS status_history(id TEXT PRIMARY KEY,task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,from_status TEXT,to_status TEXT NOT NULL,by_user TEXT REFERENCES users(id),created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_sheets_project ON sheets(project_id);
CREATE INDEX IF NOT EXISTS ix_tasks_sheet_status ON tasks(sheet_id,status,archived);
CREATE INDEX IF NOT EXISTS ix_comments_task ON comments(task_id);
CREATE INDEX IF NOT EXISTS ix_photos_task ON photos(task_id);
CREATE INDEX IF NOT EXISTS ix_markups_sheet ON markups(sheet_id,published);
CREATE TRIGGER IF NOT EXISTS max_two_assignees BEFORE INSERT ON task_assignees WHEN (SELECT COUNT(*) FROM task_assignees WHERE task_id=NEW.task_id)>=2 BEGIN SELECT RAISE(ABORT,'A task can have at most two assignees'); END;
CREATE TRIGGER IF NOT EXISTS valid_task_status_update BEFORE UPDATE OF status ON tasks WHEN NEW.status<>OLD.status AND NOT ((OLD.status='Open' AND NEW.status='In Review/Pending') OR (OLD.status='In Review/Pending' AND NEW.status='Closed')) BEGIN SELECT RAISE(ABORT,'Invalid task status transition'); END;
'''

def conn():
    c=sqlite3.connect(DBPATH,check_same_thread=False,timeout=15)
    c.row_factory=sqlite3.Row
    c.execute('PRAGMA foreign_keys=ON'); c.execute('PRAGMA busy_timeout=15000')
    return c

def get_db():
    c=conn()
    try: yield c
    finally: c.close()

def one(c,q,p=()):
    r=c.execute(q,p).fetchone();return dict(r) if r else None

def many(c,q,p=()):return [dict(x) for x in c.execute(q,p).fetchall()]
def ident():return str(uuid.uuid4())
def hash_pw(password,salt=None):
    salt=salt or secrets.token_bytes(16)
    digest=hashlib.scrypt(password.encode(),salt=salt,n=16384,r=8,p=1)
    return 'scrypt$'+salt.hex()+'$'+digest.hex()
def check_pw(password,encoded):
    try:
        _,s,v=encoded.split('$');return hmac.compare_digest(hash_pw(password,bytes.fromhex(s)),encoded)
    except Exception:return False

def setup():
    c=conn();c.executescript(SCHEMA); c.commit();c.close()
setup()

def get_user(authorization:Optional[str]=Header(None),c:sqlite3.Connection=Depends(get_db)):
    if not authorization or not authorization.startswith('Bearer '):raise HTTPException(401,'Please sign in')
    raw=authorization[7:]
    token_hash=hashlib.sha256(raw.encode()).hexdigest()
    row=one(c,'SELECT u.id,u.name,u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=? AND expires>?',(token_hash,int(time.time())))
    if not row:raise HTTPException(401,'Session expired. Please sign in again.')
    return row

def member(c,project,user,roles=None):
    m=one(c,'SELECT role FROM memberships WHERE project_id=? AND user_id=?',(project,user['id']))
    if not m:raise HTTPException(403,'You do not belong to this project')
    if roles and m['role'] not in roles:raise HTTPException(403,'Insufficient project permissions')
    return m['role']

def sh(c,sheet,user,roles=None):
    x=one(c,'SELECT * FROM sheets WHERE id=? AND removed=0',(sheet,))
    if not x:raise HTTPException(404,'Sheet not found')
    member(c,x['project_id'],user,roles);return x

def task(c,id,user,roles=None):
    x=one(c,'SELECT t.*,s.project_id FROM tasks t JOIN sheets s ON s.id=t.sheet_id WHERE t.id=? AND s.removed=0',(id,))
    if not x:raise HTTPException(404,'Task not found')
    member(c,x['project_id'],user,roles);return x

def ensure_same_project(c,project,ids,table='users'):
    for id in ids:
        if not one(c,'SELECT 1 FROM memberships WHERE project_id=? AND user_id=?',(project,id)):
            raise HTTPException(422,'Every selected user must belong to this project')

def row_task(c,x):
    x=dict(x); tid=x['id']
    x['assignees']=[r['user_id'] for r in many(c,'SELECT user_id FROM task_assignees WHERE task_id=?',(tid,))]
    x['watchers']=[r['user_id'] for r in many(c,'SELECT user_id FROM task_watchers WHERE task_id=?',(tid,))]
    x['tags']=[r['tag_id'] for r in many(c,'SELECT tag_id FROM task_tags WHERE task_id=?',(tid,))]
    x['comments']=many(c,'SELECT cm.*,u.name AS author_name FROM comments cm JOIN users u ON u.id=cm.author_id WHERE task_id=? ORDER BY cm.created_at,cm.rowid',(tid,))
    x['photos']=many(c,'SELECT * FROM photos WHERE task_id=? ORDER BY created_at,rowid',(tid,))
    x['status_history']=many(c,'SELECT * FROM status_history WHERE task_id=? ORDER BY created_at,rowid',(tid,))
    return x

def task_filters(project,status=None,location=None,tag=None,list_id=None,company=None,archived=False):
    q='''SELECT t.* FROM tasks t JOIN sheets s ON t.sheet_id=s.id WHERE s.project_id=? AND s.removed=0 AND t.archived=?'''
    a=[project,int(archived)]
    if status:q+=' AND t.status=?';a.append(status)
    if location:q+=' AND lower(t.location_text) LIKE ?';a.append('%'+location.lower()+'%')
    if tag:q+=' AND EXISTS (SELECT 1 FROM task_tags tt WHERE tt.task_id=t.id AND tt.tag_id=?)';a.append(tag)
    if list_id:q+=' AND t.punch_list_id=?';a.append(list_id)
    if company:q+=' AND (EXISTS (SELECT 1 FROM task_tags tt JOIN tags tg ON tg.id=tt.tag_id WHERE tt.task_id=t.id AND lower(tg.label) LIKE ?) OR EXISTS (SELECT 1 FROM task_assignees ta JOIN users u ON u.id=ta.user_id WHERE ta.task_id=t.id AND lower(u.name) LIKE ?))';a.extend(['%'+company.lower()+'%']*2)
    return q+' ORDER BY t.created_at DESC,t.rowid DESC',a

class Login(BaseModel):email:str;password:str
class ProjectIn(BaseModel):name:str;description:str=''
class MemberIn(BaseModel):name:str='';email:str;password:str='';role:str='Collaborator'
class MetaIn(BaseModel):name:str
class TagIn(BaseModel):label:str;category:str='General';initials:str=''
class TaskIn(BaseModel):
    sheet_id:str;title:str;type:str='Issue';description:str='';location_text:str='';punch_list_id:Optional[str]=None
    pin_x:float=Field(0.5,ge=0,le=1);pin_y:float=Field(0.5,ge=0,le=1);pin_page:int=Field(0,ge=0)
    color:str='#64748b';assignees:list[str]=[];watchers:list[str]=[];tags:list[str]=[]
class TaskEdit(BaseModel):
    title:Optional[str]=None;description:Optional[str]=None;type:Optional[str]=None;location_text:Optional[str]=None
    punch_list_id:Optional[str]=None;color:Optional[str]=None;pin_x:Optional[float]=None;pin_y:Optional[float]=None;pin_page:Optional[int]=None
class AssignmentIn(BaseModel):user_ids:list[str]
class StatusIn(BaseModel):status:str
class CommentIn(BaseModel):text:str
class MarkupIn(BaseModel):sheet_id:str;page:int=0;geometry:dict;color:str='#d97706'

@app.get('/api/health')
def health():return {'ok':True,'version':'0.9.0','mode':'local-demo'}

@app.post('/api/auth/login')
def login(data:Login,c=Depends(get_db)):
    u=one(c,'SELECT * FROM users WHERE lower(email)=lower(?)',(data.email.strip(),))
    if not u or not check_pw(data.password,u['password_hash']):raise HTTPException(401,'Invalid email or password')
    token=secrets.token_urlsafe(36);c.execute('INSERT INTO sessions VALUES (?,?,?)',(hashlib.sha256(token.encode()).hexdigest(),u['id'],int(time.time())+60*60*24*5));c.commit()
    return {'token':token,'user':{k:u[k] for k in ('id','email','name')}}
@app.get('/api/auth/me')
def me(user=Depends(get_user)):return user
@app.post('/api/auth/logout')
def logout(authorization:Optional[str]=Header(None),c=Depends(get_db),user=Depends(get_user)):
    c.execute('DELETE FROM sessions WHERE token_hash=?',(hashlib.sha256(authorization[7:].encode()).hexdigest(),));c.commit();return {'ok':True}

@app.get('/api/projects')
def projects(c=Depends(get_db),user=Depends(get_user)):
    return many(c,'SELECT p.*,m.role,(SELECT COUNT(*) FROM sheets s WHERE s.project_id=p.id AND s.removed=0) AS sheet_count,(SELECT COUNT(*) FROM tasks t JOIN sheets s ON t.sheet_id=s.id WHERE s.project_id=p.id AND t.archived=0) AS task_count FROM projects p JOIN memberships m ON m.project_id=p.id WHERE m.user_id=? ORDER BY p.name',(user['id'],))
@app.post('/api/projects')
def create_project(data:ProjectIn,c=Depends(get_db),user=Depends(get_user)):
    if not data.name.strip():raise HTTPException(422,'Project name required')
    pid=ident();c.execute('INSERT INTO projects (id,name,description) VALUES (?,?,?)',(pid,data.name.strip(),data.description))
    c.execute('INSERT INTO memberships VALUES (?,?,?)',(pid,user['id'],'Admin'))
    for n in ('Issue','Planned Work','Other'):
        c.execute('INSERT INTO task_types VALUES (?,?,?)',(ident(),pid,n))
    c.commit();return {'id':pid}
@app.get('/api/projects/{pid}/overview')
def overview(pid:str,c=Depends(get_db),user=Depends(get_user)):
    role=member(c,pid,user)
    return {'project':one(c,'SELECT * FROM projects WHERE id=?',(pid,)),'role':role,
      'sheets':many(c,'SELECT s.*, (SELECT MAX(version) FROM sheet_versions WHERE sheet_id=s.id) AS version,(SELECT COUNT(*) FROM tasks t WHERE t.sheet_id=s.id AND t.archived=0) AS task_count FROM sheets s WHERE s.project_id=? AND s.removed=0 ORDER BY s.name',(pid,)),
      'members':many(c,'SELECT u.id,u.name,u.email,m.role FROM memberships m JOIN users u ON m.user_id=u.id WHERE m.project_id=? ORDER BY u.name',(pid,)),
      'types':many(c,'SELECT * FROM task_types WHERE project_id=? ORDER BY name',(pid,)),
      'tags':many(c,'SELECT * FROM tags WHERE project_id=? ORDER BY label',(pid,)),
      'locations':many(c,'SELECT * FROM locations WHERE project_id=? ORDER BY name',(pid,)),
      'punch_lists':many(c,'SELECT * FROM punch_lists WHERE project_id=? ORDER BY name',(pid,)),
      'counts':many(c,"SELECT status,COUNT(*) AS n FROM tasks t JOIN sheets s ON t.sheet_id=s.id WHERE s.project_id=? AND s.removed=0 AND t.archived=0 GROUP BY status",(pid,))}

@app.post('/api/projects/{pid}/members')
def add_member(pid:str,data:MemberIn,c=Depends(get_db),user=Depends(get_user)):
    member(c,pid,user,['Admin'])
    if data.role not in ROLES:raise HTTPException(422,'Invalid role')
    email=data.email.lower().strip();u=one(c,'SELECT id FROM users WHERE email=?',(email,))
    if not u:
        if len(data.password)<8:raise HTTPException(422,'New account needs a password of at least 8 characters')
        uid=ident();c.execute('INSERT INTO users VALUES (?,?,?,?,CURRENT_TIMESTAMP)',(uid,data.name.strip() or email,email,hash_pw(data.password)))
    else:uid=u['id']
    c.execute('INSERT INTO memberships(project_id,user_id,role) VALUES(?,?,?) ON CONFLICT(project_id,user_id) DO UPDATE SET role=excluded.role',(pid,uid,data.role));c.commit()
    return {'id':uid}
@app.patch('/api/projects/{pid}/members/{uid}')
def role_change(pid:str,uid:str,data:dict=Body(...),c=Depends(get_db),user=Depends(get_user)):
    member(c,pid,user,['Admin']); role=data.get('role')
    if role not in ROLES:raise HTTPException(422,'Invalid role')
    if uid==user['id'] and role!='Admin':raise HTTPException(409,'Cannot demote your own current Admin account')
    r=c.execute('UPDATE memberships SET role=? WHERE project_id=? AND user_id=?',(role,pid,uid))
    if not r.rowcount:raise HTTPException(404,'Member not found')
    c.commit();return {'ok':True}

@app.post('/api/projects/{pid}/settings/{kind}')
def add_metadata(pid:str,kind:str,data:dict=Body(...),c=Depends(get_db),user=Depends(get_user)):
    role=member(c,pid,user)
    if kind not in ('tags','types','locations','punch_lists'):raise HTTPException(404)
    if kind=='types' and role!='Admin':raise HTTPException(403,'Only Admin may add task types')
    if kind in ('locations','tags','punch_lists') and role=='Collaborator':raise HTTPException(403,'Requires Power Collaborator or Admin')
    id=ident()
    try:
        if kind=='tags':
            if not str(data.get('label','')).strip():raise HTTPException(422,'Label required')
            c.execute('INSERT INTO tags VALUES (?,?,?,?,?)',(id,pid,data['label'].strip(),data.get('category','General'),str(data.get('initials',''))[:2]))
        else:
            if not str(data.get('name','')).strip():raise HTTPException(422,'Name required')
            table={'types':'task_types','locations':'locations','punch_lists':'punch_lists'}[kind]
            c.execute(f'INSERT INTO {table} VALUES (?,?,?)',(id,pid,data['name'].strip()))
        c.commit()
    except sqlite3.IntegrityError:raise HTTPException(409,'This item already exists')
    return {'id':id}

async def read_uploaded(file:UploadFile,types):
    data=await file.read(MAX_UPLOAD+1)
    if len(data)>MAX_UPLOAD:raise HTTPException(413,'File exceeds 30 MB limit')
    if not data:raise HTTPException(422,'Empty upload')
    if 'pdf' in types:
        if not data.startswith(b'%PDF-'):raise HTTPException(422,'Invalid PDF document')
        try:
            d=fitz.open(stream=data,filetype='pdf'); pages=len(d);d.close()
            if pages<1:raise Exception('No pages')
        except Exception:raise HTTPException(422,'Unreadable PDF file')
        return data,'application/pdf',pages
    try:
        im=Image.open(io.BytesIO(data));im.verify()
        typ=Image.open(io.BytesIO(data)).format
        if typ not in ('JPEG','PNG','WEBP'):raise ValueError('unsupported')
    except Exception:raise HTTPException(422,'Please upload a valid JPEG, PNG or WebP image')
    return data,{'JPEG':'image/jpeg','PNG':'image/png','WEBP':'image/webp'}[typ],0

def safe_path(path):
    f=(UPLOADS/path).resolve()
    if UPLOADS.resolve() not in f.parents:raise HTTPException(400,'Invalid file path')
    return f

@app.post('/api/projects/{pid}/sheets')
async def sheet_upload(pid:str,name:str=Form(...),file:UploadFile=File(...),sheet_id:Optional[str]=Form(None),c=Depends(get_db),user=Depends(get_user)):
    member(c,pid,user,['Admin'])
    raw,mime,pages=await read_uploaded(file,['pdf'])
    if sheet_id:
        s=sh(c,sheet_id,user,['Admin'])
        if s['project_id']!=pid:raise HTTPException(403,'Wrong project')
        ver=one(c,'SELECT COALESCE(MAX(version),0)+1 AS n FROM sheet_versions WHERE sheet_id=?',(sheet_id,))['n']
    else:
        sheet_id=ident();ver=1
        if not name.strip():raise HTTPException(422,'Sheet name required')
        c.execute('INSERT INTO sheets(id,project_id,name) VALUES (?,?,?)',(sheet_id,pid,name.strip()))
    vid=ident(); rel=f'sheets/{pid}/{sheet_id}/{vid}.pdf';f=safe_path(rel);f.parent.mkdir(parents=True,exist_ok=True)
    f.write_bytes(raw)
    c.execute('INSERT INTO sheet_versions (id,sheet_id,version,relpath,orig_name,pages) VALUES (?,?,?,?,?,?)',(vid,sheet_id,ver,rel,Path(file.filename or 'drawing.pdf').name,pages));c.commit()
    return {'sheet_id':sheet_id,'version':ver,'pages':pages}
@app.get('/api/sheets/{sid}/versions')
def versions(sid:str,c=Depends(get_db),user=Depends(get_user)):
    s=sh(c,sid,user)
    return many(c,'SELECT id,version,orig_name,pages,created_at FROM sheet_versions WHERE sheet_id=? ORDER BY version DESC',(sid,))

def sheet_version(c,sid,version=None):
    if version:
        row=one(c,'SELECT * FROM sheet_versions WHERE sheet_id=? AND version=?',(sid,version))
    else:row=one(c,'SELECT * FROM sheet_versions WHERE sheet_id=? ORDER BY version DESC LIMIT 1',(sid,))
    if not row:raise HTTPException(404,'Sheet version not found')
    return row

# File URLs take a token query parameter only when used in <img> or an embedded PDF.
# Query tokens are never written into database records; avoid exposing in external links.
def user_token(token:str,c):
    u=one(c,'SELECT u.id,u.name,u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires>?',(hashlib.sha256(token.encode()).hexdigest(),int(time.time())))
    if not u:raise HTTPException(401,'Expired session')
    return u
@app.get('/api/sheets/{sid}/preview')
def preview(sid:str,page:int=0,version:Optional[int]=None,token:str='',c=Depends(get_db)):
    u=user_token(token,c);sh(c,sid,u);v=sheet_version(c,sid,version)
    if page<0 or page>=v['pages']:raise HTTPException(404,'Page not found')
    src=safe_path(v['relpath'])
    with fitz.open(src) as pdf:
        pg=pdf[page]; scale=min(1.8,1800/max(pg.rect.width,pg.rect.height))
        pix=pg.get_pixmap(matrix=fitz.Matrix(scale,scale),alpha=False)
        out=pix.tobytes('png')
    return Response(out,media_type='image/png',headers={'Cache-Control':'private,max-age=60'})
@app.get('/api/sheets/{sid}/download')
def download_pdf(sid:str,version:Optional[int]=None,token:str='',c=Depends(get_db)):
    u=user_token(token,c);sh(c,sid,u);v=sheet_version(c,sid,version)
    return FileResponse(safe_path(v['relpath']),media_type='application/pdf',filename=v['orig_name'])
@app.delete('/api/sheets/{sid}')
def remove_sheet(sid:str,c=Depends(get_db),user=Depends(get_user)):
    s=sh(c,sid,user,['Admin'])
    c.execute('UPDATE sheets SET removed=1 WHERE id=?',(sid,));c.commit();return {'ok':True,'retained':True}

@app.get('/api/projects/{pid}/tasks')
def list_tasks(pid:str,status:Optional[str]=None,location:Optional[str]=None,tag:Optional[str]=None,list_id:Optional[str]=None,company:Optional[str]=None,archived:bool=False,c=Depends(get_db),user=Depends(get_user)):
    member(c,pid,user);q,a=task_filters(pid,status,location,tag,list_id,company,archived)
    return many(c,q,a)
@app.get('/api/tasks/{tid}')
def task_detail(tid:str,c=Depends(get_db),user=Depends(get_user)):
    x=task(c,tid,user);return row_task(c,x)

def validate_typed(c,pid,task_type):
    if not one(c,'SELECT 1 FROM task_types WHERE project_id=? AND name=?',(pid,task_type)):
        raise HTTPException(422,'Task type is not defined for this project')
def validate_list(c,pid,plid):
    if plid and not one(c,'SELECT 1 FROM punch_lists WHERE project_id=? AND id=?',(pid,plid)):raise HTTPException(422,'Invalid punch list')
def validate_tags(c,pid,ids):
    for i in ids:
        if not one(c,'SELECT 1 FROM tags WHERE id=? AND project_id=?',(i,pid)):raise HTTPException(422,'Tag belongs to a different project')

@app.post('/api/tasks')
def create_task(data:TaskIn,c=Depends(get_db),user=Depends(get_user)):
    s=sh(c,data.sheet_id,user)
    # UC-04 includes Collaborator as an actor; creation is allowed for all members.
    pid=s['project_id'];validate_typed(c,pid,data.type);validate_list(c,pid,data.punch_list_id)
    if len(set(data.assignees))>2:raise HTTPException(422,'Maximum two assignees')
    ensure_same_project(c,pid,data.assignees+data.watchers);validate_tags(c,pid,data.tags)
    v=sheet_version(c,data.sheet_id)
    if data.pin_page>=v['pages']:raise HTTPException(422,'Pin page is outside PDF')
    if not data.title.strip():raise HTTPException(422,'Task title required')
    tid=ident()
    try:
        with c:
            c.execute('''INSERT INTO tasks(id,sheet_id,title,type,description,location_text,punch_list_id,pin_x,pin_y,pin_page,color,created_by)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?)''',(tid,data.sheet_id,data.title.strip(),data.type,data.description,data.location_text,data.punch_list_id,data.pin_x,data.pin_y,data.pin_page,data.color,user['id']))
            for uid in set(data.assignees):c.execute('INSERT INTO task_assignees VALUES (?,?)',(tid,uid))
            for uid in set(data.watchers):c.execute('INSERT INTO task_watchers VALUES (?,?)',(tid,uid))
            for tagid in set(data.tags):c.execute('INSERT INTO task_tags VALUES (?,?)',(tid,tagid))
            c.execute('INSERT INTO status_history(id,task_id,to_status,by_user) VALUES(?,?,?,?)',(ident(),tid,'Open',user['id']))
    except sqlite3.IntegrityError as e:raise HTTPException(422,str(e))
    return {'id':tid,'status':'Open'}

@app.patch('/api/tasks/{tid}')
def edit_task(tid:str,data:TaskEdit,c=Depends(get_db),user=Depends(get_user)):
    t=task(c,tid,user,['Admin','Power Collaborator'])
    d=data.model_dump(exclude_unset=True)
    if not d:return {'ok':True}
    if 'type' in d:validate_typed(c,t['project_id'],d['type'])
    if 'punch_list_id' in d:validate_list(c,t['project_id'],d['punch_list_id'])
    if 'title' in d and not str(d['title']).strip():raise HTTPException(422,'Title required')
    for k in ('pin_x','pin_y'):
        if k in d and (d[k] is None or not 0<=d[k]<=1):raise HTTPException(422,'Invalid pin coordinate')
    if 'pin_page' in d and (d['pin_page'] is None or d['pin_page']<0 or d['pin_page']>=sheet_version(c,t['sheet_id'])['pages']):raise HTTPException(422,'Invalid pin page')
    cols=','.join(f'{k}=?' for k in d)+',updated_at=CURRENT_TIMESTAMP'
    c.execute(f'UPDATE tasks SET {cols} WHERE id=?',(*d.values(),tid));c.commit();return {'ok':True}
@app.post('/api/tasks/{tid}/status')
def update_status(tid:str,data:StatusIn,c=Depends(get_db),user=Depends(get_user)):
    t=task(c,tid,user)
    if t['status']=='Open' and data.status=='In Review/Pending':pass
    elif t['status']=='In Review/Pending' and data.status=='Closed':
        member(c,t['project_id'],user,['Admin','Power Collaborator'])
    else:raise HTTPException(409,'Invalid workflow transition; use Open → In Review/Pending → Closed')
    with c:
        c.execute('UPDATE tasks SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',(data.status,tid))
        c.execute('INSERT INTO status_history(id,task_id,from_status,to_status,by_user) VALUES(?,?,?,?,?)',(ident(),tid,t['status'],data.status,user['id']))
    return {'ok':True,'status':data.status}
@app.post('/api/tasks/{tid}/archive')
def archive_task(tid:str,data:dict=Body(default={}),c=Depends(get_db),user=Depends(get_user)):
    task(c,tid,user,['Admin','Power Collaborator'])
    c.execute('UPDATE tasks SET archived=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',(int(bool(data.get('archived',True))),tid));c.commit();return {'ok':True}
@app.put('/api/tasks/{tid}/assignees')
def assign(tid:str,data:AssignmentIn,c=Depends(get_db),user=Depends(get_user)):
    t=task(c,tid,user)
    if len(set(data.user_ids))>2:raise HTTPException(422,'Maximum two assignees')
    ensure_same_project(c,t['project_id'],data.user_ids)
    try:
        with c:
            c.execute('DELETE FROM task_assignees WHERE task_id=?',(tid,))
            for uid in set(data.user_ids):c.execute('INSERT INTO task_assignees VALUES (?,?)',(tid,uid))
    except sqlite3.IntegrityError as e:raise HTTPException(422,str(e))
    return {'ok':True}
@app.put('/api/tasks/{tid}/watchers')
def watch(tid:str,data:AssignmentIn,c=Depends(get_db),user=Depends(get_user)):
    t=task(c,tid,user);ensure_same_project(c,t['project_id'],data.user_ids)
    with c:
        c.execute('DELETE FROM task_watchers WHERE task_id=?',(tid,))
        for uid in set(data.user_ids):c.execute('INSERT INTO task_watchers VALUES (?,?)',(tid,uid))
    return {'ok':True}
@app.put('/api/tasks/{tid}/tags')
def set_tags(tid:str,data:dict=Body(...),c=Depends(get_db),user=Depends(get_user)):
    t=task(c,tid,user,['Admin','Power Collaborator']); ids=data.get('tag_ids',[])
    validate_tags(c,t['project_id'],ids)
    with c:
        c.execute('DELETE FROM task_tags WHERE task_id=?',(tid,))
        for i in set(ids):c.execute('INSERT INTO task_tags VALUES(?,?)',(tid,i))
    return {'ok':True}
@app.post('/api/tasks/{tid}/comments')
def add_comment(tid:str,data:CommentIn,c=Depends(get_db),user=Depends(get_user)):
    task(c,tid,user)
    if not data.text.strip():raise HTTPException(422,'Comment cannot be blank')
    c.execute('INSERT INTO comments (id,task_id,author_id,text) VALUES (?,?,?,?)',(ident(),tid,user['id'],data.text.strip()));c.commit();return {'ok':True}
@app.post('/api/tasks/{tid}/photos')
async def add_photo(tid:str,file:UploadFile=File(...),role:str=Form('General'),c=Depends(get_db),user=Depends(get_user)):
    t=task(c,tid,user)
    if role not in ('General','Before','After'):raise HTTPException(422,'Invalid photo role')
    raw,mime,_=await read_uploaded(file,['image'])
    id=ident();ext={'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp'}[mime]
    rel=f'photos/{t["project_id"]}/{tid}/{id}{ext}';f=safe_path(rel);f.parent.mkdir(parents=True,exist_ok=True);f.write_bytes(raw)
    c.execute('INSERT INTO photos(id,task_id,uploaded_by,relpath,orig_name,mime,role) VALUES (?,?,?,?,?,?,?)',(id,tid,user['id'],rel,Path(file.filename or 'photo').name,mime,role));c.commit();return {'id':id}
@app.get('/api/photos/{pid}/image')
def photo_image(pid:str,token:str='',c=Depends(get_db)):
    u=user_token(token,c);x=one(c,'SELECT * FROM photos WHERE id=?',(pid,))
    if not x:raise HTTPException(404,'Photo not found')
    task(c,x['task_id'],u)
    return FileResponse(safe_path(x['relpath']),media_type=x['mime'],headers={'Cache-Control':'private,max-age=60'})
@app.get('/api/sheets/{sid}/markups')
def get_markups(sid:str,c=Depends(get_db),user=Depends(get_user)):
    sh(c,sid,user)
    rows=many(c,'SELECT * FROM markups WHERE sheet_id=? AND (published=1 OR created_by=?) ORDER BY created_at,rowid',(sid,user['id']))
    for row in rows:row['geometry']=json.loads(row['geometry'])
    return rows
@app.post('/api/markups')
def new_markup(data:MarkupIn,c=Depends(get_db),user=Depends(get_user)):
    s=sh(c,data.sheet_id,user)
    if data.page<0 or data.page>=sheet_version(c,s['id'])['pages']:raise HTTPException(422,'Invalid PDF page')
    geom=data.geometry
    if geom.get('type') not in ('rectangle','line','text'):raise HTTPException(422,'Unsupported markup type')
    for k in ('x','y'):
        if k not in geom or not isinstance(geom[k],(int,float)) or not 0<=geom[k]<=1:raise HTTPException(422,'Invalid markup coordinates')
    for k in ('w','h'):
        if k in geom and (not isinstance(geom[k],(int,float)) or not -1<=geom[k]<=1):raise HTTPException(422,'Invalid markup dimension')
    id=ident();c.execute('INSERT INTO markups(id,sheet_id,created_by,page,geometry,color) VALUES(?,?,?,?,?,?)',(id,data.sheet_id,user['id'],data.page,json.dumps(geom),data.color));c.commit()
    return {'id':id,'published':False}
@app.post('/api/markups/{mid}/publish')
def publish_markup(mid:str,c=Depends(get_db),user=Depends(get_user)):
    m=one(c,'SELECT * FROM markups WHERE id=?',(mid,))
    if not m:raise HTTPException(404,'Markup not found')
    sh(c,m['sheet_id'],user,['Admin','Power Collaborator'])
    c.execute('UPDATE markups SET published=1 WHERE id=?',(mid,));c.commit();return {'ok':True}

# Report builder: one PDF page per filtered task. The task pin is stamped onto the sheet preview.
def put_wrap(can,text,x,y,width,fontsize=9,leading=13,limit=5):
    from reportlab.pdfbase.pdfmetrics import stringWidth
    words=str(text or '').split(); lines=[]; current=''
    for w in words:
        p=(current+' '+w).strip()
        if stringWidth(p,'Helvetica',fontsize)>width and current:lines.append(current);current=w
        else:current=p
    if current:lines.append(current)
    for line in lines[:limit]:can.drawString(x,y,line);y-=leading
    return y

def make_report(c,pid,rows):
    buf=io.BytesIO();doc=canvas.Canvas(buf,pagesize=(612,792),pageCompression=1)
    proj=one(c,'SELECT * FROM projects WHERE id=?',(pid,))
    for idx,t in enumerate(rows):
        sheet=one(c,'SELECT * FROM sheets WHERE id=?',(t['sheet_id'],))
        doc.setFillColor(HexColor('#14243b'));doc.rect(0,744,612,48,stroke=0,fill=1)
        doc.setFillColor(HexColor('#ffffff'));doc.setFont('Helvetica-Bold',13);doc.drawString(34,764,'PUNCH LIST TASK REPORT')
        doc.setFont('Helvetica',8);doc.drawRightString(578,764,(proj['name'] or '')[:65]);doc.setFillColor(HexColor('#16283f'))
        doc.setFont('Helvetica-Bold',15);doc.drawString(34,711,(t['title'] or '')[:66])
        doc.setFont('Helvetica',9)
        assignees=[r['name'] for r in many(c,'SELECT u.name FROM users u JOIN task_assignees a ON a.user_id=u.id WHERE a.task_id=?',(t['id'],))]
        watchers=[r['name'] for r in many(c,'SELECT u.name FROM users u JOIN task_watchers w ON w.user_id=u.id WHERE w.task_id=?',(t['id'],))]
        tags=[r['label'] for r in many(c,'SELECT g.label FROM tags g JOIN task_tags tg ON tg.tag_id=g.id WHERE tg.task_id=?',(t['id'],))]
        info=[('Task ID',t['id'][:18]),('Sheet',sheet['name'] if sheet else ''),('Status',t['status']),('Type',t['type']),('Location',t['location_text'] or '-'),('Punch list',''),('Assignees',', '.join(assignees) or '-'),('Watchers',', '.join(watchers) or '-'),('Tags',', '.join(tags) or '-')]
        if t['punch_list_id']:
            pl=one(c,'SELECT name FROM punch_lists WHERE id=?',(t['punch_list_id'],));info[5]=('Punch list',pl['name'] if pl else '')
        y=691
        for k,v in info:
            doc.setFillColor(HexColor('#67778a'));doc.drawString(34,y,k.upper());doc.setFillColor(HexColor('#14243b'));doc.drawString(122,y,str(v)[:85]);y-=14
        doc.setFont('Helvetica-Bold',9);doc.drawString(34,550,'DRAWING & PIN LOCATION')
        v=sheet_version(c,t['sheet_id'])
        try:
            with fitz.open(safe_path(v['relpath'])) as pdf:
                page=pdf[min(t['pin_page'],len(pdf)-1)]; pix=page.get_pixmap(matrix=fitz.Matrix(1.3,1.3),alpha=False)
                from reportlab.lib.utils import ImageReader
                img=ImageReader(io.BytesIO(pix.tobytes('png')))
                iw,ih=pix.width,pix.height
                w,h= 535, 270;sc=min(w/iw,h/ih);rw,rh=iw*sc,ih*sc;px=34+(w-rw)/2;py=260+(h-rh)/2
                doc.drawImage(img,px,py,width=rw,height=rh,mask='auto')
                doc.setStrokeColor(HexColor('#ced6e1'));doc.rect(px,py,rw,rh,fill=0)
                pinx=px+t['pin_x']*rw; piny=py+(1-t['pin_y'])*rh
                doc.setFillColor(HexColor('#cc3e35'));doc.circle(pinx,piny,7,stroke=0,fill=1)
                doc.setFillColor(HexColor('#ffffff'));doc.setFont('Helvetica-Bold',8);doc.drawCentredString(pinx,piny-3,'!')
        except Exception:
            doc.setFont('Helvetica',10);doc.drawString(34,400,'Sheet preview unavailable')
        doc.setFillColor(HexColor('#14243b'));doc.setFont('Helvetica-Bold',9);doc.drawString(34,240,'DESCRIPTION')
        doc.setFont('Helvetica',9);y=224
        y=put_wrap(doc,t['description'] or 'No additional description.',34,y,535,limit=4)
        photos=many(c,'SELECT * FROM photos WHERE task_id=? ORDER BY created_at,rowid',(t['id'],))
        if photos:
            doc.setFont('Helvetica-Bold',9);doc.drawString(34,154,'TASK PHOTOS')
            from reportlab.lib.utils import ImageReader
            import math
            columns=min(5,len(photos))
            photo_rows=max(1,math.ceil(len(photos)/columns))
            cellw=535/columns
            cellh=102/photo_rows
            for j,p in enumerate(photos):
                try:
                    with Image.open(safe_path(p['relpath'])) as source:
                        im=source.copy().convert('RGB')
                    im.thumbnail((720,480));ib=io.BytesIO();im.save(ib,'JPEG');ib.seek(0)
                    iw,ih=im.size;sc=min((cellw-7)/iw,max(4,cellh-12)/ih)
                    px=34+(j%columns)*cellw
                    py=45+(photo_rows-1-j//columns)*cellh
                    doc.drawImage(ImageReader(ib),px,py,width=iw*sc,height=ih*sc)
                    doc.setFont('Helvetica',max(4,min(7,cellh/3)))
                    doc.drawString(px,py-8,p['role'])
                except Exception:pass
        doc.setStrokeColor(HexColor('#dfe5ec'));doc.line(34,30,578,30)
        doc.setFont('Helvetica',8);doc.setFillColor(HexColor('#66768b'));doc.drawString(34,18,'PunchList Studio • Standalone PDF export');doc.drawRightString(578,18,f'Page {idx+1} of {len(rows)}')
        doc.showPage()
    doc.save();buf.seek(0);return buf

@app.get('/api/projects/{pid}/report')
def pdf_report(pid:str,status:Optional[str]=None,location:Optional[str]=None,tag:Optional[str]=None,list_id:Optional[str]=None,company:Optional[str]=None,archived:bool=False,c=Depends(get_db),user=Depends(get_user)):
    member(c,pid,user,['Admin','Power Collaborator'])
    q,p=task_filters(pid,status,location,tag,list_id,company,archived);rows=many(c,q,p)
    if not rows:raise HTTPException(404,'No tasks match these filters')
    result=make_report(c,pid,rows)
    return StreamingResponse(result,media_type='application/pdf',headers={'Content-Disposition':f'attachment; filename="Punch_List_Report_{pid[:8]}.pdf"'})

@app.get('/')
def index():return FileResponse(ROOT/'static'/'index.html')
app.mount('/static',StaticFiles(directory=ROOT/'static'),name='static')

def demo_setup(force=False):
    """Creates a local demonstration account and illustrative sheet without external services."""
    c=conn()
    if one(c,'SELECT 1 FROM users LIMIT 1') and not force:c.close();return
    email=os.getenv('PUNCHLIST_DEMO_EMAIL','admin@demo.local');password=os.getenv('PUNCHLIST_DEMO_PASSWORD','DemoPass123!')
    u=one(c,'SELECT id FROM users WHERE email=?',(email,))
    if not u:
        uid=ident();c.execute('INSERT INTO users(id,name,email,password_hash) VALUES (?,?,?,?)',(uid,'Demo Administrator',email,hash_pw(password)))
    else:uid=u['id']
    if not one(c,'SELECT id FROM projects LIMIT 1'):
        pid=ident();c.execute('INSERT INTO projects (id,name,description) VALUES (?,?,?)',(pid,'Sherman Hall Renewal','Demonstration project with illustrative drawings and tasks.'))
        c.execute('INSERT INTO memberships VALUES (?,?,?)',(pid,uid,'Admin'))
        for name in ('Issue','Planned Work','Other'):c.execute('INSERT INTO task_types VALUES (?,?,?)',(ident(),pid,name))
        for name in ('Fourth Floor','Room 410','Main Corridor','Lobby'):c.execute('INSERT INTO locations VALUES (?,?,?)',(ident(),pid,name))
        for label,cat in (('Electrical','Trade'),('Mechanical','Trade'),('Doors','Asset'),('Ceiling','Asset')):c.execute('INSERT INTO tags VALUES (?,?,?,?,?)',(ident(),pid,label,cat,label[:2].upper()))
        pl=ident();c.execute('INSERT INTO punch_lists VALUES (?,?,?)',(pl,pid,'Fourth Floor Punch List'))
        sid=ident();c.execute('INSERT INTO sheets (id,project_id,name) VALUES (?,?,?)',(sid,pid,'A-401 · Fourth Floor Plan'))
        rel=f'sheets/{pid}/{sid}/demo.pdf';path=safe_path(rel);path.parent.mkdir(parents=True,exist_ok=True)
        pdf=fitz.open();page=pdf.new_page(width=850,height=620)
        page.draw_rect(fitz.Rect(40,45,800,580),color=(0.25,0.35,0.5),width=3)
        page.insert_text((60,32),'A-401  |  SHERMAN HALL  |  FOURTH FLOOR (ILLUSTRATIVE)',fontsize=16,color=(0.12,0.20,0.34))
        for x in (240,460,640):page.draw_line((x,45),(x,580),color=(0.63,0.68,0.74),width=2)
        for y in (210,400):page.draw_line((40,y),(800,y),color=(0.63,0.68,0.74),width=2)
        for x,y,name in ((75,130,'ROOM 410'),(260,130,'ROOM 412'),(480,130,'CORRIDOR'),(72,340,'STAIRWELL'),(260,340,'MECHANICAL'),(670,340,'LOBBY')):
            page.insert_text((x,y),name,fontsize=12,color=(0.33,0.39,0.47))
        page.insert_text((60,602),'DEMONSTRATION DRAWING — NOT FOR CONSTRUCTION',fontsize=9,color=(0.6,0.3,0.3))
        pdf.save(path);pdf.close()
        c.execute('INSERT INTO sheet_versions (id,sheet_id,version,relpath,orig_name,pages) VALUES (?,?,?,?,?,1)',(ident(),sid,1,rel,'A-401-demo.pdf'))
        t=ident();c.execute('''INSERT INTO tasks (id,sheet_id,title,type,description,location_text,punch_list_id,pin_x,pin_y,pin_page,color,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)''',(t,sid,'Damaged ceiling tile','Issue','Replace ceiling tile and verify finished work.','Room 410',pl,0.18,0.27,0,'#ef4444',uid))
        c.execute('INSERT INTO status_history(id,task_id,to_status,by_user) VALUES(?,?,?,?)',(ident(),t,'Open',uid))
    c.commit();c.close()

if __name__=='__main__':
    import argparse,uvicorn
    parser=argparse.ArgumentParser();parser.add_argument('--demo',action='store_true',help='Seed a demo Admin and sample project');parser.add_argument('--host',default='127.0.0.1');parser.add_argument('--port',type=int,default=8000)
    args=parser.parse_args()
    if args.demo:demo_setup()
    uvicorn.run(app,host=args.host,port=args.port)
