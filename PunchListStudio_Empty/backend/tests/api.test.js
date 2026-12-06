// Backend integration tests (C4SEISP-107).
// Runs the real Express app against an in-memory fake Supabase (tests/fakeSupabase.js).
// Run with: npm test
import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { createFake } from './fakeSupabase.js';

const fake = createFake();
process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'http://fake.supabase.test';
process.env.SUPABASE_PUBLISHABLE_KEY = 'pub';
process.env.SUPABASE_SECRET_KEY = 'secret';
mock.module('@supabase/supabase-js', { namedExports: { createClient: () => fake.client } });
const { app } = await import('../src/server.js');

let server, base;
const U = {
  admin: fake.addUser({ email: 'admin@test.dev', name: 'Ada Admin' }),
  power: fake.addUser({ email: 'power@test.dev', name: 'Pat Power' }),
  collab: fake.addUser({ email: 'collab@test.dev', name: 'Cal Collab' }),
  outsider: fake.addUser({ email: 'out@test.dev', name: 'Olly Outsider' }),
};
const tok = k => 'tok-' + U[k].email;

async function call(who, method, path, body) {
  const headers = {};
  if (who) headers.Authorization = 'Bearer ' + tok(who);
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + path, { method, headers, body: payload });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, type, data };
}
const upload = (name, bytes, type, fields = {}) => {
  const fd = new FormData();
  Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
  fd.append('file', new Blob([bytes], { type }), name);
  return fd;
};
const makePdf = async pages => {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([600, 400]).drawText('Sheet page ' + (i + 1), { x: 40, y: 340, size: 24 });
  return Buffer.from(await d.save());
};
const png = () => sharp({ create: { width: 24, height: 24, channels: 3, background: '#cc3322' } }).png().toBuffer();
const rect = { type: 'rectangle', x: 0.2, y: 0.2, w: 0.3, h: 0.1 };

const S = {}; // shared ids, filled in as the flow runs

