/**
 * PostgreSQL 19 server-based subscriptions and wrapper connection functions,
 * checked against the catalog after each apply.
 *
 * `CREATE SUBSCRIPTION … SERVER srv` stores the connection as a foreign server
 * reference (`pg_subscription.subserver`, `subconninfo IS NULL`), and
 * `CREATE/ALTER FOREIGN DATA WRAPPER … CONNECTION fn | NO CONNECTION` sets
 * `pg_foreign_data_wrapper.fdwconnection`. The corpus proof loop cannot catch a
 * missed column (it reads both sides through the same extractor), so each step
 * here plans source → desired, applies, and reads the catalog directly. A mode
 * switch must be one ALTER SUBSCRIPTION, never a drop + create (dropping a
 * subscription drops the publisher's slot).
 *
 * These run on separate databases rather than the corpus's TEMPLATE clones: on
 * 19.0 a clone copies the subscription's pg_depend row but not the subscription
 * (a shared-catalog row), which leaves the clone unable to drop the server.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { apply } from "../src/apply/apply.ts";
import { diff } from "../src/core/diff.ts";
import { extract } from "../src/extract/extract.ts";
import { plan } from "../src/plan/plan.ts";
import { sharedCluster, type Cluster, type TestDb } from "./containers.ts";

const CONNINFO = "host=localhost dbname=postgres";

/** Shared objects on every side: two servers on a wrapper with a connection
 *  function (19 refuses SERVER subscriptions otherwise), PUBLIC user mappings
 *  (ALTER SUBSCRIPTION … SERVER resolves the connection and fails without
 *  one), and a second wrapper whose CONNECTION toggles. */
const base = (toggleConnection: boolean): string => `
  CREATE SCHEMA app;
  CREATE FUNCTION app.fdw_conn(oid, oid, internal) RETURNS text
    LANGUAGE c AS '$libdir/postgres_fdw', 'postgres_fdw_connection';
  CREATE FOREIGN DATA WRAPPER sub_srv_fdw CONNECTION app.fdw_conn;
  CREATE FOREIGN DATA WRAPPER sub_srv_toggle${toggleConnection ? " CONNECTION app.fdw_conn" : ""};
  CREATE SERVER sub_srv_a FOREIGN DATA WRAPPER sub_srv_fdw
    OPTIONS (host 'localhost', dbname 'postgres');
  CREATE SERVER sub_srv_b FOREIGN DATA WRAPPER sub_srv_fdw
    OPTIONS (host 'localhost', dbname 'postgres');
  CREATE USER MAPPING FOR PUBLIC SERVER sub_srv_a;
  CREATE USER MAPPING FOR PUBLIC SERVER sub_srv_b;
  CREATE PUBLICATION sub_srv_pub FOR ALL TABLES;
`;
const subscription = (connection: string): string => `
  CREATE SUBSCRIPTION sub_srv ${connection} PUBLICATION sub_srv_pub
    WITH (connect = false, slot_name = NONE, enabled = false);
`;

