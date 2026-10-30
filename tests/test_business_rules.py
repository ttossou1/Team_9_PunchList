"""API integration tests for the 12 original SRS business rules."""
import os,sys,io,tempfile,fitz
from pathlib import Path
import pytest
from fastapi.testclient import TestClient
from PIL import Image
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import app as backend

@pytest.fixture
def testbed(tmp_path,monkeypatch):
    monkeypatch.setattr(backend,'DBPATH',tmp_path/'database.sqlite3')
    monkeypatch.setattr(backend,'UPLOADS',tmp_path/'media')
    backend.UPLOADS.mkdir()
    backend.setup();backend.demo_setup()
    client=TestClient(backend.app)
    def sign(email,pw):
        r=client.post('/api/auth/login',json={'email':email,'password':pw});assert r.status_code==200,r.text
        return {'Authorization':'Bearer '+r.json()['token']}
    admin=sign('admin@demo.local','DemoPass123!')
    projects=client.get('/api/projects',headers=admin).json();pid=projects[0]['id']
    overview=client.get(f'/api/projects/{pid}/overview',headers=admin).json();sid=overview['sheets'][0]['id']
    def user(name,role):
        email=name.lower()+'@local.test';pw='TestPass123!'
        r=client.post(f'/api/projects/{pid}/members',json={'email':email,'name':name,'role':role,'password':pw},headers=admin)
        assert r.status_code==200,r.text
        return r.json()['id'],sign(email,pw)
    return client,admin,pid,sid,user

def make_task(client,headers,sheet_id,**kw):
    payload={'sheet_id':sheet_id,'title':'Broken fixture','type':'Issue','pin_x':.25,'pin_y':.6,**kw}
    return client.post('/api/tasks',headers=headers,json=payload)

def test_br01_sheet_required_and_invalid_rejected(testbed):
    c,a,p,s,u=testbed
    assert make_task(c,a,'missing').status_code==404
    assert c.post('/api/tasks',headers=a,json={'title':'No sheet'}).status_code==422
    with backend.conn() as db:
        assert db.execute('SELECT COUNT(*) FROM tasks WHERE sheet_id IS NULL').fetchone()[0]==0

def test_br02_initial_status_open(testbed):
    c,a,p,s,u=testbed;r=make_task(c,a,s);assert r.status_code==200
    assert r.json()['status']=='Open'
    assert c.get('/api/tasks/'+r.json()['id'],headers=a).json()['status']=='Open'

def test_br03_valid_and_invalid_workflows(testbed):
    c,a,p,s,u=testbed;t=make_task(c,a,s).json()['id']
    assert c.post(f'/api/tasks/{t}/status',headers=a,json={'status':'Closed'}).status_code==409
    assert c.post(f'/api/tasks/{t}/status',headers=a,json={'status':'In Review/Pending'}).status_code==200
    assert c.post(f'/api/tasks/{t}/status',headers=a,json={'status':'Closed'}).status_code==200
    assert c.post(f'/api/tasks/{t}/status',headers=a,json={'status':'Open'}).status_code==409

def test_br04_max_two_assignees_enforced_by_api_and_sql(testbed):
    c,a,p,s,user=testbed
    u1,_=user('Alice','Collaborator');u2,_=user('Bob','Collaborator');u3,_=user('Cory','Collaborator')
    assert make_task(c,a,s,assignees=[u1,u2,u3]).status_code==422
    t=make_task(c,a,s,assignees=[u1,u2]).json()['id']
    assert c.put(f'/api/tasks/{t}/assignees',headers=a,json={'user_ids':[u1,u2,u3]}).status_code==422
    with backend.conn() as db:
        with pytest.raises(Exception): db.execute('INSERT INTO task_assignees VALUES (?,?)',(t,u3))

def test_br05_unlimited_watchers(testbed):
    c,a,p,s,user=testbed
    ids=[user('Member'+str(i),'Collaborator')[0] for i in range(7)]
    t=make_task(c,a,s).json()['id']
    r=c.put(f'/api/tasks/{t}/watchers',headers=a,json={'user_ids':ids})
    assert r.status_code==200,r.text
    assert len(c.get('/api/tasks/'+t,headers=a).json()['watchers'])==7

def test_br06_initial_task_types(testbed):
    c,a,p,s,u=testbed
    o=c.get(f'/api/projects/{p}/overview',headers=a).json()
    assert {'Issue','Planned Work','Other'}.issubset({t['name'] for t in o['types']})
    assert make_task(c,a,s,type='Not Defined').status_code==422

def test_br07_custom_type_admin_only(testbed):
    c,a,p,s,user=testbed;uid,collab=user('Tess','Collaborator')
    assert c.post(f'/api/projects/{p}/settings/types',headers=collab,json={'name':'Safety'}).status_code==403
    assert c.post(f'/api/projects/{p}/settings/types',headers=a,json={'name':'Safety'}).status_code==200
    assert make_task(c,a,s,type='Safety').status_code==200

