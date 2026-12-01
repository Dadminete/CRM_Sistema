import { NextRequest } from "next/server";

import { eq } from "drizzle-orm";

import { withAuth } from "@/lib/api-auth";
import { errorResponse, successResponse } from "@/lib/api-response";
import { db } from "@/lib/db";
import { clientes, equiposCliente, planes, suscripciones } from "@/lib/db/schema";
import { isMikrotikRouterId, type MikrotikRouterId, type MikrotikRouterSnapshot } from "@/lib/mikrotik/agent-protocol";
import { getMikrotikRouterSnapshot } from "@/lib/mikrotik/agent-queue";
import { getMikrotikRouterMetadata } from "@/lib/mikrotik/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouterRow = Record<string, string>;
type SourceRow = {
  address: string;
  queue?: RouterRow;
  lease?: RouterRow;
  arp?: RouterRow;
};

async function getCrmRows() {
  return db
    .select({
      clienteId: clientes.id,
      codigoCliente: clientes.codigoCliente,
      clienteNombre: clientes.nombre,
      clienteApellidos: clientes.apellidos,
      suscripcionId: suscripciones.id,
      planId: planes.id,
      planNombre: planes.nombre,
      planSubidaKbps: planes.subidaKbps,
      planBajadaMbps: planes.bajadaMbps,
      suscripcionEstado: suscripciones.estado,
      mikrotikRouterId: suscripciones.mikrotikRouterId,
      tipoConexion: suscripciones.tipoConexion,
      mikrotikIdentificador: suscripciones.mikrotikIdentificador,
      mikrotikQueue: suscripciones.mikrotikQueue,
      mikrotikMotivoCorte: suscripciones.motivoCorte,
      equipoId: equiposCliente.id,
      equipoMacAddress: equiposCliente.macAddress,
      equipoIpAsignada: equiposCliente.ipAsignada,
      equipoRouterId: equiposCliente.mikrotikRouterId,
      dhcpServer: equiposCliente.dhcpServer,
    })
    .from(suscripciones)
    .innerJoin(clientes, eq(suscripciones.clienteId, clientes.id))
    .leftJoin(planes, eq(suscripciones.planId, planes.id))
    .leftJoin(equiposCliente, eq(equiposCliente.suscripcionId, suscripciones.id));
}

type CrmRow = Awaited<ReturnType<typeof getCrmRows>>[number];

function optionalString(values: RouterRow, key: string): string | null {
  const descriptor = Object.getOwnPropertyDescriptor(values, key);
  return descriptor && typeof descriptor.value === "string" ? descriptor.value : null;
}

function normalizeRow(row: RouterRow) {
  return {
    id: optionalString(row, ".id"),
    address: optionalString(row, "address"),
    macAddress: optionalString(row, "mac-address"),
    hostName: optionalString(row, "host-name"),
    comment: optionalString(row, "comment"),
    status: optionalString(row, "status"),
    expiresAfter: optionalString(row, "expires-after"),
    lastSeen: optionalString(row, "last-seen"),
    server: optionalString(row, "server"),
    disabled: optionalString(row, "disabled") === "true",
  };
}

function getQueueAddress(row: RouterRow): string | null {
  const target = optionalString(row, "target");
  if (!target) return null;
  const firstTarget = target.split(",")[0];
  if (!firstTarget) return null;
  return firstTarget.trim().split("/")[0] ?? null;
}

function createAddressMap(rows: RouterRow[]): Map<string, RouterRow> {
  const result = new Map<string, RouterRow>();
  for (const row of rows) {
    const address = optionalString(row, "address");
    if (address) result.set(address, row);
  }
  return result;
}

function createSourceRows(snapshot: MikrotikRouterSnapshot): SourceRow[] {
  const queueByAddress = new Map<string, RouterRow>();
  for (const queue of snapshot.queues) {
    const address = getQueueAddress(queue);
    if (address) queueByAddress.set(address, queue);
  }
  const leaseByAddress = createAddressMap(snapshot.leases);
  const arpByAddress = createAddressMap(snapshot.arpEntries);
  const sourceAddresses = new Set([...queueByAddress.keys(), ...leaseByAddress.keys(), ...arpByAddress.keys()]);
  return Array.from(sourceAddresses, (address) => ({
    address,
    queue: queueByAddress.get(address),
    lease: leaseByAddress.get(address),
    arp: arpByAddress.get(address),
  }));
}

