import fs from "fs";
import os from "os";
import path from "path";

import { scanOutputExcludes } from "../../../src/output/scan-output-excludes";

function withTemporaryRepository(populate: (writeRepositoryFile: (relativePath: string, content: string) => void) => void, check: (repositoryRoot: string) => void): void {
  const repositoryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dp-old-output-"));
  try {
    populate((relativePath, content) => {
      fs.mkdirSync(path.dirname(path.join(repositoryRoot, relativePath)), { recursive: true });
      fs.writeFileSync(path.join(repositoryRoot, relativePath), content, "utf8");
    });
    check(repositoryRoot);
  } finally {
    fs.rmSync(repositoryRoot, { recursive: true, force: true });
  }
}

describe("scanOutputExcludes", () => {
  it("excludes the default .dataparade folder inside the scanned repo", () => {
    expect(scanOutputExcludes("/repo", "/repo/.dataparade/dataflow.json")).toEqual([".dataparade/**"]);
    expect(scanOutputExcludes("/repo", "/repo/out/kb/dataflow.json")).toEqual(["out/kb/**"]);
  });

  it("excludes the scan's own outputs when writing to the repo root", () => {
    const globs = scanOutputExcludes("/repo", "/repo/dataflow.json");
    expect(globs).toEqual(
      expect.arrayContaining(["dataflow.json", "facts.json", "threat-model.json", "threat-model.unreadable.json", "data-items/**", "graphify.json", "answers.json", "briefs/**", "evidence/**"]),
    );
    // Output of CLI 0.0.26 and earlier is still kept out of a rescan.
    expect(globs).toEqual(expect.arrayContaining(["ocsf-discoveries/**", "graphify-out/**", "dataparade-graph.json"]));
  });

  it("adds nothing when the output is outside the repo", () => {
    expect(scanOutputExcludes("/repo", "/tmp/kb/dataflow.json")).toEqual([]);
  });

  it("excludes old output that an earlier scan left at the repo root when writing to .dataparade (DATAP-781)", () => {
    withTemporaryRepository(
      (writeRepositoryFile) => {
        writeRepositoryFile("dataparade.json", "{}");
        writeRepositoryFile("ocsf-discoveries/record.json", "{}");
        writeRepositoryFile("src/app.ts", "export {};");
      },
      (repositoryRoot) => {
        const globs = scanOutputExcludes(repositoryRoot, path.join(repositoryRoot, ".dataparade", "dataflow.json"));
        expect(globs).toEqual(expect.arrayContaining([".dataparade/**", "dataparade.json", "ocsf-discoveries/**"]));
        expect(globs.some((glob) => glob.startsWith("src"))).toBe(false);
      },
    );
  });

  it("excludes an earlier knowledge base, a CLI 0.0.26 output folder and an export ocsf folder anywhere in the repo", () => {
    withTemporaryRepository(
      (writeRepositoryFile) => {
        writeRepositoryFile("old-scan/dataflow.json", "{}");
        writeRepositoryFile("old-scan/facts.json", "{}");
        writeRepositoryFile("tools/report/dataparade-graph.json", "{}");
        writeRepositoryFile("exports/ocsf/component_1.json", '{\n  "class_name": "Architecture Discovery",\n  "class_uid": 5099\n}');
        writeRepositoryFile("fixtures/users.json", '[{"phone_number": "555"}]');
        writeRepositoryFile("api/dataflow.json", '{"note": "a source file that happens to share the name"}');
      },
      (repositoryRoot) => {
        const globs = scanOutputExcludes(repositoryRoot, path.join(repositoryRoot, ".dataparade", "dataflow.json"));
        expect(globs).toEqual(expect.arrayContaining(["old-scan/**", "tools/report/**", "exports/ocsf/**"]));
        expect(globs).not.toContain("fixtures/**");
        expect(globs).not.toContain("api/**");
      },
    );
  });
});
