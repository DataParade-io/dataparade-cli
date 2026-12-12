/**
 * Rule provenance in the knowledge base (DATAP-1009). The scanner names the rules behind each
 * fact in `producedByRules` and lists each rule once in `scanResult.rules`. The CLI copies both:
 * the ids onto the Facts it writes, and the rules those Facts name into a catalog, so an id in
 * facts.json or a data item file always resolves in the same file.
 */
import { describeRule, type ScanRuleRef } from "@dataparade/scanner";

import type { RuleRef } from "./schema";

/** Resolves rule ids, and records the ones a written Fact names. */
export class RuleCatalogBuilder {
  private readonly known = new Map<string, RuleRef>();
  private readonly used = new Set<string>();

  constructor(rules: readonly ScanRuleRef[] | undefined) {
    for (const rule of rules ?? []) {
      this.known.set(rule.id, { id: rule.id, reason: rule.reason, pack: rule.pack, packVersion: rule.packVersion });
    }
  }

  private resolve(id: string): RuleRef | undefined {
    const known = this.known.get(id);
    if (known) return known;
    const described = describeRule(id);
    if (!described) return undefined;
    const ref = { id: described.id, reason: described.reason, pack: described.pack, packVersion: described.packVersion };
    this.known.set(id, ref);
    return ref;
  }

  /**
   * `{ producedByRules }` for the Fact, sorted and without duplicates, or `{}` when it has none.
   * An id that resolves to no rule is left out, so every written id resolves. Merging more than
   * one source (a data item and its occurrences) is the caller's job: pass the union.
   */
  field(ids: readonly string[] | undefined): { producedByRules?: string[] } {
    const kept = [...new Set(ids ?? [])].filter((id) => this.resolve(id) !== undefined).sort();
    for (const id of kept) this.used.add(id);
    return kept.length > 0 ? { producedByRules: kept } : {};
  }

  /** The rules that written Facts name, once each, sorted by id. */
  catalog(): RuleRef[] {
    return [...this.used].sort().map((id) => this.known.get(id) as RuleRef);
  }

  /** The catalog of the given ids only (a data item file lists just its own rules). */
  catalogFor(ids: Iterable<string>): RuleRef[] {
    return [...new Set(ids)].filter((id) => this.used.has(id)).sort().map((id) => this.known.get(id) as RuleRef);
  }
}
