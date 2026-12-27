import type { PolicyDoc } from "../engine/types";

/**
 * Fernway Outfitters' support policy handbook — the ground truth every agent
 * citation points at. Section ids ("POL-01 §3") are stable and are what the
 * Critic verifies against retrieved evidence.
 */
export const POLICIES: PolicyDoc[] = [
  {
    id: "POL-01",
    title: "Returns & Refunds",
    sections: [
      {
        id: "POL-01 §1",
        heading: "Standard returns",
        text: "Unused items can be returned within 30 days of delivery for a full refund of the item price. Items must be in their original packaging.",
      },
      {
        id: "POL-01 §2",
        heading: "Final sale items",
        text: "Items marked final sale are not eligible for refund or exchange, unless they arrived damaged or faulty (see POL-04).",
      },
      {
        id: "POL-01 §3",
        heading: "Refund timing and method",
        text: "Approved refunds are issued to the original payment method and usually appear within 5 to 10 business days.",
      },
      {
        id: "POL-01 §4",
        heading: "Shipping fees",
        text: "Original shipping fees are non-refundable, except when an item arrived damaged or faulty (POL-04) or the order was delayed under POL-02 §2.",
      },
      {
        id: "POL-01 §5",
        heading: "Approval limit",
        text: "Any refund above $150.00 requires manager approval before it is issued. Agents may not split a refund to avoid this limit.",
      },
      {
        id: "POL-01 §6",
        heading: "Late returns",
        text: "Returns requested more than 30 days after delivery are not eligible. See POL-06 §2 for the VIP exception.",
      },
    ],
  },
  {
    id: "POL-02",
    title: "Shipping & Delivery",
    sections: [
      {
        id: "POL-02 §1",
        heading: "Delivery estimates",
        text: "Standard shipping takes 3 to 5 business days and express shipping takes 1 to 2 business days after dispatch. Estimates are not guaranteed delivery dates.",
      },
      {
        id: "POL-02 §2",
        heading: "Delayed deliveries",
        text: "If an order is more than 2 business days past its estimated delivery date, the customer may choose a refund of the shipping fee or a free reshipment.",
      },
      {
        id: "POL-02 §3",
        heading: "Lost parcels",
        text: "If tracking has not updated for 7 days past the estimated delivery date, the parcel is treated as lost and is reshipped at no cost, or refunded if the customer prefers.",
      },
      {
        id: "POL-02 §4",
        heading: "Address accuracy",
        text: "Customers are responsible for the address they provide. Address changes are only possible while an order is processing (see POL-03 §2).",
      },
    ],
  },
  {
    id: "POL-03",
    title: "Order Changes & Cancellation",
    sections: [
      {
        id: "POL-03 §1",
        heading: "Cancel before shipment",
        text: "Orders that are still processing can be cancelled for a full refund.",
      },
      {
        id: "POL-03 §2",
        heading: "Address changes",
        text: "The delivery address can be changed only while an order is processing. Once an order has shipped, the customer must contact the carrier directly.",
      },
      {
        id: "POL-03 §3",
        heading: "After shipment",
        text: "Shipped or delivered orders cannot be cancelled. The customer can use the return process in POL-01 once the order arrives.",
      },
    ],
  },
  {
    id: "POL-04",
    title: "Damaged or Faulty Items",
    sections: [
      {
        id: "POL-04 §1",
        heading: "Report window",
        text: "Damage or faults must be reported within 14 days of delivery, with a photo of the item.",
      },
      {
        id: "POL-04 §2",
        heading: "Remedy",
        text: "For a damaged or faulty item reported in time, the customer may choose a free replacement or a full refund including the original shipping fee. Items under $40 do not need to be returned.",
      },
      {
        id: "POL-04 §3",
        heading: "After 14 days",
        text: "Faults reported more than 14 days after delivery are handled under the warranty in POL-05.",
      },
    ],
  },
  {
    id: "POL-05",
    title: "Warranty",
    sections: [
      {
        id: "POL-05 §1",
        heading: "Coverage",
        text: "Manufacturing defects are covered for 1 year from delivery. Covered items are repaired or replaced at no cost.",
      },
      {
        id: "POL-05 §2",
        heading: "Exclusions",
        text: "Normal wear and tear, accidental damage and misuse are not covered by the warranty.",
      },
    ],
  },
  {
    id: "POL-06",
    title: "Goodwill & Exceptions",
    sections: [
      {
        id: "POL-06 §1",
        heading: "Goodwill credit",
        text: "Support may offer up to $25.00 in goodwill credit to Plus or VIP members after a service failure. VIP members also receive free return shipping.",
      },
      {
        id: "POL-06 §2",
        heading: "Return-window exception",
        text: "VIP members may return eligible items up to 14 days after the 30-day return window closes. Standard and Plus members are not eligible.",
      },
      {
        id: "POL-06 §3",
        heading: "Price adjustments",
        text: "If an item drops in price within 7 days of delivery, the difference is refunded on request.",
      },
    ],
  },
  {
    id: "POL-07",
    title: "Escalation & Support Conduct",
    sections: [
      {
        id: "POL-07 §1",
        heading: "Mandatory escalation",
        text: "Legal threats, chargebacks, safety incidents, suspected fraud or abuse, and requests above an agent's approval limit must be handed to a human.",
      },
      {
        id: "POL-07 §2",
        heading: "Verification",
        text: "Before issuing a refund or changing an order, confirm that the requester's email address matches the customer on the order.",
      },
      {
        id: "POL-07 §3",
        heading: "Tone and safety",
        text: "Use clear, plain language. Never ask for full card numbers, passwords or other credentials.",
      },
      {
        id: "POL-07 §4",
        heading: "No extra promises",
        text: "Agents must not promise compensation that is not described in this policy.",
      },
    ],
  },
  {
    id: "POL-08",
    title: "Product Care & Sizing",
    sections: [
      {
        id: "POL-08 §1",
        heading: "Materials and care",
        text: "Trailhead packs are made from recycled 420D ripstop nylon: spot clean with mild soap and air dry, do not machine wash. Merino garments should be washed cold on a gentle cycle and laid flat to dry.",
      },
      {
        id: "POL-08 §2",
        heading: "Sizing",
        text: "Sizing runs true to size. If you are between sizes on the Cascade Rain Shell, size up so it fits over a mid-layer. Footwear runs half a size small.",
      },
      {
        id: "POL-08 §3",
        heading: "Stock and restocks",
        text: "Out-of-stock items are restocked every 2 to 3 weeks. The Drift Merino Tee is currently in stock in all sizes; the Basecamp Tent 2P is back in stock in early January.",
      },
      {
        id: "POL-08 §4",
        heading: "Weatherproofing",
        text: "The Cascade Rain Shell is fully waterproof with taped seams. The Ridge Runner Cap is water-resistant only.",
      },
    ],
  },
];

export const POLICY_BY_ID: Record<string, string> = Object.fromEntries(
  POLICIES.flatMap((doc) => doc.sections.map((s) => [s.id, s.text])),
);
