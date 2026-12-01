import { timingSafeEqual } from "node:crypto";

export const mikrotikRouterIds = ["vph", "dhcp", "balanceador"] as const;
export type MikrotikRouterId = (typeof mikrotikRouterIds)[number];

export type MikrotikRouterSnapshot = {
  identity: Record<string, string>;
  resource: Record<string, string>;
  interfaces: Record<string, string>[];
  leases: Record<string, string>[];
  queues: Record<string, string>[];
  addressLists: Record<string, string>[];
  firewallFilters: Record<string, string>[];
  arpEntries: Record<string, string>[];
};

export type MikrotikAgentAction = "speed" | "cut" | "reactivate";

export type MikrotikAgentJobPayload = {
  address: string;
  suscripcionId?: string;
  maxLimit?: string;
};

export type MikrotikAgentResult = {
  jobId: string;
  success: boolean;
  error?: string;
};

export type MikrotikAgentSyncPayload = {
  routerId: MikrotikRouterId;
  snapshot: MikrotikRouterSnapshot;
  results: MikrotikAgentResult[];
  allowActions: boolean;
};

export type MikrotikAgentSyncPayloadValidation =
  | { ok: true; payload: MikrotikAgentSyncPayload }
  | {
      ok: false;
      reason: "invalid_object" | "invalid_router_id" | "invalid_allow_actions" | "invalid_snapshot" | "invalid_results";
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isMikrotikRouterId(value: string): value is MikrotikRouterId {
  return mikrotikRouterIds.some((routerId) => routerId === value);
}

export function isMikrotikAgentAction(value: unknown): value is MikrotikAgentAction {
  return value === "speed" || value === "cut" || value === "reactivate";
}

export function isAuthorizedMikrotikAgent(routerId: string, authorization: string | null): boolean {
  if (!isMikrotikRouterId(routerId) || !authorization?.startsWith("Bearer ")) return false;
  const expectedToken = getExpectedToken(routerId);
  if (!expectedToken || expectedToken.length < 32) return false;

  const provided = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(expectedToken);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function getExpectedToken(routerId: MikrotikRouterId): string | undefined {
  switch (routerId) {
    case "vph":
      return process.env.MIKROTIK_AGENT_VPH_TOKEN;
    case "dhcp":
      return process.env.MIKROTIK_AGENT_DHCP_TOKEN;
    case "balanceador":
      return process.env.MIKROTIK_AGENT_BALANCEADOR_TOKEN;
  }
}

function normalizeStringRecord(value: unknown): Record<string, string> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > 128) return null;
  if (
    entries.some(
      ([, item]) =>
        (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean") ||
        String(item).length > 2048,
    )
  ) {
    return null;
  }
  return Object.fromEntries(entries.map(([key, item]) => [key, String(item)]));
}

function normalizeRows(value: unknown): Record<string, string>[] | null {
  if (!Array.isArray(value) || value.length > 5000) return null;
  const rows: Record<string, string>[] = [];
  for (const item of value) {
    const row = normalizeStringRecord(item);
    if (!row) return null;
    rows.push(row);
  }
  return rows;
}

export function normalizeMikrotikRouterSnapshot(value: unknown): MikrotikRouterSnapshot | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const snapshot = value as Record<string, unknown>;
  const normalized = {
    identity: normalizeStringRecord(snapshot.identity),
    resource: normalizeStringRecord(snapshot.resource),
    interfaces: normalizeRows(snapshot.interfaces),
    leases: normalizeRows(snapshot.leases),
    queues: normalizeRows(snapshot.queues),
    addressLists: normalizeRows(snapshot.addressLists),
    firewallFilters: normalizeRows(snapshot.firewallFilters),
    arpEntries: normalizeRows(snapshot.arpEntries),
  };
  return Object.values(normalized).every(Boolean) ? (normalized as MikrotikRouterSnapshot) : null;
}

export function isMikrotikRouterSnapshot(value: unknown): value is MikrotikRouterSnapshot {
  return normalizeMikrotikRouterSnapshot(value) !== null;
}

export function isMikrotikAgentResults(value: unknown): value is MikrotikAgentResult[] {
  return (
    Array.isArray(value) &&
    value.length <= 25 &&
    value.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        !Array.isArray(item) &&
        typeof item.jobId === "string" &&
        item.jobId.length <= 36 &&
        typeof item.success === "boolean" &&
        (item.error === undefined || (typeof item.error === "string" && item.error.length <= 1000)),
    )
  );
}

export function validateMikrotikAgentSyncPayload(value: unknown): MikrotikAgentSyncPayloadValidation {
  if (!isRecord(value)) return { ok: false, reason: "invalid_object" };
  if (typeof value.routerId !== "string" || !isMikrotikRouterId(value.routerId)) {
    return { ok: false, reason: "invalid_router_id" };
  }
  if (value.allowActions !== undefined && typeof value.allowActions !== "boolean") {
    return { ok: false, reason: "invalid_allow_actions" };
  }

  const snapshot = normalizeMikrotikRouterSnapshot(value.snapshot);
  if (!snapshot) return { ok: false, reason: "invalid_snapshot" };

  const results = value.results === undefined ? [] : value.results;
  if (!isMikrotikAgentResults(results)) return { ok: false, reason: "invalid_results" };

  return {
    ok: true,
    payload: {
      routerId: value.routerId,
      snapshot,
      results,
      allowActions: value.allowActions === true,
    },
  };
}

export function parseMikrotikAgentSyncPayload(value: unknown): MikrotikAgentSyncPayload | null {
  const validation = validateMikrotikAgentSyncPayload(value);
  return validation.ok ? validation.payload : null;
}

export function isMikrotikAgentJobPayload(
  value: unknown,
  action: MikrotikAgentAction,
): value is MikrotikAgentJobPayload {
  if (!isRecord(value) || typeof value.address !== "string" || !isIpv4(value.address)) return false;
  if (value.suscripcionId !== undefined && typeof value.suscripcionId !== "string") return false;
  if (action === "speed") return isRateLimit(value.maxLimit);
  return true;
}

function isIpv4(value: string): boolean {
  const octets = value.split(".");
  return (
    octets.length === 4 &&
    octets.every(
      (octet) =>
        octet.length > 0 &&
        octet.length <= 3 &&
        [...octet].every((char) => char >= "0" && char <= "9") &&
        Number(octet) <= 255,
    )
  );
}

function isRateLimit(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 40) return false;
  const parts = value.split("/");
  return parts.length === 2 && parts.every(isRateLimitPart);
}

function isRateLimitPart(value: string): boolean {
  const suffix = value.at(-1);
  const number = suffix && ["k", "m", "g"].includes(suffix.toLowerCase()) ? value.slice(0, -1) : value;
  const parts = number.split(".");
  const isDigits = (part: string) => part.length > 0 && [...part].every((char) => char >= "0" && char <= "9");
  return parts.length <= 2 && isDigits(parts[0]) && (parts.length === 1 || isDigits(parts[1]));
}
