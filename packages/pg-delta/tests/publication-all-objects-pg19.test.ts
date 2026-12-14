/**
 * PostgreSQL 19 publication forms: `FOR ALL TABLES EXCEPT (TABLE …)` and
 * `FOR ALL SEQUENCES`.
 *
 * 19 stores an excluded table as a `pg_publication_rel` row with `prexcept`
 * set, and `FOR ALL SEQUENCES` as `pg_publication.puballsequences`. An
 * extractor that reads neither column sees the excluded table as a MEMBER and
 * the sequence flag not at all, on both sides of a diff — so the corpus proof
 * loop converges while the target publishes a table the schema excluded.
 * These tests therefore assert against the catalog, not against a re-extract.
 *
 * `ALTER PUBLICATION … SET ALL TABLES [EXCEPT (…)] [, ALL SEQUENCES]` restates
 * the whole specification (a bare `SET ALL TABLES` clears the exclusions and
 * `ALL SEQUENCES`), and `ADD` / `DROP TABLE` is rejected on such a publication.
 */
import { describe, expect, test } from "bun:test";
import { apply } from "../src/apply/apply.ts";
import { extract } from "../src/extract/extract.ts";
import { plan } from "../src/plan/plan.ts";
import type { Policy } from "../src/policy/policy.ts";
import { sharedCluster, type TestDb } from "./containers.ts";

const TABLES = `
  CREATE SCHEMA app;
  CREATE SCHEMA private;
  CREATE TABLE app.orders (id integer);
  CREATE TABLE app.audit (id integer);
  CREATE TABLE private.secrets (id integer);
  CREATE SEQUENCE app.ticket_seq;
`;

interface PublicationState {
  allTables: boolean;
  allSequences: boolean;
  /** `pg_publication_rel` rows with `prexcept`, as `schema.table`. */
  excluded: string[];
  /** `pg_publication_rel` rows without it. */
  members: string[];
  /** What a subscriber would actually receive (`pg_publication_tables`). */
  published: string[];
}

async function publicationState(
  db: TestDb,
  name: string,
): Promise<PublicationState> {
  const { rows } = await db.pool.query(
    `SELECT p.puballtables AS all_tables, p.puballsequences AS all_sequences,
            ARRAY(SELECT pr.prrelid::regclass::text FROM pg_publication_rel pr
                  WHERE pr.prpubid = p.oid AND pr.prexcept ORDER BY 1) AS excluded,
            ARRAY(SELECT pr.prrelid::regclass::text FROM pg_publication_rel pr
                  WHERE pr.prpubid = p.oid AND NOT pr.prexcept ORDER BY 1) AS members,
            ARRAY(SELECT pt.schemaname || '.' || pt.tablename
                  FROM pg_publication_tables pt
                  WHERE pt.pubname = p.pubname ORDER BY 1) AS published
     FROM pg_publication p WHERE p.pubname = $1`,
    [name],
  );
  const row = rows[0] as Record<string, unknown>;
  return {
    allTables: row["all_tables"] as boolean,
    allSequences: row["all_sequences"] as boolean,
    excluded: row["excluded"] as string[],
    members: row["members"] as string[],
    published: row["published"] as string[],
  };
}

/** Plan `source` → `desired`, apply it to `source`, and return the SQL. */
async function converge(
  source: TestDb,
  desired: TestDb,
  policy?: Policy,
): Promise<string[]> {
  const [from, to] = await Promise.all([
    extract(source.pool),
    extract(desired.pool),
  ]);
  const thePlan = plan(from.factBase, to.factBase, policy ? { policy } : {});
  const report = await apply(thePlan, source.pool, { fingerprintGate: false });
  expect(report.error?.message).toBeUndefined();
  expect(report.status).toBe("applied");
  return thePlan.actions.map((a) => a.sql);
}

