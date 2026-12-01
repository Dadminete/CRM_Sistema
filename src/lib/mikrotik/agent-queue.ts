import { and, eq, inArray, lt } from "drizzle-orm";

import { db } from "@/lib/db";
import { mikrotikAgentJobs, mikrotikRouterSnapshots, suscripciones } from "@/lib/db/schema";

import {
  isMikrotikAgentJobPayload,
  type MikrotikAgentAction,
  type MikrotikAgentJobPayload,
  type MikrotikAgentResult,
  type MikrotikRouterId,
  type MikrotikRouterSnapshot,
} from "./agent-protocol";

export async function enqueueMikrotikAgentJob(
  routerId: MikrotikRouterId,
  action: MikrotikAgentAction,
  payload: MikrotikAgentJobPayload,
): Promise<string> {
  if (!isMikrotikAgentJobPayload(payload, action)) {
    throw new Error("La acción MikroTik contiene datos no válidos.");
  }

  const jobs = await db
    .insert(mikrotikAgentJobs)
    .values({ routerId, action, payload })
    .returning({ id: mikrotikAgentJobs.id });
  const insertedJob = jobs.at(0);
  if (!insertedJob) throw new Error("No se pudo guardar la acción MikroTik en la cola.");
  return insertedJob.id;
}

export async function getMikrotikRouterSnapshot(routerId: MikrotikRouterId) {
  const snapshots = await db
    .select({
      payload: mikrotikRouterSnapshots.payload,
      reportedAt: mikrotikRouterSnapshots.reportedAt,
    })
    .from(mikrotikRouterSnapshots)
    .where(eq(mikrotikRouterSnapshots.routerId, routerId))
    .limit(1);

  const latestSnapshot = snapshots.at(0);
  return latestSnapshot
    ? {
        payload: latestSnapshot.payload as MikrotikRouterSnapshot,
        reportedAt: latestSnapshot.reportedAt,
      }
    : null;
}

export async function syncMikrotikAgent(
  routerId: MikrotikRouterId,
  snapshot: MikrotikRouterSnapshot,
  results: MikrotikAgentResult[],
  allowActions: boolean,
) {
  const now = new Date().toISOString();
  await db
    .insert(mikrotikRouterSnapshots)
    .values({ routerId, payload: snapshot, reportedAt: now })
    .onConflictDoUpdate({
      target: mikrotikRouterSnapshots.routerId,
      set: { payload: snapshot, reportedAt: now },
    });

  return db.transaction(async (tx) => {
    const leaseExpiredBefore = new Date(Date.now() - 120_000).toISOString();
    await tx
      .update(mikrotikAgentJobs)
      .set({ status: "pending", claimedAt: null })
      .where(
        and(
          eq(mikrotikAgentJobs.routerId, routerId),
          eq(mikrotikAgentJobs.status, "processing"),
          lt(mikrotikAgentJobs.claimedAt, leaseExpiredBefore),
        ),
      );

    const updateSubscriptionForResult = async (job: { action: string; payload: unknown }) => {
      const payload = job.payload as MikrotikAgentJobPayload;
      if (!payload.suscripcionId || (job.action !== "cut" && job.action !== "reactivate")) return;

      await tx
        .update(suscripciones)
        .set({
          mikrotikEstado: job.action === "cut" ? "cortado" : "activo",
          motivoCorte: job.action === "cut" ? "mora" : null,
          mikrotikUltimaSincronizacion: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(suscripciones.id, payload.suscripcionId),
            eq(suscripciones.mikrotikRouterId, routerId),
            eq(suscripciones.mikrotikIdentificador, payload.address),
          ),
        );
    };

    const processResult = async (result: MikrotikAgentResult) => {
      const jobs = await tx
        .select({
          id: mikrotikAgentJobs.id,
          action: mikrotikAgentJobs.action,
          payload: mikrotikAgentJobs.payload,
        })
        .from(mikrotikAgentJobs)
        .where(
          and(
            eq(mikrotikAgentJobs.id, result.jobId),
            eq(mikrotikAgentJobs.routerId, routerId),
            eq(mikrotikAgentJobs.status, "processing"),
          ),
        )
        .limit(1);
      const job = jobs.at(0);
      if (!job) return;

      await tx
        .update(mikrotikAgentJobs)
        .set({
          status: result.success ? "completed" : "failed",
          result: result.success ? { success: true } : null,
          error: result.success ? null : (result.error ?? "El router no completó la acción."),
          completedAt: now,
        })
        .where(eq(mikrotikAgentJobs.id, job.id));

      if (result.success) await updateSubscriptionForResult(job);
    };

    for (const result of results) await processResult(result);

    const claimPendingJobs = async () => {
      const pendingJobs = await tx
        .select({
          id: mikrotikAgentJobs.id,
          action: mikrotikAgentJobs.action,
          payload: mikrotikAgentJobs.payload,
        })
        .from(mikrotikAgentJobs)
        .where(and(eq(mikrotikAgentJobs.routerId, routerId), eq(mikrotikAgentJobs.status, "pending")))
        .orderBy(mikrotikAgentJobs.createdAt)
        .limit(10)
        .for("update", { skipLocked: true });

      if (pendingJobs.length > 0) {
        await tx
          .update(mikrotikAgentJobs)
          .set({ status: "processing", claimedAt: now })
          .where(
            and(
              eq(mikrotikAgentJobs.routerId, routerId),
              inArray(
                mikrotikAgentJobs.id,
                pendingJobs.map((job) => job.id),
              ),
            ),
          );
      }

      return pendingJobs.map((job) => ({
        id: job.id,
        action: job.action,
        payload: job.payload as MikrotikAgentJobPayload,
      }));
    };

    return allowActions ? claimPendingJobs() : [];
  });
}
