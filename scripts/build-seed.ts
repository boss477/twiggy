// Turns the dataset JSON into seed.sql. Run through `npm run db:local` or `npm run db:remote`.
import { readFileSync, writeFileSync } from "node:fs";

const load = (name: string) => JSON.parse(readFileSync(`twiggy_genie_v1/${name}.json`, "utf8")) as Record<string, unknown>[];

function toSql(value: unknown): string {
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "1" : "0";
  const text = Array.isArray(value) ? JSON.stringify(value) : String(value);
  return `'${text.replaceAll("'", "''")}'`;
}

function inserts(table: string, rows: Record<string, unknown>[]): string {
  const columns = Object.keys(rows[0]);
  const statements: string[] = [];
  for (let i = 0; i < rows.length; i += 100) { // small batches keep each statement under D1's size limit
    const values = rows.slice(i, i + 100).map((r) => `(${columns.map((c) => toSql(r[c])).join(",")})`);
    statements.push(`INSERT INTO ${table} (${columns.join(",")}) VALUES\n${values.join(",\n")};`);
  }
  return statements.join("\n");
}

writeFileSync("seed.sql", [readFileSync("schema.sql", "utf8"), inserts("restaurants", load("restaurants")), inserts("dishes", load("dishes"))].join("\n"));
