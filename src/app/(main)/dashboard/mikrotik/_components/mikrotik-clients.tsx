"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Link2, Save, Scissors, X } from "lucide-react";
import { toast } from "sonner";

type RouterId = "vph" | "dhcp" | "balanceador";
type SortField = "name" | "ip" | "mac" | "limit" | "status";

type MikrotikClient = {
  id: string | null;
  address: string | null;
  macAddress: string | null;
  hostName: string | null;
  comment: string | null;
  status: string | null;
  serviceStatus: "activo" | "cortado";
  lastSeen: string | null;
  queue: {
    name: string | null;
    maxLimit: string | null;
    disabled: boolean;
  } | null;
  crm?: {
    clienteId: string;
    suscripcionId: string;
    nombre: string;
    codigoCliente: string;
  } | null;
};

type CrmSubscription = {
  id: string;
  cliente_id: string;
  cliente_nombre: string;
  cliente_apellidos: string;
  codigo_cliente: string;
  numero_contrato: string;
  plan_nombre: string | null;
  servicio_nombre: string | null;
  equipos: Array<{ id: string; tipoEquipo: string; macAddress: string | null; ipAsignada: string | null }>;
};

type ApiResponse = {
  success: boolean;
  error?: string;
  data?: {
    router: { id: RouterId; name: string; network: string };
    clients: MikrotikClient[];
  };
};

const routers: Array<{ id: RouterId; label: string }> = [
  { id: "vph", label: "VPH · 172.15.0.0/21" },
  { id: "dhcp", label: "DHCP Server · 172.16.0.0/21" },
  { id: "balanceador", label: "Balanceador · 172.17.0.0/21" },
];

