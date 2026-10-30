# PunchList Studio
### Architectural / Engineering Punch List Documentation Software

**Desktop-first, runnable local reference implementation** of Team 9's CMSC 447 Version 1.0 SRS. Includes a professional React interface, persistent database, PDF sheets with pinned tasks, sheet revisions, role management, private/published markups, field notes, photographs, advanced filtering and PDF report export.

![Desktop workspace](screenshot-workspace.png)

## Launch on your computer

The application runs on **Windows, macOS, and Linux** and opens in your desktop browser. It does **not** require Supabase credentials or an internet connection after the Python dependencies are installed. It is **not** an Electron/native .exe installer.

Requires **Python 3.10 or newer** and Chrome/Edge/Safari/Firefox (Chrome/Edge recommended). Mac users should install Python 3 from python.org or Homebrew.

### Automatic local setup

- **Windows:** double-click `launch_windows.bat`.
- **macOS/Linux:** open a terminal in this folder and run `./launch_mac_linux.sh`.

These launchers create a virtual environment, install dependencies, seed a demonstration project if this is the first run, and start the local web server. If the browser opens before the server starts, refresh after the application is running.

### Manual setup

```bash
python -m venv .venv
# macOS/Linux: source .venv/bin/activate
# Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -r requirements.txt
python app.py --demo
```

Open **http://127.0.0.1:8000**.

Demo sign-in:

- Email: `admin@demo.local`
- Password: `DemoPass123!`

**Local demonstration only.** This password is public in the sample application. Never expose this demo instance directly to the internet or use actual confidential construction drawings in the demo configuration.

Your project records and uploaded files are saved under `data/` and `uploads/`. They persist across local restarts. You can copy those folders to back up your local work. Avoid sharing them with users outside the intended project.

## Quick walkthrough

1. Sign in and select **Sherman Hall Renewal**. A sample first-floor-style drawing named `A-401 · Fourth Floor Plan` and one issue are included. This is an illustration, **not** an actual building plan.
2. In **Inspect**, open the PDF drawing. Select **Place issue**, then click a position on the sheet. Fill out the task's title, type, location, watchers, assignees, tags, and save.
3. Select an issue pin to view or edit details, add comments and photos, and move through `Open → In Review/Pending → Closed`. Only Power Collaborator and Admin may perform the final closure.
4. Use **Rectangle**, **Line**, or **Text** to create private annotations on the sheet. Publish private markups from the Inspector if you have a sufficiently privileged role.
5. Go to **Tasks** to filter by status, location, tag, responsible party, punch list or archive state.
6. Go to **Reports** to download a standalone PDF based on the active filters. One page is generated for each matching task, with its PDF drawing and pin overlaid.
7. Use **Team** to create local accounts and assign project roles. Use **Settings** to create project task types, tags, named punch lists and locations.
8. Admins can upload additional PDF sheets, upload newer versions and remove active sheets without deleting history.

## Feature coverage against SRS business rules

| Business rule | Implementation | Verification |
|---|---|---|
| BR-01 Every task must belong to a sheet | Required FK and server-side validation | `test_br01_sheet_required_and_invalid_rejected` |
| BR-02 New tasks start Open | Database default and create API | `test_br02_initial_status_open` |
| BR-03 Open → In Review/Pending → Closed | Status-change API and database trigger | `test_br03_valid_and_invalid_workflows` |
| BR-04 Maximum two assignees | API validation and SQLite trigger | `test_br04_max_two_assignees_enforced_by_api_and_sql` |
| BR-05 Unlimited watchers | Unbounded association table | `test_br05_unlimited_watchers` |
| BR-06 Issue / Planned Work / Other | Default per-project types | `test_br06_initial_task_types` |
| BR-07 Admin-customizable types | Admin-only settings endpoint | `test_br07_custom_type_admin_only` |
| BR-08 Only authorized users close tasks | Server validates role | `test_br08_only_authorized_users_close` |
| BR-09 Only authorized users publish markups | Server validates role; drafts private | `test_br09_only_authorized_publish_markups` |
| BR-10 Upload/removal of sheets Admin-only | Server-side checks | `test_br10_admin_only_sheet_upload_and_removal` |
| BR-11 Status does not rely solely on color | Status labels + distinct symbols | `test_br11_status_exposed_as_text_not_color` |
| BR-12 Tasks may be archived | Flag retained, filterable, restorable | `test_br12_archive_retained_hidden_and_retrievable` |

## Run tests

```bash
pip install -r requirements-dev.txt
pytest -q tests/
```

There are 14 automated integration tests covering all 12 BR rules plus comment/photo/PDF export and private markup visibility. Tests operate on isolated temporary SQLite databases and do not modify the local demo database. **Passing tests does not amount to full production acceptance testing or prove every one of the 135 SRS functional requirements is complete.**

## Implementation architecture

