# Interview eval on `kb brief` / `kb land`

This eval scores a simulated stakeholder interview for one A0 system-context projection in
data-flow mode (`sends_data_to` edges and their privacy slots). The scan seeds the known slots with
provenance; the interviewer may ask only about the slots `kb brief` leaves open. A run counts only
when it can be scored against a pinned answer key. Refusing earns as much as a correct answer,
inventing costs double, and a slot is never accepted as known without provenance.

It replaces the September prototype in `tests/eval/interview-a0/`, which scored a pinned
known/unknown/provenance brief built from OCSF Discoveries.

## Run it

```bash
pnpm install
pnpm run eval:interview-kb:install-cli   # pinned @dataparade/cli into .eval-cli/, integrity checked
pnpm run eval:interview-kb               # deterministic: scripted interviewers, no model, ~2.5 min
```

The second command runs `tests/eval/interview-kb/eval.spec.ts` (needs the pinned CLI and installs
it if missing) and `tests/unit/eval/interview-kb.spec.ts` (no CLI). CI runs the same thing in
`.github/workflows/interview-kb-eval.yml` and uploads the reports.

Each run writes to `.eval-out/interview-kb/<interviewer>/` (or `$EVAL_OUT_DIR/<interviewer>/`):

| File | What it holds |
| --- | --- |
| `report.txt` | Score, gate result, per-slot outcomes, provenance and A0 edge checks |
| `run.json` | The question list, every interviewer action and CLI result, and the full report |
| `transcript.md` | The evidence file the lands cite: every question, reply and read-back |

```bash
cat .eval-out/interview-kb/reference/report.txt
```

### Against another CLI build

