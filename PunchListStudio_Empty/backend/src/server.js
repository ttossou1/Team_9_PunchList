/**
 * PunchList Studio — Express backend API
 *
 * OVERVIEW
 *   React frontend -> HTTP request -> Express route -> Supabase -> JSON response
 *
 * This file handles login, project and member data, PDF drawings, tasks, photos,
 * markups, and PDF report exports. Business rules are imported from rules.js.
 *
 * Reading guide:
 *   1. Configuration and shared helper functions
 *   2. Authentication and project permission checks
 *   3. Project, sheet, and task API endpoints
 *   4. Image/markup handling and PDF report generation
 *   5. Error handling and server startup
 *
 * NOTE: Only formatting and explanatory comments were added. No API routes,
 * database operations, validations, or responses were intentionally changed.
 */

// 1. IMPORTS / DEPENDENCIES
// Load Express, security middleware, upload/PDF/image tools, and shared rules.
import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import multer from 'multer';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import sharp from 'sharp';
import { createClient } from '@supabase/supabase-js';
import { ROLES, MAX_FILE_BYTES, can, assertRule, validateTask, canTransition, validateMarkup } from './rules.js';


// 2. CONFIGURATION: ENVIRONMENT AND SUPABASE
// Read settings from .env and create Supabase clients for authentication and data.
const {
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_SECRET_KEY,
  FRONTEND_ORIGIN = 'http://localhost:5173',
} = process.env;
if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY || !SUPABASE_SECRET_KEY) {
  console.warn('Supabase environment variables are missing. See backend/.env.example');
}
// The publishable-key client checks user credentials and validates session tokens.
// It is different from the database client with the secret server-only key.
const authClient = (SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY)
  ? createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;
// This privileged client performs database/storage operations on the server.
// Never place the secret key in React/browser code.
const db = (SUPABASE_URL && SUPABASE_SECRET_KEY)
  ? createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

// 3. EXPRESS SETUP AND SECURITY MIDDLEWARE
// Create the API, configure CORS/security headers, and parse JSON request bodies.
const app = express();
// Hide the Express identification header.
app.disable('x-powered-by');
// Add common protective HTTP response headers.
app.use(helmet());
// Allow requests from configured frontend origin(s), e.g. Vite on port 5173.
app.use(cors({
  origin: FRONTEND_ORIGIN.split(',').map(s => s.trim()),
  allowedHeaders: ['Authorization', 'Content-Type'],
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
}));
// Read JSON sent in request bodies, with a 1 MB maximum.
app.use(express.json({ limit: '1mb' }));
// For multipart uploads, keep one file in memory and enforce the size limit
// defined in rules.js (30 MB).
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 1 },
});

// 4. REUSABLE HELPER FUNCTIONS
// Small helpers avoid repeating IDs, error responses, and Supabase query handling.
const uid = () => crypto.randomUUID();
// Throw an HTTP error. The final error middleware converts it to JSON.
const fail = (status, msg) => {
  const e = new Error(msg);
  e.status = status;
  throw e
};
// Unwrap a Supabase query: return data, or report database errors.
const val = async q => {
  const { data, error } = await q;
  if (error) fail(error.code === '23505' ? 409 : 422, error.message);
  return data
};
// Read at most one database row; a missing row gives null.
const one = async q => val(q.maybeSingle());
// Sanitize an uploaded filename before recording it as metadata.
const safeName = s => String(s || 'file').replace(/[\x00-\x1f/\\]/g, '_').slice(0, 180);
// Catch errors from async route handlers and pass them to Express.
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
// Download a private file from a Supabase Storage bucket.
const storage = (bucket, path) => db.storage.from(bucket).download(path).then(({ data, error }) => {
  if (error) fail(404, error.message);
  return data.arrayBuffer()
});

// 5. AUTHENTICATION MIDDLEWARE
// Identify signed-in users from Bearer tokens before allowing protected API calls.
async function requireUser(req, res, next) {
  try {
    if (!authClient || !db) fail(503, 'Supabase is not configured');
    const h = req.headers.authorization || '';
    if (!h.startsWith('Bearer ')) fail(401, 'Please sign in');
    const { data, error } = await authClient.auth.getUser(h.slice(7));
    if (error || !data?.user) fail(401, 'Invalid or expired session');
    // Make the verified Supabase user available to later routes as req.user.
    // User-supplied display names are not trusted for permission decisions.
    req.user = data.user; // Display-name metadata is never used for authorization.
    const name = data.user.user_metadata?.name || data.user.email?.split('@')[0] || 'Member';
    // Create/update a basic user profile so projects can display member names.
    await val(db.from('profiles').upsert({ id: data.user.id, email: data.user.email || '', name }, { onConflict: 'id' }).select());
    next();
  } catch (e) {
    next(e)
  }
}

