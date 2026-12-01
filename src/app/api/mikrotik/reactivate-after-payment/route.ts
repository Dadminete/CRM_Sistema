import { NextRequest } from "next/server";

import { and, eq, sql } from "drizzle-orm";

import { withAuth } from "@/lib/api-auth";
import { errorResponse, successResponse } from "@/lib/api-response";
import { db } from "@/lib/db";
import { cuentasPorCobrar, detalleFacturas, facturasClientes, pagosClientes, suscripciones } from "@/lib/db/schema";
import { isMikrotikRouterId } from "@/lib/mikrotik/agent-protocol";
import { getMikrotikRouterSnapshot } from "@/lib/mikrotik/agent-queue";
import { enqueueMoraCutReactivation } from "@/lib/mikrotik/reactivate-mora-cut";
import { shouldPromptForPartialReactivation } from "@/lib/mikrotik/reactivation-policy";

export const runtime = "nodejs";

class PartialPaymentEligibilityError extends Error {
  constructor(
    message: string,
    readonly status: number = 409,
  ) {
    super(message);
  }
}

async function getInvoice(facturaId: string) {
  const invoice = await db
    .select({
      clienteId: facturasClientes.clienteId,
      total: facturasClientes.total,
    })
    .from(facturasClientes)
    .where(eq(facturasClientes.id, facturaId))
    .limit(1)
    .then((rows) => rows.at(0));
  if (!invoice) throw new PartialPaymentEligibilityError("La factura no existe.", 404);
  return invoice;
}

async function assertReceivableIsPartial(facturaId: string) {
  const receivable = await db
    .select({ estado: cuentasPorCobrar.estado })
    .from(cuentasPorCobrar)
    .where(eq(cuentasPorCobrar.facturaId, facturaId))
    .limit(1)
    .then((rows) => rows.at(0));
  if (!receivable || receivable.estado === "pagado") {
    throw new PartialPaymentEligibilityError("La factura no tiene un saldo parcial elegible.");
  }
}

async function getInvoiceServiceId(facturaId: string) {
  const item = await db
    .select({ servicioId: detalleFacturas.servicioId })
    .from(detalleFacturas)
    .where(eq(detalleFacturas.facturaId, facturaId))
    .limit(1)
    .then((rows) => rows.at(0));
  if (!item?.servicioId) {
    throw new PartialPaymentEligibilityError("La factura no está asociada a un servicio.");
  }
  return item.servicioId;
}

async function assertPartialPaymentThreshold(facturaId: string, invoiceTotal: string) {
  const paidTotalRow = await db
    .select({ total: sql<string>`COALESCE(SUM(${pagosClientes.monto}), 0)` })
    .from(pagosClientes)
    .where(and(eq(pagosClientes.facturaId, facturaId), eq(pagosClientes.estado, "confirmado")))
    .then((rows) => rows.at(0));
  if (!shouldPromptForPartialReactivation(Number(paidTotalRow?.total ?? 0), Number(invoiceTotal))) {
    throw new PartialPaymentEligibilityError("El pago acumulado no supera la mitad del total original de la factura.");
  }
}

async function getEligibleSubscription(facturaId: string, suscripcionId: string) {
  const invoice = await getInvoice(facturaId);
  await assertReceivableIsPartial(facturaId);
  const servicioId = await getInvoiceServiceId(facturaId);

  const subscription = await db
    .select({
      id: suscripciones.id,
      mikrotikRouterId: suscripciones.mikrotikRouterId,
      mikrotikIdentificador: suscripciones.mikrotikIdentificador,
    })
    .from(suscripciones)
    .where(
      and(
        eq(suscripciones.id, suscripcionId),
        eq(suscripciones.clienteId, invoice.clienteId),
        eq(suscripciones.servicioId, servicioId),
        eq(suscripciones.estado, "activo"),
        eq(suscripciones.mikrotikEstado, "cortado"),
        eq(suscripciones.motivoCorte, "mora"),
      ),
    )
    .limit(1)
    .then((rows) => rows.at(0));
  if (
    !subscription ||
    !subscription.mikrotikRouterId ||
    !isMikrotikRouterId(subscription.mikrotikRouterId) ||
    !subscription.mikrotikIdentificador
  ) {
    throw new PartialPaymentEligibilityError("La suscripción no tiene un corte por mora MikroTik elegible.");
  }

  const snapshot = await getMikrotikRouterSnapshot(subscription.mikrotikRouterId);
  if (!snapshot || Date.now() - new Date(snapshot.reportedAt).getTime() > 180_000) {
    throw new PartialPaymentEligibilityError("El router no ha sincronizado recientemente; no se puede reactivar.", 503);
  }
  const targetComment = `CRM - corte por mora:${subscription.id}`;
  const matchingCuts = snapshot.payload.addressLists.filter(
    (row) =>
      row.address === subscription.mikrotikIdentificador && row.list === "Cortes" && row.comment === targetComment,
  );
  if (matchingCuts.length === 0) {
    throw new PartialPaymentEligibilityError("No existe un corte por mora del CRM para esta suscripción.");
  }
  const otherActiveCut = snapshot.payload.addressLists.some(
    (row) =>
      row.address === subscription.mikrotikIdentificador &&
      ["Cortes", "Morosos"].includes(row.list) &&
      row.disabled !== "true" &&
      !matchingCuts.some((crmCut) => crmCut[".id"] === row[".id"]),
  );
  if (otherActiveCut) {
    throw new PartialPaymentEligibilityError("La IP tiene otro bloqueo activo; no se puede reactivar.");
  }

  await assertPartialPaymentThreshold(facturaId, invoice.total);
  return {
    id: subscription.id,
    mikrotikRouterId: subscription.mikrotikRouterId,
    mikrotikIdentificador: subscription.mikrotikIdentificador,
  };
}

async function reactivateAfterPartialPayment(request: NextRequest) {
  let body: { facturaId?: string; suscripcionId?: string; confirmed?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return errorResponse("El cuerpo de la solicitud no es válido.", 400);
  }

  if (!body.facturaId || !body.suscripcionId || body.confirmed !== true) {
    return errorResponse("Factura, suscripción y confirmación del operador son obligatorias.", 400);
  }

  try {
    const subscription = await getEligibleSubscription(body.facturaId, body.suscripcionId);

    const jobId = await enqueueMoraCutReactivation({
      routerId: subscription.mikrotikRouterId,
      address: subscription.mikrotikIdentificador,
      suscripcionId: subscription.id,
    });

    return successResponse({
      status: "pending",
      jobId,
      message: "Reactivación en cola; el router la aplicará en su próxima sincronización.",
    });
  } catch (error) {
    if (error instanceof PartialPaymentEligibilityError) {
      return errorResponse(error.message, error.status);
    }
    console.error("Partial-payment MikroTik reactivation failed:", error);
    return errorResponse(error instanceof Error ? error.message : "No se pudo reactivar el servicio.", 502);
  }
}

export const POST = withAuth(reactivateAfterPartialPayment, { requiredPermission: "clientes.editar" });
