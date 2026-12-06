// In-memory stand-in for the Supabase client, just enough for server.js.
// Lets the integration tests run the real Express routes with no network.
import crypto from 'node:crypto';

const TABLES = ['profiles', 'projects', 'memberships', 'sheets', 'sheet_versions', 'punch_lists', 'locations',
  'task_types', 'tags', 'tasks', 'task_assignees', 'task_watchers', 'task_tags', 'comments', 'photos',
  'markups', 'status_history', 'bookmarks'];
const KEYS = { memberships: ['project_id', 'user_id'], bookmarks: ['user_id', 'task_id'], profiles: ['id'],
  sheet_versions: ['sheet_id', 'version'], task_assignees: ['task_id', 'user_id'], task_watchers: ['task_id', 'user_id'],
  task_tags: ['task_id', 'tag_id'] };
const LINKS = { assignees: ['task_assignees', 'user_id'], watchers: ['task_watchers', 'user_id'], tags: ['task_tags', 'tag_id'] };

export function createFake() {
  const T = Object.fromEntries(TABLES.map(t => [t, []]));
  const files = new Map();
  const users = new Map();
  const now = () => new Date().toISOString();
  const dup = () => ({ code: '23505', message: 'duplicate key value violates unique constraint' });
  const get = (row, path) => path.split('.').reduce((o, k) => o?.[k], row);

  function prepare(table, row) {
    const r = { ...row };
    if (!KEYS[table] || table === 'sheet_versions') r.id ??= crypto.randomUUID();
    r.created_at ??= now();
    if (table === 'tasks') { r.archived ??= false; r.updated_at ??= now(); r.status ??= 'Open'; }
    if (table === 'sheets') r.removed ??= false;
    if (table === 'markups') r.published ??= false;
    return r;
  }
  const conflict = (table, row, keys = KEYS[table]) => keys && T[table].find(x => keys.every(k => x[k] === row[k]));

  class Query {
    constructor(table) { this.table = table; this.op = 'select'; this.cols = '*'; this.filters = []; this.sort = null; this.max = null; this.mode = null; this.ret = false; }
    select(cols = '*') { if (this.op === 'select') this.cols = cols; else { this.ret = true; this.cols = cols; } return this; }
    insert(p) { this.op = 'insert'; this.payload = p; return this; }
    upsert(p, o = {}) { this.op = 'upsert'; this.payload = p; this.onConflict = o.onConflict?.split(','); return this; }
    update(p) { this.op = 'update'; this.payload = p; return this; }
    delete() { this.op = 'delete'; return this; }
    eq(c, v) { this.filters.push(r => get(r, c) === v); return this; }
    in(c, vs) { this.filters.push(r => vs.includes(get(r, c))); return this; }
    ilike(c, pat) {
      const re = new RegExp('^' + pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$', 'i');
      this.filters.push(r => re.test(String(get(r, c) ?? '')));
      return this;
    }
    or(expr) {
      const parts = expr.split(',').map(p => { const [c, , v] = p.split('.'); return [c, v]; });
      this.filters.push(r => parts.some(([c, v]) => String(r[c]) === v));
      return this;
    }
    order(c, { ascending = true } = {}) { this.sort = [c, ascending]; return this; }
    limit(n) { this.max = n; return this; }
    maybeSingle() { this.mode = 'maybe'; return this; }
    single() { this.mode = 'single'; return this; }
    then(res, rej) { return Promise.resolve(this.run()).then(res, rej); }

    shape(rows) {
      if (this.cols === '*' || this.cols.includes('*')) return rows.map(r => ({ ...r }));
      const want = this.cols.split(',').map(s => s.trim());
      return rows.map(r => Object.fromEntries(want.map(k => [k, r[k]])));
    }
    run() {
      const rows = T[this.table];
      const match = r => this.filters.every(f => f(r));
      let out;
      if (this.op === 'select') {
        let list = rows;
        if (this.table === 'tasks' && this.cols.includes('sheets!inner')) {
          list = rows.map(r => ({ ...r, sheets: T.sheets.find(s => s.id === r.sheet_id) })).filter(r => r.sheets);
        }
        out = list.filter(match);
        if (this.sort) { const [c, asc] = this.sort; out = [...out].sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1)); }
        if (this.max != null) out = out.slice(0, this.max);
        out = this.shape(out);
      } else if (this.op === 'insert' || this.op === 'upsert') {
        out = [];
        for (const p of [].concat(this.payload)) {
          const r = prepare(this.table, p);
          const hit = conflict(this.table, r, this.op === 'upsert' ? (this.onConflict || KEYS[this.table] || ['id']) : undefined);
          if (hit && this.op === 'insert') return { data: null, error: dup() };
          if (hit) { Object.assign(hit, p); out.push(hit); } else { rows.push(r); out.push(r); }
        }
        out = this.ret ? this.shape(out) : null;
      } else if (this.op === 'update') {
        const hit = rows.filter(match);
        hit.forEach(r => Object.assign(r, this.payload));
        out = this.ret ? this.shape(hit) : null;
      } else {
        T[this.table] = rows.filter(r => !match(r));
        out = null;
      }
      if (this.mode && Array.isArray(out)) {
        if (this.mode === 'single' && out.length !== 1) return { data: null, error: { message: 'Row not found' } };
        out = out[0] ?? null;
      }
      return { data: out, error: null };
    }
  }

  const rpcs = {
    create_task_atomic({ p_task, p_assignees = [], p_watchers = [], p_tags = [] }) {
      const t = prepare('tasks', { ...p_task, status: 'Open' });
      T.tasks.push(t);
      p_assignees.forEach(u => T.task_assignees.push({ task_id: t.id, user_id: u }));
      p_watchers.forEach(u => T.task_watchers.push({ task_id: t.id, user_id: u }));
      p_tags.forEach(g => T.task_tags.push({ task_id: t.id, tag_id: g }));
      return t.id;
    },
    advance_task_status({ p_task_id, p_status, p_user_id }) {
      const t = T.tasks.find(x => x.id === p_task_id);
      T.status_history.push(prepare('status_history', { task_id: t.id, from_status: t.status, to_status: p_status, by_user: p_user_id }));
      t.status = p_status;
      return null;
    },
    replace_task_links({ p_task_id, p_kind, p_ids }) {
      const [table, col] = LINKS[p_kind];
      T[table] = T[table].filter(x => x.task_id !== p_task_id);
      p_ids.forEach(id => T[table].push({ task_id: p_task_id, [col]: id }));
      return null;
    },
  };

  const addUser = ({ email, password = 'password123', name } = {}) => {
    const u = { id: crypto.randomUUID(), email, password, user_metadata: { name: name || email.split('@')[0] } };
    users.set('tok-' + email, u);
    return u;
  };
  const byEmail = e => [...users.values()].find(u => u.email === e);
  const bad = message => ({ data: {}, error: { message } });

  const client = {
    from: t => new Query(t),
    rpc: async (name, args) => ({ data: rpcs[name](args), error: null }),
    storage: {
      from: bucket => ({
        upload: async (path, buf, o = {}) => {
          const k = bucket + '/' + path;
          if (files.has(k) && !o.upsert) return { data: null, error: { message: 'The resource already exists' } };
          files.set(k, Buffer.from(buf));
          return { data: { path }, error: null };
        },
        download: async path => {
          const b = files.get(bucket + '/' + path);
          return b ? { data: new Blob([b]), error: null } : { data: null, error: { message: 'Object not found' } };
        },
        remove: async paths => { paths.forEach(p => files.delete(bucket + '/' + p)); return { data: [], error: null }; },
      }),
    },
    auth: {
      getUser: async token => {
        const user = users.get(token);
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: 'invalid JWT' } };
      },
      signInWithPassword: async ({ email, password }) => {
        const u = byEmail(email);
        if (!u || u.password !== password) return bad('Invalid login credentials');
        return { data: { user: u, session: { access_token: 'tok-' + email, refresh_token: 'refresh-' + email } }, error: null };
      },
      signUp: async ({ email, password, options }) => {
        if (byEmail(email)) return bad('User already registered');
        const u = addUser({ email, password, name: options?.data?.name });
        return { data: { user: u, session: null }, error: null };
      },
      admin: {
        createUser: async ({ email, password, user_metadata }) => {
          if (byEmail(email)) return bad('Email already exists');
          return { data: { user: addUser({ email, password, name: user_metadata?.name }) }, error: null };
        },
        inviteUserByEmail: async (email, o) => ({ data: { user: addUser({ email, name: o?.data?.name }) }, error: null }),
      },
    },
  };
  return { client, T, files, addUser };
}