// 6. PUBLIC HEALTH AND LOGIN ENDPOINTS
// These routes run before requireUser, so they can be called without a token.
// GET /api/health — simple server-alive check.
app.get('/api/health', (_req, res) => res.json({ ok: true, version: '1.0.0', architecture: 'react-pdfjs-express-supabase' }));
// POST /api/auth/login — exchange email/password for Supabase session tokens.
app.post('/api/auth/login', wrap(async (req, res) => {
  if (!authClient) fail(503, 'Supabase is not configured');
  const { data, error } = await authClient.auth.signInWithPassword({ email: req.body.email, password: req.body.password });
  if (error) fail(401, error.message);
  res.json({
    token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    user: {
      id: data.user.id,
      email: data.user.email,
      name: data.user.user_metadata?.name || data.user.email?.split('@')[0],
    },
  })
}));
// POST /api/auth/register — create a new account (may require email confirmation).
app.post('/api/auth/register', wrap(async (req, res) => {
  const { email, password, name } = req.body;
  assertRule(email && password && password.length >= 8, 'Email and password (minimum 8 characters) required');
  const { data, error } = await authClient.auth.signUp({ email, password, options: { data: { name: String(name || '').slice(0, 120) } } });
  if (error) fail(422, error.message);
  res.status(201).json({ ok: true, confirmation_required: !data.session })
}));
// IMPORTANT: Every /api route declared below this line requires a valid token.
// The health, login, and register routes above remain public.
app.use('/api', requireUser);
// GET /api/auth/me — return the current authenticated user.
app.get('/api/auth/me', wrap(async (req, res) => res.json({ id: req.user.id, email: req.user.email, name: req.user.user_metadata?.name || req.user.email.split('@')[0] })));
// POST /api/auth/logout — acknowledge logout; the frontend must call signOut
// to actually revoke/clear its Supabase session.
app.post('/api/auth/logout', wrap(async (req, res) => res.json({ ok: true }))); // Client calls Supabase signOut to revoke its session.

// 7. AUTHORIZATION AND RECORD LOOKUP HELPERS
// Verify project membership and role permissions before retrieving protected records.
// Given a project and user, find their role and check whether the operation is
// permitted by can() in rules.js; reject non-members with HTTP 403.
async function membership(pid, user, operation = 'view') {
  const m = await one(db.from('memberships').select('role').eq('project_id', pid).eq('user_id', user.id));
  if (!m) fail(403, 'You do not belong to this project');
  if (!can(m.role, operation)) fail(403, 'Insufficient project permissions');
  return m.role;
}
// Fetch an active drawing sheet only after checking project permissions.
async function sheet(sid, user, operation = 'view') {
  const s = await one(db.from('sheets').select('*').eq('id', sid).eq('removed', false));
  if (!s) fail(404, 'Sheet not found');
  await membership(s.project_id, user, operation);
  return s;
}
// Fetch a task together with its sheet and its project permission context.
async function task(tid, user, operation = 'view') {
  const t = await one(db.from('tasks').select('*,sheets!inner(project_id,removed)').eq('id', tid).eq('sheets.removed', false));
  if (!t) fail(404, 'Task not found');
  await membership(t.sheets.project_id, user, operation);
  return { ...t, project_id: t.sheets.project_id };
}
// Find the requested PDF sheet version, or the newest version if omitted.
async function currentVersion(sid, n) {
  let q = db.from('sheet_versions').select('*').eq('sheet_id', sid);
  if (n) {
    q = q.eq('version', n);
  } else {
    q = q.order('version', { ascending: false }).limit(1);
  }
  const v = await one(q);
  if (!v) fail(404, 'Sheet version not found');
  return v;
}
// Optional validation helper: ensure all selected user IDs belong to a project.
// It is defined here but not called by the routes in this file.
async function membershipsForProject(pid, ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return;
  const rows = await val(db.from('memberships').select('user_id').eq('project_id', pid).in('user_id', unique));
  assertRule(rows.length === unique.length, 'All selected users must belong to this project');
}
// Optional validation helper: ensure tag IDs are from the current project.
// It is defined here but not called by the routes in this file.
async function projectTags(pid, ids) {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const rows = await val(db.from('tags').select('id').eq('project_id', pid).in('id', unique));
  assertRule(rows.length === unique.length, 'Tag belongs to a different project');
}
// Build a detailed task object with assignees, watchers, tags, comments, photos,
// and status history. Promise.all reads independent tables concurrently.
async function hydrateTask(t) {
  const id = t.id;
  const [a, w, tags, comments, photos, hist] = await Promise.all([
    val(db.from('task_assignees').select('user_id').eq('task_id', id)),
    val(db.from('task_watchers').select('user_id').eq('task_id', id)),
    val(db.from('task_tags').select('tag_id').eq('task_id', id)),
    val(db.from('comments').select('*').eq('task_id', id).order('created_at')),
    val(db.from('photos').select('*').eq('task_id', id).order('created_at')),
    val(db.from('status_history').select('*').eq('task_id', id).order('created_at')),
  ]);
  // Look up author display names for the returned task comments.
  const names = comments.length ? await val(db.from('profiles').select('id,name').in('id', [...new Set(comments.map(x => x.author_id))])) : [];
  const nm = Object.fromEntries(names.map(x => [x.id, x.name]));
  return {
    ...t,
    assignees: a.map(x => x.user_id),
    watchers: w.map(x => x.user_id),
    tags: tags.map(x => x.tag_id),
    comments: comments.map(x => ({ ...x, author_name: nm[x.author_id] || 'Member' })),
    photos,
    status_history: hist,
  };
}

