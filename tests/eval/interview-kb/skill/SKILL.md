---
name: dataparade-live-interview
description: Scan the codebase the developer is working in, show it as a live C4 diagram, then interview the developer about where data goes. Each confirmed answer lands in the project knowledge base as a Discovery, and the diagram updates as you go. Use when the developer wants to see, explain, or document their system's data flows during a coding session.
---

# DataParade live interview

This skill runs one loop: **scan → show → ask → confirm → land → re-project**. The knowledge base (KB) is the source of truth, and the diagram is always a projection of it. You never edit the diagram directly.

Run every command from the DataParade monorepo root, the directory with `cli/`, `frontend/` and `scripts/diagram-ctl.mjs`. Below, `<repo>` is the codebase being documented (often the same monorepo) and `<kb>` is its knowledge base, `<repo>/.dataparade`.

## Privacy: always

- Scan with `--no-ai-inference --skip-auto-upload`. The CLI's defaults send code excerpts to a model provider and upload the scan to the DataParade platform. Only drop these flags if the developer explicitly asks, after you've told them what would leave the machine.
- The KB contains code locations and personal-data findings. Don't commit `<kb>` or add it to `.gitignore` without asking the developer. If `git status` would show it, ask how they want to handle it.

## 1. Scan into the KB

Build the CLI if `cli/dist/bin/cli.js` is missing (`cli/dist` is gitignored):

```bash
pnpm --filter @dataparade/cli build
```

Then scan:

```bash
node cli/dist/bin/cli.js scan <repo> --no-ai-inference --skip-auto-upload \
  --project-name <name> -o <repo>/.dataparade/dataflow.json
```

The scan creates `<kb>` if needed, writes Discovery records to `<kb>/ocsf-discoveries/`, and excludes `<kb>` from itself. Re-scanning later replaces the scan's own records and keeps every interview answer. Ids are content-derived, so answers stay attached to the same flows.

## 2. Show it

Start the viewer if port 3001 is free (check with `lsof -nP -iTCP:3001 -sTCP:LISTEN`), and wait until it answers:

```bash
nohup pnpm --filter frontend dev > /tmp/dataparade-viewer.log 2>&1 &
for i in $(seq 1 60); do curl -sf -o /dev/null http://localhost:3001/viewer && break; sleep 2; done
```

Project the KB and push it to the viewer:

```bash
node cli/dist/bin/cli.js kb project --kb <repo>/.dataparade --push
```

Give the developer the URL, `http://localhost:3001/viewer`, plus `http://<LAN IP>:3001/viewer` if they're on another machine (`ipconfig getifaddr en0` on macOS). Then summarise in two or three sentences what the raw scan sees: the people, the external systems, and that `?` marks facts nobody has confirmed yet.

## 3. Interview loop

Before the first question, confirm the reviewer email with a yes/no question that names it, e.g. *"I'll record your answers under jo@example.com (from `git config user.email`). Is that the right email?"* Every landed answer names a human reviewer, and that is them. Only a reply that clearly answers that question counts. If it's ambiguous or about something else, ask again. Create the transcript `<kb>/evidence/<YYYY-MM-DD>-<topic>.md`.

Repeat for each question:

1. **Get the next question:**

   ```bash
   node cli/dist/bin/cli.js kb brief --kb <repo>/.dataparade
   ```

   Take `brief_sha` and the first entry in `questions`. Questions come in a sensible order: system scope, then data leaving to third parties, then people, then internal flows. Re-run `kb brief` after every landed answer, because the SHA changes. Always cite the SHA of the brief the question came from.
2. **Steer, then ask.** Run one steering command right before the question, never a batch, and say in words what is highlighted.

   | Asking about | Steer with |
   | --- | --- |
   | the system scope (`dp:a0/system`) | `node scripts/diagram-ctl.mjs navigate --level system --json` |
   | a flow (`flow_…`) | `node scripts/diagram-ctl.mjs focus --flow <flow id> --json` |
   | a person (`cmp_…`, actor) | `node scripts/diagram-ctl.mjs focus --node <cmp id> --json` |

   Use the bare id from the end of the question's `asserts` URI. At L1 a flow highlight covers the whole system→vendor edge. To point at the exact component, first run `navigate --level components --container <id>` with a container id from `diagram-ctl status`.
3. **Ask in plain language, about one flow at a time, and wait for the answer.** Don't name other flows or vendors in the same question; the developer will answer about whatever you name. Offer the allowed values when that helps:
   - `data_categories` (one or more): personal, identifiers, contact, demographic, credentials, financial, health, location, communications, commercial, other. There is no "unspecified"; use `other` when nothing fits.
   - `purpose` (one): service_provision, analytics, marketing, security, legal_obligation, research, debugging, unspecified.
   - `actor_kind` (one): person, role, persona.
   - `in_scope`: the developer's own sentence describing the system and its scope.
4. **Read back and confirm.** Map their words to values and say exactly what you'll record, e.g. *"I'll record: data going to Sendgrid = contact; purpose = service provision. Correct?"* Land only after an explicit yes. If they correct you, read back again.
5. **Write the evidence first.** Append to the transcript, verbatim: your question, their answer, your read-back and their confirmation. Never paraphrase or tidy it.
6. **Land the answer.** Run once per slot:

   ```bash
   node cli/dist/bin/cli.js kb land --kb <repo>/.dataparade \
     --brief <brief_sha> --target <flow/cmp id, or dp:a0/system> \
     --slot <data_categories|purpose|actor_kind|in_scope> --value "<value>" \
     --reviewer <developer email> --evidence evidence/<transcript>.md \
     --skill-sha $(git hash-object <path to this SKILL.md>)
   ```

   For several categories, pass a comma list: `--value "contact, identifiers"`.

   On `"ok": false`, read `code` and `error`, fix the problem (usually a value outside the allowed list) and confirm again with the developer. Never work around a refusal.
7. **Re-project and point out the change:** run `kb project --kb <repo>/.dataparade --push`, then say what's different, e.g. *"The Sendgrid line now reads 'contact · service provision', and its ? is gone."*

### What not to land

- **Guesses.** If the developer doesn't know, skip the question and note it as open. `unspecified` is for purpose only, and only when the developer says the purpose genuinely isn't known.
- **Anything the scan owns:** names, which systems talk to each other, or "these two are the same thing". If the developer says the scan is wrong about one of these, write it in the transcript as a correction for a human to apply. The CLI refuses these on purpose.
- **Answers from anyone but the developer you're talking to.** Never answer for them.

## Stop

Stop when the developer wants to, or when no open questions remain about data leaving to third parties. Finish by projecting once more and summarising what was confirmed, what's still open (`kb brief` lists it), and where the transcript is.
