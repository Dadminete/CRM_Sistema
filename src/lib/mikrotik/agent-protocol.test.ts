import { describe, expect, it } from "vitest";

import {
  isMikrotikAgentJobPayload,
  isMikrotikAgentResults,
  isMikrotikRouterSnapshot,
  parseMikrotikAgentSyncPayload,
} from "./agent-protocol";

describe("MikroTik agent payload validation", () => {
  it("accepts bounded router snapshots and rejects malformed rows", () => {
    const snapshot = {
      identity: { name: "VPH" },
      resource: { uptime: "1d" },
      interfaces: [{ name: "ether1", running: "true" }],
      leases: [],
      queues: [],
      addressLists: [],
      firewallFilters: [],
      arpEntries: [],
    };

    expect(isMikrotikRouterSnapshot(snapshot)).toBe(true);
    expect(isMikrotikRouterSnapshot({ ...snapshot, interfaces: [{ name: { nested: true } }] })).toBe(false);
    expect(isMikrotikRouterSnapshot({ ...snapshot, unknown: [] })).toBe(true);
  });

  it("allows only valid action data for supported operations", () => {
    expect(isMikrotikAgentJobPayload({ address: "172.15.0.5", maxLimit: "2M/20M" }, "speed")).toBe(true);
    expect(isMikrotikAgentJobPayload({ address: "172.15.0.5", maxLimit: "2M/20M; /system/reboot" }, "speed")).toBe(
      false,
    );
    expect(isMikrotikAgentJobPayload({ address: "172.15.0.5" }, "reactivate")).toBe(true);
    expect(isMikrotikAgentJobPayload({ address: "not-an-ip" }, "reactivate")).toBe(false);
  });

  it("limits agent job result batches and validates result shape", () => {
    expect(isMikrotikAgentResults([{ jobId: "job-id", success: true }])).toBe(true);
    expect(isMikrotikAgentResults([{ jobId: "job-id", success: "true" }])).toBe(false);
    expect(
      isMikrotikAgentResults(Array.from({ length: 26 }, (_, index) => ({ jobId: String(index), success: true }))),
    ).toBe(false);
  });

  it("keeps sync read-only unless actions are explicitly enabled", () => {
    const payload = {
      routerId: "vph",
      snapshot: {
        identity: {},
        resource: {},
        interfaces: [],
        leases: [],
        queues: [],
        addressLists: [],
        firewallFilters: [],
        arpEntries: [],
      },
    };

    expect(parseMikrotikAgentSyncPayload(payload)?.allowActions).toBe(false);
    expect(parseMikrotikAgentSyncPayload({ ...payload, allowActions: true })?.allowActions).toBe(true);
    expect(parseMikrotikAgentSyncPayload({ ...payload, allowActions: "true" })).toBeNull();
    expect(parseMikrotikAgentSyncPayload({ ...payload, results: null })).toBeNull();
  });
});
