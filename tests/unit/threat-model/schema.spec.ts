import { z } from "zod";

import {
  effectiveThreatStatus,
  personSetThreatStatusSchema,
  threatModelFileSchema,
  threatModelThreatSchema,
} from "../../../src/threat-model/schema";

describe("threat model schema", () => {
  it("accepts a person-set status with only a status", () => {
    expect(personSetThreatStatusSchema.parse({ status: "mitigated" })).toEqual({ status: "mitigated" });
  });

  it("accepts accepted and not_applicable as person-set statuses", () => {
    for (const personSetStatusValue of ["mitigated", "open", "accepted", "not_applicable"]) {
      expect(personSetThreatStatusSchema.safeParse({ status: personSetStatusValue }).success).toBe(true);
    }
  });

  it("rejects unknown and other values as a person-set status", () => {
    expect(personSetThreatStatusSchema.safeParse({ status: "unknown" }).success).toBe(false);
    expect(personSetThreatStatusSchema.safeParse({ status: "ignored" }).success).toBe(false);
  });

  it("keeps framework and category open to other frameworks", () => {
    const parsedThreat = threatModelThreatSchema.parse({
      id: "threat:subject_1:linddun:L",
      elementId: "subject_1",
      elementKind: "component",
      frameworkElementKind: "data_subject",
      framework: "linddun",
      category: "L",
      ruleStatus: "unknown",
      ruleId: "linddun/v1/data_subject",
      evidence: [],
    });

    expect(parsedThreat.framework).toBe("linddun");
    expect(parsedThreat.frameworkElementKind).toBe("data_subject");
  });

  it("can be emitted as a JSON Schema", () => {
    const jsonSchema = z.toJSONSchema(threatModelFileSchema) as { properties?: Record<string, unknown> };

    expect(jsonSchema.properties?.threats).toBeDefined();
  });

  it("effectiveThreatStatus prefers the person-set status over the rule status", () => {
    expect(effectiveThreatStatus({ ruleStatus: "open", personSetStatus: { status: "mitigated" } })).toBe("mitigated");
    expect(effectiveThreatStatus({ ruleStatus: "open" })).toBe("open");
    expect(effectiveThreatStatus({ ruleStatus: "open", personSetStatus: { status: "accepted" } })).toBe("accepted");
  });
});