before(async () => {
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => server.close());

describe('auth', () => {
  it('health check needs no login', async () => {
    const r = await call(null, 'GET', '/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, true);
  });
  it('rejects missing and bad tokens', async () => {
    assert.equal((await call(null, 'GET', '/api/projects')).status, 401);
    const r = await fetch(base + '/api/projects', { headers: { Authorization: 'Bearer nope' } });
    assert.equal(r.status, 401);
  });
  it('logs in with good credentials and rejects bad ones', async () => {
    const ok = await call(null, 'POST', '/api/auth/login', { email: 'admin@test.dev', password: 'password123' });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.token, 'tok-admin@test.dev');
    assert.equal(ok.data.user.name, 'Ada Admin');
    const bad = await call(null, 'POST', '/api/auth/login', { email: 'admin@test.dev', password: 'wrong' });
    assert.equal(bad.status, 401);
  });
  it('register needs a password of at least 8 characters', async () => {
    assert.equal((await call(null, 'POST', '/api/auth/register', { email: 'new@test.dev', password: 'short' })).status, 422);
    const r = await call(null, 'POST', '/api/auth/register', { email: 'new@test.dev', password: 'longenough1', name: 'New' });
    assert.equal(r.status, 201);
    assert.equal(r.data.confirmation_required, true);
  });
  it('/auth/me returns the signed-in user and creates a profile', async () => {
    for (const k of Object.keys(U)) {
      const r = await call(k, 'GET', '/api/auth/me');
      assert.equal(r.status, 200);
      assert.equal(r.data.email, U[k].email);
    }
    assert.equal(fake.T.profiles.length, 4);
  });
});

describe('projects and members', () => {
  it('a new user has no projects', async () => {
    assert.deepEqual((await call('admin', 'GET', '/api/projects')).data, []);
  });
  it('creating a project makes the creator Admin and adds default task types', async () => {
    assert.equal((await call('admin', 'POST', '/api/projects', { name: '  ' })).status, 422);
    const r = await call('admin', 'POST', '/api/projects', { name: 'Sherman Hall', description: 'Renewal' });
    assert.equal(r.status, 201);
    S.pid = r.data.id;
    const list = await call('admin', 'GET', '/api/projects');
    assert.equal(list.data.length, 1);
    assert.equal(list.data[0].role, 'Admin');
    const ov = await call('admin', 'GET', `/api/projects/${S.pid}/overview`);
    assert.deepEqual(ov.data.types.map(t => t.name).sort(), ['Issue', 'Other', 'Planned Work']);
  });
  it('non-members cannot see the project', async () => {
    assert.equal((await call('outsider', 'GET', `/api/projects/${S.pid}/overview`)).status, 403);
    assert.equal((await call('outsider', 'GET', `/api/projects/${S.pid}/tasks`)).status, 403);
    assert.deepEqual((await call('outsider', 'GET', '/api/projects')).data, []);
  });
  it('Admin adds members; invalid roles and non-admins are refused', async () => {
    const p = await call('admin', 'POST', `/api/projects/${S.pid}/members`, { email: 'power@test.dev', role: 'Power Collaborator' });
    assert.equal(p.status, 200);
    const c = await call('admin', 'POST', `/api/projects/${S.pid}/members`, { email: 'collab@test.dev', role: 'Collaborator' });
    assert.equal(c.status, 200);
    assert.equal((await call('admin', 'POST', `/api/projects/${S.pid}/members`, { email: 'out@test.dev', role: 'King' })).status, 422);
    assert.equal((await call('collab', 'POST', `/api/projects/${S.pid}/members`, { email: 'out@test.dev', role: 'Collaborator' })).status, 403);
  });
  it('creates an account when adding an unknown email with a password', async () => {
    const r = await call('admin', 'POST', `/api/projects/${S.pid}/members`, { email: 'fresh@test.dev', role: 'Collaborator', password: 'password123', name: 'Fresh' });
    assert.equal(r.status, 201);
    assert.equal(r.data.invited, false);
    assert.equal(fake.T.memberships.length, 4);
  });
  it('role changes: Admin only, never demote yourself, unknown member is 404', async () => {
    assert.equal((await call('admin', 'PATCH', `/api/projects/${S.pid}/members/${U.admin.id}`, { role: 'Collaborator' })).status, 409);
    assert.equal((await call('collab', 'PATCH', `/api/projects/${S.pid}/members/${U.power.id}`, { role: 'Collaborator' })).status, 403);
    assert.equal((await call('admin', 'PATCH', `/api/projects/${S.pid}/members/${U.outsider.id}`, { role: 'Collaborator' })).status, 404);
    assert.equal((await call('admin', 'PATCH', `/api/projects/${S.pid}/members/${U.collab.id}`, { role: 'Collaborator' })).status, 200);
  });
  it('settings: Admin manages task types, Power Collaborator manages tags, Collaborator neither', async () => {
    assert.equal((await call('power', 'POST', `/api/projects/${S.pid}/settings/types`, { name: 'Safety' })).status, 403);
    assert.equal((await call('admin', 'POST', `/api/projects/${S.pid}/settings/types`, { name: 'Safety' })).status, 201);
    assert.equal((await call('collab', 'POST', `/api/projects/${S.pid}/settings/tags`, { label: 'Nope' })).status, 403);
    const tag = await call('power', 'POST', `/api/projects/${S.pid}/settings/tags`, { label: 'Electrical', initials: 'EL' });
    assert.equal(tag.status, 201);
    S.tag = tag.data.id;
    assert.equal((await call('admin', 'POST', `/api/projects/${S.pid}/settings/tags`, { label: ' ' })).status, 422);
    assert.equal((await call('admin', 'POST', `/api/projects/${S.pid}/settings/bogus`, { name: 'x' })).status, 404);
    const list = await call('admin', 'POST', `/api/projects/${S.pid}/settings/punch_lists`, { name: 'Level 1' });
    assert.equal(list.status, 201);
    S.list = list.data.id;
  });
});

describe('sheets', () => {
  it('only Admin can upload, and only real PDFs', async () => {
    const pdf = await makePdf(2);
    assert.equal((await call('power', 'POST', `/api/projects/${S.pid}/sheets`, upload('a.pdf', pdf, 'application/pdf'))).status, 403);
    const fake1 = await call('admin', 'POST', `/api/projects/${S.pid}/sheets`, upload('a.pdf', Buffer.from('not a pdf at all'), 'application/pdf'));
    assert.equal(fake1.status, 422);
    const broken = await call('admin', 'POST', `/api/projects/${S.pid}/sheets`, upload('a.pdf', Buffer.from('%PDF-1.4 garbage'), 'application/pdf'));
    assert.equal(broken.status, 422);
    const ok = await call('admin', 'POST', `/api/projects/${S.pid}/sheets`, upload('plan.pdf', pdf, 'application/pdf', { name: 'A101 Floor Plan' }));
    assert.equal(ok.status, 201);
    assert.equal(ok.data.version, 1);
    assert.equal(ok.data.pages, 2);
    S.sheet = ok.data.sheet_id;
  });
  it('uploading again with sheet_id adds a new version', async () => {
    const r = await call('admin', 'POST', `/api/projects/${S.pid}/sheets`, upload('plan-v2.pdf', await makePdf(3), 'application/pdf', { sheet_id: S.sheet }));
    assert.equal(r.status, 201);
    assert.equal(r.data.version, 2);
    const versions = await call('collab', 'GET', `/api/sheets/${S.sheet}/versions`);
    assert.deepEqual(versions.data.map(v => v.version), [2, 1]);
  });
  it('downloads the latest or a chosen version', async () => {
    const latest = await call('collab', 'GET', `/api/sheets/${S.sheet}/download`);
    assert.equal(latest.status, 200);
    assert.equal(latest.type, 'application/pdf');
    assert.equal((await PDFDocument.load(latest.data)).getPageCount(), 3);
    const v1 = await call('collab', 'GET', `/api/sheets/${S.sheet}/download?version=1`);
    assert.equal((await PDFDocument.load(v1.data)).getPageCount(), 2);
    assert.equal((await call('collab', 'GET', `/api/sheets/${S.sheet}/download?version=9`)).status, 404);
    assert.equal((await call('outsider', 'GET', `/api/sheets/${S.sheet}/download`)).status, 403);
  });
  it('the overview lists the sheet with its current version', async () => {
    const ov = await call('collab', 'GET', `/api/projects/${S.pid}/overview`);
    assert.equal(ov.data.sheets.length, 1);
    assert.equal(ov.data.sheets[0].version, 2);
    assert.equal(ov.data.role, 'Collaborator');
  });
});

describe('tasks', () => {
  const body = extra => ({ sheet_id: S.sheet, title: 'Cracked tile', type: 'Issue', pin_x: 0.2, pin_y: 0.3, pin_page: 1, location_text: 'Room 101', ...extra });
  it('Collaborator cannot create tasks; Power Collaborator can', async () => {
    assert.equal((await call('collab', 'POST', '/api/tasks', body())).status, 403);
    const r = await call('power', 'POST', '/api/tasks', body({ assignees: [U.collab.id], watchers: [U.admin.id], tags: [S.tag], punch_list_id: S.list }));
    assert.equal(r.status, 201);
    assert.equal(r.data.status, 'Open');
    S.t1 = r.data.id;
    const r2 = await call('admin', 'POST', '/api/tasks', body({ title: 'Loose handrail', location_text: 'Stairwell B', pin_page: 0 }));
    S.t2 = r2.data.id;
  });
  it('validates task input', async () => {
    assert.equal((await call('power', 'POST', '/api/tasks', body({ title: '  ' }))).status, 422);
    assert.equal((await call('power', 'POST', '/api/tasks', body({ type: '' }))).status, 422);
    assert.equal((await call('power', 'POST', '/api/tasks', body({ pin_x: 2 }))).status, 422);
    assert.equal((await call('power', 'POST', '/api/tasks', body({ pin_page: 7 }))).status, 422);
    assert.equal((await call('power', 'POST', '/api/tasks', body({ color: 'red' }))).status, 422);
    assert.equal((await call('power', 'POST', '/api/tasks', body({ assignees: ['a', 'b', 'c'] }))).status, 422);
    assert.equal((await call('power', 'POST', '/api/tasks', body({ sheet_id: undefined }))).status, 422);
    assert.equal((await call('outsider', 'POST', '/api/tasks', body())).status, 403);
  });
  it('task detail includes assignees, watchers, tags and is private to members', async () => {
    const r = await call('collab', 'GET', `/api/tasks/${S.t1}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.assignees, [U.collab.id]);
    assert.deepEqual(r.data.watchers, [U.admin.id]);
    assert.deepEqual(r.data.tags, [S.tag]);
    assert.equal((await call('outsider', 'GET', `/api/tasks/${S.t1}`)).status, 403);
    assert.equal((await call(null, 'GET', `/api/tasks/${S.t1}`)).status, 401);
  });
  it('lists and filters tasks', async () => {
    const list = q => call('collab', 'GET', `/api/projects/${S.pid}/tasks${q}`).then(r => r.data.map(t => t.id).sort());
    const both = [S.t1, S.t2].sort();
    assert.deepEqual(await list(''), both);
    assert.deepEqual(await list('?status=Closed'), []);
    assert.deepEqual(await list('?status=Open'), both);
    assert.deepEqual(await list('?location=room'), [S.t1]);
    assert.deepEqual(await list('?location=stair'), [S.t2]);
    assert.deepEqual(await list(`?list_id=${S.list}`), [S.t1]);
    assert.deepEqual(await list(`?tag=${S.tag}`), [S.t1]);
    assert.deepEqual(await list(`?assignee=${U.collab.id}`), [S.t1]);
    assert.deepEqual(await list('?company=electr'), [S.t1]);
    assert.deepEqual(await list('?company=cal'), [S.t1]);
    assert.deepEqual(await list('?company=zzz'), []);
    assert.deepEqual(await list(`?status=Open&location=room&tag=${S.tag}`), [S.t1]);
  });
  it('editing: Power/Admin only, with validation', async () => {
    assert.equal((await call('collab', 'PATCH', `/api/tasks/${S.t1}`, { title: 'x' })).status, 403);
    assert.equal((await call('power', 'PATCH', `/api/tasks/${S.t1}`, { title: ' ' })).status, 422);
    assert.equal((await call('power', 'PATCH', `/api/tasks/${S.t1}`, { type: 'Nonsense' })).status, 422);
    assert.equal((await call('power', 'PATCH', `/api/tasks/${S.t1}`, { color: 'blue' })).status, 422);
    assert.equal((await call('power', 'PATCH', `/api/tasks/${S.t1}`, { pin_x: 9 })).status, 422);
    assert.equal((await call('power', 'PATCH', `/api/tasks/${S.t1}`, { pin_page: 99 })).status, 422);
    const ok = await call('power', 'PATCH', `/api/tasks/${S.t1}`, { title: 'Cracked floor tile', color: '#ff0000', status: 'Closed' });
    assert.equal(ok.status, 200);
    const t = (await call('power', 'GET', `/api/tasks/${S.t1}`)).data;
    assert.equal(t.title, 'Cracked floor tile');
    assert.equal(t.color, '#ff0000');
    assert.equal(t.status, 'Open', 'status can only change through the workflow route');
  });
  it('assignee, watcher and tag lists can be replaced', async () => {
    assert.equal((await call('power', 'PUT', `/api/tasks/${S.t2}/assignees`, { user_ids: ['a', 'b', 'c'] })).status, 422);
    assert.equal((await call('power', 'PUT', `/api/tasks/${S.t2}/assignees`, {})).status, 422);
    assert.equal((await call('power', 'PUT', `/api/tasks/${S.t2}/assignees`, { user_ids: [U.collab.id, U.power.id] })).status, 200);
    assert.equal((await call('power', 'PUT', `/api/tasks/${S.t2}/tags`, { tag_ids: [S.tag] })).status, 200);
    const t = (await call('power', 'GET', `/api/tasks/${S.t2}`)).data;
    assert.deepEqual(t.assignees.sort(), [U.collab.id, U.power.id].sort());
    assert.deepEqual(t.tags, [S.tag]);
    assert.equal((await call('collab', 'PUT', `/api/tasks/${S.t2}/tags`, { tag_ids: [] })).status, 403);
  });
  it('status workflow: Open -> In Review/Pending -> Closed, by role', async () => {
    const go = (who, status) => call(who, 'POST', `/api/tasks/${S.t1}/status`, { status });
    assert.equal((await go('admin', 'Closed')).status, 409, 'cannot skip review');
    assert.equal((await go('collab', 'In Review/Pending')).status, 200);
    assert.equal((await go('collab', 'Closed')).status, 409, 'Collaborator cannot close');
    assert.equal((await go('power', 'Closed')).status, 200);
    assert.equal((await go('admin', 'Open')).status, 409, 'closed is final');
    const t = (await call('power', 'GET', `/api/tasks/${S.t1}`)).data;
    assert.equal(t.status, 'Closed');
    assert.deepEqual(t.status_history.slice(-2).map(h => h.to_status), ['In Review/Pending', 'Closed']);
  });
  it('comments: blank is refused, author name is shown', async () => {
    assert.equal((await call('collab', 'POST', `/api/tasks/${S.t2}/comments`, { text: '   ' })).status, 422);
    assert.equal((await call('collab', 'POST', `/api/tasks/${S.t2}/comments`, { text: 'On it' })).status, 201);
    const t = (await call('admin', 'GET', `/api/tasks/${S.t2}`)).data;
    assert.equal(t.comments.length, 1);
    assert.equal(t.comments[0].text, 'On it');
    assert.equal(t.comments[0].author_name, 'Cal Collab');
    assert.equal((await call('outsider', 'POST', `/api/tasks/${S.t2}/comments`, { text: 'hi' })).status, 403);
  });
  it('archiving hides a task from the default list', async () => {
    assert.equal((await call('collab', 'POST', `/api/tasks/${S.t2}/archive`, {})).status, 403);
    assert.equal((await call('power', 'POST', `/api/tasks/${S.t2}/archive`, {})).status, 200);
    const ids = async q => (await call('power', 'GET', `/api/projects/${S.pid}/tasks${q}`)).data.map(t => t.id);
    assert.deepEqual(await ids(''), [S.t1]);
    assert.deepEqual(await ids('?archived=true'), [S.t2]);
    await call('power', 'POST', `/api/tasks/${S.t2}/archive`, { archived: false });
    assert.equal((await ids('')).length, 2);
  });
});

describe('bookmarks', () => {
  it('bookmark, list, and remove', async () => {
    assert.deepEqual((await call('collab', 'GET', `/api/projects/${S.pid}/bookmarks`)).data, []);
    assert.equal((await call('collab', 'POST', `/api/tasks/${S.t2}/bookmark`)).status, 201);
    assert.equal((await call('collab', 'POST', `/api/tasks/${S.t2}/bookmark`)).status, 201, 'bookmarking twice is harmless');
    assert.equal((await call('collab', 'POST', `/api/tasks/${S.t1}/bookmark`)).status, 201);
    const mine = await call('collab', 'GET', `/api/projects/${S.pid}/bookmarks`);
    assert.equal(mine.data.length, 2);
    assert.deepEqual((await call('power', 'GET', `/api/projects/${S.pid}/bookmarks`)).data, [], 'bookmarks are per user');
    assert.equal((await call('collab', 'DELETE', `/api/tasks/${S.t2}/bookmark`)).status, 200);
    assert.deepEqual((await call('collab', 'GET', `/api/projects/${S.pid}/bookmarks`)).data.map(t => t.id), [S.t1]);
    assert.equal((await call('outsider', 'POST', `/api/tasks/${S.t1}/bookmark`)).status, 403);
  });
});

describe('photos', () => {
  it('accepts real images and serves them back to members only', async () => {
    const img = await png();
    const ok = await call('collab', 'POST', `/api/tasks/${S.t1}/photos`, upload('tile.png', img, 'image/png', { role: 'Before' }));
    assert.equal(ok.status, 201);
    const got = await call('admin', 'GET', `/api/photos/${ok.data.id}/image`);
    assert.equal(got.status, 200);
    assert.equal(got.type, 'image/png');
    assert.ok(got.data.equals(img));
    assert.equal((await call('outsider', 'GET', `/api/photos/${ok.data.id}/image`)).status, 403);
    assert.equal((await call('admin', 'GET', `/api/tasks/${S.t1}`)).data.photos[0].role, 'Before');
  });
  it('rejects non-images, damaged images, bad roles', async () => {
    const t = `/api/tasks/${S.t1}/photos`;
    assert.equal((await call('collab', 'POST', t, upload('x.png', Buffer.from('hello world'), 'image/png'))).status, 422);
    const broken = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('not really a jpeg')]);
    assert.equal((await call('collab', 'POST', t, upload('x.jpg', broken, 'image/jpeg'))).status, 422);
    assert.equal((await call('collab', 'POST', t, upload('x.png', await png(), 'image/png', { role: 'Bogus' }))).status, 422);
    assert.equal((await call('collab', 'POST', t, new FormData())).status, 422);
    assert.equal((await call('outsider', 'POST', t, upload('x.png', await png(), 'image/png'))).status, 403);
  });
});

describe('markups', () => {
  it('private markups are visible only to their author until published', async () => {
    const bad = await call('collab', 'POST', '/api/markups', { sheet_id: S.sheet, geometry: { type: 'unknown', x: 0, y: 0 } });
    assert.equal(bad.status, 422);
    assert.equal((await call('collab', 'POST', '/api/markups', { sheet_id: S.sheet, geometry: rect, page: 50 })).status, 422);
    assert.equal((await call('collab', 'POST', '/api/markups', { sheet_id: S.sheet, geometry: rect, color: 'nope' })).status, 422);
    const m = await call('collab', 'POST', '/api/markups', { sheet_id: S.sheet, geometry: rect, page: 1 });
    assert.equal(m.status, 201);
    assert.equal(m.data.published, false);
    S.markup = m.data.id;
    const seen = who => call(who, 'GET', `/api/sheets/${S.sheet}/markups`).then(r => r.data.length);
    assert.equal(await seen('collab'), 1);
    assert.equal(await seen('power'), 0);
  });
  it('only Power Collaborator or Admin can publish', async () => {
    assert.equal((await call('collab', 'POST', `/api/markups/${S.markup}/publish`)).status, 403);
    assert.equal((await call('power', 'POST', `/api/markups/${S.markup}/publish`)).status, 200);
    assert.equal((await call('admin', 'GET', `/api/sheets/${S.sheet}/markups`)).data.length, 1);
    assert.equal((await call('power', 'POST', '/api/markups/00000000-0000-0000-0000-000000000000/publish')).status, 404);
  });
});

describe('PDF report', () => {
  it('returns a PDF for Admin and Power Collaborator only', async () => {
    assert.equal((await call('collab', 'GET', `/api/projects/${S.pid}/report`)).status, 403);
    const r = await call('power', 'GET', `/api/projects/${S.pid}/report`);
    assert.equal(r.status, 200);
    assert.equal(r.type, 'application/pdf');
    assert.ok((await PDFDocument.load(r.data)).getPageCount() >= 2, 'at least one page per task');
  });
  it('honours filters, sheet_id and photos=false', async () => {
    const noPhotos = await call('admin', 'GET', `/api/projects/${S.pid}/report?photos=false`);
    assert.equal(noPhotos.status, 200);
    const one = await call('admin', 'GET', `/api/projects/${S.pid}/report?sheet_id=${S.sheet}&status=Closed`);
    assert.equal(one.status, 200);
    const none = await call('admin', 'GET', `/api/projects/${S.pid}/report?location=nowhere`);
    assert.equal(none.status, 404);
    assert.equal((await call('admin', 'GET', `/api/projects/${S.pid}/report?sheet_id=other-sheet`)).status, 404);
  });
});

describe('removing a sheet', () => {
  it('Admin only; keeps the data but hides the sheet and its tasks', async () => {
    assert.equal((await call('power', 'DELETE', `/api/sheets/${S.sheet}`)).status, 403);
    const r = await call('admin', 'DELETE', `/api/sheets/${S.sheet}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.retained, true);
    assert.equal((await call('admin', 'GET', `/api/sheets/${S.sheet}/download`)).status, 404);
    assert.equal((await call('admin', 'GET', `/api/projects/${S.pid}/overview`)).data.sheets.length, 0);
    assert.deepEqual((await call('admin', 'GET', `/api/projects/${S.pid}/tasks`)).data, []);
    assert.equal((await call('admin', 'GET', `/api/tasks/${S.t1}`)).status, 404);
    assert.equal(fake.T.sheet_versions.length, 2, 'versions are retained');
  });
});
