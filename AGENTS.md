# Pulse agent guide

Run `electron guide` and read the topics you need: it is the rulebook for the installed Electron. After editing the JSON files, run `electron format`; `electron test` (local Postgres only) runs `tests.json`.

- Business rules, screens and routes: `docs/pulse.md`.
- Pulse has no route of its own and no SQL file: every call is one of Electron's routes. Keep it so; what is missing is asked of Electron.
- Users are role 2. A user who manages others holds permissions (route ids, named in `GET /info`): 30 and 32 edit and delete anyone's task or comment, 17 creates a user, 12, 13, 15, 16 edit a user, reset a password, deactivate and activate.
- `api.json` is `{}`: Pulse changes none of Electron's routes and adds none. Keep it so unless a screen truly needs it.
- Never start it against the production database to try something: use a throwaway local one.
