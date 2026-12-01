import net from "node:net";
import tls from "node:tls";

type RouterOsSocket = net.Socket | tls.TLSSocket;
type RouterOsAttributes = Record<string, string>;

export type RouterOsRow = RouterOsAttributes & { [key: string]: string };

function encodeLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  if (length < 0x4000) return Buffer.from([(length >> 8) | 0x80, length & 0xff]);
  if (length < 0x200000) return Buffer.from([(length >> 16) | 0xc0, (length >> 8) & 0xff, length & 0xff]);
  if (length < 0x10000000) {
    return Buffer.from([(length >> 24) | 0xe0, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff]);
  }

  return Buffer.from([0xf0, (length >> 24) & 0xff, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff]);
}

function encodeWord(word: string): Buffer {
  const value = Buffer.from(word, "utf8");
  return Buffer.concat([encodeLength(value.length), value]);
}

function encodeSentence(words: string[]): Buffer {
  return Buffer.concat([...words.map(encodeWord), Buffer.from([0])]);
}

export interface RouterOsClientOptions {
  host: string;
  port: number;
  username: string;
  password: string;
  timeoutMs?: number;
  tls?: boolean;
  ca?: string;
}

export class RouterOsClient {
  private socket: RouterOsSocket | null = null;
  private buffer = Buffer.alloc(0);
  private readonly timeoutMs: number;
  private commandQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: RouterOsClientOptions) {
    this.timeoutMs = options.timeoutMs ?? 8_000;
  }

  async connect(): Promise<void> {
    if (this.socket) return;

    this.socket = await new Promise<RouterOsSocket>((resolve, reject) => {
      const onError = (error: Error) => {
        if (this.options.tls && /ssl|tls|handshake/i.test(error.message)) {
          reject(
            new Error(
              "MikroTik rechazó el handshake API-SSL. Verifica que api-ssl tenga un certificado asignado y que el puerto configurado coincida.",
            ),
          );
          return;
        }
        reject(error);
      };
      const socket = this.options.tls
        ? tls.connect(
            {
              host: this.options.host,
              port: this.options.port,
              rejectUnauthorized: true,
              ...(this.options.ca ? { ca: this.options.ca } : {}),
            },
            () => resolve(socket),
          )
        : net.createConnection({ host: this.options.host, port: this.options.port }, () => resolve(socket));

      socket.setTimeout(this.timeoutMs);
      socket.once("error", onError);
      socket.once("timeout", () => reject(new Error("Tiempo de espera agotado al conectar con MikroTik")));
      socket.on("data", (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
      });
    });

    try {
      await this.command("/login", { name: this.options.username, password: this.options.password });
    } catch (error) {
      this.close();
      if (this.options.tls && error instanceof Error && /ssl|tls|handshake/i.test(error.message)) {
        throw new Error(
          "MikroTik rechazó el handshake API-SSL. Verifica que api-ssl tenga un certificado asignado y que el puerto configurado coincida.",
        );
      }
      throw error;
    }
  }

  async print(path: string, attributes: RouterOsAttributes = {}): Promise<RouterOsRow[]> {
    const response = await this.command(path, attributes);
    return response.rows;
  }

  async command(
    path: string,
    attributes: RouterOsAttributes = {},
    _guardAddress?: string,
  ): Promise<{ rows: RouterOsRow[] }> {
    const execution = this.commandQueue.then(() => this.commandInternal(path, attributes));
    this.commandQueue = execution.catch(() => undefined);
    return execution;
  }

  private async commandInternal(path: string, attributes: RouterOsAttributes = {}): Promise<{ rows: RouterOsRow[] }> {
    if (!this.socket) throw new Error("El cliente MikroTik no está conectado");

    const words = [path, ...Object.entries(attributes).map(([key, value]) => `=${key}=${value}`)];
    this.socket.write(encodeSentence(words));

    const rows: RouterOsRow[] = [];
    let challenge: string | undefined;

    for (;;) {
      const sentence = await this.readSentence();
      const type = sentence[0];
      const values = Object.fromEntries(
        sentence
          .slice(1)
          .filter((word) => word.startsWith("="))
          .map((word) => {
            const separator = word.indexOf("=", 1);
            return [word.slice(1, separator), word.slice(separator + 1)];
          }),
      );

      if (type === "!re") rows.push(values);
      if (type === "!trap" || type === "!fatal") {
        throw new Error(values.message || "MikroTik rechazó la operación");
      }
      if (type === "!done") {
        challenge = values.ret;
        break;
      }
    }

    // RouterOS versions that require challenge-response are handled by retrying
    // login with the MD5 response when the first login returns a challenge.
    await this.completeChallengeLogin(path, challenge);

    return { rows };
  }

  private async completeChallengeLogin(path: string, challenge: string | undefined): Promise<void> {
    if (path !== "/login" || !challenge) return;
    const crypto = await import("node:crypto");
    const response = crypto
      .createHash("md5")
      .update(Buffer.concat([Buffer.from([0]), Buffer.from(this.options.password), Buffer.from(challenge, "hex")]))
      .digest("hex");
    await this.commandInternal("/login", { name: this.options.username, response: `00${response}` });
  }

  close(): void {
    this.socket?.destroy();
    this.socket = null;
    this.buffer = Buffer.alloc(0);
  }

  private async readSentence(): Promise<string[]> {
    const words: string[] = [];
    for (;;) {
      const word = await this.readWord();
      if (!word) return words;
      words.push(word);
    }
  }

  private async readWord(): Promise<string> {
    const length = await this.readLength();
    if (length === 0) return "";

    const data = await this.readBytes(length);
    return data.toString("utf8");
  }

  private async readLength(): Promise<number> {
    const first = (await this.readBytes(1))[0];
    if ((first & 0x80) === 0) return first;
    if ((first & 0xc0) === 0x80) return ((first & 0x3f) << 8) | (await this.readBytes(1))[0];
    if ((first & 0xe0) === 0xc0)
      return ((first & 0x1f) << 16) | ((await this.readBytes(1))[0] << 8) | (await this.readBytes(1))[0];
    if ((first & 0xf0) === 0xe0) {
      return (
        ((first & 0x0f) << 24) |
        ((await this.readBytes(1))[0] << 16) |
        ((await this.readBytes(1))[0] << 8) |
        (await this.readBytes(1))[0]
      );
    }
    if (first === 0xf0) {
      return (
        ((await this.readBytes(1))[0] << 24) |
        ((await this.readBytes(1))[0] << 16) |
        ((await this.readBytes(1))[0] << 8) |
        (await this.readBytes(1))[0]
      );
    }

    throw new Error("Longitud de palabra RouterOS inválida");
  }

  private async readBytes(length: number): Promise<Buffer> {
    const startedAt = Date.now();
    while (this.buffer.length < length) {
      if (!this.socket || Date.now() - startedAt > this.timeoutMs) {
        throw new Error("Tiempo de espera agotado leyendo respuesta de MikroTik");
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const data = this.buffer.subarray(0, length);
    this.buffer = this.buffer.subarray(length);
    return data;
  }
}
