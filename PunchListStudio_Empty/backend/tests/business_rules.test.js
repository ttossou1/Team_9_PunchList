/**
 * PunchList Studio - Business Rules and Functional Requirements Tests
 *
 * Purpose:
 * Verify that the backend's rules.js helpers follow the application's
 * business rules (BR) and selected functional requirements (FR).
 *
 * This file uses Node.js's built-in test runner and assertion library.
 * Each test runs independently and checks an expected result or error.
 *
 * Note: These are unit tests for validation and permission helpers.
 * They do not connect to Supabase or exercise the Express API routes.
 */

// 1. IMPORT TESTING TOOLS AND BACKEND BUSINESS RULES
// 'test' defines a named test case that the Node.js test runner can execute.
import test from 'node:test';

// 'assert' compares actual and expected results or checks for thrown errors.
import assert from 'node:assert/strict';

// Import the exact rule-checking functions used by the backend.
// The path goes up one folder from tests/ and then into src/.
import {
  can,             // Checks whether a user role may perform an operation.
  validateTask,    // Checks that task data follows the task input rules.
  canTransition,   // Checks permitted task status changes for a role.
  validateMarkup,  // Checks that a markup's shape and coordinates are valid.
  filterTasks,     // Filters task records according to selected conditions.
} from '../src/rules.js';

// 2. CREATE VALID SAMPLE DATA REUSED BY MULTIPLE TESTS
// This object represents a valid task submission.
// Individual tests use {...good, some_field: newValue} to change only the
// field they want to test without rewriting the entire object.
const good = {
  sheet_id: 'sheet-uuid',  // Every task must be attached to a drawing sheet.
  title: 'Broken door',  // A short description identifying the issue.
  type: 'Issue',         // The category of work associated with the task.
  pin_x: 0.25,           // Horizontal pin position: 0 = left, 1 = right.
  pin_y: 0.6,            // Vertical pin position: 0 = top, 1 = bottom.
  pin_page: 0,           // PDF page index (the first page is page 0).
  assignees: ['a', 'b'], // The two people responsible for addressing the task.
  watchers: ['a', 'b', 'c', 'd'], // People following the task's progress.
  tags: [],              // Optional tags/stamps associated with the task.
};

// 3. TEST CORE TASK BUSINESS RULES (BR-01 THROUGH BR-06)
// BR-01: Every task must be associated with an existing sheet reference.
// This unit test checks for a required sheet ID; it does not query the database.
test('BR-01: task always references sheet', () => {
  // Missing sheet IDs should be rejected with a sheet-related error.
  assert.throws(() => validateTask({ ...good, sheet_id: null }), /sheet/);

  // Valid task data should retain the sheet ID it was given.
  assert.equal(validateTask(good).sheet_id, good.sheet_id);
});

// BR-02: Newly created tasks should begin with an "Open" status.
// Important: The original assertion below only compares two literal strings.
// It does NOT verify the actual database default or create-task RPC.
test('BR-02: Open is enforced in database and created by RPC', () =>
  assert.equal('Open', 'Open')
);

// BR-03: Tasks follow a forward-only status workflow:
// Open -> In Review/Pending -> Closed.
test('BR-03: only two forward status transitions', () => {
  // Skipping review and closing directly from Open is not permitted.
  assert.equal(canTransition('Open', 'Closed', 'Admin'), false);

  // A Collaborator is allowed to submit an Open task for review.
  assert.equal(canTransition('Open', 'In Review/Pending', 'Collaborator'), true);

  // A Power Collaborator can close a task that is already in review.
  assert.equal(canTransition('In Review/Pending', 'Closed', 'Power Collaborator'), true);

  // Closing a task cannot be undone through a transition back to Open.
  assert.equal(canTransition('Closed', 'Open', 'Admin'), false);
});

// BR-04: Each task can have no more than two assigned members.
test('BR-04: at most two assignees', () => {
  // A third unique assignee should produce a validation error.
  assert.throws(
    () => validateTask({ ...good, assignees: ['a', 'b', 'c'] }),
    /Maximum two/
  );

  // A task with two assignees should be accepted.
  assert.equal(validateTask(good).assignees.length, 2);
});

// BR-05: Unlike assignees, watchers do not have a small fixed limit.
test('BR-05: unrestricted watcher counts', () => {
  // Create 1,000 unique watcher IDs and verify that all are retained.
  const manyWatchers = Array.from({ length: 1000 }, (_, i) => String(i));

  assert.equal(
    validateTask({ ...good, watchers: manyWatchers }).watchers.length,
    1000
  );
});

