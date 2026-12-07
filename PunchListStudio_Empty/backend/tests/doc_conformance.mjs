// Runs the API-reachable cases from the team Testing Document against the real Express app
// (in-memory fake Supabase). Prints PASS / DIFF per case. Run:
//   node --experimental-test-module-mocks tests/doc_conformance.mjs
import { mock } from 'node:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
const server = app.listen(0);
await new Promise(r => server.once('listening', r));
const base = 'http://127.0.0.1:' + server.address().port;

const PW = 'TestPass123!';
const U = {};
for (const [k, e, n] of [['A', 'admin', 'Alex Admin'], ['P', 'power', 'Pat Power'], ['C', 'collab.test', 'Cal Collab'],
  ['M4', 'member4', 'Mia Four'], ['M5', 'member5', 'Max Five'], ['OUT', 'outsider', 'Olly Out']]) {
  U[k] = fake.addUser({ email: e + '@example.com', password: PW, name: n });
}
const tok = k => 'tok-' + U[k].email;
async function call(who, method, p, body, raw) {
  const headers = {};
  if (who) headers.Authorization = 'Bearer ' + (who.startsWith?.('tok-') ? who : tok(who));
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + p, { method, headers, body: payload });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, type, data, headers: res.headers };
}
const form = (name, bytes, mime, fields = {}) => {
  const fd = new FormData();
  Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
  if (bytes) fd.append('file', new Blob([bytes], { type: mime }), name);
  return fd;
};
const pdfOf = async n => { const d = await PDFDocument.create(); for (let i = 0; i < n; i++) d.addPage([600, 400]).drawText('Sheet ' + (i + 1), { x: 40, y: 340, size: 24 }); return Buffer.from(await d.save()); };
const pad = async size => { const b = await pdfOf(1); return Buffer.concat([b, Buffer.alloc(size - b.length, 0x20)]); };
const img = (w, h, fmt) => sharp({ create: { width: w, height: h, channels: 3, background: '#aa3322' } })[fmt]().toBuffer();

const R = [];
const rec = (id, ok, note = '') => { R.push({ id, ok, note }); };
const chk = (id, cond, note) => rec(id, !!cond, cond ? '' : note);
const st = (id, r, want, extra) => rec(id, r.status === want && (extra ? extra(r) : true), r.status === want ? (extra && !extra(r) ? 'status ok, content differs' : '') : `got ${r.status} (${r.data?.detail || ''}), expected ${want}`);

// ---------- setup ----------
for (const k of Object.keys(U)) await call(k, 'GET', '/api/auth/me'); // profiles exist before they are added as members
let r = await call('A', 'POST', '/api/projects', { name: 'QA Test Project' });
const PID = r.data.id;
for (const k of ['P', 'C', 'M4', 'M5']) {
  await call('A', 'POST', `/api/projects/${PID}/members`, { email: U[k].email, role: k === 'P' ? 'Power Collaborator' : 'Collaborator' });
}
const V1 = await pdfOf(1), V3 = await pdfOf(3);

