/** Reads and writes .dataparade/threat-model.json (DATAP-920). */
import fs from "fs";
import path from "path";

import type { OutputLayout } from "../facts/layout";
import { threatModelFileSchema, type ThreatModelFile } from "./schema";

export class ThreatModelError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ThreatModelError";
  }
}

export type PreviousThreatModelReadResult =
  | { outcome: "absent" }
  | { outcome: "read"; threatModel: ThreatModelFile }
  | { outcome: "unreadable"; reason: string; unreadableCopyPath?: string };

function keepUnreadableCopy(layout: OutputLayout): string | undefined {
  try {
    fs.copyFileSync(layout.threatModelPath, layout.threatModelUnreadableCopyPath);
    return layout.threatModelUnreadableCopyPath;
  } catch {
    return undefined;
  }
}

function describeUnreadableFile(layout: OutputLayout, reason: string): PreviousThreatModelReadResult {
  const unreadableCopyPath = keepUnreadableCopy(layout);
  return unreadableCopyPath ? { outcome: "unreadable", reason, unreadableCopyPath } : { outcome: "unreadable", reason };
}

export function readPreviousThreatModelForCarryForward(layout: OutputLayout): PreviousThreatModelReadResult {
  if (!fs.existsSync(layout.threatModelPath)) return { outcome: "absent" };

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(fs.readFileSync(layout.threatModelPath, "utf8"));
  } catch (error) {
    return describeUnreadableFile(layout, error instanceof Error ? error.message : String(error));
  }

  const schemaResult = threatModelFileSchema.safeParse(parsedJson);
  if (!schemaResult.success) {
    const firstIssue = schemaResult.error.issues[0];
    const reason = firstIssue ? `${firstIssue.path.join(".") || "(root)"}: ${firstIssue.message}` : "does not match the threat model schema";
    return describeUnreadableFile(layout, reason);
  }
  return { outcome: "read", threatModel: schemaResult.data };
}

export function writeThreatModel(layout: OutputLayout, threatModel: ThreatModelFile): void {
  threatModelFileSchema.parse(threatModel);
  fs.mkdirSync(path.dirname(layout.threatModelPath), { recursive: true });
  fs.writeFileSync(layout.threatModelPath, `${JSON.stringify(threatModel, null, 2)}\n`, "utf8");
}

export function readThreatModel(layout: OutputLayout): ThreatModelFile {
  if (!fs.existsSync(layout.threatModelPath)) {
    throw new ThreatModelError(
      "NO_THREAT_MODEL",
      `No threat-model.json in ${layout.dir}. Scan first: dataparade scan <repo> -o ${layout.dataflowPath}`,
    );
  }
  return threatModelFileSchema.parse(JSON.parse(fs.readFileSync(layout.threatModelPath, "utf8")));
}