async function withPair(
  run: (source: TestDb, desired: TestDb) => Promise<void>,
): Promise<void> {
  const cluster = await sharedCluster();
  if ((await cluster.pgMajor()) < 19) return; // both forms are PG19+
  const source = await cluster.createDb("pub19_src");
  const desired = await cluster.createDb("pub19_dst");
  try {
    await source.pool.query(TABLES);
    await desired.pool.query(TABLES);
    await run(source, desired);
  } finally {
    await source.drop();
    await desired.drop();
  }
}

describe("PG19 publication: FOR ALL TABLES EXCEPT", () => {
  test(
    "a new publication keeps its excluded table out",
    () =>
      withPair(async (source, desired) => {
        await desired.pool.query(
          "CREATE PUBLICATION pub FOR ALL TABLES EXCEPT (TABLE private.secrets)",
        );
        await converge(source, desired);
        const state = await publicationState(source, "pub");
        expect(state.excluded).toEqual(["private.secrets"]);
        expect(state.members).toEqual([]);
        expect(state.published).not.toContain("private.secrets");
        expect(state.published).toContain("app.orders");
      }),
    60_000,
  );

  test(
    "adding the first exclusion alters in place",
    () =>
      withPair(async (source, desired) => {
        await source.pool.query("CREATE PUBLICATION pub FOR ALL TABLES");
        await desired.pool.query(
          "CREATE PUBLICATION pub FOR ALL TABLES EXCEPT (TABLE private.secrets)",
        );
        const sql = await converge(source, desired);
        expect(sql).toEqual([
          `ALTER PUBLICATION "pub" SET ALL TABLES EXCEPT (TABLE ONLY "private"."secrets")`,
        ]);
        expect((await publicationState(source, "pub")).excluded).toEqual([
          "private.secrets",
        ]);
      }),
    60_000,
  );

  test(
    "removing the last exclusion alters in place",
    () =>
      withPair(async (source, desired) => {
        await source.pool.query(
          "CREATE PUBLICATION pub FOR ALL TABLES EXCEPT (TABLE private.secrets)",
        );
        await desired.pool.query("CREATE PUBLICATION pub FOR ALL TABLES");
        const sql = await converge(source, desired);
        expect(sql).toEqual([`ALTER PUBLICATION "pub" SET ALL TABLES`]);
        const state = await publicationState(source, "pub");
        expect(state.excluded).toEqual([]);
        expect(state.published).toContain("private.secrets");
      }),
    60_000,
  );

  test(
    "swapping one exclusion for another restates the list once",
    () =>
      withPair(async (source, desired) => {
        await source.pool.query(
          "CREATE PUBLICATION pub FOR ALL TABLES EXCEPT (TABLE private.secrets, app.audit)",
        );
        await desired.pool.query(
          "CREATE PUBLICATION pub FOR ALL TABLES EXCEPT (TABLE private.secrets, app.orders)",
        );
        const sql = await converge(source, desired);
        expect(sql).toEqual([
          `ALTER PUBLICATION "pub" SET ALL TABLES EXCEPT (TABLE ONLY "app"."orders", ONLY "private"."secrets")`,
        ]);
        expect((await publicationState(source, "pub")).excluded).toEqual([
          "app.orders",
          "private.secrets",
        ]);
      }),
    60_000,
  );

  test(
    "an exclusion edit keeps ALL SEQUENCES",
    () =>
      withPair(async (source, desired) => {
        await source.pool.query(
          "CREATE PUBLICATION pub FOR ALL TABLES EXCEPT (TABLE private.secrets), ALL SEQUENCES",
        );
        await desired.pool.query(
          "CREATE PUBLICATION pub FOR ALL TABLES EXCEPT (TABLE app.audit), ALL SEQUENCES",
        );
        const sql = await converge(source, desired);
        expect(sql).toEqual([
          `ALTER PUBLICATION "pub" SET ALL TABLES EXCEPT (TABLE ONLY "app"."audit"), ALL SEQUENCES`,
        ]);
        const state = await publicationState(source, "pub");
        expect(state.excluded).toEqual(["app.audit"]);
        expect(state.allSequences).toBe(true);
      }),
    60_000,
  );

  test(
    "clearing the exclusions keeps ALL SEQUENCES",
    () =>
      withPair(async (source, desired) => {
        await source.pool.query(
          "CREATE PUBLICATION pub FOR ALL TABLES EXCEPT (TABLE private.secrets), ALL SEQUENCES",
        );
        await desired.pool.query(
          "CREATE PUBLICATION pub FOR ALL TABLES, ALL SEQUENCES",
        );
        const sql = await converge(source, desired);
        expect(sql).toEqual([
          `ALTER PUBLICATION "pub" SET ALL TABLES, ALL SEQUENCES`,
        ]);
        const state = await publicationState(source, "pub");
        expect(state.excluded).toEqual([]);
        expect(state.allSequences).toBe(true);
      }),
    60_000,
  );

  test(
    "ONLY is kept: excluding a parent alone leaves its child published",
    () =>
      withPair(async (source, desired) => {
        const inherit = `
        CREATE TABLE app.parent (id integer);
        CREATE TABLE app.child () INHERITS (app.parent);
      `;
        await source.pool.query(inherit);
        await desired.pool.query(inherit);
        await desired.pool.query(
          "CREATE PUBLICATION pub FOR ALL TABLES EXCEPT (TABLE ONLY app.parent)",
        );
        await converge(source, desired);
        const state = await publicationState(source, "pub");
        expect(state.excluded).toEqual(["app.parent"]);
        expect(state.published).toContain("app.child");
        expect(state.published).not.toContain("app.parent");
      }),
    60_000,
  );

  test(
    "a schema filter cannot strip an exclusion",
    () =>
      withPair(async (source, desired) => {
        // `private` is out of scope: its objects are not managed, but the
        // publication is, and it must still exclude private.secrets.
        await desired.pool.query(
          "CREATE PUBLICATION pub FOR ALL TABLES EXCEPT (TABLE private.secrets)",
        );
        const policy: Policy = {
          id: "app-only",
          filter: [{ match: { schema: "private" }, action: "exclude" }],
        };
        await converge(source, desired, policy);
        const state = await publicationState(source, "pub");
        expect(state.excluded).toEqual(["private.secrets"]);
        expect(state.published).not.toContain("private.secrets");
      }),
    60_000,
  );
});