// ---------- UC-01 ----------
r = await call('A', 'POST', `/api/projects/${PID}/sheets`, form('valid-1page.pdf', V1, 'application/pdf', { name: 'A-101 Floor Plan' }));
st('TC-1.01', r, 201, x => x.data.version === 1 && x.data.pages === 1); const S101 = r.data.sheet_id;
r = await call('A', 'POST', `/api/projects/${PID}/sheets`, form('valid-3page.pdf', V3, 'application/pdf', { name: 'A-102 Elevations' }));
st('TC-1.02', r, 201, x => x.data.pages === 3); const S102 = r.data.sheet_id;
r = await call('A', 'POST', `/api/projects/${PID}/sheets`, form('v2.pdf', await pdfOf(1), 'application/pdf', { sheet_id: S101 }));
st('TC-1.03', r, 201, x => x.data.version === 2 && x.data.sheet_id === S101);
for (const [id, who] of [['TC-1.04', 'P'], ['TC-1.05', 'C']]) {
  const n = fake.T.sheets.length;
  r = await call(who, 'POST', `/api/projects/${PID}/sheets`, form('x.pdf', V1, 'application/pdf', { name: 'x' }));
  rec(id, [403, 404].includes(r.status) && fake.T.sheets.length === n, `got ${r.status}`);
}
r = await call('A', 'POST', `/api/projects/${PID}/sheets`, form('notpdf.pdf', Buffer.from('hello world, not a pdf'), 'application/pdf', { name: 'n' })); st('TC-1.06', r, 422);
r = await call('A', 'POST', `/api/projects/${PID}/sheets`, form('corrupt.pdf', V1.subarray(0, 60), 'application/pdf', { name: 'n' })); st('TC-1.07', r, 422);
r = await call('A', 'POST', `/api/projects/${PID}/sheets`, form('', null, '', { name: 'n' })); st('TC-1.08', r, 422);
const n0 = fake.T.sheets.length;
r = await call('A', 'POST', `/api/projects/${PID}/sheets`, form('big.pdf', await pad(31457280), 'application/pdf', { name: 'exact30' })); st('TC-1.09', r, 201);
r = await call('A', 'POST', `/api/projects/${PID}/sheets`, form('big1.pdf', await pad(31457281), 'application/pdf', { name: 'over30' })); st('TC-1.10', r, 413);
chk('TC-1.10', fake.T.sheets.length === n0 + 1, 'over-limit file stored something');
r = await call('A', 'POST', '/api/projects', { name: 'Project 2' }); const PID2 = r.data.id;
r = await call('A', 'POST', `/api/projects/${PID2}/sheets`, form('x.pdf', V1, 'application/pdf', { sheet_id: S101 })); st('TC-1.11', r, 403);
// removal test uses a separate sheet A-103 so the seed sheets stay intact
r = await call('A', 'POST', `/api/projects/${PID}/sheets`, form('a103.pdf', V1, 'application/pdf', { name: 'A-103 Removal' })); const S103 = r.data.sheet_id;
// ---------- UC-02 markups ----------
r = await call('C', 'POST', '/api/markups', { sheet_id: S101, page: 0, geometry: { type: 'rectangle', x: .2, y: .2, w: .3, h: .2 } });
st('TC-2.08', r, 201, x => x.data.published === false); const MK = r.data.id;
r = await call('C', 'GET', `/api/sheets/${S101}/markups`); chk('TC-2.08', r.data.some(m => m.id === MK), 'private markup not returned to author');
r = await call('A', 'GET', `/api/sheets/${S101}/markups`); chk('TC-2.09', !r.data.some(m => m.id === MK), 'private markup visible to another user');
r = await call('P', 'POST', '/api/markups', { sheet_id: S101, page: 0, geometry: { type: 'line', x: .1, y: .1, w: .5, h: .5 } }); const MK2 = r.data.id;
r = await call('P', 'POST', `/api/markups/${MK2}/publish`); st('TC-2.10', r, 200);
r = await call('C', 'GET', `/api/sheets/${S101}/markups`); chk('TC-2.10', r.data.some(m => m.id === MK2), 'published markup not visible to collaborator');
r = await call('C', 'POST', `/api/markups/${MK}/publish`); st('TC-2.11', r, 403);
chk('TC-2.11', fake.T.markups.find(m => m.id === MK).published === false, 'markup became published');
const mk = g => call('A', 'POST', '/api/markups', { sheet_id: S101, page: 0, geometry: g });
const a = await mk({ type: 'rectangle', x: 0, y: 0, w: 1, h: 1 }), b = await mk({ type: 'rectangle', x: 1, y: 1, w: -1, h: -1 });
rec('TC-2.12', a.status === 201 && b.status === 201 && a.data.published === false, `got ${a.status}/${b.status}`);
const c1 = await mk({ type: 'rectangle', x: 1.01, y: .5, w: .1, h: .1 }), c2 = await mk({ type: 'rectangle', x: .5, y: -.01, w: .1, h: .1 });
rec('TC-2.13', c1.status === 422 && c2.status === 422, `got ${c1.status}/${c2.status}`);
r = await mk({ type: 'text', x: .5, y: .5, text: '   ' }); st('TC-2.14', r, 422, x => /Markup text required/.test(x.data.detail));
const t1 = await mk({ type: 'text', x: .5, y: .5, text: 'a'.repeat(2000) }), t2 = await mk({ type: 'text', x: .5, y: .5, text: 'a'.repeat(2001) });
rec('TC-2.15', t1.status === 201 && t2.status === 422, `got ${t1.status}/${t2.status}`);
const o1 = await call('OUT', 'GET', `/api/sheets/${S101}/markups`), o2 = await call('OUT', 'GET', `/api/sheets/${S101}/download`);
rec('TC-2.16', o1.status === 403 && o2.status === 403, `got ${o1.status}/${o2.status}`);
// UC-01 download
r = await call('C', 'GET', `/api/sheets/${S101}/download?version=1`); rec('TC-1.14', r.status === 200 && r.type.includes('pdf') && r.data.length === V1.length, `member got ${r.status}`);
r = await call('OUT', 'GET', `/api/sheets/${S101}/download?version=1`); chk('TC-1.14', r.status === 403, `non-member got ${r.status}`);

