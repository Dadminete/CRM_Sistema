import { NextRequest } from "next/server";

import { and, eq } from "drizzle-orm";

import { withAuth } from "@/lib/api-auth";
import { errorResponse, successResponse } from "@/lib/api-response";
import { db } from "@/lib/db";
import { equiposCliente, suscripciones } from "@/lib/db/schema";
import { isMikrotikAgentJobPayload, isMikrotikRouterId, type MikrotikRouterId } from "@/lib/mikrotik/agent-protocol";
import { getMikrotikRouterSnapshot } from "@/lib/mikrotik/agent-queue";

export const runtime = "nodejs";

type LinkBody = {
  routerId: MikrotikRouterId;
  address: string;
  suscripcionId: string;
  equipoId?: string | null;
};

type RawLinkBody = Record<string, unknown> & {
  routerId: MikrotikRouterId;
  address: string;
  suscripcionId: string;
};

type SubscriptionRow = {
  id: string;
  clienteId: string;
};

type RouterData = {
  macAddress: string | null;
  queueName: string | null;
  maxLimit: string | null;
  dhcpServer: string | null;
  serviceStatus: "cortado" | "activo";
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLinkIdentity(body: Record<string, unknown>): body is RawLinkBody {
  return (
    typeof body.routerId === "string" &&
    isMikrotikRouterId(body.routerId) &&
    typeof body.address === "string" &&
    isMikrotikAgentJobPayload({ address: body.address }, "cut") &&
    typeof body.suscripcionId === "string" &&
    body.suscripcionId.length > 0
  );
}

function isValidEquipmentId(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string";
}

function parseLinkBody(value: unknown): LinkBody | null {
  if (!isRecord(value)) return null;
  if (!isLinkIdentity(value) || !isValidEquipmentId(value.equipoId)) return null;
  return {
    routerId: value.routerId,
    address: value.address,
    suscripcionId: value.suscripcionId,
    ...(typeof value.equipoId === "string" || value.equipoId === null ? { equipoId: value.equipoId } : {}),
  };
}

async function findActiveSubscription(body: LinkBody): Promise<SubscriptionRow | null> {
  const rows = await db
    .select({ id: suscripciones.id, clienteId: suscripciones.clienteId })
    .from(suscripciones)
    .where(and(eq(suscripciones.id, body.suscripcionId), eq(suscripciones.estado, "activo")))
    .limit(1);
  return rows.at(0) ?? null;
}

async function validateEquipmentOwnership(equipoId: string | null | undefined, clienteId: string): Promise<boolean> {
  if (!equipoId) return true;
  const rows = await db
    .select({ clienteId: equiposCliente.clienteId })
    .from(equiposCliente)
    .where(eq(equiposCliente.id, equipoId))
    .limit(1);
  return rows.at(0)?.clienteId === clienteId;
}

function optionalString(values: Record<string, string>, key: string): string | null {
  const descriptor = Object.getOwnPropertyDescriptor(values, key);
  return descriptor && typeof descriptor.value === "string" ? descriptor.value : null;
}

async function getRouterData(body: LinkBody): Promise<RouterData | null> {
  const snapshot = await getMikrotikRouterSnapshot(body.routerId);
  if (!snapshot || Date.now() - new Date(snapshot.reportedAt).getTime() > 180_000) return null;

  const { queues, arpEntries, leases, addressLists } = snapshot.payload;
  const queue = queues.find((row) => optionalString(row, "target")?.split(",")[0]?.split("/")[0] === body.address);
  const arp = arpEntries.find((row) => row.address === body.address);
  const lease = leases.find((row) => row.address === body.address);
  const isCut = addressLists.some(
    (row) =>
      row.address === body.address && (row.list === "Cortes" || row.list === "Morosos") && row.disabled !== "true",
  );

  return {
    macAddress: arp ? optionalString(arp, "mac-address") : null,
    queueName: queue ? optionalString(queue, "name") : null,
    maxLimit: queue ? optionalString(queue, "max-limit") : null,
    dhcpServer: lease ? optionalString(lease, "server") : null,
    serviceStatus: isCut ? "cortado" : "activo",
  };
}

async function updateSubscription(body: LinkBody, subscriptionId: string, routerData: RouterData, now: string) {
  await db
    .update(suscripciones)
    .set({
      mikrotikRouterId: body.routerId,
      tipoConexion: "simple_queue",
      mikrotikIdentificador: body.address,
      mikrotikQueue: routerData.queueName,
      mikrotikEstado: routerData.serviceStatus,
      mikrotikUltimaSincronizacion: now,
      motivoCorte: routerData.serviceStatus === "cortado" ? "Detectado en lista de corte MikroTik" : null,
      velocidadTemporal: routerData.maxLimit ? { maxLimit: routerData.maxLimit, source: "mikrotik" } : null,
      updatedAt: now,
    })
    .where(eq(suscripciones.id, subscriptionId));
}

async function ensureEquipment(
  body: LinkBody,
  subscription: SubscriptionRow,
  routerData: RouterData,
  now: string,
): Promise<string> {
  let equipmentId = body.equipoId ?? null;
  if (!equipmentId) {
    const clientEquipments = await db
      .select({
        id: equiposCliente.id,
        ipAsignada: equiposCliente.ipAsignada,
        macAddress: equiposCliente.macAddress,
      })
      .from(equiposCliente)
      .where(eq(equiposCliente.clienteId, subscription.clienteId));
    const existingEquipment = clientEquipments.find(
      (equipment) =>
        equipment.ipAsignada === body.address ||
        (routerData.macAddress && equipment.macAddress?.toLowerCase() === routerData.macAddress.toLowerCase()),
    );
    if (existingEquipment) equipmentId = existingEquipment.id;
  }

  if (!equipmentId) {
    const createdEquipments = await db
      .insert(equiposCliente)
      .values({
        clienteId: subscription.clienteId,
        suscripcionId: subscription.id,
        tipoEquipo: "MikroTik",
        marca: "MikroTik",
        modelo: "Simple Queue",
        numeroSerie: `MK-${body.routerId}-${body.address}`,
        macAddress: routerData.macAddress,
        ipAsignada: body.address,
        estado: routerData.serviceStatus === "cortado" ? "cortado" : "instalado",
        notas: "Equipo creado automáticamente desde la vinculación MikroTik.",
        mikrotikRouterId: body.routerId,
        dhcpServer: routerData.dhcpServer,
        ultimaIpDetectada: body.address,
        ultimaConexion: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: equiposCliente.id });
    const createdEquipment = createdEquipments.at(0);
    if (!createdEquipment) throw new Error("No se pudo crear el equipo MikroTik.");
    equipmentId = createdEquipment.id;
  }

  await db
    .update(equiposCliente)
    .set({
      suscripcionId: subscription.id,
      mikrotikRouterId: body.routerId,
      macAddress: routerData.macAddress,
      ipAsignada: body.address,
      dhcpServer: routerData.dhcpServer,
      ultimaIpDetectada: body.address,
      ultimaConexion: now,
      updatedAt: now,
    })
    .where(eq(equiposCliente.id, equipmentId));

  return equipmentId;
}

async function linkClient(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return errorResponse("El cuerpo de la solicitud no es válido.", 400);
  }

  const body = parseLinkBody(rawBody);
  if (!body) return errorResponse("Router, IP y suscripción son obligatorios.", 400);

  try {
    const subscription = await findActiveSubscription(body);
    if (!subscription) return errorResponse("La suscripción activa no existe.", 404);
    if (!(await validateEquipmentOwnership(body.equipoId, subscription.clienteId))) {
      return errorResponse("El equipo no pertenece al cliente de la suscripción.", 400);
    }

    const routerData = await getRouterData(body);
    if (!routerData)
      return errorResponse("El router no ha sincronizado recientemente; no se puede vincular con seguridad.", 503);

    const now = new Date().toISOString();
    await updateSubscription(body, subscription.id, routerData, now);
    const equipmentId = await ensureEquipment(body, subscription, routerData, now);

    return successResponse({
      message: "Cliente MikroTik vinculado correctamente.",
      clienteId: subscription.clienteId,
      suscripcionId: subscription.id,
      equipoId: equipmentId,
      mikrotik: { address: body.address, ...routerData },
    });
  } catch (error) {
    console.error("MikroTik link error:", error);
    return errorResponse(error instanceof Error ? error.message : "No se pudo vincular el cliente MikroTik", 502);
  }
}

export const POST = withAuth(linkClient, { requiredPermission: "clientes.editar" });