function getRouterCandidates(rows: CrmRow[], routerId: MikrotikRouterId): CrmRow[] {
  const config = getMikrotikRouterMetadata(routerId);
  return rows.filter((row) => {
    const configuredRouter = row.mikrotikRouterId ?? row.equipoRouterId;
    return !configuredRouter || configuredRouter === config.id;
  });
}

function findMatchingCrmRow(
  candidates: CrmRow[],
  address: string,
  queue: RouterRow | undefined,
  arp: RouterRow | undefined,
): CrmRow | undefined {
  const macAddress = arp ? optionalString(arp, "mac-address")?.toLowerCase() : null;
  const queueName = queue ? optionalString(queue, "name") : null;
  const matchers: Array<(row: CrmRow) => boolean> = [
    (row) =>
      Boolean(macAddress && row.equipoMacAddress?.toLowerCase() === macAddress && address === row.equipoIpAsignada),
    (row) => Boolean(macAddress && row.equipoMacAddress?.toLowerCase() === macAddress),
    (row) => address === row.equipoIpAsignada,
    (row) => Boolean(queueName && row.mikrotikQueue === queueName),
    (row) => row.mikrotikIdentificador === address,
  ];

  for (const matches of matchers) {
    const match = candidates.find(matches);
    if (match) return match;
  }
  return undefined;
}

function getMatchedBy(
  match: CrmRow | undefined,
  address: string,
  queue: RouterRow | undefined,
  arp: RouterRow | undefined,
): string | null {
  if (!match) return null;
  const macAddress = arp ? optionalString(arp, "mac-address")?.toLowerCase() : null;
  const queueName = queue ? optionalString(queue, "name") : null;
  const matchers: Array<[string, (row: CrmRow) => boolean]> = [
    ["router_ip_mac", (row) => row.equipoMacAddress?.toLowerCase() === macAddress && row.equipoIpAsignada === address],
    ["mac", (row) => row.equipoMacAddress?.toLowerCase() === macAddress],
    ["ip", (row) => row.equipoIpAsignada === address],
    ["queue", (row) => row.mikrotikQueue === queueName],
  ];
  return matchers.find(([, matches]) => matches(match))?.[0] ?? "mikrotik_identificador";
}

function getServiceStatus(address: string, addressLists: RouterRow[]): "cortado" | "activo" {
  const cut = addressLists.some(
    (row) => row.address === address && (row.list === "Cortes" || row.list === "Morosos") && row.disabled !== "true",
  );
  return cut ? "cortado" : "activo";
}

function getClientComment(source: SourceRow): string {
  const queueName = source.queue ? optionalString(source.queue, "name") : null;
  if (queueName !== null) return queueName;
  const leaseComment = source.lease ? optionalString(source.lease, "comment") : null;
  return leaseComment ?? "";
}

function getClientStatus(source: SourceRow): string {
  const leaseStatus = source.lease ? optionalString(source.lease, "status") : null;
  if (leaseStatus !== null) return leaseStatus;
  if (source.queue && optionalString(source.queue, "disabled") === "true") return "disabled";
  return "active";
}

function getRouterClientRow(source: SourceRow): RouterRow {
  return {
    ...(source.lease ?? {}),
    address: source.address,
    "mac-address": source.arp ? (optionalString(source.arp, "mac-address") ?? "") : "",
    comment: getClientComment(source),
    status: getClientStatus(source),
  };
}

function getQueueData(queue: RouterRow | undefined) {
  if (!queue) return null;
  return {
    id: optionalString(queue, ".id"),
    name: optionalString(queue, "name"),
    maxLimit: optionalString(queue, "max-limit"),
    disabled: optionalString(queue, "disabled") === "true",
  };
}