// ---------- UC-03 ----------
r = await call(null, 'POST', '/api/auth/login', { email: U.A.email, password: PW }); st('TC-3.01', r, 200);
r = await call(null, 'POST', '/api/auth/login', { email: U.A.email, password: 'WrongPass999!' }); st('TC-3.02', r, 401);
const n1 = await call(null, 'GET', '/api/projects'); const n2 = await call('tok-abc', 'GET', '/api/projects');
rec('TC-3.03', n1.status === 401 && /sign in/i.test(n1.data.detail) && n2.status === 401 && /Invalid or expired/.test(n2.data.detail), `${n1.status} ${n1.data.detail} / ${n2.status} ${n2.data.detail}`);
r = await call(null, 'POST', '/api/auth/register', { email: 'new7@example.com', password: 'Abcdef1' }); st('TC-3.04', r, 422);
r = await call(null, 'POST', '/api/auth/register', { email: 'new8@example.com', password: 'Abcdef12' }); st('TC-3.05', r, 201, x => x.data.confirmation_required === true);
r = await call('A', 'POST', `/api/projects/${PID}/members`, { email: U.C.email, role: 'Collaborator' }); st('TC-3.06', r, 200);
r = await call('A', 'POST', `/api/projects/${PID}/members`, { email: 'power.new@example.com', name: 'Power New', password: PW, role: 'Power Collaborator' }); st('TC-3.07', r, 201);
r = await call(null, 'POST', '/api/auth/login', { email: 'power.new@example.com', password: PW }); chk('TC-3.07', r.status === 200, 'new account cannot sign in');
r = await call('A', 'POST', `/api/projects/${PID}/members`, { email: 'invite.test@example.com', role: 'Collaborator' }); st('TC-3.08', r, 201, x => x.data.invited === true);
r = await call('A', 'POST', `/api/projects/${PID}/members`, { email: 'notanemail', role: 'Collaborator' }); st('TC-3.09', r, 422);
r = await call('A', 'POST', `/api/projects/${PID}/members`, { email: U.C.email, role: 'Owner' }); st('TC-3.10', r, 422);
r = await call('P', 'POST', `/api/projects/${PID}/members`, { email: 'zz@example.com', role: 'Collaborator' }); st('TC-3.11', r, 403);
// 3.12 promote then C creates task
r = await call('A', 'PATCH', `/api/projects/${PID}/members/${U.C.id}`, { role: 'Power Collaborator' }); const pr = r.status;
const tmp = await call('C', 'POST', '/api/tasks', { sheet_id: S101, title: 'tmp', type: 'Issue' });
await call('A', 'PATCH', `/api/projects/${PID}/members/${U.C.id}`, { role: 'Collaborator' });
rec('TC-3.12', pr === 200 && tmp.status === 201, `promote ${pr}, create ${tmp.status}`);
r = await call('A', 'PATCH', `/api/projects/${PID}/members/${U.A.id}`, { role: 'Collaborator' }); st('TC-3.13', r, 409);
r = await call('A', 'PATCH', `/api/projects/${PID}/members/00000000-0000-0000-0000-000000000000`, { role: 'Collaborator' }); st('TC-3.14', r, 404);
r = await call('A', 'POST', `/api/projects/${PID}/settings/types`, { name: 'Safety' }); st('TC-3.15', r, 201);
r = await call('P', 'POST', `/api/projects/${PID}/settings/types`, { name: 'Cosmetic' }); st('TC-3.16', r, 403);
r = await call('P', 'POST', `/api/projects/${PID}/settings/tags`, { label: 'Electrical', initials: 'EL' }); st('TC-3.17', r, 201); const TAG_E = r.data.id;
r = await call('C', 'POST', `/api/projects/${PID}/settings/tags`, { label: 'Plumbing' }); st('TC-3.18', r, 403);
r = await call('P', 'POST', `/api/projects/${PID}/settings/tags`, { label: '   ' }); st('TC-3.19', r, 422);
r = await call('P', 'POST', `/api/projects/${PID}/settings/tags`, { label: 'Drywall', initials: 'DRY' }); st('TC-3.20', r, 201, x => true);
chk('TC-3.20', fake.T.tags.find(t => t.label === 'Drywall')?.initials === 'DR', 'initials not truncated to DR');
const loc = await call('P', 'POST', `/api/projects/${PID}/settings/locations`, { name: 'Room 401' });
const pl = await call('P', 'POST', `/api/projects/${PID}/settings/punch_lists`, { name: 'Level 4 Punch' });
rec('TC-3.21', loc.status === 201 && pl.status === 201, `${loc.status}/${pl.status}`); const LIST = pl.data.id;
r = await call('OUT', 'GET', '/api/projects'); const before = r.data.length;
r = await call('OUT', 'POST', '/api/projects', { name: 'OUT Project' }); const OP = r.data.id;
const ov = await call('OUT', 'GET', `/api/projects/${OP}/overview`); const ap = await call('A', 'GET', '/api/projects');
rec('TC-3.22', before === 0 && ov.data.role === 'Admin' && ['Issue', 'Planned Work', 'Other'].every(n => ov.data.types.some(t => t.name === n)) && !ap.data.some(p => p.id === OP), `before=${before} role=${ov.data.role}`);

