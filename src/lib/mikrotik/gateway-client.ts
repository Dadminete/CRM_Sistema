import type { RouterOsRow } from "./routeros-client";

type GatewayOperation = "print" | "command";

type GatewayResponse = {
  success: boolean;
  rows?: RouterOsRow[];
  error?: string;
};

export class MikrotikGatewayClient {
  private readonly endpoint: URL;

  constructor(
    gatewayUrl: string,
    private readonly token: string,
    private readonly routerId: string,
  ) {
    this.endpoint = new URL("/v1/command", gatewayUrl);
  }

  async print(path: string, attributes: Record<string, string> = {}): Promise<RouterOsRow[]> {
    const response = await this.request("print", path, attributes);
    return response.rows ?? [];
  }

  async command(
    path: string,
    attributes: Record<string, string> = {},
    guardAddress?: string,
  ): Promise<{ rows: RouterOsRow[] }> {
    const response = await this.request("command", path, attributes, guardAddress);
    return { rows: response.rows ?? [] };
  }

  close(): void {}

  private async request(
    operation: GatewayOperation,
    path: string,
    attributes: Record<string, string>,
    guardAddress?: string,
  ): Promise<GatewayResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25_000);

    try {
      const response = await fetch(this.endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ operation, path, attributes, guardAddress, routerId: this.routerId }),
        signal: controller.signal,
      });
      const result = (await response.json()) as GatewayResponse;
      if (!response.ok || !result.success) {
        throw new Error(result.error ?? `El conector MikroTik respondió con HTTP ${response.status}`);
      }
      return result;
    } finally {
      clearTimeout(timeout);
    }
  }
}
