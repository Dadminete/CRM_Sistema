import { MikrotikGatewayClient } from "./gateway-client";
import { RouterOsClient } from "./routeros-client";

export type MikrotikRouterId = "vph" | "dhcp" | "balanceador";

export type RouterConfig = {
  id: MikrotikRouterId;
  name: string;
  host?: string;
  port: number;
  username?: string;
  password?: string;
  ca?: string;
  tls: boolean;
  network: string;
};

export type RouterOsClientLike = Pick<RouterOsClient, "print" | "command" | "close">;

function envBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value.toLowerCase() !== "false";
}

const configs: Record<MikrotikRouterId, RouterConfig> = {
  vph: {
    id: "vph",
    name: "DHPC_VPH",
    host: process.env.MIKROTIK_VPH_HOST,
    port: Number(process.env.MIKROTIK_VPH_PORT ?? 8729),
    username: process.env.MIKROTIK_VPH_USERNAME,
    password: process.env.MIKROTIK_VPH_PASSWORD,
    ca: process.env.MIKROTIK_VPH_TLS_CA,
    tls: envBoolean(process.env.MIKROTIK_VPH_TLS, true),
    network: "172.15.0.0/21",
  },
  dhcp: {
    id: "dhcp",
    name: "DHCP_SERVER_new",
    host: process.env.MIKROTIK_DHCP_HOST,
    port: Number(process.env.MIKROTIK_DHCP_PORT ?? 8729),
    username: process.env.MIKROTIK_DHCP_USERNAME,
    password: process.env.MIKROTIK_DHCP_PASSWORD,
    ca: process.env.MIKROTIK_DHCP_TLS_CA,
    tls: envBoolean(process.env.MIKROTIK_DHCP_TLS, true),
    network: "172.16.0.0/21",
  },
  balanceador: {
    id: "balanceador",
    name: "Balanceador-SC",
    host: process.env.MIKROTIK_BALANCEADOR_HOST,
    port: Number(process.env.MIKROTIK_BALANCEADOR_PORT ?? 8729),
    username: process.env.MIKROTIK_BALANCEADOR_USERNAME,
    password: process.env.MIKROTIK_BALANCEADOR_PASSWORD,
    ca: process.env.MIKROTIK_BALANCEADOR_TLS_CA,
    tls: envBoolean(process.env.MIKROTIK_BALANCEADOR_TLS, true),
    network: "172.17.0.0/21",
  },
};

export function getMikrotikRouterMetadata(id: string): RouterConfig {
  if (!Object.hasOwn(configs, id)) throw new Error(`Router MikroTik no configurado: ${id}`);
  return configs[id as MikrotikRouterId];
}

export function getMikrotikRouter(id: string): RouterConfig & { host: string; username: string; password: string } {
  const config = getMikrotikRouterMetadata(id);
  if (!config.host || !config.username || !config.password) {
    throw new Error(`Faltan variables de entorno para el router MikroTik ${id}`);
  }

  return {
    ...config,
    host: config.host,
    username: config.username,
    password: config.password,
  };
}

export async function withMikrotik<T>(
  id: string,
  callback: (client: RouterOsClientLike, config: RouterConfig) => Promise<T>,
): Promise<T> {
  const config = getMikrotikRouterMetadata(id);
  const gatewayUrl = process.env.MIKROTIK_GATEWAY_URL;

  if (gatewayUrl) {
    const token = process.env.MIKROTIK_GATEWAY_TOKEN;
    if (!token || token.length < 32) throw new Error("MIKROTIK_GATEWAY_TOKEN debe tener al menos 32 caracteres");
    const gateway = new URL(gatewayUrl);
    if (gateway.protocol !== "https:" && process.env.NODE_ENV === "production") {
      throw new Error("MIKROTIK_GATEWAY_URL debe usar HTTPS en producción");
    }

    return callback(new MikrotikGatewayClient(gatewayUrl, token, config.id), config);
  }

  const directConfig = getMikrotikRouter(id);
  const client = new RouterOsClient({
    host: directConfig.host,
    port: directConfig.port,
    username: directConfig.username,
    password: directConfig.password,
    tls: directConfig.tls,
    ca: directConfig.ca,
  });

  try {
    await client.connect();
    return await callback(client, config);
  } finally {
    client.close();
  }
}
