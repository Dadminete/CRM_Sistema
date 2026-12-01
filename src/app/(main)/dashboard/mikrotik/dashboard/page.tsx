"use client";

import { useCallback, useEffect, useState } from "react";

import { RefreshCw, Router } from "lucide-react";

type RouterStatus = {
  id: string;
  name: string;
  network: string | null;
  connected: boolean;
  checkedAt: string;
  uptime?: string | null;
  version?: string | null;
  boardName?: string | null;
  cpuLoad?: number | null;
  memoryFree?: number | null;
  memoryTotal?: number | null;
  interfacesUp?: number;
  interfacesTotal?: number;
  error?: string;
};

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return "-";
  return `${(bytes / 1024 / 1024).toFixed(0)} MiB`;
}

function formatRouterModel(router: RouterStatus): string {
  const model = [router.version, router.boardName].filter((value): value is string => Boolean(value)).join(" · ");
  return model.length > 0 ? model : "-";
}

function RouterCard({ router }: { router: RouterStatus }) {
  return (
    <article className="bg-card rounded-lg border p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="bg-muted rounded-md p-2">
            <Router className="size-5" aria-hidden="true" />
          </span>
          <div>
            <h2 className="font-semibold">{router.name}</h2>
            <p className="text-muted-foreground text-xs">{router.network ?? "Red no disponible"}</p>
          </div>
        </div>
        <span
          className={
            router.connected
              ? "rounded-full bg-emerald-500/10 px-2 py-1 text-xs text-emerald-700"
              : "bg-destructive/10 text-destructive rounded-full px-2 py-1 text-xs"
          }
        >
          {router.connected ? "Conectado" : "Sin conexión"}
        </span>
      </div>

      {router.connected ? (
        <dl className="mt-5 grid grid-cols-2 gap-4 text-sm">
          <div>
            <dt className="text-muted-foreground text-xs">Versión / modelo</dt>
            <dd className="mt-1">{formatRouterModel(router)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">Tiempo activo</dt>
            <dd className="mt-1">{router.uptime ?? "-"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">CPU</dt>
            <dd className="mt-1">{router.cpuLoad == null ? "-" : `${router.cpuLoad}%`}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">Memoria libre / total</dt>
            <dd className="mt-1">
              {formatBytes(router.memoryFree)} / {formatBytes(router.memoryTotal)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">Interfaces activas</dt>
            <dd className="mt-1">
              {router.interfacesUp ?? 0} / {router.interfacesTotal ?? 0}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-destructive mt-5 text-sm">{router.error ?? "No se pudo consultar el router."}</p>
      )}

      <p className="text-muted-foreground mt-5 text-xs">
        Última consulta: {new Date(router.checkedAt).toLocaleString()}
      </p>
    </article>
  );
}

export default function MikrotikDashboardPage() {
  const [routers, setRouters] = useState<RouterStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/mikrotik/routers/status", { cache: "no-store" });
      const json = (await response.json()) as {
        success?: boolean;
        error?: string;
        data?: { routers?: RouterStatus[] };
      };
      if (!response.ok || !json.success || !json.data) {
        throw new Error(json.error ?? "No se pudo consultar el estado de los routers.");
      }
      setRouters(json.data.routers ?? []);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Error consultando routers.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const initialRequest = window.setTimeout(() => void loadStatus(), 0);
    const timer = window.setInterval(() => void loadStatus(), 60_000);
    return () => {
      window.clearTimeout(initialRequest);
      window.clearInterval(timer);
    };
  }, [loadStatus]);

  return (
    <main className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Estado de routers MikroTik</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Disponibilidad, carga, memoria y enlaces de los routers registrados.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadStatus()}
          disabled={loading}
          className="hover:bg-muted inline-flex h-10 items-center gap-2 rounded-md border px-4 text-sm disabled:opacity-50"
        >
          <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
          Actualizar
        </button>
      </header>

      {error && <p className="border-destructive/40 bg-destructive/10 rounded-md border p-4 text-sm">{error}</p>}

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-live="polite">
        {routers.map((router) => (
          <RouterCard key={router.id} router={router} />
        ))}
        {!loading && routers.length === 0 && !error && (
          <p className="text-muted-foreground rounded-lg border p-6 text-sm">No hay routers configurados.</p>
        )}
      </section>
    </main>
  );
}
