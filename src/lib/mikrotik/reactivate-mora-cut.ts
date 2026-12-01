import type { MikrotikRouterId } from "@/lib/mikrotik/agent-protocol";
import { enqueueMikrotikAgentJob, getMikrotikRouterSnapshot } from "@/lib/mikrotik/agent-queue";

type ReactivationTarget = {
  routerId: MikrotikRouterId;
  address: string;
  suscripcionId: string;
};

export async function enqueueMoraCutReactivation({
  routerId,
  address,
  suscripcionId,
}: ReactivationTarget): Promise<string> {
  const snapshot = await getMikrotikRouterSnapshot(routerId);
  if (!snapshot || Date.now() - new Date(snapshot.reportedAt).getTime() > 180_000) {
    throw new Error("El router no ha sincronizado recientemente; no se puede reactivar.");
  }
  const targetComment = `CRM - corte por mora:${suscripcionId}`;
  const matchingCuts = snapshot.payload.addressLists.filter(
    (row) => row.address === address && row.list === "Cortes" && row.comment === targetComment,
  );
  if (matchingCuts.length === 0) throw new Error("No existe un corte por mora del CRM para esta suscripción.");

  const otherActiveCut = snapshot.payload.addressLists.some(
    (row) =>
      row.address === address &&
      ["Cortes", "Morosos"].includes(row.list) &&
      row.disabled !== "true" &&
      !matchingCuts.some((crmCut) => crmCut[".id"] === row[".id"]),
  );
  if (otherActiveCut) throw new Error("La IP tiene otro bloqueo activo; no se reactivó el servicio.");

  return enqueueMikrotikAgentJob(routerId, "reactivate", {
    address,
    suscripcionId,
  });
}
