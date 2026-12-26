import { DurableObject } from "cloudflare:workers";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { chatTurns, clearChat, runTurn, type LlmEnv } from "./agent";
import * as auth from "./auth";
import * as commerce from "./commerce";
import * as group from "./group";
import { handleMcp } from "./mcp";
import { RuleError, type User } from "./rules";
import { transcribe } from "./speech";
import { getWeather } from "./weather";

type Bindings = LlmEnv & { DB: D1Database; CHAT_LIMIT: RateLimit; RUNNER: DurableObjectNamespace<Runner>; IN_RUNNER?: true };
type Env = { Bindings: Bindings; Variables: { user: User } };
const app = new Hono<Env>();

app.use("/mcp", cors({ origin: "*", exposeHeaders: ["WWW-Authenticate"] })); // browser clients such as MCP Inspector

app.onError((error, c) => {
  if (error instanceof RuleError) {
    const status = error.code === "BAD_LOGIN" ? 401 : error.code.endsWith("NOT_FOUND") ? 404 : 409;
    return c.json({ error: error.code, message: error.message }, status);
  }
  if (error instanceof z.ZodError) return c.json({ error: "INVALID_INPUT", message: z.prettifyError(error) }, 400);
  if (error instanceof SyntaxError) return c.json({ error: "INVALID_JSON", message: "The body must be valid JSON." }, 400);
  console.error(error);
  return c.json({ error: "INTERNAL", message: "Something went wrong." }, 500);
});

const body = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> => schema.parse(await c.req.json());

// ---------- Public ----------

app.get("/api/health", (c) => c.json({ ok: true }));
app.post("/api/eval/token", async (c) => c.json({ token: await auth.createEvalUser(c.env.DB, await body(c, auth.profileSchema)) }));
app.post("/api/signup", async (c) => c.json({ token: await auth.signup(c.env.DB, await body(c, auth.signupSchema)) }, 201));
app.post("/api/login", async (c) => c.json({ token: await auth.login(c.env.DB, await body(c, auth.loginSchema)) }));

app.get("/api/invite/:code", async (c) => c.json(await group.getInvite(c.env.DB, c.req.param("code"))));

// ---------- Everything below needs a bearer token ----------

const requireUser = async (c: Context<Env>, next: () => Promise<void>) => {
  const user = await auth.userFromHeader(c.env.DB, c.req.header("Authorization"));
  if (!user) return c.json({ error: "UNAUTHORIZED", message: "Send a valid token as 'Authorization: Bearer <token>'." }, 401, { "WWW-Authenticate": "Bearer" });
  c.set("user", user);
  await next();
};
app.use("/mcp", requireUser);
app.use("/api/*", requireUser);

/**
 * Cloudflare's free plan allows a Worker 10 ms of CPU per request, and cuts replies off if it keeps using more. A chat needs about 40.
 * A Durable Object may use 30 seconds, so these routes run in one, with the same code. Each user has their own, so nobody waits for others.
 */
export class Runner extends DurableObject<Bindings> {
  fetch(request: Request) { return app.fetch(request, { ...this.env, IN_RUNNER: true }); }
}
const inRunner = async (c: Context<Env>, next: () => Promise<void>) => {
  if (c.env.IN_RUNNER) return next();
  return c.env.RUNNER.get(c.env.RUNNER.idFromName(c.get("user").id)).fetch(c.req.raw);
};
app.on("POST", ["/mcp", "/api/chat", "/api/speech"], inRunner);
app.get("/api/orders/:id/events", inRunner);

app.post("/mcp", (c) => handleMcp(c.req.raw, c.env.DB, c.get("user")));
// The server is stateless, so there is no event stream to open (GET) or session to end (DELETE). The MCP spec allows 405 here.
app.all("/mcp", (c) => c.json({ error: "METHOD_NOT_ALLOWED", message: "Use POST." }, 405, { Allow: "POST" }));

app.get("/api/profile", async (c) => c.json({ ...c.get("user"), taste: await commerce.getTaste(c.env.DB, c.get("user")) }));
app.get("/api/weather", async (c) => c.json({ weather: await getWeather(c.get("user")) }));
app.put("/api/profile", async (c) => {
  await auth.updateProfile(c.env.DB, c.get("user"), await body(c, auth.profileSchema));
  return c.json({ ok: true });
});