describe("PG19 server-based subscriptions and wrapper connection functions", () => {
  let cluster: Cluster;
  let skip = false;
  let src: TestDb;
  const dbs: TestDb[] = [];

  beforeAll(async () => {
    cluster = await sharedCluster();
    skip = (await cluster.pgMajor()) < 19;
    if (skip) return;
    src = await cluster.createDb("sub_srv_src");
    dbs.push(src);
  });
  afterAll(async () => {
    for (const db of dbs) await db.drop();
  });

  /** Plan src → (a fresh database built from `ddl`), apply it to src, and
   *  return the planned SQL plus what still differs afterwards (the caller
   *  checks the catalog first, then that this is empty). Asserts the
   *  subscription is never dropped. */
  const step = async (
    ddl: string,
  ): Promise<{ sql: string[]; remaining: unknown[] }> => {
    const desired = await cluster.createDb("sub_srv_dst");
    dbs.push(desired);
    await desired.pool.query(ddl);
    const opts = { redactSecrets: false };
    const [s, d] = [
      await extract(src.pool, opts),
      await extract(desired.pool, opts),
    ];
    const thePlan = plan(s.factBase, d.factBase, opts);
    const sql = thePlan.actions.map((a) => a.sql);
    expect(sql.some((x) => x.startsWith("DROP SUBSCRIPTION"))).toBe(false);
    const report = await apply(thePlan, src.pool, { fingerprintGate: false });
    expect(report.status).toBe("applied");
    const after = await extract(src.pool, opts);
    return { sql, remaining: diff(after.factBase, d.factBase) };
  };

  const subCatalog = async () =>
    (
      await src.pool.query<{
        server: string | null;
        conninfo: string | null;
      }>(`
        SELECT fs.srvname AS server, s.subconninfo AS conninfo
        FROM pg_subscription s
        LEFT JOIN pg_foreign_server fs ON fs.oid = s.subserver
        WHERE s.subdbid = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND s.subname = 'sub_srv'`)
    ).rows;
  const toggleConnection = async () =>
    (
      await src.pool.query<{ connection: string | null }>(`
        SELECT NULLIF(fdwconnection, 0)::regproc::text AS connection
        FROM pg_foreign_data_wrapper WHERE fdwname = 'sub_srv_toggle'`)
    ).rows[0]?.connection;
  const subAlters = (sql: string[]) =>
    sql.filter((x) => x.includes(`SUBSCRIPTION "sub_srv"`));

  test("empty → server-based subscription and wrapper CONNECTION", async () => {
    if (skip) return;
    const { sql, remaining } = await step(
      base(true) + subscription("SERVER sub_srv_a"),
    );
    expect(await subCatalog()).toEqual([
      { server: "sub_srv_a", conninfo: null },
    ]);
    expect(await toggleConnection()).toBe("app.fdw_conn");
    expect(
      sql.find((x) => x.startsWith(`CREATE SUBSCRIPTION "sub_srv"`)),
    ).toContain(`SERVER "sub_srv_a"`);
    expect(remaining).toEqual([]);
  }, 120_000);

  test("SERVER → CONNECTION", async () => {
    if (skip) return;
    const { sql, remaining } = await step(
      base(true) + subscription(`CONNECTION '${CONNINFO}'`),
    );
    expect(await subCatalog()).toEqual([{ server: null, conninfo: CONNINFO }]);
    expect(subAlters(sql)).toEqual([
      `ALTER SUBSCRIPTION "sub_srv" CONNECTION '${CONNINFO}'`,
    ]);
    expect(remaining).toEqual([]);
  }, 120_000);

  test("CONNECTION → SERVER", async () => {
    if (skip) return;
    const { sql, remaining } = await step(
      base(true) + subscription("SERVER sub_srv_a"),
    );
    expect(await subCatalog()).toEqual([
      { server: "sub_srv_a", conninfo: null },
    ]);
    expect(subAlters(sql)).toEqual([
      `ALTER SUBSCRIPTION "sub_srv" SERVER "sub_srv_a"`,
    ]);
    expect(remaining).toEqual([]);
  }, 120_000);

  test("server A → server B", async () => {
    if (skip) return;
    const { sql, remaining } = await step(
      base(true) + subscription("SERVER sub_srv_b"),
    );
    expect(await subCatalog()).toEqual([
      { server: "sub_srv_b", conninfo: null },
    ]);
    expect(subAlters(sql)).toEqual([
      `ALTER SUBSCRIPTION "sub_srv" SERVER "sub_srv_b"`,
    ]);
    expect(remaining).toEqual([]);
  }, 120_000);

  test("wrapper CONNECTION fn → NO CONNECTION and back", async () => {
    if (skip) return;
    const off = await step(base(false) + subscription("SERVER sub_srv_b"));
    expect(await toggleConnection()).toBeNull();
    expect(off.sql).toEqual([
      `ALTER FOREIGN DATA WRAPPER "sub_srv_toggle" NO CONNECTION`,
    ]);
    expect(off.remaining).toEqual([]);
    const on = await step(base(true) + subscription("SERVER sub_srv_b"));
    expect(await toggleConnection()).toBe("app.fdw_conn");
    expect(on.sql).toEqual([
      `ALTER FOREIGN DATA WRAPPER "sub_srv_toggle" CONNECTION app.fdw_conn`,
    ]);
    expect(on.remaining).toEqual([]);
  }, 120_000);
});
