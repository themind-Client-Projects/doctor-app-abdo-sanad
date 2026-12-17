import { z } from "zod";

/**
 * A trip's far end and kind — owner's answers #33 and #40. One shape for the
 * three places that write it (the patient's booking, the call centre's phone
 * order, the call centre's correction), so they cannot drift apart.
 *
 * #40: «حقل عنوان نصي يتكون من: (المحافظة + المنطقة + أقرب نقطة دالة)، يكتبه
 * المريض عند الطلب أو يُعدّله موظف مركز الاتصال عند التأكيد». Text only — no map
 * pin, no coordinates, nothing that computes a distance.
 */
export const TRIP_TYPES = ["ONE_WAY", "RETURN", "ROUND_TRIP"] as const;
export type TripType = (typeof TRIP_TYPES)[number];

export const tripFieldsSchema = {
  destinationGovernorateId: z.string().trim().min(1).optional(),
  destinationArea: z.string().trim().max(120).optional(),
  destinationLandmark: z.string().trim().max(240).optional(),
  tripType: z.enum(TRIP_TYPES).optional(),
  /** «نوع الخدمات التمريضية المرافقة أثناء الرحلة». */
  companionServices: z.string().trim().max(240).optional(),
};

export type TripFields = {
  destinationGovernorateId?: string;
  destinationArea?: string;
  destinationLandmark?: string;
  tripType?: TripType;
  companionServices?: string;
};

/** Only the trip fields present in `input` — `undefined` leaves a column alone. */
export function tripColumns(input: TripFields) {
  return {
    destinationGovernorateId: input.destinationGovernorateId,
    destinationArea: input.destinationArea,
    destinationLandmark: input.destinationLandmark,
    tripType: input.tripType,
    companionServices: input.companionServices,
  };
}