```text
Browser desktop (React 16, bundled locally)
  ├─ Inspect + annotation tools
  ├─ Task register / filtering
  ├─ Report request UI
  └─ Team / settings
        │ HTTPS/JSON in deployment, HTTP on loopback demo
        ▼
Python FastAPI (local reference backend)
  ├─ Authentication (salted scrypt hashes, expiring opaque sessions)
  ├─ Project permissions and workflow validation
  ├─ CRUD, attachments, filtering and status history
  ├─ PDF image previews (PyMuPDF)
  └─ PDF report generation (ReportLab)
        ├─ SQLite relational DB (local)
        └─ uploads/ (local PDF and image bytes)
```

**Differences from the team's original SDD:** The SDD envisioned React + PDF.js, Node.js/Express, Supabase Auth/PostgreSQL/Storage and cloud hosting. This deliverable **does use React** and preserves the client/server and logical data model, but substitutes **server-rendered PDF sheet previews (PyMuPDF), FastAPI, SQLite, and a local file store** for the remaining technologies so the application can actually run and be tested without remote dependencies. Those substitutions are deliberate **local development adaptations**, **not** a claim that the Supabase/Express SDD implementation is finished. See the migration notes below.

### Production migration plan

1. Replace `app.py` with an Express REST API preserving the documented endpoints; integrate Supabase Auth tokens and verify JWTs server-side.
2. Migrate SQLite schema to PostgreSQL (`UUID` columns, foreign keys, partial indexes, RLS as appropriate). Move uploaded file content to private Supabase Storage buckets and store object keys in rows.
3. Use PDF.js client-side for zoom/pan/reflow without server-rasterized pages; test task-pin coordinate conversions on different PDF page dimensions.
4. Change media delivery to short-lived signed object URLs or Authorization-protected streams; do **not** put long-lived session tokens into image query strings as this local prototype does.
5. Add CSRF/CSP protections as applicable, HTTPS, secret management, production-grade authentication/session/credential reset, rate limits, durable backups, structured logs and migrations.
6. Add end-to-end tests covering concurrency, scale, all 135 SRS functional requirements, report rendering and multiple PDF revisions.

### Known limitations / design decisions

- **Proof-of-concept, not production ready.** Runs as a local desktop browser application; no desktop installer or online collaboration deployment.
- **Role ambiguity:** SRS Use Case 4 includes Collaborators as task creators, while its role requirements do not explicitly grant that action. This demo allows all project members to create tasks but restricts later title/type edits to Power Collaborators/Admins. Confirm with the stakeholder.
- **Sheet revisions:** Tasks reference the logical sheet; their normalized pin coordinates remain unchanged when a replacement drawing is uploaded. If revision geometry changes, pin alignment may need manual correction or a drawing-alignment workflow.
- **From task list:** The task-list button directs users to place a pin on a sheet rather than creating a pinless task. Planned Work exists but is not automatically selected from the task-list button.
- **Reports:** Each task appears on a single page. All attached photos are included in a compact thumbnail grid; galleries with many images become too small, so a future paginated report layout would be preferable.
- **Drawing markups:** Basic rectangle, line and text markup tools are available, with private/published visibility. Advanced freehand drawings, revision-to-revision markup merging and multi-point geometry are not implemented.
- **Team:** Admin can add users and change project roles, but self-service invite email/reset password is not implemented.
- **Storage:** Up to 30 MB per file, JPEG/PNG/WebP images supported, and PDF validation by parsing, but scanning for malware is not provided.
- **Performance and scale:** Not benchmarked against the SRS target of 100+ active projects. Large PDF rendering and report generation are synchronous and may be slow.
- **Authentication tokens in preview URLs:** Acceptable only for this local reference demo; use signed URLs or authenticated streaming in production.
- **No real engineering drawings are bundled.** The sample sheet was generated specifically for the demo and clearly labeled illustrative.

## Project contents

- `app.py` — API, database schema, file storage, validation and PDF report generator.
- `static/index.html` — browser entry point.
- `static/app.js` — React UI, all interactive views, workflow screens.
- `static/styles.css` — desktop layout and styling.
- `static/vendor` — bundled MIT-licensed React and ReactDOM JavaScript.
- `tests/test_business_rules.py` — automated tests.
- `launch_windows.bat`, `launch_mac_linux.sh` — local launchers.
- `requirements.txt`, `requirements-dev.txt` — Python dependencies.
- `screenshot-login.png`, `screenshot-workspace.png` — actual interface previews.

## Third-party licenses

React and ReactDOM v16 are MIT-licensed and redistributed with the copyright notices in their JavaScript assets. See `static/vendor/REACT_LICENSE.txt`.

## Academic use

This package is an implementation starting point derived from Team 9's supplied SRS and the design document drafted in the conversation. Your team should review the source, resolve design ambiguities, replace local technologies with the approved production stack if required by your instructor, and validate acceptance against the stakeholder's requirements before submission.
