import type {
  Customer,
  Order,
  ToolErrorCode,
  ToolName,
  ToolSideEffect,
  Workspace,
} from "./types";
import { money } from "./text";

/**
 * The tool layer. Every side effect an agent can have on the workspace goes
 * through ToolRuntime.call, which gives us four things for free:
 *   - validation errors as structured codes (NOT_FOUND / VALIDATION / CONFLICT ...),
 *   - idempotency keys, so a retried or replayed write never happens twice,
 *   - timing + attempt counts for the trace,
 *   - a single place to audit what the agents actually did.
 */

export const TOOL_SIDE_EFFECTS: Record<ToolName, ToolSideEffect> = {
  find_customer: "read",
  list_orders: "read",
  get_order: "read",
  search_policy: "read",
  quote_refund: "read",
  issue_refund: "write",
  apply_goodwill: "write",
  cancel_order: "write",
  update_address: "write",
  create_replacement: "write",
  send_reply: "write",
};

export const WRITE_TOOLS: ToolName[] = [
  "issue_refund",
  "apply_goodwill",
  "cancel_order",
  "update_address",
  "create_replacement",
  "send_reply",
];

export interface ToolOutcome {
  ok: boolean;
  result?: unknown;
  error?: { code: ToolErrorCode; message: string };
  durationMs: number;
  attempts: number;
  idempotencyKey?: string;
  replayed?: boolean;
}

class ToolFailure extends Error {
  constructor(
    public code: ToolErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function fail(code: ToolErrorCode, message: string): never {
  throw new ToolFailure(code, message);
}

function str(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) fail("VALIDATION", `"${key}" must be a non-empty string`);
  return v.trim();
}

function optionalStr(args: Record<string, unknown>, key: string): string | null {
  const v = args[key];
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string") fail("VALIDATION", `"${key}" must be a string`);
  return v.trim();
}

function int(args: Record<string, unknown>, key: string): number {
  const v = args[key];
  if (typeof v !== "number" || !Number.isFinite(v) || !Number.isInteger(v)) {
    fail("VALIDATION", `"${key}" must be an integer`);
  }
  return v;
}

export class ToolRuntime {
  private ledger = new Map<string, unknown>();
  private counter = 0;

  constructor(
    public workspace: Workspace,
    private nowIso: () => string,
    private newId: (prefix: string) => string,
  ) {}

  private order(args: Record<string, unknown>): Order {
    const id = str(args, "orderId");
    const found = this.workspace.orders.find((o) => o.id === id);
    if (!found) fail("NOT_FOUND", `Order ${id} does not exist`);
    return found;
  }

  private customer(args: Record<string, unknown>): Customer {
    const id = str(args, "customerId");
    const found = this.workspace.customers.find((c) => c.id === id);
    if (!found) fail("NOT_FOUND", `Customer ${id} does not exist`);
    return found;
  }

