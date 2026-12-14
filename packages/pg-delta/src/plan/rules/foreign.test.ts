/**
 * PG19 foreign-data wrapper connection function
 * (`pg_foreign_data_wrapper.fdwconnection`): `CREATE FOREIGN DATA WRAPPER …
 * CONNECTION fn` and the in-place `ALTER … CONNECTION fn | NO CONNECTION`. The
 * `connection` payload key is absent when unset, so wrappers without one keep
 * their pre-19 payload. Pure rule/plan level — no DB.
 */
import { describe, expect, test } from "bun:test";
import { buildFactBase, type Fact } from "../../core/fact.ts";
import { plan } from "../plan.ts";

const fdw = (extra: Record<string, unknown> = {}): Fact => ({
  id: { kind: "fdw", name: "w" },
  payload: { handler: null, validator: null, options: [], ...extra },
});
const planSql = (from: Fact[], to: Fact[]): string[] =>
  plan(buildFactBase(from, []), buildFactBase(to, [])).actions.map(
    (a) => a.sql,
  );

describe("foreign-data wrapper CONNECTION (PG19)", () => {
  test("create renders CONNECTION between VALIDATOR and OPTIONS", () => {
    expect(
      planSql(
        [],
        [
          fdw({
            handler: "app.h",
            validator: "app.v",
            connection: "app.fdw_conn",
            options: ["debug=true"],
          }),
        ],
      ),
    ).toEqual([
      `CREATE FOREIGN DATA WRAPPER "w" HANDLER app.h VALIDATOR app.v CONNECTION app.fdw_conn OPTIONS ("debug" 'true')`,
    ]);
  });

  test("adding a connection function alters in place", () => {
    expect(planSql([fdw()], [fdw({ connection: "app.fdw_conn" })])).toEqual([
      `ALTER FOREIGN DATA WRAPPER "w" CONNECTION app.fdw_conn`,
    ]);
  });

  test("removing it emits NO CONNECTION", () => {
    expect(planSql([fdw({ connection: "app.fdw_conn" })], [fdw()])).toEqual([
      `ALTER FOREIGN DATA WRAPPER "w" NO CONNECTION`,
    ]);
  });
});