// ---------- UC-04 ----------
const mkTask = (who, body) => call(who, 'POST', '/api/tasks', { sheet_id: S101, type: 'Issue', ...body });
r = await mkTask('P', { title: 'Cracked drywall - Rm 401', location_text: 'Room 401', pin_x: .5, pin_y: .5 }); st('TC-4.01', r, 201, x => x.data.status === 'Open'); const T1 = r.data.id;
r = await mkTask('A', { title: 'Install handrail', type: 'Planned Work', location_text: 'Stair 2', sheet_id: S102 }); st('TC-4.02', r, 201);
r = await mkTask('C', { title: 'nope' }); st('TC-4.03', r, 403);
r = await mkTask('P', { title: '' }); st('TC-4.04', r, 422);
r = await mkTask('P', { title: '   ' }); st('TC-4.05', r, 422);
r = await mkTask('P', { title: '  Leaky pipe  ' }); st('TC-4.06', r, 201); chk('TC-4.06', fake.T.tasks.find(t => t.id === r.data.id)?.title === 'Leaky pipe', 'title not trimmed');
r = await mkTask('P', { title: 'x', type: '' }); st('TC-4.07', r, 422);
const nt = fake.T.tasks.length; r = await mkTask('P', { title: 'badtype', type: 'NotAType' });
rec('TC-4.08', r.status >= 400 && fake.T.tasks.length === nt, r.status === 201 ? 'API accepted type "NotAType" (only the real DB could reject it)' : `got ${r.status}`);
r = await call('P', 'POST', '/api/tasks', { title: 'x', type: 'Issue' }); st('TC-4.09', r, 422);
r = await mkTask('P', { title: 'pin00', pin_x: 0, pin_y: 0 }); st('TC-4.10', r, 201);
r = await mkTask('P', { title: 'pin11', pin_x: 1, pin_y: 1 }); st('TC-4.11', r, 201);
r = await mkTask('P', { title: 'x', pin_x: -0.01 }); st('TC-4.12', r, 422);
r = await mkTask('P', { title: 'x', pin_x: 1.01 }); chk('TC-4.12', r.status === 422, 'pin_x 1.01 accepted');
r = await mkTask('P', { title: 'x', pin_x: 'abc' }); chk('TC-4.12', r.status === 422, 'pin_x "abc" accepted');
r = await mkTask('P', { title: 'x', pin_y: 1.01 }); st('TC-4.13', r, 422);
r = await mkTask('P', { title: 'p2', sheet_id: S102, pin_page: 2 }); st('TC-4.14', r, 201);
r = await mkTask('P', { title: 'p3', sheet_id: S102, pin_page: 3 }); st('TC-4.15', r, 422, x => /Pin page outside PDF/.test(x.data.detail));
const pa = await mkTask('P', { title: 'x', sheet_id: S102, pin_page: -1 }), pb = await mkTask('P', { title: 'x', sheet_id: S102, pin_page: 1.5 });
rec('TC-4.16', pa.status === 422 && pb.status === 422 && /Invalid PDF page/.test(pa.data.detail), `${pa.status}/${pb.status}`);
r = await mkTask('P', { title: 'a0' }); st('TC-4.17', r, 201);
r = await mkTask('P', { title: 'a1', assignees: [U.C.id] }); st('TC-4.18', r, 201);
r = await mkTask('P', { title: 'a2', assignees: [U.C.id, U.M4.id] }); st('TC-4.19', r, 201);
r = await mkTask('P', { title: 'a3', assignees: [U.C.id, U.M4.id, U.M5.id] }); st('TC-4.20', r, 422, x => /Maximum two assignees/.test(x.data.detail));
r = await mkTask('P', { title: 'dup', assignees: [U.C.id, U.C.id, U.M4.id] }); st('TC-4.21', r, 201); chk('TC-4.21', fake.T.task_assignees.filter(x => x.task_id === r.data.id).length === 2, 'duplicates not collapsed');
r = await mkTask('P', { title: 'w0' }); const w0 = r.status;
r = await mkTask('P', { title: 'w5', watchers: [U.A.id, U.C.id, U.M4.id, U.M5.id, U.P.id] }); rec('TC-4.22', w0 === 201 && r.status === 201 && fake.T.task_watchers.filter(x => x.task_id === r.data.id).length === 5, `${w0}/${r.status}`);
r = await mkTask('P', { title: 'red', color: '#ff0000' }); st('TC-4.23', r, 201);
const cs = []; for (const c of ['ff0000', '#ff00', '#GGGGGG']) cs.push((await mkTask('P', { title: 'x', color: c })).status);
rec('TC-4.24', cs.every(s => s === 422), cs.join('/'));
r = await mkTask('P', { title: 'tagged', tags: [TAG_E] }); st('TC-4.25', r, 201); chk('TC-4.25', fake.T.task_tags.some(x => x.task_id === r.data.id && x.tag_id === TAG_E), 'tag not saved');
r = await call('P', 'PATCH', `/api/tasks/${T1}`, { title: 'Cracked drywall - Rm 401 (north wall)', type: 'Other' }); st('TC-4.26', r, 200); chk('TC-4.26', fake.T.tasks.find(t => t.id === T1).type === 'Other', 'type not updated');
await call('P', 'PATCH', `/api/tasks/${T1}`, { type: 'Issue' });
const e1 = await call('C', 'PATCH', `/api/tasks/${T1}`, { title: 'hack' }), e2 = await call('P', 'PATCH', `/api/tasks/${T1}`, { type: 'NotAType' });
rec('TC-4.27', e1.status === 403 && e2.status === 422 && /Invalid task type/.test(e2.data.detail), `${e1.status}/${e2.status}`);
const l3 = await call('P', 'PUT', `/api/tasks/${T1}/assignees`, { user_ids: [U.C.id, U.M4.id, U.M5.id] }), l2 = await call('P', 'PUT', `/api/tasks/${T1}/assignees`, { user_ids: [U.C.id, U.M4.id] });
rec('TC-4.28', l3.status === 422 && l2.status === 200, `${l3.status}/${l2.status}`);