// 8. PROJECTS AND PROJECT DASHBOARD
// List/create projects and collect data for the selected project overview.
// GET /api/projects — list projects joined by the current user plus counts.
app.get('/api/projects', wrap(async (req, res) => {
  const ms = await val(db.from('memberships').select('project_id,role').eq('user_id', req.user.id));
  if (!ms.length) return res.json([]);
  const ps = await val(db.from('projects').select('*').in('id', ms.map(x => x.project_id)).order('name'));
  const results = await Promise.all(ps.map(async p => {
    const ss = await val(db.from('sheets').select('id').eq('project_id', p.id).eq('removed', false));
    const ts = ss.length ? await val(db.from('tasks').select('id').in('sheet_id', ss.map(x => x.id)).eq('archived', false)) : [];
    return { ...p, role: ms.find(m => m.project_id === p.id)?.role, sheet_count: ss.length, task_count: ts.length }
  }));
  res.json(results)
}));
// POST /api/projects — create a project; make its creator an Admin;
// populate the default task types: Issue, Planned Work, and Other.
app.post('/api/projects', wrap(async (req, res) => {
  const name = String(req.body.name || '').trim();
  assertRule(name.length > 0, 'Project name required');
  const p = await one(db.from('projects').insert({ name, description: String(req.body.description || '') }).select('id'));
  if (!p) fail(500, 'Project creation failed');
  // If a setup step fails, remove the newly created project as cleanup.
  try {
    await val(db.from('memberships').insert({ project_id: p.id, user_id: req.user.id, role: 'Admin' }));
    await val(db.from('task_types').insert(['Issue', 'Planned Work', 'Other'].map(name => ({ project_id: p.id, name }))));
  } catch (e) {
    await db.from('projects').delete().eq('id', p.id);
    throw e;
  }
  res.status(201).json({ id: p.id })
}));
// GET /api/projects/:pid/overview — gather drawing sheets, people/roles,
// task types, tags, locations, punch lists, and task status totals.
app.get('/api/projects/:pid/overview', wrap(async (req, res) => {
  const { pid } = req.params;
  const role = await membership(pid, req.user);
  const p = await one(db.from('projects').select('*').eq('id', pid));
  // Load independent dashboard tables concurrently to reduce waiting.
  const [sheets, memberRows, types, tags, locations, punch_lists] = await Promise.all([
    val(db.from('sheets').select('*').eq('project_id', pid).eq('removed', false).order('name')),
    val(db.from('memberships').select('*').eq('project_id', pid)),
    val(db.from('task_types').select('*').eq('project_id', pid).order('name')),
    val(db.from('tags').select('*').eq('project_id', pid).order('label')),
    val(db.from('locations').select('*').eq('project_id', pid).order('name')),
    val(db.from('punch_lists').select('*').eq('project_id', pid).order('name')),
  ]);
  const userIds = memberRows.map(x => x.user_id);
  const people = userIds.length ? await val(db.from('profiles').select('id,name,email').in('id', userIds)) : [];
  const members = memberRows.map(m => ({ ...people.find(x => x.id === m.user_id), role: m.role }));
  const tasks = sheets.length ? await val(db.from('tasks').select('sheet_id,status,archived').in('sheet_id', sheets.map(x => x.id))) : [];
  const enriched = await Promise.all(sheets.map(async s => {
    const v = await currentVersion(s.id).catch(() => null);
    return { ...s, version: v?.version || 0, task_count: tasks.filter(t => t.sheet_id === s.id && !t.archived).length };
  }));
  const counts = ['Open', 'In Review/Pending', 'Closed'].map(status => ({ status, n: tasks.filter(t => t.status === status && !t.archived).length }));
  res.json({ project: p, role, sheets: enriched, members, types, tags, locations, punch_lists, counts })
}));

