import type { Customer, Intent, MemorySnapshot, Precedent, ToolName } from "./types";

/**
 * MemoryAgent — a small, inspectable precedent store.
 *
 * Approved and rejected decisions are remembered so that the Resolver stays
 * consistent over time: when a manager has recently declined the same kind of
 * action for a customer in the same tier, the next similar request is routed
 * to a human instead of being auto-approved. Every read and write is a plain
 * object in the snapshot, so the memory can be shown in the UI and reset.
 */

export function relevantPrecedents(
  memory: MemorySnapshot,
  intent: Intent,
  tier: Customer["tier"],
  action: ToolName,
): Precedent[] {
  return memory.precedents.filter((p) => p.intent === intent && p.customerTier === tier && p.action === action);
}

export function hasRejectedPrecedent(
  memory: MemorySnapshot,
  intent: Intent,
  tier: Customer["tier"],
  action: ToolName,
): Precedent | null {
  const hits = relevantPrecedents(memory, intent, tier, action).filter((p) => p.decision === "rejected");
  return hits.length ? hits[hits.length - 1] : null;
}

export function recordPrecedent(memory: MemorySnapshot, p: Omit<Precedent, "id"> & { id?: string }): Precedent {
  const precedent: Precedent = { ...p, id: p.id ?? `PR-${memory.precedents.length + 1}` };
  memory.precedents.push(precedent);
  return precedent;
}