// ---------- UC-05 ----------
r = await mkTask('P', { title: 'wf1' }); const W1 = r.data.id;
r = await call('C', 'POST', `/api/tasks/${W1}/status`, { status: 'In Review/Pending' }); st('TC-5.01', r, 200);
r = await call('C', 'POST', `/api/tasks/${W1}/status`, { status: 'Closed' }); st('TC-5.05', r, 409); chk('TC-5.05', fake.T.tasks.find(t => t.id === W1).status === 'In Review/Pending', 'status changed');
r = await mkTask('P', { title: 'wf2' }); const W2 = r.data.id;
r = await call('P', 'POST', `/api/tasks/${W2}/status`, { status: 'In Review/Pending' }); st('TC-5.02', r, 200);
r = await call('P', 'POST', `/api/tasks/${W2}/status`, { status: 'Closed' }); st('TC-5.03', r, 200);
r = await call('A', 'POST', `/api/tasks/${W1}/status`, { status: 'Closed' }); st('TC-5.04', r, 200);
r = await mkTask('A', { title: 'wf3' }); const W3 = r.data.id;
r = await call('A', 'POST', `/api/tasks/${W3}/status`, { status: 'Closed' }); st('TC-5.06', r, 409);
r = await call('A', 'POST', `/api/tasks/${W3}/status`, { status: 'Open' }); st('TC-5.09', r, 409);
const x1 = await call('A', 'POST', `/api/tasks/${W3}/status`, { status: 'Done' }), x2 = await call('A', 'POST', `/api/tasks/${W3}/status`, {});
rec('TC-5.10', x1.status === 409 && x2.status === 409, `${x1.status}/${x2.status}`);
await call('A', 'POST', `/api/tasks/${W3}/status`, { status: 'In Review/Pending' });
r = await call('A', 'POST', `/api/tasks/${W3}/status`, { status: 'Open' }); st('TC-5.07', r, 409);
const k1 = await call('A', 'POST', `/api/tasks/${W1}/status`, { status: 'Open' }), k2 = await call('A', 'POST', `/api/tasks/${W1}/status`, { status: 'In Review/Pending' });
rec('TC-5.08', k1.status === 409 && k2.status === 409 && fake.T.tasks.find(t => t.id === W1).status === 'Closed', `${k1.status}/${k2.status}`);
r = await call('OUT', 'POST', `/api/tasks/${W3}/status`, { status: 'Closed' }); st('TC-5.11', r, 403);
chk('TC-5.13', fake.T.status_history.filter(h => h.task_id === W1).length === 2, 'expected one history row per change');
// archive
r = await call('C', 'POST', `/api/tasks/${W1}/archive`, { archived: true }); st('TC-5.15', r, 403);
r = await call('P', 'POST', `/api/tasks/${W1}/archive`, { archived: true }); const ar = r.status;
let l = await call('A', 'GET', `/api/projects/${PID}/tasks`); const hid = !l.data.some(t => t.id === W1);
l = await call('A', 'GET', `/api/projects/${PID}/tasks?archived=true`); rec('TC-5.14', ar === 200 && hid && l.data.some(t => t.id === W1), `archive ${ar}, hidden ${hid}`);
const ov2 = await call('A', 'GET', `/api/projects/${PID}/overview`); const cnt = Object.fromEntries(ov2.data.counts.map(c => [c.status, c.n]));
const liveStatus = s => fake.T.tasks.filter(t => t.status === s && !t.archived && fake.T.sheets.find(x => x.id === t.sheet_id && !x.removed)).length;
rec('TC-5.17', ['Open', 'In Review/Pending', 'Closed'].every(s => cnt[s] === liveStatus(s)), JSON.stringify(cnt));
r = await call('P', 'POST', `/api/tasks/${W1}/archive`, { archived: false }); l = await call('A', 'GET', `/api/projects/${PID}/tasks`); rec('TC-5.16', r.status === 200 && l.data.some(t => t.id === W1), `${r.status}`);