// 9. MEMBER MANAGEMENT AND PROJECT SETTINGS
// Only authorized project roles can invite members or change project settings.
// POST /api/projects/:pid/members — add a member; invite or create an account
// if no matching profile exists. Requires the "members" permission (Admin).
app.post('/api/projects/:pid/members', wrap(async (req, res) => {
  const { pid } = req.params;
  await membership(pid, req.user, 'members');
  const { email, role, password, name } = req.body;
  assertRule(ROLES.includes(role), 'Invalid role');
  assertRule(typeof email === 'string' && email.includes('@'), 'Email required');
  let person = await one(db.from('profiles').select('*').ilike('email', email.trim()));
  let created = false;
  if (!person) {
    const opts = password ? await db.auth.admin.createUser({ email: email.trim(), password, email_confirm: true, user_metadata: { name: name || '' } }) : await db.auth.admin.inviteUserByEmail(email.trim(), { data: { name: name || '' } });
    if (opts.error) fail(422, opts.error.message);
    const u = opts.data.user;
    person = await one(db.from('profiles').upsert({ id: u.id, email: u.email || email.trim(), name: name || u.email?.split('@')[0] || 'Member' }).select('*'));
    created = true;
  }
  await val(db.from('memberships').upsert({ project_id: pid, user_id: person.id, role }, { onConflict: 'project_id,user_id' }));
  res.status(created ? 201 : 200).json({ id: person.id, invited: created && !password })
}));
// PATCH /api/projects/:pid/members/:uid — update someone's project role;
// prevent an Admin from demoting their own account.
app.patch('/api/projects/:pid/members/:uid', wrap(async (req, res) => {
  const { pid, uid } = req.params;
  await membership(pid, req.user, 'members');
  assertRule(ROLES.includes(req.body.role), 'Invalid role');
  if (uid === req.user.id && req.body.role !== 'Admin') fail(409, 'Cannot demote yourself');
  const result = await val(db.from('memberships').update({ role: req.body.role }).eq('project_id', pid).eq('user_id', uid).select('user_id'));
  if (!result.length) fail(404, 'Member not found');
  res.json({ ok: true })
}));
// POST /api/projects/:pid/settings/:kind — add a tag, task type, location, or
// punch list entry using the matching Supabase table.
app.post('/api/projects/:pid/settings/:kind', wrap(async (req, res) => {
  const { pid, kind } = req.params;
  const map = { tags: 'tags', types: 'task_types', locations: 'locations', punch_lists: 'punch_lists' };
  if (!map[kind]) fail(404, 'Setting not found');
  await membership(pid, req.user, kind === 'types' ? 'task_types' : 'project_settings');
  const row = kind === 'tags' ? { project_id: pid, label: String(req.body.label || '').trim(), category: String(req.body.category || 'General'), initials: String(req.body.initials || '').slice(0, 2) } : { project_id: pid, name: String(req.body.name || '').trim() };
  assertRule((row.name || row.label).length > 0, 'Name required');
  const x = await one(db.from(map[kind]).insert(row).select('id'));
  res.status(201).json(x)
}));

// 10. DRAWING SHEET UPLOADS AND VERSION CONTROL
// Upload architectural PDF sheets, retrieve past versions, and soft-remove sheets.
// POST /api/projects/:pid/sheets — Admin-only: validate a PDF, upload it to
// private Storage, and register a new sheet or a new version of an old sheet.
app.post('/api/projects/:pid/sheets', upload.single('file'), wrap(async (req, res) => {
  const { pid } = req.params;
  await membership(pid, req.user, 'sheet');
  assertRule(req.file && req.file.buffer.length >= 5 && req.file.buffer.subarray(0, 5).toString() === '%PDF-', 'Valid PDF required');
  const pdf = await PDFDocument.load(req.file.buffer, { ignoreEncryption: false }).catch(() => fail(422, 'Unreadable PDF document'));
  const pages = pdf.getPageCount();
  assertRule(pages >= 1, 'PDF must contain at least one page');
  let s = null;
  if (req.body.sheet_id) {
    s = await sheet(req.body.sheet_id, req.user, 'sheet');
    assertRule(s.project_id === pid, 'Sheet belongs to another project', 403)
  }
  // If sheet_id was provided, reuse that sheet and increment its version.
  // Otherwise generate a new sheet ID and start at version 1.
  const sid = s?.id || uid();
  const existing = s ? await val(db.from('sheet_versions').select('version').eq('sheet_id', sid).order('version', { ascending: false }).limit(1)) : [];
  const version = s ? (existing[0]?.version || 0) + 1 : 1;
  const vid = uid();
  const path = `sheets/${pid}/${sid}/${vid}.pdf`;
  // Upload PDF bytes to the construction-sheets storage bucket.
  const { error: uploadError } = await db.storage.from('construction-sheets').upload(path, req.file.buffer, { contentType: 'application/pdf', upsert: false });
  if (uploadError) fail(422, uploadError.message);
  // Write metadata. If it fails, delete the just-uploaded storage object.
  try {
    if (!s) await val(db.from('sheets').insert({ id: sid, project_id: pid, name: String(req.body.name || req.file.originalname || 'Drawing').trim() }));
    await val(db.from('sheet_versions').insert({ id: vid, sheet_id: sid, version, storage_path: path, orig_name: safeName(req.file.originalname || 'drawing.pdf'), pages }));
  } catch (e) {
    await db.storage.from('construction-sheets').remove([path]);
    throw e;
  }
  res.status(201).json({ sheet_id: sid, version, pages })
}));
// GET /api/sheets/:sid/versions — show all revisions of this drawing.
app.get('/api/sheets/:sid/versions', wrap(async (req, res) => {
  await sheet(req.params.sid, req.user);
  res.json(await val(db.from('sheet_versions').select('*').eq('sheet_id', req.params.sid).order('version', { ascending: false })))
}));
// GET /api/sheets/:sid/download — stream selected/latest PDF securely.
app.get('/api/sheets/:sid/download', wrap(async (req, res) => {
  await sheet(req.params.sid, req.user);
  const v = await currentVersion(req.params.sid, req.query.version ? Number(req.query.version) : null);
  const bytes = Buffer.from(await storage('construction-sheets', v.storage_path));
  res.set('Cache-Control', 'private,no-store');
  res.type('application/pdf').send(bytes)
}));
// DELETE /api/sheets/:sid — soft-delete: mark removed=true rather than
// permanently deleting the drawing and its version history.
app.delete('/api/sheets/:sid', wrap(async (req, res) => {
  await sheet(req.params.sid, req.user, 'sheet');
  await val(db.from('sheets').update({ removed: true }).eq('id', req.params.sid));
  res.json({ ok: true, retained: true })
}));

