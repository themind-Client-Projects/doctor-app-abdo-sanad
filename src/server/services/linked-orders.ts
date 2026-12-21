import { prisma } from "@/lib/prisma";
import { releaseCouponOnCancel } from "@/server/services/orders";
import { refundOrderToWallet } from "@/server/services/patient-wallet";
import { orderChanged } from "@/server/services/patient-notices";

/**
 * Cancel the order an online consultation was paid through, because its
 * appointment was cancelled: the coupon and the money go back.
 *
 * Returns false when there is no live order to cancel, so the caller tells the
 * patient about the appointment itself.
 */
export async function cancelLinkedOrder(orderId: string | null, actorId: string, reason: string): Promise<boolean> {
  if (!orderId) return false;
  const cancelled = await prisma.$transaction(async (tx) => {
    const n = await tx.order.updateMany({
      where: { id: orderId, status: { notIn: ["COMPLETED", "CANCELLED"] } },
      data: { status: "CANCELLED" },
    });
    if (n.count === 0) return false;
    await tx.activityLog.create({
      data: { userId: actorId, action: "إلغاء الطلب مع موعده", entityType: "order", entityId: orderId, details: { reason } },
    });
    return true;
  });
  if (!cancelled) return false;
  await releaseCouponOnCancel(orderId);
  await refundOrderToWallet({ orderId, description: `استرجاع رسوم — ${reason}` });
  await orderChanged(orderId, "CANCELLED", reason);
  return true;
}