// ---------- UC-06 ----------
r = await call('C', 'POST', `/api/tasks/${T1}/comments`, { text: 'Door frame still misaligned.' }); st('TC-6.01', r, 201);
r = await call('A', 'POST', `/api/tasks/${T1}/comments`, { text: 'Reviewed on site.' }); st('TC-6.02', r, 201);
r = await call('C', 'POST', `/api/tasks/${T1}/comments`, { text: '' }); st('TC-6.03', r, 422);
r = await call('C', 'POST', `/api/tasks/${T1}/comments`, { text: '   ' }); st('TC-6.04', r, 422);
r = await call('C', 'POST', `/api/tasks/${T1}/comments`, { text: 'a'.repeat(2000) }); st('TC-6.05', r, 201);
r = await call('C', 'POST', `/api/tasks/${T1}/comments`, { text: '<script>alert(1)</script>' }); st('TC-6.06', r, 201);
chk('TC-6.06', fake.T.comments.some(c => c.text === '<script>alert(1)</script>'), 'comment text altered');
r = await call('OUT', 'POST', `/api/tasks/${T1}/comments`, { text: 'hi' }); st('TC-6.07', r, 403);
const jpg = await img(100, 80, 'jpeg'), pngb = await img(100, 80, 'png'), webp = await img(100, 80, 'webp'), gif = Buffer.from('GIF89a......');
const ph = (name, bytes, mime, f) => call('C', 'POST', `/api/tasks/${T1}/photos`, form(name, bytes, mime, f));
r = await ph('photo.jpg', jpg, 'image/jpeg', { role: 'General' }); st('TC-6.08', r, 201); const PH1 = r.data.id;
const p1 = await ph('photo.png', pngb, 'image/png'), p2 = await ph('photo.webp', webp, 'image/webp'); rec('TC-6.09', p1.status === 201 && p2.status === 201, `${p1.status}/${p2.status}`);
r = await ph('photo.gif', gif, 'image/gif'); st('TC-6.10', r, 422, x => /Only JPEG, PNG, or WebP/.test(x.data.detail));
r = await ph('doc.pdf', V1, 'application/pdf'); st('TC-6.11', r, 422);
const np = fake.T.photos.length;
r = await ph('fake.jpg', Buffer.from('plain text file'), 'image/jpeg'); st('TC-6.12', r, 422); chk('TC-6.12', fake.T.photos.length === np, 'stored');
r = await ph('png-as.jpg', pngb, 'image/jpeg'); st('TC-6.13', r, 201); chk('TC-6.13', fake.T.photos.find(p => p.id === r.data.id)?.mime === 'image/png', 'not stored as png');
r = await ph('corrupt.jpg', jpg.subarray(0, 30), 'image/jpeg'); st('TC-6.14', r, 422, x => /damaged or unreadable/.test(x.data.detail));
r = await call('C', 'POST', `/api/tasks/${T1}/photos`, form('', null, '')); st('TC-6.15', r, 422);
const pbf = await ph('b.jpg', jpg, 'image/jpeg', { role: 'Before' }), paf = await ph('a.png', pngb, 'image/png', { role: 'After' }); rec('TC-6.16', pbf.status === 201 && paf.status === 201, `${pbf.status}/${paf.status}`);
r = await ph('d.jpg', jpg, 'image/jpeg', { role: 'During' }); st('TC-6.17', r, 422);
r = await ph('huge.jpg', Buffer.concat([jpg, Buffer.alloc(31457281 - jpg.length)]), 'image/jpeg'); st('TC-6.18', r, 413);
const big = await img(8000, 5000, 'jpeg'), big1 = await img(8001, 5000, 'jpeg');
const b0 = await ph('8000.jpg', big, 'image/jpeg'), b1 = await ph('8001.jpg', big1, 'image/jpeg'); rec('TC-6.19', b0.status === 201 && b1.status === 422, `${b0.status}/${b1.status}`);
const g1 = await call('A', 'GET', `/api/photos/${PH1}/image`), g2 = await call('OUT', 'GET', `/api/photos/${PH1}/image`); rec('TC-6.20', g1.status === 200 && g1.type.includes('image') && g2.status === 403, `${g1.status}/${g2.status}`);
r = await call('C', 'GET', `/api/tasks/${T1}`); rec('TC-6.21', r.status === 200 && r.data.comments.length >= 2 && r.data.photos.length >= 3, `comments=${r.data.comments?.length} photos=${r.data.photos?.length}`);

