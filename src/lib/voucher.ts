/**
 * «APT-2026-00027» — the serial on a booking voucher (owner's answer #42): the
 * year it was booked and `Appointment.seq`, which the database allocates.
 */
export function voucherNumber(seq: number, createdAt: Date): string {
  return `APT-${createdAt.getUTCFullYear()}-${String(seq).padStart(5, "0")}`;
}
