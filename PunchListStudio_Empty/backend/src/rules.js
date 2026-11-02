/**
 * PunchList Studio — business rules and input validation
 *
 * Imported by server.js. This module decides which project roles may perform
 * which actions and checks that task/markup input is well-formed before it is
 * used by the backend. Validation here complements database constraints.
 */

// 1. APPLICATION-WIDE CONSTANTS
// Allowed roles, task statuses, and the maximum uploaded file size.
export const ROLES = ['Admin', 'Power Collaborator', 'Collaborator'];
export const STATUSES = ['Open', 'In Review/Pending', 'Closed'];
export const MAX_FILE_BYTES = 30 * 1024 * 1024;

// 2. ROLE-BASED ACCESS CONTROL
// Check whether a role is allowed to perform a named action.
// "role" is a project membership role; "operation" is an action like "sheet".
// The Admin has broad access; Power Collaborator can edit issues;
// Collaborator is limited to viewing and specific contributions.
export function can(role, operation) {
  // Some actions are shared by both Admin and Power Collaborator.
  const power = ['Admin', 'Power Collaborator'].includes(role);
  // These actions are allowed for any recognized project member.
  if (['view', 'comment', 'photo', 'watch', 'assignees', 'submit_review', 'private_markup'].includes(operation)) {
    return ROLES.includes(role);
  }
  // Editing/management of tasks and published markups requires power access.
  if (['task_create', 'task_edit', 'archive', 'tags', 'publish', 'report', 'project_settings'].includes(operation)) {
    return power;
  }
  // Uploading/removing sheets and managing users/types is Admin-only.
  if (['sheet', 'members', 'task_types'].includes(operation)) {
    return role === 'Admin';
  }
  // Unknown operations are denied by default (safer than allowing them).
  return false;
}

// 3. SHARED VALIDATION ERROR HELPER
// Fail early with an HTTP-friendly error when an input violates a rule.
export function assertRule(condition, message, status = 422) {
  if (!condition) {
    const e = new Error(message);
    e.status = status;
    throw e
  }
}

// 4. NEW TASK VALIDATION
// Check mandatory task fields, pin positions, assignee limit, and color.
export function validateTask(input) {
  assertRule(input && typeof input === 'object', 'Task body required');
  assertRule(typeof input.sheet_id === 'string' && input.sheet_id.trim(), 'Task must reference a sheet');
  assertRule(typeof input.title === 'string' && input.title.trim(), 'Task title required');
  assertRule(typeof input.type === 'string' && input.type.trim(), 'Task type required');
  // Pin positions are normalized coordinates from 0.0 to 1.0.
  for (const key of ['pin_x', 'pin_y']) {
    if (input[key] !== undefined) {
      assertRule(
        typeof input[key] === 'number' && input[key] >= 0 && input[key] <= 1,
        'Pin coordinates must be between 0 and 1',
      );
    }
  }
  // PDF pages are numbered from 0 inside the API.
  if (input.pin_page !== undefined) assertRule(Number.isInteger(input.pin_page) && input.pin_page >= 0, 'Invalid PDF page');
  // Missing assignment/watch/tag arrays default to empty arrays.
  const as = input.assignees ?? [];
  const ws = input.watchers ?? [];
  const ts = input.tags ?? [];
  assertRule(Array.isArray(as) && Array.isArray(ws) && Array.isArray(ts), 'Lists of assignees, watchers, and tags required');
  // Enforce at most two distinct assignees (BR-04).
  assertRule(new Set(as).size <= 2, 'Maximum two assignees');
  assertRule(typeof (input.color ?? '#64748b') === 'string' && /^#[0-9a-f]{6}$/i.test(input.color ?? '#64748b'), 'Invalid display color');
  // Trim titles and remove duplicate IDs before saving.
  return {
    ...input,
    title: input.title.trim(),
    assignees: [...new Set(as)],
    watchers: [...new Set(ws)],
    tags: [...new Set(ts)],
  };
}

// 5. TASK STATUS TRANSITIONS
// Allow tasks to advance through the workflow, subject to role permissions.
// Open -> In Review/Pending: any member may submit for review.
// In Review/Pending -> Closed: Admin or Power Collaborator may close.
// Other status transitions are rejected by this implementation.
export function canTransition(oldStatus, newStatus, role) {
  return (
    (oldStatus === 'Open' && newStatus === 'In Review/Pending' && can(role, 'submit_review')) ||
    (oldStatus === 'In Review/Pending' && newStatus === 'Closed' && can(role, 'task_edit'))
  );
}

// 6. PDF MARKUP VALIDATION
// Accept rectangles, lines, or text annotations with valid geometry.
export function validateMarkup(g) {
  assertRule(g && ['rectangle', 'line', 'text'].includes(g.type), 'Unsupported markup type');
  // The x/y coordinates are inside the normalized page area (0 through 1).
  for (const k of ['x', 'y']) {
    assertRule(typeof g[k] === 'number' && g[k] >= 0 && g[k] <= 1, 'Invalid markup coordinates');
  }
  // Dimensions are allowed from -1 to 1 for line/shape geometry.
  for (const k of ['w', 'h']) {
    if (g[k] !== undefined) {
      assertRule(typeof g[k] === 'number' && g[k] >= -1 && g[k] <= 1, 'Invalid markup dimension');
    }
  }
  // Text annotations must contain 1 to 2,000 characters of text.
  if (g.type === 'text') assertRule(typeof g.text === 'string' && g.text.trim() && g.text.length <= 2000, 'Markup text required');
  return g
}

// 7. IN-MEMORY TASK FILTER HELPER
// Filter task arrays already in memory by status, tags, location, and archive state.
// This helper is exported, but server.js currently filters tasks through
// Supabase in listProjectTasks() instead.
export function filterTasks(rows, filter = {}) {
  return rows.filter(t => (
    (!filter.status || t.status === filter.status) &&
    (!filter.location || t.location_text?.toLowerCase().includes(filter.location.toLowerCase())) &&
    (!filter.list_id || t.punch_list_id === filter.list_id) &&
    (!filter.tag || t.tags?.includes(filter.tag)) &&
    (!filter.company || t._company_match) &&
    String(Boolean(t.archived)) === String(filter.archived === 'true' || filter.archived === true)
  ));
}