const searchQuery = z.object({
  query: z.string().optional(), cuisine: z.string().optional(), veg_only: z.stringbool().optional(),
  max_price: z.coerce.number().optional(), min_rating: z.coerce.number().optional(), max_eta_minutes: z.coerce.number().optional(),
  min_spice: z.coerce.number().optional(), max_spice: z.coerce.number().optional(), limit: z.coerce.number().int().min(1).max(20).optional(),
  sort_by: z.enum(["rating", "price", "delivery_time"]).optional(),
});
const cartChange = z.object({ dish_id: z.string(), quantity: z.number().int().min(0).max(50).optional(), mode: z.enum(["add", "set"]).optional() });
const preview = z.object({ max_total: z.number().positive().optional() });
const place = z.object({ confirmation_id: z.string(), confirm_again: z.boolean().optional() });

app.get("/api/restaurants", async (c) => c.json(await commerce.searchRestaurants(c.env.DB, c.get("user"), searchQuery.parse(c.req.query()))));
app.get("/api/restaurants/:id/menu", async (c) => c.json(await commerce.getMenu(c.env.DB, c.get("user"), c.req.param("id"))));
app.get("/api/cart", async (c) => c.json(await commerce.viewCart(c.env.DB, c.get("user"))));
app.post("/api/cart", async (c) => c.json(await commerce.addToCart(c.env.DB, c.get("user"), await body(c, cartChange))));
app.post("/api/orders/preview", async (c) => c.json(await commerce.previewOrder(c.env.DB, c.get("user"), (await body(c, preview)).max_total)));
app.post("/api/orders", async (c) => {
  const input = await body(c, place);
  return c.json(await commerce.placeOrder(c.env.DB, c.get("user"), input.confirmation_id, input.confirm_again), 201);
});
app.get("/api/orders/:id", async (c) => c.json(await commerce.trackOrder(c.env.DB, c.get("user"), c.req.param("id"))));
app.post("/api/orders/:id/cancel", async (c) => c.json(await commerce.cancelOrder(c.env.DB, c.get("user"), c.req.param("id"))));

// Letters only and short, because the host's Genie reads the names friends type.
const name = z.string().trim().regex(/^[\p{L}\p{M} .'-]{1,20}$/u, "Use up to 20 letters.");
app.get("/api/group", async (c) => c.json({ code: (await group.groupOf(c.env.DB, c.get("user")))?.code ?? null }));
app.post("/api/group", async (c) => c.json(await group.createGroup(c.env.DB, c.get("user"), (await body(c, z.object({ name }))).name), 201));
app.post("/api/group/join", async (c) => {
  const input = await body(c, z.object({ code: z.string(), name }));
  await group.joinGroup(c.env.DB, c.get("user"), input.code, input.name);
  return c.json({ ok: true });
});
app.delete("/api/group", async (c) => { await group.leaveGroup(c.env.DB, c.get("user")); return c.json({ ok: true }); });

// ---------- Genie ----------

const limitChat = async (c: Context<Env>, next: () => Promise<void>) => {
  const { success } = await c.env.CHAT_LIMIT.limit({ key: c.req.header("CF-Connecting-IP") ?? "local" });
  if (!success) return c.json({ error: "RATE_LIMITED", message: "Too many messages. Try again in a minute." }, 429);
  await next();
};
const chatInput = z.object({ message: z.string().trim().min(1).max(1000) });

app.post("/api/chat", limitChat, async (c) => {
  const { message } = await body(c, chatInput);
  return streamSSE(c, async (stream) => {
    for await (const event of runTurn(c.env, c.env.DB, c.get("user"), message)) await stream.writeSSE({ data: JSON.stringify(event) });
  });
});
app.post("/api/speech", limitChat, async (c) => c.json({ text: await transcribe(c.env.AI, await c.req.arrayBuffer()) }));
app.get("/api/chat", async (c) => c.json({ turns: await chatTurns(c.env.DB, c.get("user")) }));
app.delete("/api/chat", async (c) => { await clearChat(c.env.DB, c.get("user")); return c.json({ ok: true }); });

/** Live tracking: sends the order each time its status changes, until it is finished. */
app.get("/api/orders/:id/events", async (c) => {
  let order = await commerce.trackOrder(c.env.DB, c.get("user"), c.req.param("id"));
  return streamSSE(c, async (stream) => {
    await stream.writeSSE({ data: JSON.stringify(order) });
    while (!stream.aborted && order.status !== "DELIVERED" && order.status !== "CANCELLED") {
      await stream.sleep(3000);
      const latest = await commerce.trackOrder(c.env.DB, c.get("user"), order.order_id);
      if (latest.status !== order.status || latest.status === "OUT_FOR_DELIVERY") await stream.writeSSE({ data: JSON.stringify(latest) });
      order = latest;
    }
  });
});

export default app;