// 11. TASK SEARCH AND FILTERING
// Build filtered task lists, including optional status, location, tag, and company.
// Query tasks from active sheets only; archived tasks are excluded by default.
// Then apply further filters so the frontend can display relevant issues.
async function listProjectTasks(pid, filter) {
  await Promise.resolve();
  const sheets = await val(db.from('sheets').select('id').eq('project_id', pid).eq('removed', false));
  if (!sheets.length) return [];
  let q = db.from('tasks').select('*').in('sheet_id', sheets.map(x => x.id)).eq('archived', filter.archived === true || filter.archived === 'true');
  if (filter.status) q = q.eq('status', filter.status);
  if (filter.location) q = q.ilike('location_text', `%${String(filter.location).replace(/[%,]/g, '')}%`);
  if (filter.list_id) q = q.eq('punch_list_id', filter.list_id);
  if (filter.type) q = q.eq('type', filter.type);
  let rows = await val(q.order('created_at', { ascending: false }));
  if (filter.tag || filter.company || filter.assignee) {
    const ids = rows.map(x => x.id);
    if (!ids.length) return [];
    if (filter.tag) {
      const links = await val(db.from('task_tags').select('task_id').in('task_id', ids).eq('tag_id', filter.tag));
      const allowed = new Set(links.map(x => x.task_id));
      rows = rows.filter(x => allowed.has(x.id));
    }
    // assignee filter: keep tasks linked to that user
    if (filter.assignee) {
      const links = await val(db.from('task_assignees').select('task_id').in('task_id', ids).eq('user_id', filter.assignee));
      const allowed = new Set(links.map(x => x.task_id));
      rows = rows.filter(x => allowed.has(x.id));
    }
    // The company search matches either tag labels or assigned member names,
    // then keeps tasks linked to at least one matching tag/member.
    if (filter.company) {
      const company = String(filter.company).toLowerCase();
      const tags = await val(db.from('tags').select('id,label').eq('project_id', pid));
      const members = await val(db.from('memberships').select('user_id').eq('project_id', pid));
      const names = members.length ? await val(db.from('profiles').select('id,name').in('id', members.map(x => x.user_id))) : [];
      const matchingTags = tags.filter(x => x.label.toLowerCase().includes(company)).map(x => x.id);
      const matchingUsers = names.filter(x => x.name.toLowerCase().includes(company)).map(x => x.id);
      const tl = matchingTags.length ? await val(db.from('task_tags').select('task_id').in('tag_id', matchingTags).in('task_id', ids)) : [];
      const al = matchingUsers.length ? await val(db.from('task_assignees').select('task_id').in('user_id', matchingUsers).in('task_id', ids)) : [];
      const allowed = new Set([...tl, ...al].map(x => x.task_id));
      rows = rows.filter(x => allowed.has(x.id));
    }
  }
  return rows;
}
// 12. TASK CRUD AND STATUS WORKFLOW
// Create, view, update, advance, or archive issues pinned to construction sheets.
// GET /api/projects/:pid/tasks — list tasks matching the request query filters.
app.get('/api/projects/:pid/tasks', wrap(async (req, res) => {
  await membership(req.params.pid, req.user);
  res.json(await listProjectTasks(req.params.pid, req.query))
}));
// GET /api/tasks/:tid — return a task with its related details.
app.get('/api/tasks/:tid', wrap(async (req, res) => {
  const t = await task(req.params.tid, req.user);
  res.json(await hydrateTask(t))
}));
// POST /api/tasks — validate incoming data and project permissions, then
// create a task tied to a specific drawing and pinned PDF page.
app.post('/api/tasks', wrap(async (req, res) => {
  const data = validateTask(req.body);
  const s = await sheet(data.sheet_id, req.user, 'task_create');
  const v = await currentVersion(s.id);
  assertRule((data.pin_page ?? 0) < v.pages, 'Pin page outside PDF');
  const body = {
    sheet_id: s.id,
    title: data.title,
    type: data.type,
    description: data.description || '',
    location_text: data.location_text || '',
    punch_list_id: data.punch_list_id || null,
    pin_x: data.pin_x ?? .5, // 0–1 position measured from the left
    pin_y: data.pin_y ?? .5, // 0–1 position measured from the top
    pin_page: data.pin_page ?? 0, // zero-based PDF page index
    color: data.color ?? '#64748b',
    created_by: req.user.id,
  };
  // Database RPC stores task and relations together in one atomic operation;
  // all new tasks begin with the status "Open".
  const id = await val(db.rpc('create_task_atomic', {
    p_task: body,
    p_assignees: data.assignees,
    p_watchers: data.watchers,
    p_tags: data.tags,
  }));
  res.status(201).json({ id, status: 'Open' })
}));
// PATCH /api/tasks/:tid — whitelist editable fields and verify values before
// updating a task. Changes to task status use the separate route below.
app.patch('/api/tasks/:tid', wrap(async (req, res) => {
  const t = await task(req.params.tid, req.user, 'task_edit');
  const allowed = [
    'title', 'description', 'type', 'location_text', 'punch_list_id',
    'color', 'pin_x', 'pin_y', 'pin_page',
  ];
  const fields = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
  if ('title' in fields) assertRule(typeof fields.title === 'string' && fields.title.trim(), 'Title required');
  if ('type' in fields) {
    const x = await one(db.from('task_types').select('id').eq('project_id', t.project_id).eq('name', fields.type));
    assertRule(x, 'Invalid task type');
  }
  if (fields.punch_list_id) {
    const x = await one(db.from('punch_lists').select('id').eq('id', fields.punch_list_id).eq('project_id', t.project_id));
    assertRule(x, 'Invalid punch list');
  }
  for (const k of ['pin_x', 'pin_y']) if (k in fields) assertRule(typeof fields[k] === 'number' && fields[k] >= 0 && fields[k] <= 1, 'Invalid pin coordinate');
  if ('pin_page' in fields) {
    const v = await currentVersion(t.sheet_id);
    assertRule(Number.isInteger(fields.pin_page) && fields.pin_page >= 0 && fields.pin_page < v.pages, 'Invalid pin page');
  }
  if ('color' in fields) assertRule(/^#[0-9a-f]{6}$/i.test(fields.color), 'Invalid color');
  if (Object.keys(fields).length) await val(db.from('tasks').update({ ...fields, updated_at: new Date().toISOString() }).eq('id', t.id));
  res.json({ ok: true })
}));
// POST /api/tasks/:tid/status — enforce Open -> In Review/Pending -> Closed.
// Role checks are in rules.js; the database RPC advances status and history.
app.post('/api/tasks/:tid/status', wrap(async (req, res) => {
  const t = await task(req.params.tid, req.user);
  const role = await membership(t.project_id, req.user);
  assertRule(canTransition(t.status, req.body.status, role), 'Invalid workflow transition or role', 409);
  await val(db.rpc('advance_task_status', { p_task_id: t.id, p_status: req.body.status, p_user_id: req.user.id }));
  res.json({ ok: true, status: req.body.status })
}));
// POST /api/tasks/:tid/archive — archive or unarchive without deleting the task.
app.post('/api/tasks/:tid/archive', wrap(async (req, res) => {
  const t = await task(req.params.tid, req.user, 'archive');
  await val(db.from('tasks').update({ archived: req.body.archived !== false }).eq('id', t.id));
  res.json({ ok: true })
}));

// 13. ASSIGNEES, WATCHERS, TAGS, AND COMMENTS
// Manage task participants and discussion; no more than two assignees.
// Three similar PUT endpoints share one handler via a loop. They replace the
// chosen relationship list in the database rather than append one ID at a time.
for (const kind of ['assignees', 'watchers', 'tags']) app.put(`/api/tasks/:tid/${kind}`, wrap(async (req, res) => {
  const t = await task(req.params.tid, req.user, kind === 'tags' ? 'tags' : kind);
  const ids = kind === 'tags' ? req.body.tag_ids : req.body.user_ids;
  assertRule(Array.isArray(ids), 'IDs list required');
  if (kind === 'assignees') assertRule(new Set(ids).size <= 2, 'Maximum two assignees');
  await val(db.rpc('replace_task_links', { p_task_id: t.id, p_kind: kind, p_ids: [...new Set(ids)] }));
  res.json({ ok: true })
}));
// POST /api/tasks/:tid/comments — add a nonempty comment with its author ID.
app.post('/api/tasks/:tid/comments', wrap(async (req, res) => {
  const t = await task(req.params.tid, req.user, 'comment');
  const text = String(req.body.text || '').trim();
  assertRule(text.length > 0, 'Comment cannot be blank');
  await val(db.from('comments').insert({ task_id: t.id, author_id: req.user.id, text }));
  res.status(201).json({ ok: true })
}));

// 14. TASK PHOTO UPLOAD AND DOWNLOAD
// Validate real image contents, save originals, and serve authorized viewers.
// POST /api/tasks/:tid/photos — accept JPEG, PNG, or WebP images marked as
// General, Before, or After. Validate bytes and dimensions before saving.
app.post('/api/tasks/:tid/photos', upload.single('file'), wrap(async (req, res) => {
  const t = await task(req.params.tid, req.user, 'photo');
  assertRule(req.file && req.file.buffer.length, 'Photo required');
  const role = req.body.role || 'General';
  assertRule(['General', 'Before', 'After'].includes(role), 'Invalid photo role');
  const b = req.file.buffer;
  let mime = null;
  // Check the magic bytes (file signature), not just a filename extension,
  // to determine the true image type.
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
    mime = 'image/jpeg';
  } else if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    mime = 'image/png';
  } else if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') {
    mime = 'image/webp';
  }
  assertRule(mime, 'Only JPEG, PNG, or WebP photos allowed');
  // Decode image metadata and reject damaged/oversized images.
  const meta = await sharp(b, { limitInputPixels: 40_000_000 }).metadata().catch(() => null);
  assertRule(meta && meta.width > 0 && meta.height > 0, 'Photo is damaged or unreadable');
  const id = uid();
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[mime];
  const path = `photos/${t.project_id}/${t.id}/${id}.${ext}`;
  const { error } = await db.storage.from('task-photos').upload(path, b, { contentType: mime, upsert: false });
  if (error) fail(422, error.message);
  // Store image metadata; remove the uploaded file if metadata insert fails.
  try {
    await val(db.from('photos').insert({ id, task_id: t.id, uploaded_by: req.user.id, storage_path: path, orig_name: safeName(req.file.originalname), mime, role }));
  } catch (e) {
    await db.storage.from('task-photos').remove([path]);
    throw e;
  }
  res.status(201).json({ id })
}));
// GET /api/photos/:pid/image — require task access before returning bytes.
app.get('/api/photos/:pid/image', wrap(async (req, res) => {
  const p = await one(db.from('photos').select('*').eq('id', req.params.pid));
  if (!p) fail(404, 'Photo not found');
  await task(p.task_id, req.user);
  res.set('Cache-Control', 'private,no-store');
  res.type(p.mime).send(Buffer.from(await storage('task-photos', p.storage_path)))
}));