// ---------- UC-07: seed S1..S6 in a fresh project ----------
r = await call('A', 'POST', '/api/projects', { name: 'Filter Project' }); const FP = r.data.id;
for (const k of ['P', 'C']) await call('A', 'POST', `/api/projects/${FP}/members`, { email: U[k].email, role: k === 'P' ? 'Power Collaborator' : 'Collaborator' });
const fs1 = (await call('A', 'POST', `/api/projects/${FP}/sheets`, form('a.pdf', V1, 'application/pdf', { name: 'A-101' }))).data.sheet_id;
const fs2 = (await call('A', 'POST', `/api/projects/${FP}/sheets`, form('b.pdf', V3, 'application/pdf', { name: 'A-102' }))).data.sheet_id;
const fl = (await call('P', 'POST', `/api/projects/${FP}/settings/punch_lists`, { name: 'Level 4 Punch' })).data.id;
const fe = (await call('P', 'POST', `/api/projects/${FP}/settings/tags`, { label: 'Electrical', initials: 'EL' })).data.id;
const fd = (await call('P', 'POST', `/api/projects/${FP}/settings/tags`, { label: 'Drywall' })).data.id;
const seed = async (title, o) => (await call('A', 'POST', '/api/tasks', { sheet_id: fs1, type: 'Issue', title, ...o })).data.id;
const S = {};
S.S1 = await seed('Cracked drywall', { location_text: 'Room 401', punch_list_id: fl, assignees: [U.P.id], tags: [fd] });
S.S2 = await seed('Missing outlet cover', { location_text: 'Corridor 4B', assignees: [U.C.id], tags: [fe] });
S.S3 = await seed('Install handrail', { type: 'Planned Work', location_text: 'Stair 2', sheet_id: fs2 });
S.S4 = await seed('Paint touch-up', { type: 'Other', location_text: 'Room 401', assignees: [U.C.id] });
S.S5 = await seed('Ceiling stain', { location_text: 'Room 402' });
S.S6 = await seed('Photo-heavy task', { location_text: 'Room 403' });
await call('C', 'POST', `/api/tasks/${S.S2}/status`, { status: 'In Review/Pending' });
await call('C', 'POST', `/api/tasks/${S.S4}/status`, { status: 'In Review/Pending' }); await call('P', 'POST', `/api/tasks/${S.S4}/status`, { status: 'Closed' });
await call('C', 'POST', `/api/tasks/${S.S6}/status`, { status: 'In Review/Pending' });
await call('P', 'POST', `/api/tasks/${S.S5}/archive`, { archived: true });
for (let i = 0; i < 3; i++) await call('C', 'POST', `/api/tasks/${S.S6}/photos`, form('p' + i + '.jpg', jpg, 'image/jpeg'));
const name = id => Object.keys(S).find(k => S[k] === id);
const F = async q => (await call('A', 'GET', `/api/projects/${FP}/tasks?${q}`)).data.map(t => name(t.id)).sort().join(',');
const eq = (id, got, want) => rec(id, got === want, `got [${got}] expected [${want}]`);
eq('TC-7.01', await F(''), 'S1,S2,S3,S4,S6');
eq('TC-7.02', await F('status=Open'), 'S1,S3');
eq('TC-7.03', (await F('status=Closed')) + ' | ' + (await F('status=' + encodeURIComponent('In Review/Pending'))), 'S4 | S2,S6');
eq('TC-7.04', await F('location=room%20401'), 'S1,S4');
eq('TC-7.05', await F('location=zzz'), '');
eq('TC-7.06', await F('location=' + encodeURIComponent('Room,%')), 'S1,S4,S6');
eq('TC-7.07', await F('list_id=' + fl), 'S1');
eq('TC-7.08', await F('tag=' + fe), 'S2');
eq('TC-7.09', await F('type=' + encodeURIComponent('Planned Work')), 'S3');
eq('TC-7.10', await F('assignee=' + U.C.id), 'S2,S4');
eq('TC-7.11', await F('company=electric'), 'S2');
eq('TC-7.12', await F('company=' + encodeURIComponent('Pat')), 'S1');
eq('TC-7.13', await F('status=Open&type=Issue'), 'S1');
eq('TC-7.14', await F('archived=true'), 'S5');
r = await call('A', 'POST', `/api/tasks/${S.S1}/bookmark`); const bm1 = r.status;
let bl = await call('A', 'GET', `/api/projects/${FP}/bookmarks`); const has = bl.data.some(t => t.id === S.S1);
await call('A', 'DELETE', `/api/tasks/${S.S1}/bookmark`); bl = await call('A', 'GET', `/api/projects/${FP}/bookmarks`);
rec('TC-7.16', bm1 === 201 && has && bl.data.length === 0, `${bm1} ${has} ${bl.data.length}`);
const pages = async q => { const x = await call('A', 'GET', `/api/projects/${FP}/report?${q}`); return x.status === 200 ? { x, n: (await PDFDocument.load(x.data)).getPageCount() } : { x, n: 0 }; };
const rep = async (q, who = 'A') => { const x = await call(who, 'GET', `/api/projects/${FP}/report?${q}`); if (x.status !== 200) return { x, text: '' };
  const f = path.join(os.tmpdir(), 'rep' + Math.random() + '.pdf'); fs.writeFileSync(f, x.data);
  let text = ''; try { text = execFileSync('pdftotext', [f, '-'], { encoding: 'utf8' }); } catch {} fs.unlinkSync(f); return { x, text }; };
