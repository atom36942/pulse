# Pulse

An open-source task tracker for small teams: Kanban board, table, dashboard, calendar, comments with Markdown, CSV export and user management, in one page.

Pulse is built on [Electron](https://github.com/atom36942/electron), a Postgres-first server. This repo holds no code: three JSON files, its tests and one page.

| | |
|---|---|
| **Tables** | `task`, `task_comment` (a task's comments go with it when it is deleted) |
| **API** | none of its own: every call is one of Electron's routes |
| **Page** | `static/pulse/`, served at `/page/pulse` |
| **Users** | role 2; a user can be given permissions to edit anyone's task and to manage users |

## What is in the repo

| File | What it holds |
|---|---|
| `schema.json` | the two tables and their indexes |
| `api.json` | only the `access` key of Electron's routes that reach those tables, and which `users` columns are shown; no route is added |
| `settings.json` | every setting but the secrets: proxy, root page, timezone, the words for status, priority and role |
| `tests.json` | `electron test`: tasks, comments, who may change a task |
| `static/pulse/` | the page |
| `Dockerfile` | installs Electron at a fixed version and copies the files above |
| `docs/pulse.md` | the business rules, screens and routes |

## Run it locally

You need Postgres and Electron at the version the `Dockerfile` names:

```bash
cargo install --git https://github.com/atom36942/electron --tag v2.0.0 electron
```

Write a `.env` with the three secrets (`electron guide settings`): `config_postgres_url` pointing at an empty database, `config_token_secret_key` and `config_root_user_password`. Then see what Electron will create, and start it:

```bash
electron schema-plan
```

```bash
electron
```

Open `http://localhost:3000/page/pulse` (set `PORT` for another port). The page signs in role 2 users only: create the first one as `admin` (password `config_root_user_password`) with Electron's `POST /admin/user-create`, and give it the user permissions (`/admin/user-permission-update`, `electron guide users`). From then on it adds the team under **More → Users**.

## Test

```bash
electron test
```

It runs `tests.json` on a database it creates and drops, so point `.env` at a local Postgres.

## Run it with Docker

```bash
docker build -t pulse .
```

```bash
docker run -p 8000:8000 -e PORT=8000 -e config_postgres_url=... -e config_token_secret_key=... -e config_root_user_password=... pulse
```

The image has no `.env`: the host passes the three secrets as environment variables.

## Upgrade Electron

Change `ELECTRON_VERSION` in the `Dockerfile` and read that release's notes for what a project must change.

## License

MIT: see [LICENSE](LICENSE).
