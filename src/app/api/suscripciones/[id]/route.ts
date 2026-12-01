/* eslint-disable complexity */

import { NextRequest } from "next/server";

import { eq, sql } from "drizzle-orm";

import { withAuth } from "@/lib/api-auth";
import { CommonErrors, errorResponse, successResponse } from "@/lib/api-response";
import { db } from "@/lib/db";
import { servicios, suscripciones, historialSuscripciones, usuarios } from "@/lib/db/schema";
import { isMikrotikRouterId } from "@/lib/mikrotik/agent-protocol";
import { enqueueMikrotikAgentJob, getMikrotikRouterSnapshot } from "@/lib/mikrotik/agent-queue";
import { validateRequest } from "@/lib/validation";
import { updateSuscripcionSchema } from "@/schemas/suscripcion.schema";

function getIdFromPath(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "Error desconocido";
}

async function getPlanPrice(planId: number): Promise<string | null> {
  const planResult = await db.execute(sql`
    SELECT precio
    FROM planes
    WHERE id = ${BigInt(planId)}
    LIMIT 1
  `);

  const row = planResult.rows[0] as { precio?: string } | undefined;
  return row?.precio ?? null;
}

type PlanDetails = { nombre: string; precio: string; subidaKbps: number; bajadaMbps: number };

async function getPlanDetails(planId: number | string | bigint): Promise<PlanDetails | null> {
  const planResult = await db.execute(sql`
    SELECT nombre, precio, subida_kbps, bajada_mbps
    FROM planes
    WHERE id = ${BigInt(planId)}
    LIMIT 1
  `);

  const row = planResult.rows[0] as
    | { nombre?: string; precio?: string; subida_kbps?: number; bajada_mbps?: number }
    | undefined;
  if (!row?.nombre || !row?.precio || row.subida_kbps == null || row.bajada_mbps == null) return null;

  return {
    nombre: row.nombre,
    precio: row.precio,
    subidaKbps: row.subida_kbps,
    bajadaMbps: row.bajada_mbps,
  };
}

async function getServicioPrice(servicioId: string): Promise<string | null> {
  const serviceRows = await db
    .select({ id: servicios.id, precioBase: servicios.precioBase })
    .from(servicios)
    .where(eq(servicios.id, servicioId))
    .limit(1);

  if (serviceRows.length === 0) return null;
  return serviceRows[0].precioBase;
}

async function getServicioDetails(servicioId: string): Promise<{ nombre: string; precio: string } | null> {
  const serviceRows = await db
    .select({ id: servicios.id, nombre: servicios.nombre, precioBase: servicios.precioBase })
    .from(servicios)
    .where(eq(servicios.id, servicioId))
    .limit(1);

  if (serviceRows.length === 0) return null;

  return {
    nombre: serviceRows[0].nombre,
    precio: serviceRows[0].precioBase,
  };
}

