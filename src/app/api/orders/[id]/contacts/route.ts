import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { orderContacts } from "@/server/services/order-contacts";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/orders/[id]/contacts — who can be called about this order.
//
// The numbers live in three places: a partner's on Partner, the patient's on
// the order, and the call log needs the User id behind each.
export const GET = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const contacts = await orderContacts((await params).id);
  return contacts
    ? ok(contacts, { requestId })
    : fail(ErrorCode.NOT_FOUND, 404, "الطلب غير موجود", { requestId });
});
