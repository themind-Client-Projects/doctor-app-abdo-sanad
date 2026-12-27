import { z } from "zod";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { createDeliveryOrder, deliveryDefaults } from "@/server/services/prescription-flow";
import { flowResponse } from "../../_lib/flow-response";

type Ctx = { params: Promise<{ id: string }> };

// Somebody drives there and calls on arrival, so none of the three may be left out.
const schema = z
  .object({
    patientPhone: z.string({ message: "رقم الهاتف مطلوب" }).trim().min(6, { message: "رقم الهاتف مطلوب" }).max(32),
    governorateId: z.string({ message: "المحافظة مطلوبة" }).trim().min(1, { message: "المحافظة مطلوبة" }),
    area: z.string().trim().max(120).optional(),
    address: z.string({ message: "العنوان مطلوب" }).trim().min(3, { message: "العنوان مطلوب" }).max(240),
  })
  .strict();

// GET — the patient's contact and address, to open the form on.
export const GET = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  return flowResponse(requestId, async () => ok(await deliveryDefaults(identity, id), { requestId }));
});

// POST — «إنشاء طلب توصيل» for a prescription whose patient asked for delivery.
export const POST = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, schema);
  return flowResponse(requestId, async () => ok(await createDeliveryOrder(identity, id, input), { status: 201, requestId }));
});

export { schema };