describe("PG19 publication: FOR ALL SEQUENCES", () => {
  test(
    "a sequences-only publication is created as one",
    () =>
      withPair(async (source, desired) => {
        await desired.pool.query("CREATE PUBLICATION pub FOR ALL SEQUENCES");
        await converge(source, desired);
        const state = await publicationState(source, "pub");
        expect(state.allSequences).toBe(true);
        expect(state.allTables).toBe(false);
      }),
    60_000,
  );

  test(
    "tables and sequences together",
    () =>
      withPair(async (source, desired) => {
        await desired.pool.query(
          "CREATE PUBLICATION pub FOR ALL TABLES, ALL SEQUENCES",
        );
        await converge(source, desired);
        const state = await publicationState(source, "pub");
        expect(state.allSequences).toBe(true);
        expect(state.allTables).toBe(true);
      }),
    60_000,
  );

  test(
    "adding and removing ALL SEQUENCES converges",
    () =>
      withPair(async (source, desired) => {
        await source.pool.query("CREATE PUBLICATION pub FOR ALL TABLES");
        await desired.pool.query(
          "CREATE PUBLICATION pub FOR ALL TABLES, ALL SEQUENCES",
        );
        await converge(source, desired);
        expect((await publicationState(source, "pub")).allSequences).toBe(true);
        // and back again
        await desired.pool.query("ALTER PUBLICATION pub SET ALL TABLES");
        await converge(source, desired);
        const state = await publicationState(source, "pub");
        expect(state.allSequences).toBe(false);
        expect(state.allTables).toBe(true);
      }),
    60_000,
  );
});