function getCrmData(match: CrmRow | undefined, matchedBy: string | null) {
  if (!match) return null;
  return {
    clienteId: match.clienteId,
    codigoCliente: match.codigoCliente,
    nombre: `${match.clienteNombre} ${match.clienteApellidos}`.trim(),
    suscripcionId: match.suscripcionId,
    planId: match.planId,
    planNombre: match.planNombre,
    planSubidaKbps: match.planSubidaKbps,
    planBajadaMbps: match.planBajadaMbps,
    suscripcionEstado: match.suscripcionEstado,
    tipoConexion: match.tipoConexion,
    dhcpServer: match.dhcpServer,
    matchedBy,
  };
}

async function syncEquipmentRow(
  match: CrmRow,
  routerId: MikrotikRouterId,
  source: SourceRow,
  now: string,
): Promise<void> {
  if (!match.equipoId) return;
  await db
    .update(equiposCliente)
    .set({
      mikrotikRouterId: routerId,
      dhcpServer: (source.lease ? optionalString(source.lease, "server") : null) ?? match.dhcpServer,
      ultimaIpDetectada: source.address,
      ultimaConexion: now,
    })
    .where(eq(equiposCliente.id, match.equipoId));
}

async function syncCrmRows(
  match: CrmRow | undefined,
  routerId: MikrotikRouterId,
  source: SourceRow,
  serviceStatus: "cortado" | "activo",
): Promise<void> {
  if (!match) return;
  const now = new Date().toISOString();
  await db
    .update(suscripciones)
    .set({
      mikrotikRouterId: routerId,
      tipoConexion: source.lease ? "dhcp" : "simple_queue",
      mikrotikIdentificador: source.address || match.mikrotikIdentificador,
      mikrotikQueue: (source.queue ? optionalString(source.queue, "name") : null) ?? match.mikrotikQueue,
      mikrotikEstado: serviceStatus,
      mikrotikUltimaSincronizacion: now,
      motivoCorte:
        serviceStatus === "cortado" ? (match.mikrotikMotivoCorte ?? "Detectado en lista de corte MikroTik") : null,
    })
    .where(eq(suscripciones.id, match.suscripcionId));
  await syncEquipmentRow(match, routerId, source, now);
}

async function buildClientEntry(
  source: SourceRow,
  rows: CrmRow[],
  routerId: MikrotikRouterId,
  snapshot: MikrotikRouterSnapshot,
) {
  const match = findMatchingCrmRow(getRouterCandidates(rows, routerId), source.address, source.queue, source.arp);
  const serviceStatus = getServiceStatus(source.address, snapshot.addressLists);
  const matchedBy = getMatchedBy(match, source.address, source.queue, source.arp);
  await syncCrmRows(match, routerId, source, serviceStatus);

  return {
    ...normalizeRow(getRouterClientRow(source)),
    serviceStatus,
    queue: getQueueData(source.queue),
    crm: getCrmData(match, matchedBy),
  };
}

async function getClients(request: NextRequest) {
  const routerId = request.nextUrl.searchParams.get("routerId") ?? "vph";
  if (!isMikrotikRouterId(routerId)) return errorResponse("Router MikroTik no válido.", 400);

  try {
    const snapshot = await getMikrotikRouterSnapshot(routerId);
    if (!snapshot) return errorResponse("El router todavía no ha enviado su primera sincronización.", 503);
    if (Date.now() - new Date(snapshot.reportedAt).getTime() > 180_000) {
      return errorResponse(
        "El router no ha sincronizado recientemente. Verifica el script y la conexión a Internet.",
        503,
      );
    }

    const config = getMikrotikRouterMetadata(routerId);
    const crmRows = await getCrmRows();
    const sourceRows = createSourceRows(snapshot.payload);
    const clientsList = await Promise.all(
      sourceRows.map((source) => buildClientEntry(source, crmRows, routerId, snapshot.payload)),
    );

    return successResponse({
      router: { id: config.id, name: config.name, network: config.network },
      clients: clientsList,
    });
  } catch (error) {
    console.error("MikroTik clients error:", error);
    return errorResponse(error instanceof Error ? error.message : "No se pudo consultar el MikroTik", 502);
  }
}

export const GET = withAuth(getClients, { requiredPermission: "clientes.listado" });
