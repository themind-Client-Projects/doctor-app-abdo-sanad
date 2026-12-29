/**
 * Has the driver handed this prescription's medicine over already?
 *
 * Its delivery is finished, though the pharmacy may have recorded nothing. It
 * may not go to another pharmacy — the patient has it. Recording who dispensed
 * it stays open.
 */
export const alreadyDelivered = (order: { status: string; serviceType: string } | null | undefined) =>
  order?.status === "COMPLETED" && order.serviceType === "MEDICINE_DELIVERY";
