import { z } from "zod";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import type { ProviderRole } from "@/lib/order-slots";
import { parseBody } from "@/lib/validation";
import { assignProvider } from "@/server/services/order-dispatch";
import { orderFailure } from "../../order-failure";
import { slotSchema } from "../../slot";

type Ctx = { params: Promise<{ id: string }> };

const ROLE_OF = {
  doctor: "DOCTOR",
  nurse: "NURSE",
  driver: "DRIVER",
  lab: "LAB",
  pharmacy: "PHARMACY",
  radiology: "RADIOLOGY",
} as const satisfies Record<string, ProviderRole>;

const assignOrderSchema = z
  .object({
    type: z.enum(["doctor", "nurse", "driver", "lab", "pharmacy", "radiology"], { message: "نوع غير صالح" }),
    partnerId: z.string({ message: "معرف الشريك مطلوب" }).trim().min(1, { message: "معرف الشريك مطلوب" }),
    /** «نعم، أعرف أنه لا يقدّم هذه الخدمة أو ليس في محافظة المريض». */
    confirmMismatch: z.boolean().optional(),
    /** The time agreed with the patient, for a consultation that had none. */
    slot: slotSchema.optional(),
  })
  .strict();

// POST /api/orders/[id]/assign — مركز توزيع المهام (req L324-382).
export const POST = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const { type, partnerId, confirmMismatch, slot } = await parseBody(req, assignOrderSchema);
  try {
    const result = await assignProvider({
      orderId: id,
      role: ROLE_OF[type],
      partnerId,
      actorId: identity.userId,
      confirmMismatch,
      slot,
    });
    return ok(result, { requestId });
  } catch (error) {
    return orderFailure(error, requestId);
  }
});

export { assignOrderSchema };