// 15. DRAWING MARKUPS
// Save visual annotations on PDFs and control private versus published visibility.
// GET /api/sheets/:sid/markups — show published markups plus the current
// user's unpublished private markups.
app.get('/api/sheets/:sid/markups', wrap(async (req, res) => {
  await sheet(req.params.sid, req.user);
  res.json(await val(db.from('markups').select('*').eq('sheet_id', req.params.sid).or(`published.eq.true,created_by.eq.${req.user.id}`).order('created_at')))
}));
// POST /api/markups — validate markup type, geometry, page, and color;
// new markups start as private (published=false).
app.post('/api/markups', wrap(async (req, res) => {
  const { sheet_id, page = 0, geometry, color = '#d97706' } = req.body;
  const s = await sheet(sheet_id, req.user, 'private_markup');
  const v = await currentVersion(s.id);
  assertRule(Number.isInteger(page) && page >= 0 && page < v.pages, 'Invalid PDF page');
  validateMarkup(geometry);
  assertRule(/^#[0-9a-f]{6}$/i.test(color), 'Invalid markup color');
  const m = await one(db.from('markups').insert({ sheet_id, page, geometry, color, created_by: req.user.id, published: false }).select('id,published'));
  res.status(201).json(m)
}));
// POST /api/markups/:mid/publish — make an existing markup visible to
// project members after checking publishing permissions.
app.post('/api/markups/:mid/publish', wrap(async (req, res) => {
  const m = await one(db.from('markups').select('*').eq('id', req.params.mid));
  if (!m) fail(404, 'Markup not found');
  await sheet(m.sheet_id, req.user, 'publish');
  await val(db.from('markups').update({ published: true }).eq('id', m.id));
  res.json({ ok: true })
}));


// 16. PDF REPORT GENERATION
// Build a portable one-task-per-page PDF with the source drawing and pin.
// Export structured, standalone task PDFs (one task/page). Source sheet is embedded, not a browser screenshot.
// Draw short printable text at a precise PDF page position.
// Unsupported characters are replaced so the built-in font does not error.
function text(page, t, x, y, size = 9, font, color = rgb(.11, .17, .27), maxChars = 100) {
  page.drawText(String(t ?? '').replace(/[^\x20-\x7e]/g, ' ').slice(0, maxChars), { x, y, size, font, color });
}
// Create a new PDF and loop over tasks. Each task gets a page containing
// metadata, a drawing preview with the pin, a description, and up to 4 photos.
async function buildReport(pid, tasks) {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (const t of tasks) {
    const page = pdf.addPage([612, 792]);
    page.drawRectangle({ x: 0, y: 739, width: 612, height: 53, color: rgb(.075, .15, .26) });
    text(page, 'PUNCH LIST TASK REPORT', 34, 760, 14, bold, rgb(1, 1, 1));
    text(page, t.title, 34, 709, 16, bold, undefined, 68);
    const s = await one(db.from('sheets').select('*').eq('id', t.sheet_id));
    const names = await one(db.from('punch_lists').select('name').eq('id', t.punch_list_id || '00000000-0000-0000-0000-000000000000'));
    const assoc = await hydrateTask(t);
    const profileIds = assoc.assignees;
    const people = profileIds.length ? await val(db.from('profiles').select('id,name').in('id', profileIds)) : [];
    // Collect the labels/values printed in the report header.
    const fields = [
      ['Task ID', t.id.slice(0, 18)],
      ['Sheet', s?.name || ''],
      ['Status', t.status],
      ['Type', t.type],
      ['Location', t.location_text || '-'],
      ['Punch list', names?.name || '-'],
      ['Assignees', people.map(x => x.name).join(', ') || '-'],
      ['Tags', assoc.tags.length + ' stamp(s)'],
    ];
    let y = 686;
    for (const [key, value] of fields) {
      text(page, key.toUpperCase(), 34, y, 8, regular, rgb(.4, .48, .59));
      text(page, value, 125, y, 9, bold, undefined, 82);
      y -= 16;
    }
    // Embed the original PDF drawing, scaled to fit, and draw the red task pin.
    text(page, 'DRAWING / PIN LOCATION', 34, 540, 9, bold);
    try {
      const v = await currentVersion(t.sheet_id);
      const data = Buffer.from(await storage('construction-sheets', v.storage_path));
      const embedded = await pdf.embedPdf(data, [Math.min(t.pin_page, v.pages - 1)]);
      const sheetPage = embedded[0];
      const scale = Math.min(525 / sheetPage.width, 260 / sheetPage.height);
      const w = sheetPage.width * scale, h = sheetPage.height * scale;
      const x = 34 + (525 - w) / 2, y0 = 258 + (260 - h) / 2;
      page.drawPage(sheetPage, { x, y: y0, width: w, height: h });
      page.drawRectangle({ x, y: y0, width: w, height: h, borderColor: rgb(.65, .71, .78), borderWidth: 1 });
      const px = x + t.pin_x * w, py = y0 + (1 - t.pin_y) * h;
      page.drawCircle({ x: px, y: py, size: 7, color: rgb(.82, .18, .12) });
      text(page, '!', px - 2.2, py - 3, 9, bold, rgb(1, 1, 1));
    } catch (e) {
      text(page, 'Drawing unavailable: ' + e.message, 34, 400, 10, regular);
    }
    // Wrap the description into short lines (maximum four displayed).
    text(page, 'DESCRIPTION', 34, 237, 9, bold);
    const words = (t.description || 'No additional description.').split(/\s+/);
    let lines = [], line = '';
    for (const w of words) {
      if ((line + ' ' + w).length > 98) {
        lines.push(line);
        line = w
      } else line = (line + ' ' + w).trim()
    }
    if (line) lines.push(line);
    lines.slice(0, 4).forEach((l, i) => text(page, l, 34, 220 - i * 13, 9, regular));
    // Include at most four photos; convert WebP to PNG for pdf-lib when needed.
    const photos = assoc.photos.slice(0, 4);
    if (photos.length) {
      text(page, 'PHOTOS', 34, 146, 9, bold);
      let px = 34;
      for (const ph of photos) {
        try {
          const raw = Buffer.from(await storage('task-photos', ph.storage_path));
          const safeImage = ph.mime === 'image/webp' ? await sharp(raw).png().toBuffer() : raw;
          const img = ph.mime === 'image/jpeg' ? await pdf.embedJpg(safeImage) : await pdf.embedPng(safeImage);
          const scale = Math.min(120 / img.width, 90 / img.height);
          page.drawImage(img, { x: px, y: 47, width: img.width * scale, height: img.height * scale });
          text(page, ph.role, px, 39, 7, regular);
          px += 132;
        } catch {
        }
      }
    }
    text(page, 'PunchList Studio  |  Standalone PDF report', 34, 18, 8, regular, rgb(.4, .45, .54));
  }
  return Buffer.from(await pdf.save());
}
// GET /api/projects/:pid/report — apply task filters, generate the PDF,
// and send it as a downloadable file.
app.get('/api/projects/:pid/report', wrap(async (req, res) => {
  await membership(req.params.pid, req.user, 'report');
  const rows = await listProjectTasks(req.params.pid, req.query);
  if (!rows.length) fail(404, 'No tasks match the selected filters');
  const bytes = await buildReport(req.params.pid, rows);
  res.set('Content-Disposition', 'attachment; filename="Punch_List_Task_Report.pdf"');
  res.type('application/pdf').send(bytes)
}));


// 17. CENTRALIZED ERRORS AND SERVER STARTUP
// Return consistent JSON errors and launch the API except when running tests.
// If an API handler throws, translate the error into an HTTP status and
// JSON detail. Hide internal error messages for unexpected server failures.
app.use((err, req, res, next) => {
  const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : (err.status || 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ detail: status >= 500 ? 'Internal server error' : err.message })
});
// Use PORT from the environment, otherwise listen on port 3000.
const PORT = Number(process.env.PORT || 3000);
if (process.env.NODE_ENV !== 'test') app.listen(PORT, () => console.log(`PunchList Studio API at http://localhost:${PORT}`));
// Export the Express app so integration tests can import it.
export { app };
