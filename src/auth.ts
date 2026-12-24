import { z } from "zod";
import { CITIES, normaliseAllergens, RuleError, type User } from "./rules";

const SESSION_MS = 60 * 24 * 3600_000; // 60 days

export const profileSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z.array(z.string()).default([]),
  city: z.string(),
  address: z.string().max(300).optional(),
  budget: z.number().positive().nullish(),
});
export const signupSchema = profileSchema.extend({ email: z.email(), password: z.string().min(8).max(200) });
export const loginSchema = z.object({ email: z.string(), password: z.string() });

const hex = (bytes: ArrayBuffer | Uint8Array) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (text: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

async function hashPassword(password: string, salt = hex(crypto.getRandomValues(new Uint8Array(16)))): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 100_000 }, key, 256); // Workers' maximum
  return `${salt}:${hex(bits)}`;
}

function cityOf(input: string): string {
  const name = input.trim().toLowerCase();
  const city = Object.keys(CITIES).find((c) => c.toLowerCase() === (name === "bangalore" ? "bengaluru" : name));
  if (!city) throw new RuleError("UNKNOWN_CITY", `Twiggy delivers in ${Object.keys(CITIES).join(", ")}.`);
  return city;
}

async function createUser(db: D1Database, profile: z.infer<typeof profileSchema>, email: string | null, passwordHash: string | null) {
  const id = crypto.randomUUID();
  const city = cityOf(profile.city);
  const { lat, lng } = CITIES[city]; // no geocoding: every address uses its city's centre for ETA
  const result = await db.prepare(
    `INSERT INTO users (id,email,password_hash,diet,allergens,city,address,lat,lng,budget,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(email) DO NOTHING`)
    .bind(id, email, passwordHash, profile.diet, JSON.stringify(normaliseAllergens(profile.allergens)), city,
      profile.address ?? `City centre, ${city}`, lat, lng, profile.budget ?? null, Date.now()).run();
  if (result.meta.changes === 0) throw new RuleError("EMAIL_TAKEN", "An account with this email already exists.");
  return createSession(db, id);
}

async function createSession(db: D1Database, userId: string): Promise<string> {
  const token = `twg_${hex(crypto.getRandomValues(new Uint8Array(32)))}`;
  await db.prepare("INSERT INTO sessions VALUES (?,?,?)").bind(await sha256(token), userId, Date.now() + SESSION_MS).run();
  return token;
}

export const createEvalUser = (db: D1Database, profile: z.infer<typeof profileSchema>) => createUser(db, profile, null, null);

export async function signup(db: D1Database, input: z.infer<typeof signupSchema>): Promise<string> {
  return createUser(db, input, input.email.toLowerCase(), await hashPassword(input.password));
}

export async function login(db: D1Database, input: z.infer<typeof loginSchema>): Promise<string> {
  const row = await db.prepare("SELECT id, password_hash FROM users WHERE email = ?")
    .bind(input.email.toLowerCase()).first<{ id: string; password_hash: string }>();
  const expected = row?.password_hash ?? "none:none";
  const actual = await hashPassword(input.password, expected.split(":")[0]); // hash even if no such user, so timing is similar
  if (!row || actual !== expected) throw new RuleError("BAD_LOGIN", "Wrong email or password.");
  return createSession(db, row.id);
}

export async function userFromHeader(db: D1Database, header: string | undefined | null): Promise<User | null> {
  const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return null;
  const row = await db.prepare(
    `SELECT u.id,u.email,u.diet,u.allergens,u.city,u.address,u.lat,u.lng,u.budget
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`)
    .bind(await sha256(token), Date.now()).first<Omit<User, "allergens"> & { allergens: string }>();
  return row && { ...row, allergens: JSON.parse(row.allergens) };
}

export async function updateProfile(db: D1Database, user: User, input: z.infer<typeof profileSchema>): Promise<void> {
  const city = cityOf(input.city);
  await db.prepare("UPDATE users SET diet=?, allergens=?, city=?, address=?, lat=?, lng=?, budget=? WHERE id=?")
    .bind(input.diet, JSON.stringify(normaliseAllergens(input.allergens)), city, input.address ?? `City centre, ${city}`,
      CITIES[city].lat, CITIES[city].lng, input.budget ?? null, user.id).run();
}
