import { type AddressInfo, createServer } from "node:net";

import { describe, expect, it } from "vitest";

import {
  acquireWithRetry,
  createMariaDbPool,
  isRetryableConnectError,
  MAX_CONNECT_ATTEMPTS,
  poolSizeFromEnv,
} from "./connection";

describe("tamaño del pool de conexiones", () => {
  it("es pequeño por defecto", () => {
    expect(poolSizeFromEnv(undefined)).toBe(5);
    expect(poolSizeFromEnv(" ")).toBe(5);
  });

  it("se configura con DB_POOL_SIZE entre 1 y 50", () => {
    expect(poolSizeFromEnv("1")).toBe(1);
    expect(poolSizeFromEnv("50")).toBe(50);
  });

  it("rechaza valores que no son un entero en rango", () => {
    for (const value of ["0", "51", "2.5", "-1", "diez"]) {
      expect(() => poolSizeFromEnv(value)).toThrow(/DB_POOL_SIZE/);
    }
  });
});

function codeError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

type Conn = { id: number };
type Outcome = { error: NodeJS.ErrnoException | null; connection: Conn | undefined };

/** `acquire` simulado: entrega en orden los resultados dados y cuenta las llamadas. */
function fakeAcquire(results: (NodeJS.ErrnoException | Conn)[]) {
  let calls = 0;
  const acquire = (done: (error: NodeJS.ErrnoException | null, connection: Conn) => void) => {
    const next = results[calls++];
    if (next instanceof Error) done(next, undefined as unknown as Conn);
    else if (next) done(null, next);
    else throw new Error("acquire llamado de más");
  };
  return { acquire, calls: () => calls };
}

function run(
  results: (NodeJS.ErrnoException | Conn)[],
  options: Parameters<typeof acquireWithRetry<Conn>>[2] = {},
): { outcome: Outcome; calls: number; delays: number[] } {
  const fake = fakeAcquire(results);
  const delays: number[] = [];
  let outcome: Outcome | undefined;
  acquireWithRetry<Conn>(
    fake.acquire,
    (error, connection) => {
      outcome = { error, connection };
    },
    {
      schedule: (fn, ms) => {
        delays.push(ms);
        fn();
      },
      ...options,
    },
  );
  if (!outcome) throw new Error("sin resultado");
  return { outcome, calls: fake.calls(), delays };
}

describe("reintento al abrir una conexión", () => {
  it("reintenta errores de red y de servidor dormido, con espera creciente", () => {
    const { outcome, calls, delays } = run([codeError("ETIMEDOUT"), codeError("ER_CON_COUNT_ERROR"), { id: 1 }]);
    expect(outcome).toEqual({ error: null, connection: { id: 1 } });
    expect(calls).toBe(3);
    expect(delays).toEqual([1_000, 3_000]);
  });

  it("se rinde tras el máximo de intentos", () => {
    const { outcome, calls } = run(Array.from({ length: MAX_CONNECT_ATTEMPTS }, () => codeError("ECONNREFUSED")));
    expect(outcome.error?.code).toBe("ECONNREFUSED");
    expect(calls).toBe(MAX_CONNECT_ATTEMPTS);
  });

  it("no reintenta credenciales malas ni fallos de TLS", () => {
    for (const code of ["ER_ACCESS_DENIED_ERROR", "HANDSHAKE_SSL_ERROR", "HANDSHAKE_NO_SSL_SUPPORT", "ERR_TLS_CERT_ALTNAME_INVALID"]) {
      const { outcome, calls } = run([codeError(code)]);
      expect(outcome.error?.code).toBe(code);
      expect(calls).toBe(1);
    }
  });

  it("no clasifica como reintentables los errores de una consulta", () => {
    for (const code of ["ER_LOCK_DEADLOCK", "ER_DUP_ENTRY", "ER_PARSE_ERROR"]) {
      expect(isRetryableConnectError(codeError(code))).toBe(false);
    }
    expect(isRetryableConnectError(new Error("sin código"))).toBe(false);
  });

  it("una conexión libre vieja que no responde al ping se descarta y se pide otra", () => {
    const checked: number[] = [];
    const { outcome, calls } = run([{ id: 1 }, { id: 2 }], {
      isStale: (c) => c.id === 1,
      check: (c, done) => {
        checked.push(c.id);
        done(false);
      },
    });
    expect(outcome).toEqual({ error: null, connection: { id: 2 } });
    expect(calls).toBe(2);
    expect(checked).toEqual([1]);
  });
});

describe("pool de MariaDB", () => {
  it("si la conexión no llega a abrirse, la reintenta y la consulta nunca se envía", async () => {
    // Servidor que corta cada conexión antes del saludo de MariaDB: el cliente no puede enviar nada.
    let connections = 0;
    let bytesReceived = 0;
    const server = createServer((socket) => {
      connections++;
      socket.on("data", (chunk) => {
        bytesReceived += chunk.length;
      });
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const pool = createMariaDbPool(`mysql://kopro:x@127.0.0.1:${port}/kopro`, { connectionLimit: 1 });
    try {
      await expect(pool.promise().query("select 1")).rejects.toHaveProperty("code");
      expect(connections).toBe(MAX_CONNECT_ATTEMPTS);
      expect(bytesReceived).toBe(0);
    } finally {
      await pool.promise().end();
      await new Promise((resolve) => server.close(resolve));
    }
  }, 15_000);

  it("fuera de local exige TLS", () => {
    expect(() => createMariaDbPool("mysql://a:b@db.example.dev/kopro", { connectionLimit: 1, tls: "off" })).toThrow(/obligatorio/);
  });
});
