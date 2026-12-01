import { NextRequest, NextResponse } from "next/server";

import { errorResponse } from "@/lib/api-response";
import { isAuthorizedMikrotikAgent, validateMikrotikAgentSyncPayload } from "@/lib/mikrotik/agent-protocol";
import { syncMikrotikAgent } from "@/lib/mikrotik/agent-queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 10;

const MAX_REQUEST_BYTES = 1024 * 1024;

function validationErrorResponse(request: NextRequest, message: string, code: string) {
  const routerId = request.headers.get("x-mikrotik-router-id");
  const diagnosticEnabled = request.headers.get("x-mikrotik-agent-diagnostic") === "true";

  if (diagnosticEnabled && routerId && isAuthorizedMikrotikAgent(routerId, request.headers.get("authorization"))) {
    const response = errorResponse(`${message} [${code}]`, 200, { code });
    response.headers.set("Cache-Control", "no-store");
    return response;
  }

  return errorResponse(message, 400, { code });
}

export async function POST(request: NextRequest) {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_REQUEST_BYTES) {
    return errorResponse("La sincronización excede el tamaño permitido.", 413);
  }

  const bodyText = await request.text();
  if (Buffer.byteLength(bodyText, "utf8") > MAX_REQUEST_BYTES) {
    return errorResponse("La sincronización excede el tamaño permitido.", 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    console.warn("MikroTik agent sync rejected request", { reason: "invalid_json" });
    return validationErrorResponse(request, "El cuerpo de sincronización no es JSON válido.", "invalid_json");
  }

  const validation = validateMikrotikAgentSyncPayload(body);
  if (!validation.ok) {
    console.warn("MikroTik agent sync rejected request", { reason: validation.reason });
    return validationErrorResponse(
      request,
      "El estado o los resultados del agente tienen un formato no válido.",
      validation.reason,
    );
  }

  const payload = validation.payload;
  if (!isAuthorizedMikrotikAgent(payload.routerId, request.headers.get("authorization"))) {
    return errorResponse("Agente MikroTik no autorizado.", 401);
  }

  try {
    const jobs = await syncMikrotikAgent(payload.routerId, payload.snapshot, payload.results, payload.allowActions);
    return NextResponse.json({ success: true, jobs }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error(`MikroTik agent sync failed (${payload.routerId}):`, error);
    return errorResponse("No se pudo guardar la sincronización del router.", 500);
  }
}