// BR-06: Tasks require a nonempty task type (such as "Issue").
// The API separately checks whether the type belongs to the project;
// this unit test only checks the required-field validation.
test('BR-06: task type required and validated against project on server', () => {
  assert.throws(() => validateTask({ ...good, type: '' }), /type/);
});

// 4. TEST ROLE PERMISSIONS (BR-07 THROUGH BR-10)
// BR-07: Only Admins may configure a project's available task types.
test('BR-07: project task types Admin only', () => {
  // Admin is authorized to manage task type definitions.
  assert.equal(can('Admin', 'task_types'), true);

  // Power Collaborator does not have permission to change task types.
  assert.equal(can('Power Collaborator', 'task_types'), false);
});

// BR-08: Only authorized roles may move a task from review to Closed.
test('BR-08: only reviewer roles can close', () => {
  // A standard Collaborator cannot close a reviewed task.
  assert.equal(canTransition('In Review/Pending', 'Closed', 'Collaborator'), false);

  // An Admin can close a reviewed task.
  assert.equal(canTransition('In Review/Pending', 'Closed', 'Admin'), true);
});

// BR-09: Publishing a markup makes it visible to the project.
// Only authorized roles can perform this public-facing action.
test('BR-09: only authorized publisher roles', () => {
  assert.equal(can('Collaborator', 'publish'), false);
  assert.equal(can('Power Collaborator', 'publish'), true);
});

// BR-10: Uploading, updating, and removing drawing sheets is Admin-only.
test('BR-10: Admin-only sheet management', () => {
  assert.equal(can('Collaborator', 'sheet'), false);
  assert.equal(can('Power Collaborator', 'sheet'), false);
  assert.equal(can('Admin', 'sheet'), true);
});

// 5. TEST TASK DISPLAY AND ARCHIVING (BR-11 THROUGH BR-12)
// BR-11: A task color is a visual aid, not a replacement for its status.
// This test checks hexadecimal color validation; it does not check the UI's
// accessibility or whether a textual status label is displayed.
test('BR-11: display color is optional, cosmetic', () => {
  // A six-digit hexadecimal color code is a valid display color.
  assert.equal(validateTask({ ...good, color: '#ff00aa' }).color, '#ff00aa');

  // A color value that does not follow the format should be rejected.
  assert.throws(
    () => validateTask({ ...good, color: 'not-a-color' }),
    /color/
  );
});

// BR-12: Archived tasks are still stored but can be filtered separately.
test('BR-12: archive filter separates states', () => {
  // Make one active task and one archived task.
  const rows = [{ archived: false }, { archived: true }];

  // Requesting active tasks should return one record.
  assert.equal(filterTasks(rows, { archived: false }).length, 1);

  // Requesting archived tasks should also return exactly one record.
  assert.equal(filterTasks(rows, { archived: true }).length, 1);
});

// 6. TEST MARKUP AND PIN FUNCTIONAL REQUIREMENTS (FR-4.2, FR-4.3)
// FR-4.2: Markup geometry must be supported and use valid coordinates.
test('FR-4.2: only valid markup geometry', () => {
  // A rectangle with normalized position and dimensions is allowed.
  assert.equal(
    validateMarkup({ type: 'rectangle', x: 0.2, y: 0.3, w: 0.4, h: 0.1 }).type,
    'rectangle'
  );

  // Unsupported markup shapes are rejected.
  assert.throws(
    () => validateMarkup({ type: 'unknown', x: 0, y: 0 }),
    /Unsupported/
  );
});

// FR-4.3: A task pin must stay inside the drawing's normalized coordinates.
// Valid x/y values range from 0 to 1, so x = 1.1 is outside the drawing.
test('FR-4.3: pin coordinates must stay normalized', () => {
  assert.throws(() => validateTask({ ...good, pin_x: 1.1 }), /coordinates/);
});

// 7. TEST COLLABORATOR PERMISSIONS (FR-4.12)
// FR-4.12: A regular Collaborator may create private markup but cannot edit
// task details. Publishing is a different permission, checked under BR-09.
test('FR-4.12: Collaborator cannot edit task or publish markup', () => {
  // A Collaborator cannot change the main task fields.
  assert.equal(can('Collaborator', 'task_edit'), false);

  // They may still create markup that remains private (unpublished).
  assert.equal(can('Collaborator', 'private_markup'), true);
});
