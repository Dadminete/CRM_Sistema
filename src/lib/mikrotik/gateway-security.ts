import { timingSafeEqual } from "node:crypto";

export type GatewayOperation = {
  operation: "print" | "command";
  routerId: string;
  path: string;
  attributes: Record<string, string>;
  guardAddress?: string;
};

const printPaths = new Set([
  "/ip/dhcp-server/lease/print",
  "/queue/simple/print",
  "/ip/firewall/address-list/print",
  "/ip/arp/print",
  "/ip/firewall/filter/print",
  "/system/resource/print",
  "/system/identity/print",
  "/interface/print",
]);

const routerIds = new Set(["vph", "dhcp", "balanceador"]);

function isRateLimitPart(value: string): boolean {
  const suffix = value.at(-1);
  const number = suffix && ["k", "m", "g"].includes(suffix.toLowerCase()) ? value.slice(0, -1) : value;
  const parts = number.split(".");
  const isDigits = (part: string) => part.length > 0 && [...part].every((char) => char >= "0" && char <= "9");
  if (parts.length > 2) return false;
  return isDigits(parts[0]) && (parts.length === 1 || isDigits(parts[1]));
}

function isRateLimit(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = value.split("/");
  return parts.length === 2 && isRateLimitPart(parts[0]) && isRateLimitPart(parts[1]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

function isGatewayOperation(value: unknown): value is "print" | "command" {
  return value === "print" || value === "command";
}

function isIpv4(value: unknown): value is string {
  if (typeof value !== "string") return false;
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

function hasOnlyKeys(attributes: Record<string, string>, allowedKeys: string[]): boolean {
  return Object.keys(attributes).every((key) => allowedKeys.includes(key));
}

function hasAttribute(attributes: Record<string, string>, key: string): boolean {
  return Object.hasOwn(attributes, key);
}

function makeOperation(
  routerId: string,
  path: string,
  attributes: Record<string, string>,
  guardAddress?: string,
): GatewayOperation {
  return { operation: "command", routerId, path, attributes, ...(guardAddress ? { guardAddress } : {}) };
}

function validateQueueSet(
  routerId: string,
  path: string,
  attributes: Record<string, string>,
  guardAddress: unknown,
): GatewayOperation | null {
  const valid =
    hasOnlyKeys(attributes, [".id", "max-limit"]) &&
    Boolean(attributes[".id"]) &&
    hasAttribute(attributes, "max-limit") &&
    isRateLimit(attributes["max-limit"]) &&
    isIpv4(guardAddress);
  return valid ? makeOperation(routerId, path, attributes, guardAddress) : null;
}

function validateAddressListAdd(
  routerId: string,
  path: string,
  attributes: Record<string, string>,
  guardAddress: unknown,
): GatewayOperation | null {
  const address = attributes.address;
  const valid =
    hasOnlyKeys(attributes, ["address", "list", "comment"]) &&
    isIpv4(address) &&
    attributes.list === "Cortes" &&
    hasAttribute(attributes, "comment") &&
    attributes.comment.startsWith("CRM - corte por mora:") &&
    guardAddress === address;
  return valid ? makeOperation(routerId, path, attributes, guardAddress) : null;
}

function validateAddressListSet(
  routerId: string,
  path: string,
  attributes: Record<string, string>,
  guardAddress: unknown,
): GatewayOperation | null {
  const valid =
    hasOnlyKeys(attributes, [".id", "disabled"]) &&
    Boolean(attributes[".id"]) &&
    hasAttribute(attributes, "disabled") &&
    ["true", "false"].includes(attributes.disabled) &&
    isIpv4(guardAddress);
  return valid ? makeOperation(routerId, path, attributes, guardAddress) : null;
}

function validateFirewallSet(
  routerId: string,
  path: string,
  attributes: Record<string, string>,
): GatewayOperation | null {
  const valid =
    hasOnlyKeys(attributes, [".id", "disabled"]) &&
    Boolean(attributes[".id"]) &&
    hasAttribute(attributes, "disabled") &&
    ["true", "false"].includes(attributes.disabled);
  return valid ? makeOperation(routerId, path, attributes) : null;
}

function validateFirewallMove(
  routerId: string,
  path: string,
  attributes: Record<string, string>,
): GatewayOperation | null {
  const valid =
    hasOnlyKeys(attributes, [".id", "destination"]) && Boolean(attributes[".id"]) && attributes.destination === "0";
  return valid ? makeOperation(routerId, path, attributes) : null;
}

function validateFirewallAdd(
  routerId: string,
  path: string,
  attributes: Record<string, string>,
): GatewayOperation | null {
  const valid =
    hasOnlyKeys(attributes, ["chain", "src-address-list", "action", "comment", "place-before"]) &&
    attributes.chain === "forward" &&
    attributes["src-address-list"] === "Cortes" &&
    attributes.action === "drop" &&
    attributes.comment === "CRM - bloqueo Cortes" &&
    attributes["place-before"] === "0";
  return valid ? makeOperation(routerId, path, attributes) : null;
}

function validateCommand(
  routerId: string,
  path: string,
  attributes: Record<string, string>,
  guardAddress: unknown,
): GatewayOperation | null {
  switch (path) {
    case "/queue/simple/set":
      return validateQueueSet(routerId, path, attributes, guardAddress);
    case "/ip/firewall/address-list/add":
      return validateAddressListAdd(routerId, path, attributes, guardAddress);
    case "/ip/firewall/address-list/set":
      return validateAddressListSet(routerId, path, attributes, guardAddress);
    case "/ip/firewall/filter/set":
      return validateFirewallSet(routerId, path, attributes);
    case "/ip/firewall/filter/move":
      return validateFirewallMove(routerId, path, attributes);
    case "/ip/firewall/filter/add":
      return validateFirewallAdd(routerId, path, attributes);
    default:
      return null;
  }
}

function validatePrint(routerId: string, path: string, attributes: Record<string, string>): GatewayOperation | null {
  return printPaths.has(path) && Object.keys(attributes).length === 0
    ? { operation: "print", routerId, path, attributes }
    : null;
}

export function validateOperation(value: unknown): GatewayOperation | null {
  if (!isRecord(value)) return null;
  const { operation, routerId, path, attributes, guardAddress } = value;
  if (
    !isGatewayOperation(operation) ||
    typeof routerId !== "string" ||
    !routerIds.has(routerId) ||
    typeof path !== "string" ||
    !isStringRecord(attributes)
  ) {
    return null;
  }

  if (operation === "print") {
    return validatePrint(routerId, path, attributes);
  }

  return validateCommand(routerId, path, attributes, guardAddress);
}

export function isAuthorized(authorization: string | undefined, expectedToken: string | undefined): boolean {
  if (!authorization?.startsWith("Bearer ") || !expectedToken || expectedToken.length < 32) return false;
  const provided = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(expectedToken);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}