export const PATCH = withAuth(
  async (req: NextRequest, { user }) => {
    try {
      const id = getIdFromPath(req.nextUrl.pathname);
      if (!id) {
        return errorResponse("ID de suscripcion invalido", 400);
      }

      const body = await req.json();
      const { data: validatedData, error } = await validateRequest(body, updateSuscripcionSchema);
      if (error || !validatedData) {
        return error ?? CommonErrors.badRequest("Datos invalidos");
      }

      const hasFields = Object.keys(validatedData).length > 0;
      if (!hasFields) {
        return errorResponse("No se enviaron cambios para actualizar", 400);
      }

      const existingRows = await db
        .select({
          id: suscripciones.id,
          planId: suscripciones.planId,
          servicioId: suscripciones.servicioId,
          precioMensual: suscripciones.precioMensual,
          estado: suscripciones.estado,
          mikrotikRouterId: suscripciones.mikrotikRouterId,
          mikrotikIdentificador: suscripciones.mikrotikIdentificador,
          mikrotikQueue: suscripciones.mikrotikQueue,
        })
        .from(suscripciones)
        .where(eq(suscripciones.id, id))
        .limit(1);

      if (existingRows.length === 0) {
        return CommonErrors.notFound("Suscripcion");
      }
      const existingSubscription = existingRows[0];

      let selectedPlanPrice: string | null = null;
      let selectedPlanName: string | null = null;
      let selectedPlanDetails: PlanDetails | null = null;
      let selectedServicePrice: string | null = null;
      let selectedServiceName: string | null = null;

      if (validatedData.planId !== undefined && validatedData.planId !== null) {
        selectedPlanDetails = await getPlanDetails(validatedData.planId);
        selectedPlanPrice = selectedPlanDetails?.precio ?? null;
        selectedPlanName = selectedPlanDetails?.nombre ?? null;
        if (!selectedPlanPrice || !selectedPlanName) {
          return errorResponse("El plan seleccionado no existe", 400);
        }
      }

      if (validatedData.servicioId !== undefined && validatedData.servicioId !== null) {
        const selectedService = await getServicioDetails(validatedData.servicioId);
        selectedServicePrice = selectedService?.precio ?? null;
        selectedServiceName = selectedService?.nombre ?? null;
        if (!selectedServicePrice || !selectedServiceName) {
          return errorResponse("El servicio seleccionado no existe", 400);
        }
      }

      let nextPrecioMensual = validatedData.precioMensual;
      if (nextPrecioMensual === undefined) {
        if (validatedData.planId !== undefined && validatedData.planId !== null) {
          nextPrecioMensual = selectedPlanPrice ?? existingSubscription.precioMensual;
        } else if (validatedData.servicioId !== undefined && validatedData.servicioId !== null) {
          nextPrecioMensual = selectedServicePrice ?? existingSubscription.precioMensual;
        }
      }

      const updatePayload: Record<string, unknown> = {
        updatedAt: sql`CURRENT_TIMESTAMP`,
      };

      if (validatedData.servicioId !== undefined) updatePayload.servicioId = validatedData.servicioId;
      if (validatedData.planId !== undefined) updatePayload.planId = validatedData.planId;
      if (validatedData.estado !== undefined) updatePayload.estado = validatedData.estado;
      if (validatedData.descuentoAplicado !== undefined) {
        updatePayload.descuentoAplicado = validatedData.descuentoAplicado;
      }
      if (validatedData.diaFacturacion !== undefined) updatePayload.diaFacturacion = validatedData.diaFacturacion;
      if (validatedData.fechaProximoPago !== undefined) updatePayload.fechaProximoPago = validatedData.fechaProximoPago;
      if (validatedData.fechaVencimiento !== undefined) updatePayload.fechaVencimiento = validatedData.fechaVencimiento;
      if (validatedData.notasInstalacion !== undefined) updatePayload.notasInstalacion = validatedData.notasInstalacion;
      if (validatedData.notasServicio !== undefined) updatePayload.notasServicio = validatedData.notasServicio;
      if (nextPrecioMensual !== undefined) updatePayload.precioMensual = nextPrecioMensual;

      const historyTableCheck = await db.execute(sql`
        SELECT to_regclass('public.historial_suscripciones') AS table_name
      `);
      const historyTableExists = Boolean(
        (historyTableCheck.rows[0] as { table_name?: string | null } | undefined)?.table_name,
      );

      const actorRows = await db.select({ id: usuarios.id }).from(usuarios).where(eq(usuarios.id, user.id)).limit(1);
      const actorUserId = actorRows[0]?.id ?? null;

      const existingPlan =
        existingSubscription.planId != null ? await getPlanDetails(existingSubscription.planId) : null;
      const existingService = existingSubscription.servicioId
        ? await getServicioDetails(existingSubscription.servicioId)
        : null;

      const changes = [];

      if (validatedData.servicioId !== undefined && validatedData.servicioId !== existingSubscription.servicioId) {
        changes.push({
          tipoCambio: "SERVICIO",
          valorAnterior: existingService?.nombre || "NINGUNO",
          valorNuevo: selectedServiceName || "NINGUNO",
        });
      }

      if (validatedData.planId !== undefined && validatedData.planId !== existingSubscription.planId) {
        changes.push({
          tipoCambio: "PLAN",
          valorAnterior: existingPlan?.nombre || "NINGUNO",
          valorNuevo: selectedPlanName || "NINGUNO",
        });
      }

      if (nextPrecioMensual !== undefined && nextPrecioMensual !== existingSubscription.precioMensual) {
        changes.push({
          tipoCambio: "PRECIO",
          valorAnterior: existingSubscription.precioMensual,
          valorNuevo: nextPrecioMensual,
        });
      }

      if (validatedData.estado !== undefined && validatedData.estado !== existingSubscription.estado) {
        changes.push({
          tipoCambio: "ESTADO",
          valorAnterior: existingSubscription.estado,
          valorNuevo: validatedData.estado,
        });
      }

      const [updatedSubscription] = await db
        .update(suscripciones)
        .set(updatePayload)
        .where(eq(suscripciones.id, id))
        .returning();

      let mikrotikSync: { status: "pending" | "skipped" | "failed"; message: string } | null = null;
      if (validatedData.planId !== undefined && validatedData.planId !== existingSubscription.planId) {
        if (
          !existingSubscription.mikrotikRouterId ||
          !existingSubscription.mikrotikIdentificador ||
          !selectedPlanDetails
        ) {
          mikrotikSync = {
            status: "skipped",
            message: "El plan quedó guardado, pero la suscripción no tiene una conexión MikroTik vinculada.",
          };
        } else {
          const maxLimit = `${selectedPlanDetails.subidaKbps}k/${selectedPlanDetails.bajadaMbps}M`;
          const routerId = existingSubscription.mikrotikRouterId;
          const address = existingSubscription.mikrotikIdentificador;
          try {
            if (!isMikrotikRouterId(routerId)) throw new Error("La suscripción tiene un router MikroTik no válido.");
            const snapshot = await getMikrotikRouterSnapshot(routerId);
            if (!snapshot || Date.now() - new Date(snapshot.reportedAt).getTime() > 180_000) {
              throw new Error("El router no ha sincronizado recientemente.");
            }
            const queue = snapshot.payload.queues.find(
              (row) =>
                (existingSubscription.mikrotikQueue && row.name === existingSubscription.mikrotikQueue) ||
                row.target?.split(",").some((target) => target.trim().split("/")[0] === address),
            );
            if (!queue?.[".id"]) throw new Error("No se encontró la Simple Queue vinculada a la suscripción.");

            await enqueueMikrotikAgentJob(routerId, "speed", { address, maxLimit });
            mikrotikSync = {
              status: "pending",
              message: `Cambio de velocidad en cola para ${queue.name ?? address}: ${maxLimit}. El router lo aplicará al sincronizar.`,
            };
          } catch (syncError) {
            const message = getErrorMessage(syncError);
            console.error("MikroTik plan speed sync failed:", syncError);
            mikrotikSync = {
              status: "failed",
              message: `El plan se guardó, pero no se pudo aplicar la velocidad al router: ${message}`,
            };
          }
        }
      }

      if (historyTableExists && changes.length > 0) {
        try {
          await db.insert(historialSuscripciones).values(
            changes.map((changeObj) => ({
              suscripcionId: id,
              usuarioId: actorUserId,
              ...changeObj,
            })),
          );
        } catch (historyError: unknown) {
          if (historyError && typeof historyError === "object") {
            const err = historyError as {
              code?: string;
              detail?: string;
              constraint?: string;
              table?: string;
              schema?: string;
              where?: string;
              message?: string;
            };
            console.warn("No se pudo registrar historial_suscripciones:", {
              code: err.code,
              detail: err.detail,
              constraint: err.constraint,
              table: err.table,
              schema: err.schema,
              where: err.where,
              message: err.message,
            });
          } else {
            console.warn("No se pudo registrar historial_suscripciones:", historyError);
          }
        }
      } else if (!historyTableExists && changes.length > 0) {
        console.warn(
          "Se omite historial de suscripciones porque la tabla historial_suscripciones no existe en la BD local.",
        );
      }

      return successResponse(
        JSON.parse(
          JSON.stringify(
            {
              suscripcion: updatedSubscription,
              mikrotikSync,
              message: "Suscripcion actualizada correctamente",
            },
            (key, value) => (typeof value === "bigint" ? value.toString() : value),
          ),
        ),
      );
    } catch (error: unknown) {
      console.error("Error al actualizar suscripcion:", error);
      return errorResponse(`Error al actualizar la suscripcion: ${getErrorMessage(error)}`, 500);
    }
  },
  { requiredPermission: "clientes.suscripciones" },
);
