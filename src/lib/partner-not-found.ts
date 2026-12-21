/**
 * What `/api/public/partners/[id]` answers for a provider that is not listed.
 *
 * Shared with the screens that read it: `useDashboardData` hands them the
 * message, not the status, and «غير موجودة» must not read as «تعذّر التحميل»
 * with a retry button that can never work.
 */
export const PARTNER_NOT_FOUND = "لم يتم العثور على الجهة";
