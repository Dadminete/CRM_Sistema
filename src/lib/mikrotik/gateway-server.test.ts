import { describe, expect, it } from "vitest";

import { isAuthorized, validateOperation } from "./gateway-security";

const token = "this-is-a-test-token-that-is-at-least-32-characters";

describe("MikroTik gateway request validation", () => {
  it("allows only read-only RouterOS print paths", () => {
    expect(
      validateOperation({
        operation: "print",
        routerId: "vph",
        path: "/queue/simple/print",
        attributes: {},
      }),
    ).not.toBeNull();

    expect(
      validateOperation({
        operation: "print",
        routerId: "vph",
        path: "/system/reboot",
        attributes: {},
      }),
    ).toBeNull();
  });

  it("requires a matching client IP for queue speed changes", () => {
    const request = {
      operation: "command",
      routerId: "vph",
      path: "/queue/simple/set",
      attributes: { ".id": "*1", "max-limit": "2M/20M" },
      guardAddress: "172.15.0.100",
    };

    expect(validateOperation(request)).not.toBeNull();
    expect(validateOperation({ ...request, guardAddress: "172.15.0.999" })).toBeNull();
    expect(
      validateOperation({
        ...request,
        attributes: { ...request.attributes, "max-limit": "2M/20M/1M" },
      }),
    ).toBeNull();
    expect(
      validateOperation({
        ...request,
        path: "/system/reboot",
        attributes: {},
      }),
    ).toBeNull();
  });

  it("requires a strong bearer token and compares it in constant time", () => {
    expect(isAuthorized(`Bearer ${token}`, token)).toBe(true);
    expect(isAuthorized(`Bearer ${token.slice(0, -1)}x`, token)).toBe(false);
    expect(isAuthorized(`Bearer ${token}`, "short")).toBe(false);
  });
});
