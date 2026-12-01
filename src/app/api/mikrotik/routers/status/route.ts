import { NextRequest } from "next/server";

import { withAuth } from "@/lib/api-auth";
import { successResponse } from "@/lib/api-response";
import { mikrotikRouterIds } from "@/lib/mikrotik/agent-protocol";
import { getMikrotikRouterSnapshot } from "@/lib/mikrotik/agent-queue";
import { getMikrotikRouterMetadata } from "@/lib/mikrotik/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function optionalString(values: Record<string, string>, key: string): string | null {
  const descriptor = Object.getOwnPropertyDescriptor(values, key);
  return descriptor && typeof descriptor.value === "string" ? descriptor.value : null;
}

function optionalNumber(values: Record<string, string>, key: string): number | null {
  const value = optionalString(values, key);
  return value === null ? null : Number(value);
}

function formatRouterStatus(
  routerId: (typeof mikrotikRouterIds)[number],
  snapshot: NonNullable<Awaited<ReturnType<typeof getMikrotikRouterSnapshot>>>,
) {
  const config = getMikrotikRouterMetadata(routerId);
  const { identity, resource, interfaces } = snapshot.payload;
  const connected = Date.now() - new Date(snapshot.reportedAt).getTime() < 180_000;
  return {
    id: config.id,
    name: optionalString(identity, "name") ?? config.name,
    network: config.network,
    connected,
    checkedAt: snapshot.reportedAt,
    uptime: optionalString(resource, "uptime"),
    version: optionalString(resource, "version"),
    boardName: optionalString(resource, "board-name"),
    cpuLoad: optionalNumber(resource, "cpu-load"),
    memoryFree: optionalNumber(resource, "free-memory"),
    memoryTotal: optionalNumber(resource, "total-memory"),
    interfacesUp: interfaces.filter((row) => row.running === "true").length,
    interfacesTotal: interfaces.length,
    ...(connected ? {} : { error: "El router no ha sincronizado recientemente." }),
  };
}

async function getRouterStatusEntry(routerId: (typeof mikrotikRouterIds)[number]) {
  const config = getMikrotikRouterMetadata(routerId);
  try {
    const snapshot = await getMikrotikRouterSnapshot(routerId);
    if (!snapshot) throw new Error("El router todavía no ha enviado su primera sincronización.");
    return formatRouterStatus(routerId, snapshot);
  } catch (error) {
    return {
      id: routerId,
      name: config.name,
      network: config.network,
      connected: false,
      checkedAt: new Date().toISOString(),
      error: error instanceof Error ? error.message : "No se pudo consultar el router.",
    };
  }
}

async function getRouterStatus(_request: NextRequest) {
  const routers = await Promise.all(mikrotikRouterIds.map(getRouterStatusEntry));

  return successResponse({ routers });
}

export const GET = withAuth(getRouterStatus, { requiredPermission: "clientes.listado" });
