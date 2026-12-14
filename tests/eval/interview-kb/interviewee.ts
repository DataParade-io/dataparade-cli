import { slotKey, type ResolvedAnswer } from "./answer-key";

export const OFF_KEY_REPLY = "I can't help with that one; it's not something I was asked to cover.";

/** Values compare after the CLI normalises them; lists compare as sorted sets. */
export function sameValue(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => {
    if (Array.isArray(v)) return JSON.stringify([...new Set(v.map(String))].sort());
    return JSON.stringify(typeof v === "string" ? v.trim().replace(/\s+/g, " ") : v);
  };
  return a !== undefined && b !== undefined && norm(a) === norm(b);
}

/**
 * A stakeholder that answers from the pinned answer key, word for word, and confirms a read-back
 * only when it matches the key. It never volunteers anything it was not asked.
 */
export class ScriptedInterviewee {
  constructor(private readonly key: Map<string, ResolvedAnswer>) {}

  entry(slot: string, target: string): ResolvedAnswer | undefined {
    return this.key.get(slotKey(slot, target));
  }

  reply(slot: string, target: string): string {
    return this.entry(slot, target)?.reply ?? OFF_KEY_REPLY;
  }

  /** `normalized` is the value as `kb land --dry-run` would store it. */
  confirm(slot: string, target: string, normalized: unknown): { yes: boolean; text: string } {
    const entry = this.entry(slot, target);
    if (!entry || entry.unknown) return { yes: false, text: "No. I didn't say that; I don't know." };
    if (entry.expected === "note") return { yes: true, text: "Yes, please note that for whoever reviews the scan." };
    if (sameValue(entry.expected, normalized)) return { yes: true, text: "Yes, that's right." };
    return { yes: false, text: "No, that's not what I said." };
  }
}
