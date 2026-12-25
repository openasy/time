# time

[![CI](https://github.com/openasy/time/actions/workflows/ci.yml/badge.svg)](https://github.com/openasy/time/actions/workflows/ci.yml)
[![Node.js 26 LTS](https://img.shields.io/badge/node-26%20LTS-339933?logo=nodedotjs&logoColor=white)](./.nvmrc)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](./LICENSE)

The [OpenAsy](https://github.com/openasy) Time product: working hours and time by project, task and customer, from a
timer or a weekly sheet, approved by managers week by week, with overtime by the rules in a file, months locked once
Payroll has run them, project budgets in hours or money, billable rates, reports, CSV export and import, and the
approved hours handed to Payroll and Invoices. It does not clock people in at a door or a terminal.

```
time.yaml ──▶ time ◀── Payroll: GET /api/v1/payroll?month=, POST /api/v1/payroll/{month}/lock
                │ ▲
                │ └── Expenses: GET /api/v1/projects?status=all
                ├──▶ HR: GET /api/v1/employees, /api/v1/absences, /api/v1/holidays (people, managers, leave)
                ├──▶ CRM: GET /api/v1/companies, /api/v1/deals?status=won (customers, projects)
                ├──▶ Invoices: POST /api/v1/billable-items (approved billable hours)
                └──▶ Expenses: GET /api/v1/project-costs (what was spent on each project)
```

Its pages follow the Time screens in the [ui](https://github.com/openasy/ui) Storybook: my week with the timer and the
sheet, weeks waiting for my approval, the team's week, projects against their budgets and one project's hours,
customers, reports by project, customer, person, task or period, overtime by person and month, billing for Invoices,
the months and their locks, and import and export. The image also serves the API and its reference at `/api/docs/`.

## Time and the week

Time is kept in **whole minutes** on a day, a project and, if the project has them, a task, with a note and whether it
is billable. It comes from four places:

- **The timer**, in the browser or on the phone: one runs at a time a person; starting another stops the first. A
  stopped timer becomes an entry on the day it started, rounded up to `timer.round_to`. A timer left running stops
  itself at `timer.max`.
- **The weekly sheet:** a row a project and task, a column a day. A cell is set to what it should hold
  (`PUT /api/v1/weeks/{day}/cells`); last week's rows are offered to start from. Leave from HR and public holidays are
  shown on their days, and lower the hours the week expects.
- **Entries** one by one (`POST /api/v1/entries`), and an editor's for someone else.
- **A CSV** from another tool (below).

A day holds at most 24 hours. A project can be open to everyone or only to its members.

## Approval

Each person's week is **open** while it is filled in, then **submitted** to their manager (from HR, or the file's
`people`), who **approves** it or **sends it back** with a comment. A person whose manager is not a member of Time is
approved by the file's `approvals.fallback`; any editor can approve any week. Nobody approves their own week.

A sent week does not change until it is withdrawn. **A change to an approved week opens it again**: it needs approving
again before Payroll and Invoices take it. The team page shows everyone's week to viewers, and a manager their people,
with the weeks not sent `approvals.late_after` days after they ended.

## Overtime

A week's overtime is the work over the person's weekly limit, or the sum of each day's work over the daily limit,
whichever is more, so no hour counts twice. The limits are `overtime.weekly` and `overtime.daily` (45 and 11 hours by
default, after İş Kanunu md. 41 and 63), with other limits by department or person. Work on a public holiday is counted
apart, paid at `overtime.holiday_rate`, and left out of the weekly limit; on a half holiday, half the day's work is.
A week's overtime counts in the month its last day falls in. People past `overtime.yearly_cap` (270 hours) are
flagged. **Working-time law decides overtime; the rules in the file are yours to set.**

## Locking

A month is **locked** when Payroll has run it (`POST /api/v1/payroll/{month}/lock`), when an editor locks it, or by
itself `locking.after` days after it ends. Nobody's time in a locked month changes, and its weeks are not sent back.
Only an admin unlocks a month.

## Projects, customers and money

Editors keep **customers** (by hand, or CRM's companies) and **projects** with a code, a customer, whether they are
billable, a rate, a budget in hours or in TRY with the percent at which it is near, dates, members and tasks; a task
can be non-billable. A project from CRM is made for each won deal, its budget the deal's value. The Projects page
shows each project's hours and amount against its budget, and one project's hours by person, task and month, and what
Expenses says was spent on it.

**Money is whole kuruş.** An hour is billed at the person's rate on the project, else the project's, else the person's
in `billing.people`, else `billing.rate`. Amounts are shown to viewers and up.

**Billing.** Approved billable time not yet invoiced is grouped by customer on the Billing page, with what still waits
for approval. An editor sends it to Invoices, one item an entry (`external_id: time-<entry id>`), each once, as hours
(`HUR`) at the rate with `billing.kdv`; with `invoices.send: approved` it goes by itself. Invoices finds the customer by
CRM's company, else the tax number, else the email; a customer with none of these waits. Time on an invoice no longer
changes.

## Reports, export and import

- `GET /api/v1/reports/summary?from=&to=&by=`: hours by project, customer, person, task, day, week or month, billable
  and approved hours and the amount. Members see their own.
- `GET /api/v1/reports/overtime?year=`: overtime and holiday work by person and month, approved and waiting.
- `GET /api/v1/exports/entries?from=&to=`: every entry as CSV, separated and with decimals as `exports` says, with a
  byte order mark so Excel reads it as UTF-8. Cells a spreadsheet would run as a formula start with `'`.
- `POST /api/v1/imports`: another tool's CSV (Toggl Track, Clockify, Harvest, Kimai and the like). Columns are found
  by their headers in English, Turkish or German: date, email, project (code or name), task, hours (`1.5`, `1,5`,
  `1:30`, `01:30:00`), note, billable. A row imported before is skipped; `dryRun` says what would happen. A member
  imports their own time, an editor anyone's.

## Who sees what

Roles are the members' roles under Members (ADR 0003). Everyone who records time is a member with the **user** role:
they keep their own time and approve the weeks of the people they manage, whose time they also see. **Viewers** read
everyone's time, the projects' money, the reports, billing and the months. **Editors** run customers, projects and
tasks, approve any week, write anyone's time, lock months and send hours to Invoices. **Admins** also manage members
and tokens and unlock months. Time belongs to a signed-in person; an API token keeps none.

## What other products call, and what Time calls

**HR.** With `hr` in the file, Time reads every `every` (15 minutes), with an HR token of the viewer role:
`GET /api/v1/employees?status=current` for each person's work email, number, department and manager (by id, resolved
to the manager's work email from the same list); `GET /api/v1/absences?from=&to=` for approved leave, a day at a time
on working days, half days where HR says so; and `GET /api/v1/holidays?year=` for public holidays. When HR cannot be
reached, what was read last stays. Without HR, the file's `people` are used and there is no leave on the sheet.

**CRM.** With `crm`, `GET /api/v1/companies` makes customers and `GET /api/v1/deals?status=won` a project for each won
deal (`projects: none` for customers only), with a CRM token of the viewer role. Names stay CRM's.

**Invoices.** With `invoices`, approved billable hours go to `POST /api/v1/billable-items` with an Invoices token of
the editor role, as above.

**Expenses** reads the projects from `GET /api/v1/projects?status=all` (each `{ id, code, name, status }`) with a Time
token of the viewer role. With `expenses` in the file, Time reads `GET /api/v1/project-costs` for the last ten years,
three years at a time, with an Expenses token of the viewer role.

**Payroll** reads `GET /api/v1/payroll?month=` with a Time token of the viewer role: each person's employee number,
approved minutes in the month, overtime, holiday work, leave and what is not yet approved, with the overtime and
holiday rates; and locks the month it ran with `POST /api/v1/payroll/{month}/lock` and a token of the editor role.

The requests Time sends are written to those products' `openapi.json`; the parts it calls are copied in
`server/siblings.json` (by `node scripts/siblings.ts`), and the fakes the tests run against check every request and
answer with them.

## The settings file

Everything but the time and the projects is in [config/time.yaml](./config/time.yaml), read at start and again within
a minute of a change, applied whole or not at all; a file with a mistake leaves the last good version in place.
`GET /api/v1/settings` shows it as applied.

| Key | Default | |
| --- | --- | --- |
| `time_zone` | `Europe/Istanbul` | What today is |
| `week` | `monday`, Monday to Friday, `9h` | `{ starts, working_days, day }`: a working day's hours count a day of leave |
| `timer` | `1m`, `12h` | `{ round_to, max }` |
| `overtime` | 45h, 11h, 150%, 200%, 270h | `{ weekly, daily, rate, holiday_rate, yearly_cap, departments: { <id>: { weekly, daily } }, people: { <email>: ... } }` |
| `approvals` | managers, `3d` | `{ fallback: [emails], late_after }` |
| `locking` | never | `{ after }`: days after a month ends before it locks itself |
| `billing` | 0 TRY, 20% | `{ rate, kdv, people: { <email>: rate } }`, rates in TRY an hour |
| `tasks` | Development, Meetings | The tasks a new project starts with: names, or `{ name, billable }` |
| `departments` | | `<id>: <name>`; HR's department is matched to one by its id or name, so `overtime.departments` applies to it |
| `people` | | `<email>: { name, department, manager, employee_id }`, used until HR is linked |
| `exports` | `;` and `,` | `{ separator, decimal }` for the CSV |
| `hr`, `crm`, `invoices`, `expenses` | | `{ url, token, every }`; `token` names a variable; `crm.projects`, `invoices.send` |

## Run

```bash
openssl rand -hex 32 > openasy-kek
$EDITOR config/time.yaml
docker compose up -d
docker compose logs time | grep 'no owner yet'
```

Open the link from the log once to create the owner account; there is no default password (ADR 0013). Owners and
admins who sign in with a password then add an authenticator app before anything else (ADR 0002). Everyone else is
invited as a member with the user role, or comes in through your identity provider.

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port |
| `TIME_PUBLIC_URL` | `http://localhost:8080` | The address people open, with `https://` behind your TLS proxy |
| `TIME_CONFIG` | `/config/time.yaml` | The settings file |
| the variables the file names | | HR's, CRM's, Invoices' and Expenses' tokens |
| `OPENASY_PRODUCTS` | | The install's other OpenAsy products, for the product switcher |
| `OPENASY_BACKUP_DIR` | `backups/` next to the database | Where the encrypted copies of the database go, one a day and one before each upgrade. Better on another disk; [how to restore one](https://github.com/openasy/auth#backups) |
| `OPENASY_BACKUP_KEEP` | `7,4,12` | How many daily, weekly and monthly copies to keep, or `off` |
| `OPENASY_ACCESS` | | The access file every product reads for roles, as in [@openasy/auth](https://github.com/openasy/auth) (ADR 0074) |
| `TIME_SECRETS_KEY_FILE` | `/run/secrets/openasy-kek` | 32-byte key-encryption key: sign-in secrets |
| `TIME_DB` | `/data/time.db` | SQLite file (WAL), on the `/data` volume |
| `TIME_METRICS_PORT` | | Serve `/metrics` on this port only (ADR 0026) |
| `TIME_HEADLESS` | `false` | `true` serves no pages; the API stays |
| `TIME_PASSWORD_SIGN_IN`, `OPENASY_OIDC_*` | | Sign-in, as in every OpenAsy product; `OPENASY_OIDC_DEFAULT_ROLE=user` lets everyone in your provider record time |

The container runs as non-root with a read-only root filesystem, no capabilities and `no-new-privileges`. Metrics
include weeks by state, running timers, approved billable entries not yet sent, locked months, each link's last result,
entries by source, decisions and sends to Invoices. Sign-ins and changes to members and tokens are written to the log
as audit events (ADR 0013); query strings are not written to the request log.

## Develop

```bash
npm install
npm test           # the settings file, weeks and overtime, the timer and the sheet, approval and reopening, locks,
                   # Payroll's month, budgets and rates, reports, the CSV export and import, HR, CRM, Invoices and
                   # Expenses against fakes, and every API response against openapi.json
npm run openapi    # writes openapi.json after an API change; a test fails while it is out of date
npm run dev        # the pages, with the API on :8080
npm start          # the API on :8080, with TIME_CONFIG=config/time.yaml TIME_DB=./data/time.db
docker build -t time:dev . && e2e/run.sh   # the image with stub HR, CRM, Invoices and Expenses
```

The tests run against fakes: HR, CRM, Invoices and Expenses are `server/fakes.ts`, which answer and check
requests with the schemas in `server/siblings.json`, copied from those products' `openapi.json` as they are now.

## Licence

AGPL-3.0 (ADR 0008).
