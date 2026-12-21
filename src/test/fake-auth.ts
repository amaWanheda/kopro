import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type FakeUser = { id: string; email: string; password: string; app_metadata: object };

/**
 * Cliente real de Supabase contra un servidor de Auth simulado: solo se
 * reemplaza la red, así que las respuestas pasan por la librería de verdad.
 */
export function createFakeAuth(users: FakeUser[]): { client: SupabaseClient; calls: string[] } {
  const calls: string[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const client = createClient("http://auth.test", "key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: async (url, init) => {
        const { pathname } = new URL(String(url));
        calls.push(`${init?.method} ${pathname}`);
        if (pathname.endsWith("/token")) {
          const body = JSON.parse(String(init?.body)) as { email: string; password: string };
          const user = users.find((u) => u.email === body.email && u.password === body.password);
          if (!user) return json({ code: "invalid_credentials", message: "Invalid" }, 400);
          const { id, email, app_metadata } = user;
          return json({
            access_token: "a.b.c",
            refresh_token: "r",
            token_type: "bearer",
            expires_in: 3600,
            user: { id, email, app_metadata },
          });
        }
        return new Response(null, { status: 204 });
      },
    },
  });
  return { client, calls };
}