  private run(tool: ToolName, args: Record<string, unknown>): unknown {
    switch (tool) {
      case "find_customer": {
        const email = str(args, "email").toLowerCase();
        const found = this.workspace.customers.find((c) => c.email.toLowerCase() === email);
        if (!found) fail("NOT_FOUND", `No customer with email ${email}`);
        return { ...found };
      }
      case "list_orders": {
        const cid = str(args, "customerId");
        return this.workspace.orders
          .filter((o) => o.customerId === cid)
          .sort((a, b) => b.placedAt.localeCompare(a.placedAt))
          .map((o) => ({ ...o, items: o.items.map((i) => ({ ...i })) }));
      }
      case "get_order": {
        const o = this.order(args);
        return { ...o, items: o.items.map((i) => ({ ...i })) };
      }
      case "quote_refund": {
        const o = this.order(args);
        const skus = Array.isArray(args.skus) ? (args.skus as unknown[]).map(String) : null;
        const chosen = skus && skus.length ? o.items.filter((i) => skus.includes(i.sku)) : o.items;
        if (skus && skus.length && chosen.length !== new Set(skus).size) {
          fail("VALIDATION", "One or more SKUs are not part of this order");
        }
        const breakdown = chosen.map((i) => ({
          sku: i.sku,
          label: `${i.name} \u00d7 ${i.qty}`,
          cents: i.unitPriceCents * i.qty,
          finalSale: !!i.finalSale,
        }));
        const itemTotalCents = breakdown.reduce((s, b) => s + b.cents, 0);
        const includeShipping = args.includeShipping === true;
        const shippingCents = includeShipping ? o.shippingCents : 0;
        const amountCents = itemTotalCents + shippingCents;
        const remainingCents = o.totalCents - o.refundedCents;
        if (amountCents > remainingCents) {
          fail(
            "CONFLICT",
            `Quoted ${money(amountCents)} exceeds the ${money(remainingCents)} still refundable on ${o.id}`,
          );
        }
        return { orderId: o.id, amountCents, itemTotalCents, shippingCents, breakdown, remainingCents };
      }
      case "issue_refund": {
        const o = this.order(args);
        const amount = int(args, "amountCents");
        const reason = optionalStr(args, "reason") ?? "Customer refund";
        if (amount <= 0) fail("VALIDATION", "Refund amount must be positive");
        if (o.status === "processing") fail("VALIDATION", "Processing orders are refunded by cancelling them");
        if (o.status === "cancelled") fail("CONFLICT", `Order ${o.id} is already cancelled`);
        const remaining = o.totalCents - o.refundedCents;
        if (remaining <= 0) fail("CONFLICT", `Order ${o.id} has already been fully refunded`);
        if (amount > remaining) fail("VALIDATION", `Refund exceeds the ${money(remaining)} still refundable`);
        const refundId = this.newId("RF");
        o.refundedCents += amount;
        o.notes = [...(o.notes ?? []), `Refund ${refundId} of ${money(amount)} issued (${reason}).`];
        return { refundId, orderId: o.id, amountCents: amount };
      }
      case "apply_goodwill": {
        const c = this.customer(args);
        const amount = int(args, "amountCents");
        const reason = optionalStr(args, "reason") ?? "Goodwill";
        if (amount <= 0) fail("VALIDATION", "Goodwill amount must be positive");
        const creditId = this.newId("GC");
        c.creditsCents = (c.creditsCents ?? 0) + amount;
        return { creditId, customerId: c.id, amountCents: amount, reason };
      }
      case "cancel_order": {
        const o = this.order(args);
        const reason = optionalStr(args, "reason") ?? "Customer cancellation";
        if (o.status !== "processing") {
          fail("CONFLICT", `Order ${o.id} is ${o.status} and can no longer be cancelled (POL-03 §3)`);
        }
        const refundCents = o.totalCents - o.refundedCents;
        const cancellationId = this.newId("CN");
        o.status = "cancelled";
        o.refundedCents = o.totalCents;
        o.notes = [
          ...(o.notes ?? []),
          `Cancelled by ${cancellationId}; ${money(refundCents)} refunded (${reason}).`,
        ];
        return { cancellationId, orderId: o.id, refundCents };
      }
      case "update_address": {
        const o = this.order(args);
        const address = str(args, "address");
        if (address.length < 10 || !/\d/.test(address)) {
          fail("VALIDATION", "Address looks incomplete; needs a street number and city");
        }
        if (o.status !== "processing") {
          fail("CONFLICT", `Order ${o.id} is ${o.status}; address changes are only possible while processing`);
        }
        const previous = o.address;
        o.address = address;
        o.notes = [...(o.notes ?? []), `Address changed from "${previous}" to "${address}".`];
        return { orderId: o.id, address, previousAddress: previous };
      }
      case "create_replacement": {
        const o = this.order(args);
        const reason = optionalStr(args, "reason") ?? "Replacement";
        if (o.status !== "delivered" && o.status !== "shipped") {
          fail("CONFLICT", `Order ${o.id} is ${o.status}; cannot create a replacement for it`);
        }
        const existing = this.workspace.orders.find((x) => x.replacementFor === o.id);
        if (existing) fail("CONFLICT", `A replacement (${existing.id}) already exists for ${o.id}`);
        const replacement: Order = {
          id: this.newId("ORD"),
          customerId: o.customerId,
          placedAt: this.nowIso(),
          status: "processing",
          items: o.items.map((i) => ({ ...i })),
          shippingCents: 0,
          totalCents: 0,
          refundedCents: 0,
          address: o.address,
          replacementFor: o.id,
          notes: [`Free replacement for ${o.id}: ${reason}.`],
        };
        this.workspace.orders.push(replacement);
        o.notes = [...(o.notes ?? []), `Replacement ${replacement.id} created (${reason}).`];
        return { replacementOrderId: replacement.id, forOrderId: o.id, items: replacement.items };
      }
      case "send_reply": {
        const ticketId = str(args, "ticketId");
        const body = str(args, "body");
        const ticket = this.workspace.tickets.find((t) => t.id === ticketId);
        if (!ticket) fail("NOT_FOUND", `Ticket ${ticketId} does not exist`);
        if (body.length > 4000) fail("VALIDATION", "Reply is too long");
        const id = this.newId("MSG");
        ticket.messages.push({ role: "agent", at: this.nowIso(), body });
        return { ticketId, messageId: id };
      }
      case "search_policy":
        fail("INTERNAL", "search_policy is executed by the LibrarianAgent, not the tool runtime");
      // eslint-disable-next-line no-fallthrough
      default:
        fail("VALIDATION", `Unknown tool ${String(tool)}`);
    }
  }

  call(tool: ToolName, args: Record<string, unknown>, opts: { idempotencyKey?: string } = {}): ToolOutcome {
    const started = performance.now();
    const key = opts.idempotencyKey;
    if (key && this.ledger.has(key)) {
      return {
        ok: true,
        result: this.ledger.get(key),
        durationMs: 0,
        attempts: 1,
        idempotencyKey: key,
        replayed: true,
      };
    }
    try {
      this.counter += 1;
      const result = this.run(tool, args);
      if (key) this.ledger.set(key, result);
      return {
        ok: true,
        result,
        durationMs: Math.max(1, Math.round(performance.now() - started)),
        attempts: 1,
        idempotencyKey: key,
      };
    } catch (err) {
      if (err instanceof ToolFailure) {
        return {
          ok: false,
          error: { code: err.code, message: err.message },
          durationMs: Math.max(1, Math.round(performance.now() - started)),
          attempts: 1,
          idempotencyKey: key,
        };
      }
      return {
        ok: false,
        error: { code: "INTERNAL", message: err instanceof Error ? err.message : String(err) },
        durationMs: Math.max(1, Math.round(performance.now() - started)),
        attempts: 1,
        idempotencyKey: key,
      };
    }
  }

  /** Number of calls made, handy for diagnostics. */
  get calls(): number {
    return this.counter;
  }
}
