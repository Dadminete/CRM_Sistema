import { NextRequest } from "next/server";

import { eq } from "drizzle-orm";

import { withAuth } from "@/lib/api-auth";
import { errorResponse, successResponse } from "@/lib/api-response";
import { db } from "@/lib/db";
import { suscripciones } from "@/lib/db/schema";
import {
  isMikrotikAgentAction,
  isMikrotikAgentJobPayload,
  isMikrotikRouterId,
  type MikrotikAgentAction,
  type MikrotikAgentJobPayload,
  type MikrotikRouterId,
} from "@/lib/mikrotik/agent-protocol";
import { enqueueMikrotikAgentJob, getMikrotikRouterSnapshot } from "@/lib/mikrotik/agent-queue";

export const runtime = "nodejs";

type ActionInput = {
  routerId: MikrotikRouterId;
  address: string;
  action: MikrotikAgentAction;
  maxLimit?: string;
  suscripcionId?: string;
};

type RawActionInput = Record<string, unknown> & {
  routerId: MikrotikRouterId;
  address: string;
  action: MikrotikAgentAction;
};

type RouterSnapshot = NonNullable<Awaited<ReturnType<typeof getMikrotikRouterSnapshot>>>;
type ActionValidation = { snapshot: RouterSnapshot } | { error: string; status: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBaseActionInput(body: Record<string, unknown>): body is RawActionInput {
  return (
    typeof body.routerId === "string" &&
    isMikrotikRouterId(body.routerId) &&
    isMikrotikAgentAction(body.action) &&
    typeof body.address === "string"
  );
}

function isValidActionData(body: RawActionInput): boolean {
  const validAddress = isMikrotikAgentJobPayload({ address: body.address }, "cut");
  const validSpeed =
    body.action !== "speed" || isMikrotikAgentJobPayload({ address: body.address, maxLimit: body.maxLimit }, "speed");
  const validSubscriptionId = body.suscripcionId === undefined || typeof body.suscripcionId === "string";
  return validAddress && validSpeed && validSubscriptionId;
}

function parseActionInput(value: unknown): ActionInput | null {
  if (!isRecord(value) || !isBaseActionInput(value) || !isValidActionData(value)) return null;

  return {
    routerId: value.routerId,
    address: value.address,
    action: value.action,
    ...(typeof value.maxLimit === "string" ? { maxLimit: value.maxLimit } : {}),
    ...(typeof value.suscripcionId === "string" ? { suscripcionId: value.suscripcionId } : {}),
  };
}

async function validateSubscription(input: ActionInput): Promise<string | null> {
  if (!input.suscripcionId) return null;
  const subscriptionsForId = await db
    .select({
      mikrotikRouterId: suscripciones.mikrotikRouterId,
      mikrotikIdentificador: suscripciones.mikrotikIdentificador,
      estado: suscripciones.estado,
    })
    .from(suscripciones)
    .where(eq(suscripciones.id, input.suscripcionId))
    .limit(1);
  const subscription = subscriptionsForId.at(0);

  if (!subscription) return "La suscripción no existe.";
  if (input.action !== "reactivate" && subscription.estado !== "activo") return "La suscripción no está activa.";
  if (
    (subscription.mikrotikRouterId && subscription.mikrotikRouterId !== input.routerId) ||
    (subscription.mikrotikIdentificador && subscription.mikrotikIdentificador !== input.address)
  ) {
    return "La IP o el router no coincide con la suscripción seleccionada.";
  }
  return null;
}

function optionalString(values: Record<string, string>, key: string): string | null {
  const descriptor = Object.getOwnPropertyDescriptor(values, key);
  return descriptor && typeof descriptor.value === "string" ? descriptor.value : null;
}

function isOtherActiveCut(row: Record<string, string>, address: string, crmCutIds: string[]): boolean {
  const rowId = optionalString(row, ".id");
  return (
    row.address === address &&
    ["Cortes", "Morosos"].includes(row.list) &&
    row.disabled !== "true" &&
    (rowId === null || !crmCutIds.includes(rowId))
  );
}

function getReactivationError(input: ActionInput, addressLists: Record<string, string>[]): string | null {
  const comment = input.suscripcionId ? `CRM - corte por mora:${input.suscripcionId}` : "CRM - corte por mora:manual";
  const crmCuts = addressLists.filter(
    (row) => row.address === input.address && row.list === "Cortes" && row.comment === comment,
  );
  if (crmCuts.length === 0) return "No existe un corte administrado por el CRM para esta IP.";
  const crmCutIds = crmCuts.flatMap((row) => {
    const id = optionalString(row, ".id");
    return id === null ? [] : [id];
  });
  const otherActiveCut = addressLists.some((row) => isOtherActiveCut(row, input.address, crmCutIds));
  return otherActiveCut ? "La IP tiene otro bloqueo activo; no se puede reactivar." : null;
}

function getSnapshotActionError(input: ActionInput, snapshot: RouterSnapshot): string | null {
  const { queues, addressLists, firewallFilters } = snapshot.payload;
  if (input.action === "cut" && !firewallFilters.some((row) => row.comment === "CRM - bloqueo Cortes")) {
    return 'No existe la regla de firewall "CRM - bloqueo Cortes"; pide a tu administrador que la revise antes de cortar.';
  }

  if (input.action === "speed") {
    const queue = queues.find((row) =>
      optionalString(row, "target")
        ?.split(",")
        .some((target) => target.trim().split("/")[0] === input.address),
    );
    if (!queue || !optionalString(queue, ".id")) {
      return "No existe una Simple Queue para esa IP en la última sincronización.";
    }
  }

  if (input.action === "reactivate") return getReactivationError(input, addressLists);
  return null;
}

async function validateAction(input: ActionInput): Promise<ActionValidation> {
  const snapshot = await getMikrotikRouterSnapshot(input.routerId);
  if (!snapshot || Date.now() - new Date(snapshot.reportedAt).getTime() > 180_000) {
    return { error: "El router no ha sincronizado recientemente; no se puede poner una acción en cola.", status: 503 };
  }
  const subscriptionError = await validateSubscription(input);
  if (subscriptionError) return { error: subscriptionError, status: 409 };
  const snapshotError = getSnapshotActionError(input, snapshot);
  return snapshotError ? { error: snapshotError, status: 409 } : { snapshot };
}

async function updateClient(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return errorResponse("El cuerpo de la solicitud no es válido.", 400);
  }

  const input = parseActionInput(rawBody);
  if (!input) return errorResponse("Router, IP y acción MikroTik válida son obligatorios.", 400);

  const validation = await validateAction(input);
  if ("error" in validation) return errorResponse(validation.error, validation.status);

  const payload: MikrotikAgentJobPayload = {
    address: input.address,
    ...(input.suscripcionId ? { suscripcionId: input.suscripcionId } : {}),
    ...(input.action === "speed" && input.maxLimit ? { maxLimit: input.maxLimit } : {}),
  };

  try {
    const jobId = await enqueueMikrotikAgentJob(input.routerId, input.action, payload);
    const messages: Record<MikrotikAgentAction, string> = {
      speed: "Cambio de velocidad en cola; el router lo aplicará en su próxima sincronización.",
      cut: "Corte en cola; el router lo aplicará en su próxima sincronización.",
      reactivate: "Reactivación en cola; el router la aplicará en su próxima sincronización.",
    };
    return successResponse({ queued: true, jobId, message: messages[input.action] });
  } catch (error) {
    console.error("MikroTik client action queue failed:", error);
    return errorResponse(error instanceof Error ? error.message : "No se pudo poner la acción en cola.", 500);
  }
}

export const POST = withAuth(updateClient, { requiredPermission: "clientes.editar" });