const titles = text => Object.entries({ S1: 'Cracked drywall', S2: 'Missing outlet cover', S3: 'Install handrail', S4: 'Paint touch-up', S5: 'Ceiling stain', S6: 'Photo-heavy task' }).filter(([, t]) => text.includes(t)).map(([k]) => k).join(',');
let rp = await rep('');
rec('TC-7.17', rp.x.status === 200 && rp.x.type.includes('pdf') && /Punch_List_Task_Report\.pdf/.test(rp.x.headers.get('content-disposition')) && titles(rp.text) === 'S1,S2,S3,S4,S6', `status ${rp.x.status}, tasks in pdf [${titles(rp.text)}]`);
rp = await rep('status=Open', 'P'); rec('TC-7.18', rp.x.status === 200 && titles(rp.text) === 'S1,S3', `[${titles(rp.text)}]`);
r = await call('C', 'GET', `/api/projects/${FP}/report`); st('TC-7.19', r, 403);
r = await call('A', 'GET', `/api/projects/${FP}/report?location=zzz`); st('TC-7.20', r, 404, x => /No tasks match the selected filters/.test(x.data.detail));
rp = await rep('sheet_id=' + fs2); rec('TC-7.21', rp.x.status === 200 && titles(rp.text) === 'S3', `[${titles(rp.text)}]`);
const withP = await pages('status=' + encodeURIComponent('In Review/Pending') + '&location=403'), noP = await pages('status=' + encodeURIComponent('In Review/Pending') + '&location=403&photos=false');
rec('TC-7.22', withP.x.status === 200 && noP.x.status === 200 && withP.x.data.length > noP.x.data.length, `bytes with=${withP.x.data?.length} without=${noP.x.data?.length}`);
rp = await rep(''); chk('TC-7.23', ['Open', 'Pending', 'Closed'].some(s => rp.text.includes(s)) && /Room 401/.test(rp.text) && /Level 4 Punch/.test(rp.text) && /Electrical/.test(rp.text) && /Pat Power/.test(rp.text), 'report text missing some fields');
// removal: remove A-102 (S3's sheet) in the filter project
r = await call('A', 'DELETE', `/api/sheets/${fs2}`); const rm = r.status === 200 && r.data.retained === true;
rp = await rep(''); rec('TC-7.24', rm && !/Ceiling stain/.test(rp.text) && !/Install handrail/.test(rp.text) && titles(rp.text) === 'S1,S2,S4,S6', `removal ${r.status}, [${titles(rp.text)}]`);
// extra: a drawing whose page is blank (no content stream) must not break the report
const blank = await (async () => { const d = await PDFDocument.create(); d.addPage([600, 400]); return Buffer.from(await d.save()); })();
const bs = (await call('A', 'POST', `/api/projects/${FP}/sheets`, form('blank.pdf', blank, 'application/pdf', { name: 'Blank' }))).data.sheet_id;
await call('A', 'POST', '/api/tasks', { sheet_id: bs, type: 'Issue', title: 'On blank sheet' });
r = await call('A', 'GET', `/api/projects/${FP}/report?sheet_id=${bs}`); rec('EXTRA-blank-page-report', r.status === 200, `got ${r.status}`);
// UC-01 removal checks (A-103)
r = await call('P', 'DELETE', `/api/sheets/${S103}`); st('TC-1.13', r, 403);
await mkTask('A', { title: 'on103', sheet_id: S103 });
r = await call('A', 'DELETE', `/api/sheets/${S103}`); const rem = r.status === 200 && r.data.retained === true;
l = await call('A', 'GET', `/api/projects/${PID}/tasks`);
rec('TC-1.12', rem && !l.data.some(t => t.sheet_id === S103) && fake.T.sheets.find(s => s.id === S103).removed === true, `delete ${r.status}`);

// ---------- output ----------
const byId = {};
for (const x of R) { const o = byId[x.id] ??= { id: x.id, ok: true, notes: [] }; if (!x.ok) { o.ok = false; o.notes.push(x.note); } }
const all = Object.values(byId).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
for (const x of all) console.log((x.ok ? 'PASS ' : 'DIFF ') + x.id + (x.ok ? '' : '  -> ' + x.notes.join('; ')));
console.log(`\n${all.filter(x => x.ok).length} pass, ${all.filter(x => !x.ok).length} differ, of ${all.length} cases run`);
server.close(); process.exit(0);
