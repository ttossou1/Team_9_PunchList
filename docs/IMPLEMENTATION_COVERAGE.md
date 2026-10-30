# Implementation coverage and remaining work

**Reference documents:** Team 9 Architectural/Engineering Punch List Documentation Software SRS Version 1.0 (September 29, 2026); Sections 2-4 of the design produced during this conversation.

This document is a development audit, **not** a certification that every SRS functional requirement has passed acceptance testing.

## SRS use cases

| Use case | Local build coverage | Notes |
|---|---|---|
| UC-01 Manage Project Sheets | Implemented | Admin upload, revise, history, soft removal; first page/server image preview; PDF page selection. |
| UC-02 View and Navigate Project Sheet | Implemented with limitations | Supports current/previous revisions, page controls, zoom and pins. PDF raster previews replace PDF.js. No drag-pan controls; scroll while zoomed. |
| UC-03 Manage Project Members & Permissions | Implemented with limitations | Admin creates project accounts and changes roles. Uses local auth, not Supabase Auth; no password reset/invite emails. |
| UC-04 Create and Place Task | Implemented | Saved sheet FK, normalized coordinates, title/type/location, tags, watchers and up to two assignees. Task-list path prompts placement on drawing. |
| UC-05 Update Task Status through Review | Implemented | State transitions strictly Open → In Review/Pending → Closed; Collaborator cannot close. |
| UC-06 Add Comments & Photos | Implemented | Comments, JPEG/PNG/WebP photos, before/after labels, persistence. Optional video not implemented. |
| UC-07 Filter Tasks and Generate PDF | Implemented with limitations | Multiple filters; PDF one page per task including drawing and pin, details and photos. Large photo galleries become tiny on one page. |

## Additional requirements

- FR-4.2.6-10 private/published drawing markups: rectangle/line/text, saved with per-user visibility; permission-checked publishing; advanced markup operations not included.
- FR-4.5 assignments/watchers: association records, server-side 2-assignee rule and unlimited watchers. Collaborator permission granularity beyond project membership needs stakeholder clarification.
- FR-4.7 reusable tags/stamps: project-specific tag data, initials metadata, task linking, filtering. No custom graphical stamp editor.
- FR-4.8 project locations: named location catalog with suggested free-text entry and location filtering.
- FR-4.9 punch lists: project-specific named lists, task association, list filtering.
- FR-4.11 archive: persistent archived flag, hide/view/restore; delete is soft for sheets.
- FR-4.14 color accessibility: status textual badges and symbols independent of cosmetic color.

## Items requiring additional work for production-level SRS/SDD conformity

- Migrate Python/FastAPI and SQLite to Node.js/Express and Supabase/PostgreSQL per the original SDD.
- Use PDF.js in browser and a canvas interaction model with full drag-pan and markup controls.
- Add production authentication, invitations/password resets, secure media URLs, threat protection and multiuser cloud deployment.
- Complete automated traceability validation across all 135 SRS FRs, including optional feature judgments.
- Load-test for 100+ projects; verify concurrency and project/member permission edge cases.
- Resolve task-list creation, sheet revision coordinate reconciliation, collaboration permissions, and lifecycle of archived drawings.

## Supplied validation

`pytest -q tests/test_business_rules.py` — 14 integration tests: all twelve business rules have at least one corresponding assertion; two further tests cover comments/media/report and private markup visibility. A Chromium session additionally exercised sign-in, pin selection, new-task creation, and the task register.
