/**
 * PostgreSQL 19: `CREATE AGGREGATE … (SUPPORT = fn)`.
 *
 * The support function is stored in `pg_proc.prosupport`, a column the
 * aggregate extractor did not read, so an aggregate was recreated without it
 * and a change to it produced no plan. Both sides of the proof loop go through
 * the same extractor, so this asserts against the catalog instead.
 */
import { describe, expect, test } from "bun:test";
import { apply } from "../src/apply/apply.ts";
import { extract } from "../src/extract/extract.ts";
import { plan } from "../src/plan/plan.ts";
import { sharedCluster, type TestDb } from "./containers.ts";

const SUPPORT_FN = `
  CREATE SCHEMA app;
  CREATE FUNCTION app.agg_support(internal) RETURNS internal
    LANGUAGE internal AS 'int8inc_support';
`;
const aggregate = (support: boolean): string =>
  `CREATE AGGREGATE app.count_all(*) (SFUNC = int8inc, STYPE = bigint, INITCOND = '0'${
    support ? ", SUPPORT = app.agg_support" : ""
  })`;

async function supportOf(db: TestDb): Promise<string> {
  const { rows } = await db.pool.query(
    `SELECT prosupport::regproc::text AS support FROM pg_proc
     WHERE oid = 'app.count_all()'::regprocedure`,
  );
  return (rows[0] as { support: string }).support;
}

async function converge(source: TestDb, desired: TestDb): Promise<string[]> {
  const [from, to] = await Promise.all([
    extract(source.pool),
    extract(desired.pool),
  ]);
  const thePlan = plan(from.factBase, to.factBase);
  const report = await apply(thePlan, source.pool, { fingerprintGate: false });
  expect(report.error?.message).toBeUndefined();
  expect(report.status).toBe("applied");
  return thePlan.actions.map((a) => a.sql);
}

describe("PG19 aggregate SUPPORT function", () => {
  test("is created, added and removed with the aggregate", async () => {
    const cluster = await sharedCluster();
    if ((await cluster.pgMajor()) < 19) return; // SUPPORT on an aggregate is PG19+
    const source = await cluster.createDb("agg19_src");
    const desired = await cluster.createDb("agg19_dst");
    try {
      await source.pool.query(SUPPORT_FN);
      await desired.pool.query(SUPPORT_FN);

      // created with it
      await desired.pool.query(aggregate(true));
      const created = await converge(source, desired);
      expect(created).toContain(
        `CREATE AGGREGATE "app"."count_all"(*) (SFUNC = int8inc, STYPE = bigint, INITCOND = '0', SUPPORT = app.agg_support)`,
      );
      expect(await supportOf(source)).toBe("app.agg_support");

      // removed: the aggregate has no ALTER form for it, so it is replaced
      await desired.pool.query("DROP AGGREGATE app.count_all(*)");
      await desired.pool.query(aggregate(false));
      await converge(source, desired);
      expect(await supportOf(source)).toBe("-");

      // and added back
      await desired.pool.query("DROP AGGREGATE app.count_all(*)");
      await desired.pool.query(aggregate(true));
      await converge(source, desired);
      expect(await supportOf(source)).toBe("app.agg_support");
    } finally {
      await source.drop();
      await desired.drop();
    }
  }, 60_000);
});
