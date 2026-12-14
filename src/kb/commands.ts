import { DEFAULT_OUTPUT_DIRNAME } from "../facts/layout";
import { migrateAnswerFingerprints } from "./answer-fingerprint";
import { writeKbBrief } from "./brief";
import { booleanArg, defineKbCommand, stringArg, type KbCommandSpec } from "./command-spec";
import { KbError, resolveKbPaths } from "./kb-store";
import { landInterviewAnswer, landReviewAnswer } from "./land";
import { buildKbCommandManifest } from "./manifest";
import { migrateInterviewRecords } from "./migrate";
import { pushKbDiagram, writeKbDiagram } from "./project-diagram";

const DEFAULT_KB_DIR = DEFAULT_OUTPUT_DIRNAME;

const brief = defineKbCommand({
  path: ["brief"],
  description: "Snapshot the KB as a brief: what is known, and the open interview questions in asking order",
  readOnly: false,
  args: {
    kb: stringArg({ placeholder: "dir", description: "Knowledge base directory (where scan wrote dataflow.json)", default: DEFAULT_KB_DIR }),
    all: booleanArg("Include already-answered questions in the printed list"),
  },
  run(args) {
    const written = writeKbBrief(resolveKbPaths(args.kb));
    const questions = written.brief.questions.filter((q) => args.all || q.status === "unknown");
    return {
      ok: true,
      brief_sha: written.sha,
      brief_path: written.path,
      open_questions: written.brief.questions.filter((q) => q.status === "unknown").length,
      answered: written.brief.questions.filter((q) => q.status === "answered").length,
      orphaned_answers: written.orphanCount,
      questions,
    };
  },
});

const land = defineKbCommand({
  path: ["land"],
  description: "Land one confirmed answer in answers.json: an interview answer, or a reviewer's set/remove of a Fact",
  readOnly: false,
  args: {
    source: stringArg({ placeholder: "source", description: "interview (default) or review", default: "interview" }),
    brief: stringArg({ placeholder: "sha", description: "interview: brief_sha the question was asked from (from 'kb brief')" }),
    target: stringArg({ placeholder: "id", description: "The Fact asked about: its id from the brief or facts.json, or dp:a0/system", required: true }),
    slot: stringArg({ placeholder: "slot", description: "interview: in_scope | actor_kind | data_categories | purpose" }),
    action: stringArg({ placeholder: "action", description: "review: set (default) or remove", default: "set" }),
    property: stringArg({ placeholder: "name", description: "review set: the property to override" }),
    value: stringArg({ placeholder: "value", description: "The value (interview data_categories: comma list or JSON array)" }),
    reviewer: stringArg({ placeholder: "email", description: "The developer who confirmed this answer", required: true }),
    evidence: stringArg({
      placeholder: "path",
      description: "interview: unedited transcript (relative to the KB dir, or absolute); review: a note or path",
    }),
    "skill-sha": stringArg({ placeholder: "sha", description: "interview: full SHA of the interview skill (e.g. git hash-object SKILL.md)" }),
    kb: stringArg({ placeholder: "dir", description: "Knowledge base directory", default: DEFAULT_KB_DIR }),
    "dry-run": booleanArg("Validate without writing"),
  },
  run(args) {
    const paths = resolveKbPaths(args.kb);
    if (args.source === "review") {
      if (args.action !== "set" && args.action !== "remove") {
        throw new KbError("BAD_ANSWER", `--action must be set or remove; got '${args.action}'.`);
      }
      return {
        ok: true,
        ...landReviewAnswer(paths, {
          target: args.target,
          action: args.action,
          property: args.property ?? args.slot,
          value: args.value,
          reviewer: args.reviewer,
          evidence: args.evidence,
          dryRun: args["dry-run"],
        }),
      };
    }
    if (args.source !== "interview") {
      throw new KbError("BAD_ANSWER", `--source must be interview or review; got '${args.source}'.`);
    }
    for (const [flag, value] of [
      ["--brief", args.brief],
      ["--slot", args.slot],
      ["--value", args.value],
      ["--evidence", args.evidence],
      ["--skill-sha", args["skill-sha"]],
    ] as const) {
      if (!value) throw new KbError("BAD_ANSWER", `${flag} is required for an interview answer.`);
    }
    return {
      ok: true,
      ...landInterviewAnswer(paths, {
        briefSha: args.brief as string,
        target: args.target,
        slot: args.slot as string,
        value: args.value as string,
        reviewer: args.reviewer,
        evidence: args.evidence as string,
        skillSha: args["skill-sha"] as string,
        dryRun: args["dry-run"],
      }),
    };
  },
});

const migrate = defineKbCommand({
  path: ["migrate"],
  description:
    "Convert interview records from an old ocsf-discoveries/ folder (CLI 0.0.26 and earlier) into answers.json, or with --fingerprints give old answers an identity key and fingerprint",
  readOnly: false,
  args: {
    kb: stringArg({ placeholder: "dir", description: "Knowledge base directory", default: DEFAULT_KB_DIR }),
    from: stringArg({ placeholder: "dir", description: "Old OCSF folder (default: <kb>/ocsf-discoveries)" }),
    fingerprints: booleanArg("Add identity keys and fingerprints to answers that have none (from the cited brief and the current scan)"),
    "dry-run": booleanArg("Count what would be migrated without writing"),
  },
  run(args) {
    if (args.fingerprints) {
      return { ok: true, ...migrateAnswerFingerprints(resolveKbPaths(args.kb), { dryRun: args["dry-run"] }) };
    }
    return { ok: true, ...migrateInterviewRecords(resolveKbPaths(args.kb), { from: args.from, dryRun: args["dry-run"] }) };
  },
});

const project = defineKbCommand({
  path: ["project"],
  description: "Project the KB into diagram.json for the viewer, optionally pushing it to open tabs",
  readOnly: false,
  args: {
    kb: stringArg({ placeholder: "dir", description: "Knowledge base directory", default: DEFAULT_KB_DIR }),
    "project-name": stringArg({ placeholder: "name", description: "System label (default: projectName from the scan)" }),
    push: booleanArg("Send the diagram to the running viewer (diagram bridge)"),
    host: stringArg({ placeholder: "url", description: "Viewer origin for --push", default: "http://localhost:3001" }),
  },
  async run(args) {
    const projected = writeKbDiagram(resolveKbPaths(args.kb), { projectName: args["project-name"] });
    const pushed = args.push ? await pushKbDiagram(projected.wrapper, args.host) : null;
    return {
      ok: pushed ? pushed.ok : true,
      diagram_path: projected.path,
      nodes: projected.wrapper.graph.nodes.length,
      edges: projected.wrapper.graph.edges.length,
      ...projected.wrapper.metadata,
      ...(pushed ? { push: pushed } : {}),
    };
  },
});

const commands = defineKbCommand({
  path: ["commands"],
  description: "List every kb command with its arguments as JSON Schema (the command manifest), for agents and MCP hosts",
  readOnly: true,
  args: {},
  run() {
    return { ok: true, ...buildKbCommandManifest(KB_COMMANDS) };
  },
});

/** Every kb command. Add a command here and it is on the CLI, in the manifest and behind `callKbTool`. */
export const KB_COMMANDS: readonly KbCommandSpec[] = [brief, land, migrate, project, commands];