def test_br08_only_authorized_users_close(testbed):
    c,a,p,s,user=testbed;uid,collab=user('Jade','Collaborator')
    t=make_task(c,a,s).json()['id']
    assert c.post(f'/api/tasks/{t}/status',headers=collab,json={'status':'In Review/Pending'}).status_code==200
    assert c.post(f'/api/tasks/{t}/status',headers=collab,json={'status':'Closed'}).status_code==403
    assert c.post(f'/api/tasks/{t}/status',headers=a,json={'status':'Closed'}).status_code==200

def test_br09_only_authorized_publish_markups(testbed):
    c,a,p,s,user=testbed;uid,collab=user('Lucy','Collaborator')
    m=c.post('/api/markups',headers=collab,json={'sheet_id':s,'page':0,'geometry':{'type':'rectangle','x':.1,'y':.2,'w':.3,'h':.2}})
    assert m.status_code==200,m.text;mid=m.json()['id']
    assert c.post(f'/api/markups/{mid}/publish',headers=collab).status_code==403
    assert c.post(f'/api/markups/{mid}/publish',headers=a).status_code==200

def test_br10_admin_only_sheet_upload_and_removal(testbed):
    c,a,p,s,user=testbed;uid,collab=user('Olly','Collaborator')
    # PDF bytes from the pre-existing demonstration file
    with backend.conn() as db:
        rel=backend.one(db,'SELECT relpath FROM sheet_versions WHERE sheet_id=?',(s,))['relpath']
    raw=(backend.UPLOADS/rel).read_bytes()
    bad=c.post(f'/api/projects/{p}/sheets',headers=collab,data={'name':'A-402'},files={'file':('a.pdf',raw,'application/pdf')})
    assert bad.status_code==403
    assert c.delete('/api/sheets/'+s,headers=collab).status_code==403
    ok=c.post(f'/api/projects/{p}/sheets',headers=a,data={'name':'A-402'},files={'file':('a.pdf',raw,'application/pdf')})
    assert ok.status_code==200,ok.text

def test_br11_status_exposed_as_text_not_color(testbed):
    c,a,p,s,u=testbed;tid=make_task(c,a,s,color='#ff0000').json()['id'];t=c.get('/api/tasks/'+tid,headers=a).json()
    assert t['status']=='Open' and t['color']=='#ff0000'
    js=(ROOT/'static'/'app.js').read_text();assert 'STATUS_ICON' in js and 'status-pill' in js

def test_br12_archive_retained_hidden_and_retrievable(testbed):
    c,a,p,s,u=testbed;tid=make_task(c,a,s).json()['id']
    assert c.post('/api/tasks/'+tid+'/archive',headers=a,json={'archived':True}).status_code==200
    assert tid not in [x['id'] for x in c.get(f'/api/projects/{p}/tasks',headers=a).json()]
    assert tid in [x['id'] for x in c.get(f'/api/projects/{p}/tasks?archived=true',headers=a).json()]
    assert c.get('/api/tasks/'+tid,headers=a).status_code==200

def test_comment_photo_and_report(testbed):
    c,a,p,s,user=testbed;tid=make_task(c,a,s,location_text='Room 410').json()['id']
    assert c.post('/api/tasks/'+tid+'/comments',headers=a,json={'text':'Check before turnover'}).status_code==200
    img=Image.new('RGB',(160,80),'#7799bb');stream=io.BytesIO();img.save(stream,'PNG')
    up=c.post('/api/tasks/'+tid+'/photos',headers=a,data={'role':'Before'},files={'file':('damage.png',stream.getvalue(),'image/png')})
    assert up.status_code==200,up.text
    report=c.get(f'/api/projects/{p}/report?location=Room%20410',headers=a)
    assert report.status_code==200,report.status_code
    pdf=fitz.open(stream=report.content,filetype='pdf');assert len(pdf)>=1
    content=' '.join(page.get_text() for page in pdf)
    assert 'Broken fixture' in content and 'Room 410' in content
    pdf.close()

def test_private_markups_not_visible_to_other_users(testbed):
    c,a,p,s,user=testbed;uid,collab=user('Sage','Collaborator');uid2,other=user('Beau','Collaborator')
    mid=c.post('/api/markups',headers=collab,json={'sheet_id':s,'page':0,'geometry':{'type':'text','x':.1,'y':.1,'text':'Personal note'}}).json()['id']
    assert mid not in [m['id'] for m in c.get(f'/api/sheets/{s}/markups',headers=other).json()]
    assert mid in [m['id'] for m in c.get(f'/api/sheets/{s}/markups',headers=collab).json()]
    c.post(f'/api/markups/{mid}/publish',headers=a)
    assert mid in [m['id'] for m in c.get(f'/api/sheets/{s}/markups',headers=other).json()]