const parseRouterOsRate = (value: string) => {
  const match = value.trim().match(/^(\d+(?:\.\d+)?)([kKmMgG])?(?:bps)?$/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = (match[2] ?? "").toUpperCase();
  return unit === "G"
    ? amount * 1_000_000_000
    : unit === "M"
      ? amount * 1_000_000
      : unit === "K"
        ? amount * 1_000
        : amount;
};

const isDefaultOneKLimit = (limit: string | null) => {
  if (!limit) return false;
  const rates = limit.split("/").map(parseRouterOsRate);
  return rates.length === 2 && rates.every((rate) => rate === 1_000);
};

const formatRate = (value: string) => {
  const bitsPerSecond = parseRouterOsRate(value);
  if (bitsPerSecond === null) return value.trim();
  const kbps = bitsPerSecond / 1_000;
  const mbps = bitsPerSecond / 1_000_000;
  const format = (amount: number) =>
    Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace(/\.00$/, "");
  return `${format(kbps)} Kbps (${format(mbps)} Mbps)`;
};

export function MikrotikClients() {
  const [routerId, setRouterId] = useState<RouterId | null>(null);
  const [clients, setClients] = useState<MikrotikClient[]>([]);
  const [routerName, setRouterName] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionKey, setActionKey] = useState<string | null>(null);
  const [limits, setLimits] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [searchTerm, setSearchTerm] = useState("");
  const [sortField, setSortField] = useState<SortField>("name");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [linkingClient, setLinkingClient] = useState<MikrotikClient | null>(null);
  const [crmSearch, setCrmSearch] = useState("");
  const [crmSubscriptions, setCrmSubscriptions] = useState<CrmSubscription[]>([]);
  const [selectedSubscriptionId, setSelectedSubscriptionId] = useState("");
  const [selectedEquipmentId, setSelectedEquipmentId] = useState("");
  const [loadingCrm, setLoadingCrm] = useState(false);
  const [savingLink, setSavingLink] = useState(false);

  const loadClients = useCallback(async () => {
    if (!routerId) {
      setClients([]);
      setRouterName("");
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const response = await fetch(`/api/mikrotik/clients?routerId=${routerId}`, { cache: "no-store" });
      const json = (await response.json()) as ApiResponse;
      if (!response.ok || !json.success || !json.data) {
        throw new Error(json.error || "No se pudieron consultar los clientes del MikroTik");
      }

      setClients(json.data.clients);
      setRouterName(json.data.router.name);
      setLimits(
        Object.fromEntries(
          json.data.clients
            .filter((client) => client.address)
            .map((client) => [client.address!, client.queue?.maxLimit || ""]),
        ),
      );
    } catch (requestError) {
      setClients([]);
      setError(requestError instanceof Error ? requestError.message : "Error consultando MikroTik");
    } finally {
      setLoading(false);
    }
  }, [routerId]);

  useEffect(() => {
    void loadClients();
    const timer = window.setInterval(() => void loadClients(), 60_000);
    return () => window.clearInterval(timer);
  }, [loadClients]);

  const filteredClients = useMemo(() => {
    const normalize = (value: string | null | undefined) =>
      (value ?? "")
        .toLocaleLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
    const search = normalize(searchTerm.trim());

    const filtered = clients.filter((client) => {
      if (!search && isDefaultOneKLimit(client.queue?.maxLimit ?? null)) return false;
      if (!search) return true;
      return [
        client.comment,
        client.hostName,
        client.address,
        client.macAddress,
        client.queue?.name,
        client.queue?.maxLimit,
        client.status,
        client.serviceStatus,
      ].some((value) => normalize(value).includes(search));
    });

    const ipParts = (value: string | null) => (value ?? "").split(".").map((part) => Number.parseInt(part, 10) || 0);
    const compare = (left: MikrotikClient, right: MikrotikClient) => {
      let result = 0;
      if (sortField === "ip") {
        const a = ipParts(left.address);
        const b = ipParts(right.address);
        result = a.map((part, index) => part - b[index]).find((value) => value !== 0) ?? 0;
      } else if (sortField === "limit") {
        result = (left.queue?.maxLimit ?? "").localeCompare(right.queue?.maxLimit ?? "", undefined, {
          numeric: true,
        });
      } else {
        const value = (client: MikrotikClient) =>
          sortField === "name"
            ? client.comment || client.hostName || ""
            : sortField === "mac"
              ? client.macAddress || ""
              : client.serviceStatus;
        result = value(left).localeCompare(value(right), undefined, { numeric: true, sensitivity: "base" });
      }
      return sortDirection === "asc" ? result : -result;
    };

    return [...filtered].sort(compare);
  }, [clients, searchTerm, sortDirection, sortField]);

  const pageCount = Math.max(1, Math.ceil(filteredClients.length / pageSize));
  const visibleClients = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredClients.slice(start, start + pageSize);
  }, [filteredClients, page, pageSize]);

  useEffect(() => {
    setPage(1);
  }, [routerId, pageSize, searchTerm, sortDirection, sortField]);

  const requestSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection((current) => (current === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDirection("asc");
    }
  };

  const formatBandwidth = (limit: string | null) => (limit ? limit.split("/").map(formatRate).join(" / ") : "-");

  const loadCrmSubscriptions = async (search = "") => {
    setLoadingCrm(true);
    try {
      const fetchSubscriptions = async (term: string) => {
        const response = await fetch(`/api/suscripciones?search=${encodeURIComponent(term)}`, { cache: "no-store" });
        const json = (await response.json()) as { success?: boolean; data?: { suscripciones?: CrmSubscription[] } };
        if (!response.ok || !json.success) throw new Error("No se pudieron cargar las suscripciones del CRM");
        return json.data?.suscripciones ?? [];
      };

      let subscriptions = await fetchSubscriptions(search.trim());
      const terms = search.trim().split(/\s+/).filter(Boolean);
      if (subscriptions.length === 0 && terms.length > 1) {
        for (const term of terms) {
          subscriptions = await fetchSubscriptions(term);
          if (subscriptions.length > 0) break;
        }
      }
      setCrmSubscriptions(subscriptions);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Error cargando clientes del CRM");
    } finally {
      setLoadingCrm(false);
    }
  };

  const openLinkModal = (client: MikrotikClient) => {
    setLinkingClient(client);
    setCrmSearch(client.comment || client.hostName || "");
    setSelectedSubscriptionId(client.crm?.suscripcionId ?? "");
    setSelectedEquipmentId("");
    void loadCrmSubscriptions(client.comment || client.hostName || "");
  };

  const selectedCrmSubscription = crmSubscriptions.find((item) => item.id === selectedSubscriptionId);

  const saveLink = async () => {
    if (!linkingClient?.address || !routerId || !selectedSubscriptionId) return;
    setSavingLink(true);
    setError(null);
    try {
      const response = await fetch("/api/mikrotik/clients/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          routerId,
          address: linkingClient.address,
          suscripcionId: selectedSubscriptionId,
          equipoId: selectedEquipmentId || null,
        }),
      });
      const json = (await response.json()) as { success?: boolean; error?: string };
      if (!response.ok || !json.success) throw new Error(json.error || "No se pudo guardar la vinculación");
      setLinkingClient(null);
      await loadClients();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Error guardando vinculación");
    } finally {
      setSavingLink(false);
    }
  };

  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);

  const runAction = async (client: MikrotikClient, action: "speed" | "cut" | "reactivate") => {
    if (!client.address) return;
    if (action === "cut" && !window.confirm(`¿Confirmas cortar el servicio de ${client.address}?`)) return;

    const key = `${action}-${client.address}`;
    setActionKey(key);
    setError(null);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 25_000);

    try {
      const response = await fetch("/api/mikrotik/clients/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          routerId,
          address: client.address,
          action,
          maxLimit: limits[client.address],
          suscripcionId: action === "speed" ? undefined : client.crm?.suscripcionId,
        }),
        signal: controller.signal,
      });
      const json = (await response.json()) as ApiResponse & {
        data?: { queued?: boolean; message?: string };
      };
      if (!response.ok || !json.success) throw new Error(json.error || "No se pudo ejecutar la acción");
      if (json.data?.queued) {
        toast.info(json.data.message ?? "Acción MikroTik en cola");
      } else {
        await loadClients();
      }
    } catch (requestError) {
      setError(
        requestError instanceof DOMException && requestError.name === "AbortError"
          ? "La acción tardó demasiado. Verifica el estado del router y vuelve a intentarlo."
          : requestError instanceof Error
            ? requestError.message
            : "Error ejecutando acción",
      );
    } finally {
      window.clearTimeout(timeout);
      setActionKey(null);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Clientes MikroTik</h1>
        <p className="text-muted-foreground">
          Consulta Simple Queues, leases DHCP complementarios y estado de servicio de cada router.
        </p>
      </div>

      <div className="flex flex-col items-start gap-3">
        <div
          className="bg-muted/40 flex flex-wrap gap-1 rounded-lg border p-1"
          role="tablist"
          aria-label="Routers MikroTik"
        >
          {routers.map((router) => {
            const [name, network] = router.label.split(" Â· ");
            return (
              <button
                key={router.id}
                type="button"
                role="tab"
                aria-selected={router.id === routerId}
                onClick={() => setRouterId(router.id)}
                className={`rounded-md px-3 py-2 text-left text-xs transition ${
                  router.id === routerId ? "bg-background shadow-sm" : "text-muted-foreground hover:bg-background/70"
                }`}
              >
                <span className="block font-medium">{name}</span>
                <span className="text-muted-foreground">{network}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => void loadClients()}
          disabled={loading}
          className="hover:bg-muted h-10 rounded-md border px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading ? "Consultando..." : "Actualizar"}
        </button>
        {routerName && <span className="text-muted-foreground text-sm">Conectado a {routerName}</span>}
        <div className="flex w-full flex-wrap items-center gap-3">
          {routerId && (
            <input
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              placeholder="Buscar nombre, equipo, IP, MAC, límite o estado..."
              className="bg-background h-10 min-w-64 flex-1 rounded-md border px-3 text-sm md:w-1/2 md:flex-none"
              aria-label="Buscar clientes MikroTik"
            />
          )}
          {routerId && (
            <select
              value={sortField}
              onChange={(event) => setSortField(event.target.value as SortField)}
              className="bg-background h-10 rounded-md border px-3 text-sm"
              aria-label="Ordenar clientes por"
            >
              <option value="name">Ordenar: nombre</option>
              <option value="ip">Ordenar: IP</option>
              <option value="mac">Ordenar: MAC</option>
              <option value="limit">Ordenar: límite</option>
              <option value="status">Ordenar: estado</option>
            </select>
          )}
          {routerId && (
            <button
              type="button"
              onClick={() => setSortDirection((current) => (current === "asc" ? "desc" : "asc"))}
              className="hover:bg-muted h-10 rounded-md border px-3 text-sm"
              aria-label="Cambiar dirección de orden"
            >
              {sortDirection === "asc" ? "A → Z" : "Z → A"}
            </button>
          )}
        </div>
      </div>

      {error && <div className="border-destructive/40 bg-destructive/10 rounded-md border p-4 text-sm">{error}</div>}

      {!routerId && !loading && (
        <div className="bg-card text-muted-foreground rounded-lg border p-10 text-center text-sm">
          Selecciona un router para consultar sus Simple Queues, leases DHCP y estado de servicio.
        </div>
      )}

      {routerId && (
        <div className="bg-card overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 border-b text-left">
              <tr>
                <th className="px-4 py-3 font-medium">
                  <button type="button" onClick={() => requestSort("name")} className="hover:text-primary">
                    Cliente / equipo {sortField === "name" && (sortDirection === "asc" ? "↑" : "↓")}
                  </button>
                </th>
                <th className="px-4 py-3 font-medium">
                  <button type="button" onClick={() => requestSort("ip")} className="hover:text-primary">
                    IP {sortField === "ip" && (sortDirection === "asc" ? "↑" : "↓")}
                  </button>
                </th>
                <th className="px-4 py-3 font-medium">
                  <button type="button" onClick={() => requestSort("mac")} className="hover:text-primary">
                    MAC {sortField === "mac" && (sortDirection === "asc" ? "↑" : "↓")}
                  </button>
                </th>
                <th className="px-4 py-3 font-medium">Queue</th>
                <th className="px-4 py-3 font-medium">Límite</th>
                <th className="px-4 py-3 font-medium">Estado</th>
                <th className="px-4 py-3 font-medium">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {!loading && clients.length === 0 && (
                <tr>
                  <td colSpan={7} className="text-muted-foreground px-4 py-8 text-center">
                    {searchTerm
                      ? "No se encontraron clientes con esa búsqueda."
                      : "No se encontraron clientes en este router."}
                  </td>
                </tr>
              )}
              {visibleClients.map((client) => (
                <tr key={client.id ?? `${client.address}-${client.macAddress}`} className="hover:bg-muted/20">
                  <td className="px-4 py-3">
                    <div className="font-medium">
                      {client.queue?.name || client.comment || client.hostName || "Sin identificar"}
                    </div>
                    {client.crm && (
                      <div className="mt-1 inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                        <CheckCircle2 className="size-3" aria-hidden="true" />
                        Vinculado: {client.crm.nombre}
                      </div>
                    )}
                    {client.hostName && client.comment && (
                      <div className="text-muted-foreground text-xs">{client.hostName}</div>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">{client.address || "-"}</td>
                  <td className="px-4 py-3 font-mono text-xs">{client.macAddress || "-"}</td>
                  <td className="px-4 py-3">{client.queue?.name || "Sin queue"}</td>
                  <td className="px-4 py-3">
                    <input
                      value={client.address ? limits[client.address] || client.queue?.maxLimit || "" : ""}
                      onChange={(event) => {
                        if (client.address)
                          setLimits((current) => ({ ...current, [client.address!]: event.target.value }));
                      }}
                      placeholder="2M/20M"
                      className="bg-background h-8 w-28 rounded border px-2 font-mono text-xs"
                      aria-label={`Límite de ${client.address || "cliente"}`}
                    />
                    <span className="text-muted-foreground mt-1 block font-mono text-[11px]">
                      max-limit: {client.queue?.maxLimit || "Sin límite"}
                    </span>
                    <span className="text-muted-foreground mt-1 block font-mono text-[11px]">
                      {formatBandwidth(client.queue?.maxLimit || null)}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={
                        client.serviceStatus === "cortado"
                          ? "bg-destructive/10 text-destructive rounded-full px-2 py-1 text-xs"
                          : "rounded-full bg-emerald-500/10 px-2 py-1 text-xs text-emerald-700"
                      }
                    >
                      {client.serviceStatus}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => openLinkModal(client)}
                        disabled={!client.address || actionKey !== null}
                        className="hover:bg-muted rounded border p-2 text-xs disabled:opacity-50"
                        title={client.crm ? "Actualizar vinculación CRM" : "Vincular con cliente CRM"}
                        aria-label={`${client.crm ? "Actualizar vinculación de" : "Vincular"} ${client.address || "cliente"} con el CRM`}
                      >
                        <Link2 className="size-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void runAction(client, "speed")}
                        disabled={!client.address || actionKey !== null}
                        className="hover:bg-muted rounded border p-2 text-xs disabled:opacity-50"
                        title="Guardar velocidad"
                        aria-label={`Guardar velocidad de ${client.address || "cliente"}`}
                      >
                        {actionKey === `speed-${client.address}` ? (
                          <span className="text-muted-foreground text-[11px]">...</span>
                        ) : (
                          <Save className="size-4" aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(client, client.serviceStatus === "cortado" ? "reactivate" : "cut")
                        }
                        disabled={!client.address || actionKey !== null}
                        className="hover:bg-muted rounded border p-2 text-xs disabled:opacity-50"
                        title={client.serviceStatus === "cortado" ? "Reactivar servicio" : "Cortar servicio"}
                        aria-label={`${client.serviceStatus === "cortado" ? "Reactivar" : "Cortar"} ${client.address || "cliente"}`}
                      >
                        {actionKey === `cut-${client.address}` || actionKey === `reactivate-${client.address}` ? (
                          "..."
                        ) : client.serviceStatus === "cortado" ? (
                          <CheckCircle2 className="size-4 text-emerald-600" aria-hidden="true" />
                        ) : (
                          <Scissors className="text-destructive size-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {routerId && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <div className="text-muted-foreground flex items-center gap-2">
            <span>Mostrar</span>
            <select
              value={pageSize}
              onChange={(event) => setPageSize(Number(event.target.value))}
              className="bg-background h-9 rounded-md border px-2"
              aria-label="Clientes por página"
            >
              {[10, 20, 50, 100].map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
            <span>
              {filteredClients.length} de {clients.length} clientes
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              disabled={page === 1 || loading}
              className="hover:bg-muted rounded-md border px-3 py-2 text-xs disabled:opacity-50"
            >
              Anterior
            </button>
            <span className="text-muted-foreground min-w-20 text-center text-xs">
              Página {page} de {pageCount}
            </span>
            <button
              type="button"
              onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
              disabled={page === pageCount || loading}
              className="hover:bg-muted rounded-md border px-3 py-2 text-xs disabled:opacity-50"
            >
              Siguiente
            </button>
          </div>
        </div>
      )}

      {linkingClient && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-background max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border p-6 shadow-xl">
            <div className="mb-5 flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold">Vincular cliente MikroTik con el CRM</h2>
                <p className="text-muted-foreground mt-1 text-sm">
                  {linkingClient.comment || linkingClient.address} · {linkingClient.address} ·{" "}
                  {linkingClient.macAddress || "Sin MAC ARP"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLinkingClient(null)}
                className="hover:bg-muted rounded p-2"
                aria-label="Cerrar vinculación"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="flex gap-2">
              <input
                value={crmSearch}
                onChange={(event) => setCrmSearch(event.target.value)}
                placeholder="Buscar por nombre, código o contrato"
                className="bg-background h-10 flex-1 rounded-md border px-3 text-sm"
              />
              <button
                type="button"
                onClick={() => void loadCrmSubscriptions(crmSearch)}
                disabled={loadingCrm}
                className="hover:bg-muted rounded-md border px-3 text-sm disabled:opacity-50"
              >
                Buscar
              </button>
            </div>

            <div className="mt-4 space-y-2">
              {crmSubscriptions.map((subscription) => (
                <button
                  key={subscription.id}
                  type="button"
                  onClick={() => {
                    setSelectedSubscriptionId(subscription.id);
                    setSelectedEquipmentId("");
                  }}
                  className={`w-full rounded-md border p-3 text-left text-sm ${
                    selectedSubscriptionId === subscription.id ? "border-primary bg-primary/5" : "hover:bg-muted/40"
                  }`}
                >
                  <span className="block font-medium">
                    {subscription.cliente_nombre} {subscription.cliente_apellidos} · {subscription.codigo_cliente}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {subscription.plan_nombre || subscription.servicio_nombre || "Sin plan/servicio"} ·{" "}
                    {subscription.numero_contrato}
                  </span>
                </button>
              ))}
              {!loadingCrm && crmSubscriptions.length === 0 && (
                <p className="text-muted-foreground py-6 text-center text-sm">
                  No se encontraron suscripciones activas.
                </p>
              )}
            </div>

            {selectedCrmSubscription && (
              <div className="mt-5">
                <label className="text-sm font-medium" htmlFor="mikrotik-equipo-select">
                  Equipo existente del cliente (opcional; si no eliges uno se creará automáticamente)
                </label>
                <select
                  id="mikrotik-equipo-select"
                  value={selectedEquipmentId}
                  onChange={(event) => setSelectedEquipmentId(event.target.value)}
                  className="bg-background mt-2 h-10 w-full rounded-md border px-3 text-sm"
                >
                  <option value="">Crear equipo MikroTik automáticamente</option>
                  {selectedCrmSubscription.equipos.map((equipment) => (
                    <option key={equipment.id} value={equipment.id}>
                      {equipment.tipoEquipo} · {equipment.ipAsignada || "Sin IP"} · {equipment.macAddress || "Sin MAC"}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setLinkingClient(null)}
                className="hover:bg-muted rounded-md border px-4 py-2 text-sm"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void saveLink()}
                disabled={!selectedSubscriptionId || savingLink}
                className="bg-primary text-primary-foreground rounded-md px-4 py-2 text-sm disabled:opacity-50"
              >
                {savingLink ? "Guardando..." : "Guardar vinculación"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
