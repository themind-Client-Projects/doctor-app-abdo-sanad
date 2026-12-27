import type { NextRequest } from "next/server";
import { ErrorCode, fail } from "@/lib/api-response";

/**
 * Any address under `/api` that no route answers.
 *
 * It fell through to the website's «الصفحة غير موجودة» page, so an app that
 * misspelled a path was handed HTML where every other reply is JSON.
 */
const unknown = (req: NextRequest) =>
  fail(ErrorCode.NOT_FOUND, 404, "لا يوجد عنوان بهذا الاسم في الواجهة البرمجية", {
    requestId: req.headers.get("x-request-id") ?? undefined,
  });

export const GET = unknown;
export const POST = unknown;
export const PUT = unknown;
export const PATCH = unknown;
export const DELETE = unknown;
