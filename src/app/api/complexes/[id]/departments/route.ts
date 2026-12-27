import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody, parseQuery } from "@/lib/validation";
import { normalizeArabic } from "@/lib/arabic-search";
import { logAction } from "@/server/services/audit";

type Ctx = { params: Promise<{ id: string }> };

const name = z.string({ message: "اسم القسم مطلوب" }).trim().min(2, { message: "اسم القسم مطلوب" }).max(80);
const departmentId = z.string().trim().min(1, { message: "معرف القسم مطلوب" });

// `complexId` always comes from the route param and is deliberately absent.
const createDepartmentSchema = z.object({ name }).strict();
const renameDepartmentSchema = z.object({ departmentId, name }).strict();
const deleteDepartmentSchema = z.object({ departmentId });

const complexName = async (id: string) =>
  (await prisma.medicalComplex.findFirst({ where: { id, deletedAt: null }, select: { name: true } }))?.name ?? null;

/** «قسم الأورام» and «قسم الاورام» are one section, and one complex held both. */
async function sameName(complexId: string, wanted: string, exceptId?: string) {
  const rows = await prisma.department.findMany({ where: { complexId }, select: { id: true, name: true } });
  const key = normalizeArabic(wanted);
  return rows.some((d) => d.id !== exceptId && normalizeArabic(d.name) === key);
}

export const GET = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const data = await prisma.department.findMany({ where: { complexId: id }, orderBy: { name: "asc" } });
  return ok(data, { requestId });
});

export const POST = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, createDepartmentSchema);
  const complex = await complexName(id);
  if (!complex) return fail(ErrorCode.NOT_FOUND, 404, "المجمع غير موجود", { requestId });
  if (await sameName(id, input.name)) {
    return fail(ErrorCode.DUPLICATE_RESOURCE, 409, "في هذا المجمع قسم بهذا الاسم", { requestId });
  }

  const data = await prisma.department.create({ data: { complexId: id, name: input.name } });
  await logAction({ userId: identity.userId, action: "إضافة قسم إلى مجمع", entityType: "complex", entityId: id, subject: complex, details: { name: input.name } });
  return ok(data, { status: 201, requestId });
});

// PATCH — rename a section. Scoped to this complex, like the delete below.
export const PATCH = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, renameDepartmentSchema);
  const before = await prisma.department.findFirst({ where: { id: input.departmentId, complexId: id }, select: { name: true } });
  if (!before) return fail(ErrorCode.NOT_FOUND, 404, "القسم غير موجود", { requestId });
  if (await sameName(id, input.name, input.departmentId)) {
    return fail(ErrorCode.DUPLICATE_RESOURCE, 409, "في هذا المجمع قسم بهذا الاسم", { requestId });
  }

  const data = await prisma.department.update({ where: { id: input.departmentId }, data: { name: input.name } });
  await logAction({
    userId: identity.userId,
    action: "تغيير اسم قسم",
    entityType: "complex",
    entityId: id,
    subject: await complexName(id),
    changes: { name: { from: before.name, to: input.name } },
  });
  return ok(data, { requestId });
});

// DELETE ?departmentId= — or in a JSON body, for callers that send one.
//
// The query is read first. The body used to be chosen whenever the request said
// `application/json`, which the dashboard's fetch helper always does even with
// no body at all — so every delete from the screen answered 400.
export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const { departmentId: target } = req.nextUrl.searchParams.has("departmentId")
    ? parseQuery(req.nextUrl.searchParams, deleteDepartmentSchema)
    : await parseBody(req, deleteDepartmentSchema);

  const row = await prisma.department.findFirst({ where: { id: target, complexId: id }, select: { name: true } });
  if (!row) return fail(ErrorCode.NOT_FOUND, 404, "القسم غير موجود", { requestId });
  await prisma.department.deleteMany({ where: { id: target, complexId: id } });
  await logAction({ userId: identity.userId, action: "حذف قسم من مجمع", entityType: "complex", entityId: id, subject: await complexName(id), details: { name: row.name } });

  return ok({ message: "تم الحذف" }, { requestId });
});

export { createDepartmentSchema };
export { renameDepartmentSchema };
export { deleteDepartmentSchema };
