// Group orders. Everyone keeps their own cart rows. A group only joins those carts together, and its host orders and pays.
import { RuleError, type Diet, type User } from "./rules";

const MAX_PEOPLE = 20;

export type Member = { id: string; name: string; diet: Diet; allergens: string[]; budget: number | null };
export type Group = { code: string; host_id: string; members: Member[] };

/** The group this user is in, or null. Profiles are read fresh, so a new allergy counts at once. */
export async function groupOf(db: D1Database, user: User): Promise<Group | null> {
  const { results } = await db.prepare(
    `SELECT g.code, g.host_id, u.id, m.name, u.diet, u.allergens, u.budget
     FROM group_members me JOIN order_groups g ON g.code = me.code JOIN group_members m ON m.code = g.code JOIN users u ON u.id = m.user_id
     WHERE me.user_id = ? ORDER BY m.rowid`)
    .bind(user.id).all<Omit<Member, "allergens"> & { allergens: string; code: string; host_id: string }>();
  if (!results.length) return null;
  const members = results.map(({ id, name, diet, allergens, budget }) => ({ id, name, diet, allergens: JSON.parse(allergens), budget }));
  return { code: results[0].code, host_id: results[0].host_id, members };
}

async function mustBeFree(db: D1Database, user: User) {
  if (await groupOf(db, user)) throw new RuleError("ALREADY_IN_GROUP", "You are already in a group order. Leave it first.");
}

export async function createGroup(db: D1Database, user: User, name: string) {
  await mustBeFree(db, user);
  const code = crypto.randomUUID();
  await db.batch([
    db.prepare("INSERT INTO order_groups VALUES (?,?)").bind(code, user.id),
    db.prepare("INSERT INTO group_members VALUES (?,?,?)").bind(user.id, code, name),
  ]);
  return { code };
}

/** What the link shows before joining. Anyone with the link can see this, so it holds nothing private. */
export async function getInvite(db: D1Database, code: string) {
  const invite = await db.prepare(
    `SELECT m.name AS host, u.city FROM order_groups g JOIN users u ON u.id = g.host_id JOIN group_members m ON m.user_id = g.host_id
     WHERE g.code = ?`).bind(code).first<{ host: string; city: string }>();
  if (!invite) throw new RuleError("GROUP_NOT_FOUND", "This group order has ended, or the link is wrong.");
  return invite;
}

export async function joinGroup(db: D1Database, user: User, code: string, name: string) {
  await mustBeFree(db, user);
  const { city } = await getInvite(db, code);
  if (city !== user.city) throw new RuleError("OUT_OF_AREA", `This group order is delivered in ${city}, but your profile says ${user.city}.`);
  // Joining starts an empty cart. Older dishes could be from another restaurant, and the friend didn't pick them for this order.
  const [joined] = await db.batch([
    db.prepare(`INSERT INTO group_members SELECT ?, code, ? FROM order_groups
                WHERE code = ? AND (SELECT COUNT(*) FROM group_members WHERE code = ?) < ${MAX_PEOPLE}`).bind(user.id, name, code, code),
    db.prepare("DELETE FROM cart_items WHERE user_id = ? AND EXISTS (SELECT 1 FROM group_members WHERE user_id = ?)").bind(user.id, user.id),
  ]);
  if (!joined.meta.changes) throw new RuleError("GROUP_FULL", `This group order has ended or already has ${MAX_PEOPLE} people.`);
}

/** A friend leaves. If the host leaves, the group ends. Everyone keeps their own dishes. */
export async function leaveGroup(db: D1Database, user: User) {
  const group = await groupOf(db, user);
  if (!group) return;
  if (group.host_id !== user.id) await db.prepare("DELETE FROM group_members WHERE user_id = ?").bind(user.id).run();
  else await db.batch([
    db.prepare("DELETE FROM group_members WHERE code = ?").bind(group.code),
    db.prepare("DELETE FROM order_groups WHERE code = ?").bind(group.code),
  ]);
}
