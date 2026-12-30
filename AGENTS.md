# AGENTS.md — `next-train`

Guidelines for AI coding agents working on this repository. Keep these rules strictly followed on every task.

## 1. Language & Communication

* **English only in the repository:** All code, comments, variable names, documentation, commit messages, PR titles, and issues must be written in **English**.

## 2. Git & Commit Conventions

* Use **Conventional Commits** (`feat:`, `fix:`, `test:`, `refactor:`, `docs:`, `chore:`, etc.).
* Always write a **meaningful description** explaining *what* changed and *why* when relevant. Avoid vague messages like `fix: stuff` or `chore: update`.
  * Good: `feat(edge): add CORS headers and OPTIONS handler for web client`
  * Good: `fix(watch): omit separator when platform is null`
  * Bad: `fix: bug`

## 3. Project Scope & Architecture

* Always treat `SPEC.md` as the source of truth for the functional scope and JSON contract.
* **Respect the roadmap:** Do not implement v2 (GPS) or v3 (secondary lines like Melun buses) features while working on v1 tasks unless explicitly asked.
* **Keep the watch payload tiny:** All PRIM API calls, filtering, and time calculations belong in the Supabase Edge Function (`transilien-next`), never on the Garmin watch.
* **Never commit secrets:** Store `PRIM_API_KEY` and any tokens exclusively in Supabase Secrets or local untracked environment files.
* **Web client (`web/`):** Keep it zero-build vanilla HTML/CSS/JS suitable for direct Netlify deployment. Do not introduce heavy frameworks or build steps unless explicitly requested.
* **CORS:** Ensure the Supabase Edge Function always returns appropriate `Access-Control-Allow-Origin` headers and handles `OPTIONS` preflight requests.

## 4. Agent Boundaries

* Do **not** modify `AGENTS.md` or `SPEC.md` without explicit user approval.
* Keep changes minimal, focused, and easy to review.
* Prefer running available checks/tests before finishing a task, and report clearly if a check could not be run.