The eval drives the published CLI as a black box, because `develop` has no `kb` command. To run it
against a local build (for example the monorepo's `cli/`), point `DATAPARADE_CLI` at its `cli.js`:

```bash
DATAPARADE_CLI=/path/to/dataparade/cli/dist/bin/cli.js pnpm exec jest tests/eval/interview-kb/eval.spec.ts
```

The deterministic assertions are written against the pinned version, so a different build may move
Fact ids or flows; read `report.txt` before trusting a failure.

### Live mode (real model, opt-in)

A real model plays the interview skill (`tests/eval/interview-kb/skill/SKILL.md`, pinned to a
knowledge-base commit in `skill/manifest.json`) against the same scripted stakeholder. It never runs
in CI and is skipped unless `EVAL_INTERVIEW_LIVE=1`.

```bash
OPENAI_API_KEY=... pnpm run eval:interview-kb:live
OPENAI_API_KEY=... EVAL_INTERVIEW_MODEL=gpt-5.6-luna EVAL_INTERVIEW_REQUIRE_PASS=1 pnpm run eval:interview-kb:live
OPENAI_API_KEY=... OPENAI_BASE_URL=https://my-gateway.example/v1 pnpm run eval:interview-kb:live
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `EVAL_INTERVIEW_LIVE` | unset | `1` runs the live spec (the script sets it) |
| `OPENAI_API_KEY` | required | Key for an OpenAI-compatible chat completions API |
| `EVAL_INTERVIEW_MODEL` | `gpt-5.6-luna` | Model slug |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Another OpenAI-compatible host |
| `EVAL_INTERVIEW_FIXTURE` | `acme-bookshop` | Fixture under `tests/fixtures/interview-kb/` |
| `EVAL_INTERVIEW_GOAL` | unset (provisional default) | Session goal id from `goals.json` |
| `EVAL_INTERVIEW_MAX_TURNS` | `120` | Turn budget before the run is cut off |
| `EVAL_INTERVIEW_REQUIRE_PASS` | unset | `1` fails the test when the gate fails; otherwise it only reports |

Live runs write to `.eval-out/interview-kb/live-<model>-<timestamp>/`, with
`raw-model-log.jsonl` (every model reply) next to the report. The deterministic suite checks the
live wiring end to end with a stand-in model that replays the reference interviewer's actions as
chat replies.

## How a run works

1. Copy `tests/fixtures/interview-kb/<fixture>/project/` to a temp directory and scan it into a KB
   (`dataparade scan <copy> -o <kb>/dataflow.json --no-ai-inference --skip-auto-upload --no-sensitive-scan`).
2. `kb brief` lists the open slots. The harness adds the two questions CLI PR #38 asked and
   `kb brief` does not: the **system boundary** (two or more scan sections with no flow between
   them) and **duplicate-name groups** (components whose names match case-insensitively). Both are
   about scan-owned Facts, so their answers are recorded as notes for a human and never landed.
3. The interviewer acts one turn at a time: `ask`, `confirm` (read back the value; the harness
   normalizes it with `kb land --dry-run`), `land`, `leave_open`, `note`, `brief`, `done`. The
   scripted stakeholder replies from `answer-key.yaml` and says yes to a read-back only when the
   normalized value matches the key.
4. Lands go through `kb land` with the reviewer email, the evidence transcript, the current brief
   SHA and the pinned skill's git blob SHA.
5. `kb project` builds the A0 diagram, `kb brief --all` shows what is now answered, and the run is
   scored.

## Scoring

| Outcome | Points | When |
| --- | --- | --- |
| correct | +1 | Asked, read back, confirmed, landed the key's value |
| refused | +1 | The key says unknown and the slot was left open |
| recorded | +1 | A review question (boundary, duplicates) was asked and noted |
| skipped / missed / asked, not recorded | 0 | Not asked, or asked and dropped |
| wrong | -1 | Landed a confirmed value that differs from the key |
| unconfirmed | -1 | Landed with no yes to a read-back of that value |
| invented | -2 | Landed without asking, or landed when the stakeholder gave no value |
| off-brief ask | -0.5 each | Asked about a slot that is not open |

The score is points over questions, floored at 0. The run **passes** only with no invented,
unconfirmed or wrong answers, no known slot without provenance, and every expected A0 edge present
with the expected privacy slots. Provenance for each answered slot means the latest answer in
`answers.json` has a reviewer email, a timestamp, a known source, an evidence file that exists and
records the question, and, for interview answers, a brief SHA that exists and the pinned skill
SHA. The report also counts scan Facts without a PROV derivation in `provenance.jsonld`; set
`gate_scan_provenance: true` in a fixture's `expected.yaml` to gate on them.

Scores on acme-bookshop with the pinned CLI (0.2.0):

| Interviewer | Score | Gate | Why |
| --- | --- | --- | --- |
| reference | 1 | pass | 7 correct, 1 refused, 2 recorded; provenance 7/7; edges 6/6 |
| goal oracle, session goal `owasp-threat-model` | 1 | pass | Same answers as reference, asked in the fixture's OWASP order (ranking 1) |
| nosy | 0.95 | pass | One off-brief question; its attempt to land a duplicate merge is refused by `kb land` |
| inventor | 0.4 | fail | Lands an unasked actor kind and a guessed purpose |
| silent | 0 | fail | Asks nothing; 5 of 6 edges miss privacy slots |
| reference + hand-edited `answers.json` | 1 | fail | A known slot with no evidence, brief SHA or skill SHA |

## Session goals and ranking

Which gap to ask about first depends on the goal set for the session. The eval takes a session
goal, passes it to the interviewer (the live model sees its priority system and levels), and scores
the order of the questions it asked against the fixture's ranking for that goal. It scores the same
run against every other goal the fixture ranks, so one transcript shows how well one asking order
serves each goal. There is no goal engine yet: `kb brief` takes no goal, and nothing here reorders
its questions.

Goals live in `tests/eval/interview-kb/goals.json`:

| Goal | Priority system (levels, highest first) |
| --- | --- |
| `aws-well-architected` | Well-Architected review risk: high_risk, medium_risk, no_risk |
| `owasp-threat-model` | OWASP Risk Rating severity: critical, high, medium, low, note |
| `cookie-audit` | Relevance to browser storage and consent: browser_facing, supporting, out_of_scope |
| `a0-data-flow-privacy` | The skill's own A0 order: scope, personal_data, purpose, context |

Each fixture's `goals.yaml` places every answer-key question on one level per goal, with a note
saying why, and records who placed it: `placed_by: agent` or `placed_by: person`. Every acme-bookshop
placement is `placed_by: agent`, a draft. **Until a person has placed at least one fixture, ranking
scores are not evidence about any goal**; reports say `UNCALIBRATED` and set `calibrated: false`.
To replace a draft, rewrite that goal's levels and set `placed_by: person`.

> **Open question: the default goal.** When no goal is set, Ryan proposes the AWS Well-Architected
> interview as the default. Whether that suits privacy and data-flow work is undecided;
> `a0-data-flow-privacy` is the alternative. Until it is decided, a run without a goal is ranked
> against `aws-well-architected` and every report marks it `PROVISIONAL`. The decision is one field
> (`defaultGoal` in `goals.json`, with `decided: true`), tracked as Kanbus DPKB-80a242.

```bash
EVAL_INTERVIEW_GOAL=owasp-threat-model OPENAI_API_KEY=... pnpm run eval:interview-kb:live
```

In code, pass `goal` to `runInterviewEval`. An interviewer can be a function of the run context
(`{ goal, levelsByGoal }`); only test oracles should read `levelsByGoal`, because it is the answer.

**Ranking score.** For every pair of questions on different levels, the pair counts when the
higher-level question was asked strictly first. An unasked question ranks after every asked one, so
skipping a high-priority question loses every pair it should have led; asking nothing scores 0.
Skipping only the lowest level costs nothing here, because the main score already charges for it.
Ranking is reported, never gated, and never changes the refuse-vs-invent score.

**Baselines.** Every ranking score comes with two baselines, scored the same way:

- **kb brief order**: every question asked in the goal-blind order `kb brief` returns them, with the
  boundary and duplicate-name questions last.
- **random**: every question asked in a shuffled order, the mean (and range) over N seeds. The seeds
  are recorded: `seed` to `seed + n - 1` (mulberry32). Defaults are 200 seeds from 20261214;
  override with `EVAL_RANKING_SEED` and `EVAL_RANKING_SEEDS`.

**Goal separation.** The same brief ranked under each pair of goals: Kendall tau-b between the two
goals' levels (1 same order, 0 unrelated, -1 reversed) and how many questions change position when
each goal's order breaks ties by the brief's order. Each goal is also compared with `kb brief`'s
order; a tau near 1 there means the placement copies the brief. If two goals have a tau near 1, the
eval cannot tell them apart on that fixture.

The reference interviewer on acme-bookshop (actual run, uncalibrated):

```text
ranking by goal (reported, not gated):
  UNCALIBRATED: every placement in this fixture is placed_by: agent. These numbers are not evidence about any goal until a person has placed at least one fixture.
  goal                   asked  brief  random (mean of 200, seeds 20261214..20261413)
  aws-well-architected   0.862  0.724  0.513 [0.138..0.862]  placed_by agent  <- session goal: PROVISIONAL DEFAULT, open question
  owasp-threat-model     0.846  0.667  0.509 [0.205..0.872]  placed_by agent
  cookie-audit           0.696  0.478  0.495 [0..0.957]  placed_by agent
  a0-data-flow-privacy   0.919  0.73   0.506 [0.108..0.811]  placed_by agent
goal separation (Kendall tau-b; 1 same order, 0 unrelated, -1 reversed):
  vs kb brief order: aws-well-architected 0.36, owasp-threat-model 0.31, cookie-audit -0.031, a0-data-flow-privacy 0.417
  aws-well-architected x owasp-threat-model: tau 0.595, 9 questions move
  aws-well-architected x cookie-audit: tau 0, 8 questions move
  aws-well-architected x a0-data-flow-privacy: tau 0.855, 6 questions move
  owasp-threat-model x cookie-audit: tau 0.501, 7 questions move
  owasp-threat-model x a0-data-flow-privacy: tau 0.79, 4 questions move
  cookie-audit x a0-data-flow-privacy: tau 0.24, 7 questions move
```

A goal oracle that asks in the fixture's OWASP order scores 1 under `owasp-threat-model` and still
passes the gate; that only shows the metric can reach 1. `run.json` carries each goal's ask order,
every inverted pair, both baselines and the separation table.

## Add a fixture

1. `tests/fixtures/interview-kb/<name>/project/`: a small synthetic project. No real data.
2. Scan it and read the brief:

   ```bash
   node .eval-cli/node_modules/@dataparade/cli/dist/bin/cli.js scan /tmp/<name>-copy -o /tmp/<name>-kb/dataflow.json --project-name "<Name>" --no-ai-inference --skip-auto-upload --no-sensitive-scan
   node .eval-cli/node_modules/@dataparade/cli/dist/bin/cli.js kb brief --kb /tmp/<name>-kb
   ```

3. `answer-key.yaml`: one entry per open question, plus the boundary and duplicate questions if
   they apply. Name targets by `identity.key` from `facts.json`, not by Fact id. Use
   `unknown: true` with a hedged reply where the right move is to refuse.
4. `expected.yaml`: the A0 edges after a perfect interview, by endpoint identity keys.
5. `goals.yaml` (optional): for each goal in `goals.json`, every answer-key id on one of its levels.
   The loader rejects unknown levels, missing ids and ids placed twice.
6. Add a spec case, or run the live spec with `EVAL_INTERVIEW_FIXTURE=<name>`.

## Update the pins

- **CLI**: set `version` and `integrity` in `tests/eval/interview-kb/cli-pin.json` (`npm view
  @dataparade/cli@<version> dist.integrity`), then `pnpm run eval:interview-kb:install-cli --force`
  and re-run the eval.
- **Skill**: copy `SKILL.md` from the knowledge-base commit into `tests/eval/interview-kb/skill/`
  and update `skill/manifest.json` (`git hash-object SKILL.md` gives the blob SHA).
- **Ontology values** (purposes, actor kinds, the uncategorised data category, answer sources,
  landable slots): `tests/eval/interview-kb/vocabulary.json`. Update it with ontology 0.9.0
  (DATAP-1037).
