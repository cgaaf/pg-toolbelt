/**
 * `FOR ALL TABLES EXCEPT (TABLE …)` and `FOR ALL SEQUENCES` (PostgreSQL 19).
 *
 * PostgreSQL has no per-table statement for an exclusion: `ALTER PUBLICATION …
 * SET ALL TABLES [EXCEPT (…)] [, ALL SEQUENCES]` restates the whole FOR ALL
 * specification, and `DROP TABLE` removes the dropped table's exclusion. So a
 * plan is right only if the LAST statement that touches the publication leaves
 * the desired list in force, whatever else the plan does to the tables.
 *
 * The second half of this file checks that for every combination of three
 * tables being kept, dropped, created or replaced, excluded or not on each
 * side, with `ALL SEQUENCES` on or off on each side, by replaying the planned
 * statements against a small model of the catalog. Pure plan level — no DB.
 */
import { describe, expect, test } from "bun:test";
import {
  buildFactBase,
  type DependencyEdge,
  type Fact,
  type FactBase,
} from "../../core/fact.ts";
import type { StableId } from "../../core/stable-id.ts";
import { plan } from "../plan.ts";

const schema: StableId = { kind: "schema", name: "s" };
const pubId: StableId = { kind: "publication", name: "p" };
const exceptId: StableId = { kind: "publicationExcept", publication: "p" };
const tableId = (name: string): StableId => ({
  kind: "table",
  schema: "s",
  name,
});

const tableFact = (name: string, partitionKey: string | null): Fact => ({
  id: tableId(name),
  parent: schema,
  payload: {
    persistence: "p",
    rowSecurity: false,
    forceRowSecurity: false,
    replicaIdentity: "d",
    replicaIdentityIndex: null,
    partitionKey,
    partitionBound: null,
    parentTable: null,
    reloptions: null,
  },
});

interface Side {
  /** table name → partition key (a different key on the other side replaces
   *  the table) */
  tables: Map<string, string | null>;
  except: string[];
  allSequences: boolean;
}

/** One side of a diff: schema `s`, its tables, and publication `p` FOR ALL
 *  TABLES, shaped as extract/publications.ts emits it on PG19. */
function factBase(side: Side): FactBase {
  const facts: Fact[] = [{ id: schema, payload: {} }];
  const edges: DependencyEdge[] = [];
  for (const [name, partitionKey] of side.tables) {
    facts.push(tableFact(name, partitionKey));
  }
  facts.push({
    id: pubId,
    payload: {
      allTables: true,
      ...(side.allSequences ? { allSequences: true } : {}),
      viaRoot: false,
      publish: ["insert", "update", "delete", "truncate"],
    },
  });
  const except = [...side.except].sort();
  if (except.length > 0) {
    facts.push({
      id: exceptId,
      parent: pubId,
      payload: { tables: except.map((name) => ({ schema: "s", name })) },
    });
    for (const name of except) {
      if (!side.tables.has(name)) continue; // outside the managed view
      edges.push({ from: exceptId, to: tableId(name), kind: "depends" });
      // pg_depend's pg_publication_rel row, folded onto the publication
      edges.push({ from: pubId, to: tableId(name), kind: "depends" });
    }
  }
  return buildFactBase(facts, edges);
}

const side = (
  tables: string[],
  except: string[] = [],
  allSequences = false,
): Side => ({
  tables: new Map(tables.map((name) => [name, null])),
  except,
  allSequences,
});

const planSql = (
  from: Side,
  to: Side,
  renames: "auto" | "off" = "off",
): string[] =>
  plan(factBase(from), factBase(to), { renames }).actions.map((a) => a.sql);

describe("publication exclusion list (PG19)", () => {
  test("a new publication carries the list and the sequence flag inline", () => {
    const empty = buildFactBase(
      [
        { id: schema, payload: {} },
        tableFact("t1", null),
        tableFact("t2", null),
      ],
      [],
    );
    const sqls = plan(
      empty,
      factBase(side(["t1", "t2"], ["t2", "t1"], true)),
    ).actions.map((a) => a.sql);
    expect(sqls).toEqual([
      `CREATE PUBLICATION "p" FOR ALL TABLES EXCEPT (TABLE ONLY "s"."t1", ONLY "s"."t2"), ALL SEQUENCES WITH (publish = 'insert, update, delete, truncate')`,
    ]);
  });

  test("a sequences-only publication is FOR ALL SEQUENCES", () => {
    const sequencesOnly = buildFactBase(
      [
        {
          id: pubId,
          payload: {
            allTables: false,
            allSequences: true,
            viaRoot: false,
            publish: ["insert"],
          },
        },
      ],
      [],
    );
    expect(
      plan(buildFactBase([], []), sequencesOnly).actions.map((a) => a.sql),
    ).toEqual([
      `CREATE PUBLICATION "p" FOR ALL SEQUENCES WITH (publish = 'insert')`,
    ]);
  });

  test("a publication without either form plans as it did before PG19", () => {
    expect(
      plan(buildFactBase([], []), factBase(side([]))).actions.map((a) => a.sql),
    ).toEqual([
      `CREATE SCHEMA "s"`,
      `CREATE PUBLICATION "p" FOR ALL TABLES WITH (publish = 'insert, update, delete, truncate')`,
    ]);
  });

  test("a list edit is one SET that restates the whole list, never ADD/DROP TABLE", () => {
    expect(
      planSql(
        side(["t1", "t2", "t3"], ["t1"]),
        side(["t1", "t2", "t3"], ["t2", "t3"]),
      ),
    ).toEqual([
      `ALTER PUBLICATION "p" SET ALL TABLES EXCEPT (TABLE ONLY "s"."t2", ONLY "s"."t3")`,
    ]);
  });

  test("the first exclusion and the last one are both in place", () => {
    expect(planSql(side(["t1"]), side(["t1"], ["t1"]))).toEqual([
      `ALTER PUBLICATION "p" SET ALL TABLES EXCEPT (TABLE ONLY "s"."t1")`,
    ]);
    expect(planSql(side(["t1"], ["t1"]), side(["t1"]))).toEqual([
      `ALTER PUBLICATION "p" SET ALL TABLES`,
    ]);
  });

  test("every SET keeps ALL SEQUENCES", () => {
    expect(
      planSql(
        side(["t1", "t2"], ["t1"], true),
        side(["t1", "t2"], ["t2"], true),
      ),
    ).toEqual([
      `ALTER PUBLICATION "p" SET ALL TABLES EXCEPT (TABLE ONLY "s"."t2"), ALL SEQUENCES`,
    ]);
    expect(planSql(side(["t1"], ["t1"], true), side(["t1"], [], true))).toEqual(
      [`ALTER PUBLICATION "p" SET ALL TABLES, ALL SEQUENCES`],
    );
  });

  test("excluding a table the plan creates waits for the table", () => {
    const sqls = planSql(side(["t1"]), side(["t1", "t2"], ["t2"]));
    const create = sqls.findIndex((s) => s.startsWith(`CREATE TABLE "s"."t2"`));
    const set = sqls.findIndex((s) => s.startsWith("ALTER PUBLICATION"));
    expect(create).toBeGreaterThanOrEqual(0);
    expect(set).toBeGreaterThan(create);
  });

  test("a replaced excluded table gets its exclusion back after the re-create", () => {
    const from = side(["t1", "t2"], ["t1", "t2"]);
    const to = side(["t1", "t2"], ["t1", "t2"]);
    to.tables.set("t1", "RANGE (id)");
    const sqls = planSql(from, to);
    expect(sqls.some((s) => s.includes("DROP PUBLICATION"))).toBe(false);
    const create = sqls.findIndex((s) => s.startsWith(`CREATE TABLE "s"."t1"`));
    const restated = sqls.lastIndexOf(
      `ALTER PUBLICATION "p" SET ALL TABLES EXCEPT (TABLE ONLY "s"."t1", ONLY "s"."t2")`,
    );
    expect(create).toBeGreaterThanOrEqual(0);
    expect(restated).toBeGreaterThan(create);
  });

  test("a rebuild keeps the exclusions of tables that stay in place", () => {
    // Replacing t3 rebuilds the list; t1 must stay excluded in every
    // statement, because a plan can commit between them.
    const from = side(["t1", "t3"], ["t1", "t3"]);
    const to = side(["t1", "t3"], ["t1", "t3"]);
    to.tables.set("t3", "RANGE (id)");
    expect(planSql(from, to)).toEqual([
      `ALTER PUBLICATION "p" SET ALL TABLES EXCEPT (TABLE ONLY "s"."t1")`,
      `DROP TABLE "s"."t3"`,
      `CREATE TABLE "s"."t3" () PARTITION BY RANGE (id)`,
      `ALTER PUBLICATION "p" SET ALL TABLES EXCEPT (TABLE ONLY "s"."t1", ONLY "s"."t3")`,
    ]);
    // Dropping t3: the same two statements around the DROP TABLE are
    // byte-identical, so compaction keeps the second only.
    expect(
      planSql(
        side(["t1", "t2", "t3"], ["t1", "t3"]),
        side(["t1", "t2"], ["t1"]),
      ),
    ).toEqual([
      `DROP TABLE "s"."t3"`,
      `ALTER PUBLICATION "p" SET ALL TABLES EXCEPT (TABLE ONLY "s"."t1")`,
    ]);
  });

  test("a rebuild keeps an exclusion the plan does not manage", () => {
    // t9 is excluded but outside the managed view (a schema a policy leaves
    // alone): the plan never drops it, so it stays excluded throughout
    const from = side(["t1", "t3"], ["t1", "t3", "t9"]);
    const to = side(["t1", "t3"], ["t1", "t3", "t9"]);
    to.tables.set("t3", "RANGE (id)");
    expect(planSql(from, to)).toEqual([
      `ALTER PUBLICATION "p" SET ALL TABLES EXCEPT (TABLE ONLY "s"."t1", ONLY "s"."t9")`,
      `DROP TABLE "s"."t3"`,
      `CREATE TABLE "s"."t3" () PARTITION BY RANGE (id)`,
      `ALTER PUBLICATION "p" SET ALL TABLES EXCEPT (TABLE ONLY "s"."t1", ONLY "s"."t3", ONLY "s"."t9")`,
    ]);
  });

  test("an accepted rename of an excluded table needs no statement", () => {
    // PostgreSQL holds the exclusion by OID, so the rename alone settles it
    expect(
      planSql(side(["t1", "t2"], ["t1"]), side(["t3", "t2"], ["t3"]), "auto"),
    ).toEqual([`ALTER TABLE "s"."t1" RENAME TO "t3"`]);
  });

  test("a list edit takes SHARE UPDATE EXCLUSIVE, as ALTER PUBLICATION does", () => {
    const actions = plan(
      factBase(side(["t1", "t2"], ["t1"])),
      factBase(side(["t1", "t2"], ["t2"])),
    ).actions;
    expect(actions.map((a) => a.lockClass)).toEqual(["shareUpdateExclusive"]);
    expect(
      plan(factBase(side(["t1"], ["t1"])), factBase(side(["t1"]))).actions.map(
        (a) => a.lockClass,
      ),
    ).toEqual(["shareUpdateExclusive"]);
  });
});

// ── every combination, replayed against a model of the catalog ──────────

interface Catalog {
  tables: Set<string>;
  publication: { except: Set<string>; allSequences: boolean } | undefined;
}

/** `ALL TABLES [EXCEPT (TABLE ONLY "s"."t", …)] [, ALL SEQUENCES]`. */
function readAllObjects(
  clause: string,
  catalog: Catalog,
): NonNullable<Catalog["publication"]> {
  const match =
    /^ALL TABLES(?: EXCEPT \(TABLE ([^)]*)\))?(, ALL SEQUENCES)?$/.exec(clause);
  if (match === null) throw new Error(`unexpected FOR ALL clause: ${clause}`);
  const except = new Set<string>();
  for (const item of match[1]?.split(", ") ?? []) {
    const table = /^ONLY "s"\."(t\d)"$/.exec(item)?.[1];
    if (table === undefined) throw new Error(`unexpected EXCEPT item: ${item}`);
    // PostgreSQL resolves every name in the list when the statement runs
    if (!catalog.tables.has(table)) {
      throw new Error(`EXCEPT names ${table} before it exists: ${clause}`);
    }
    except.add(table);
  }
  return { except, allSequences: match[2] !== undefined };
}

function replay(
  sqls: string[],
  start: Catalog,
  afterEach: (catalog: Catalog, sql: string) => void = () => {},
): Catalog {
  const catalog: Catalog = {
    tables: new Set(start.tables),
    publication: start.publication && {
      except: new Set(start.publication.except),
      allSequences: start.publication.allSequences,
    },
  };
  for (const sql of sqls) {
    let m: RegExpExecArray | null;
    if ((m = /^CREATE TABLE "s"\."(t\d)"/.exec(sql)) !== null) {
      catalog.tables.add(m[1] as string);
    } else if ((m = /^DROP TABLE "s"\."(t\d)"$/.exec(sql)) !== null) {
      catalog.tables.delete(m[1] as string);
      // DROP TABLE removes the table's pg_publication_rel row
      catalog.publication?.except.delete(m[1] as string);
    } else if ((m = /^ALTER PUBLICATION "p" SET (.*)$/.exec(sql)) !== null) {
      if (catalog.publication === undefined) {
        throw new Error(`SET on a dropped publication: ${sql}`);
      }
      catalog.publication = readAllObjects(m[1] as string, catalog);
    } else if (sql === `DROP PUBLICATION "p"`) {
      catalog.publication = undefined;
    } else if (
      (m = /^CREATE PUBLICATION "p" FOR (.*) WITH \(/.exec(sql)) !== null
    ) {
      catalog.publication = readAllObjects(m[1] as string, catalog);
    } else {
      throw new Error(`statement the model does not know: ${sql}`);
    }
    afterEach(catalog, sql);
  }
  return catalog;
}

const catalogOf = (s: Side): Catalog => ({
  tables: new Set(s.tables.keys()),
  publication: { except: new Set(s.except), allSequences: s.allSequences },
});

/** What can happen to one table across a plan, and whether each side
 *  excludes it. */
const TABLE_FATES: ReadonlyArray<{
  source: { key: string | null; excluded: boolean } | undefined;
  desired: { key: string | null; excluded: boolean } | undefined;
}> = [false, true].flatMap((a) =>
  [false, true].flatMap((b) => [
    // kept
    { source: { key: null, excluded: a }, desired: { key: null, excluded: b } },
    // replaced: a partition key change is DROP TABLE + CREATE TABLE
    {
      source: { key: null, excluded: a },
      desired: { key: "RANGE (id)", excluded: b },
    },
    // dropped / created (one flag each, so emit them once per pair)
    ...(b ? [] : [{ source: { key: null, excluded: a }, desired: undefined }]),
    ...(a ? [] : [{ source: undefined, desired: { key: null, excluded: b } }]),
  ]),
);

describe("publication exclusion list: every plan leaves the desired list", () => {
  test("three tables kept / dropped / created / replaced × excluded × ALL SEQUENCES", () => {
    const names = ["t1", "t2", "t3"];
    let plans = 0;
    for (const f1 of TABLE_FATES)
      for (const f2 of TABLE_FATES)
        for (const f3 of TABLE_FATES)
          for (const fromSequences of [false, true])
            for (const toSequences of [false, true]) {
              const from: Side = {
                tables: new Map(),
                except: [],
                allSequences: fromSequences,
              };
              const to: Side = {
                tables: new Map(),
                except: [],
                allSequences: toSequences,
              };
              [f1, f2, f3].forEach((fate, i) => {
                const name = names[i] as string;
                if (fate.source !== undefined) {
                  from.tables.set(name, fate.source.key);
                  if (fate.source.excluded) from.except.push(name);
                }
                if (fate.desired !== undefined) {
                  to.tables.set(name, fate.desired.key);
                  if (fate.desired.excluded) to.except.push(name);
                }
              });
              const sqls = planSql(from, to);
              const label = JSON.stringify({
                from: [...from.tables],
                fromExcept: from.except,
                fromSequences,
                to: [...to.tables],
                toExcept: to.except,
                toSequences,
                sqls,
              });
              // tables excluded on both sides that the plan leaves in place
              const alwaysExcluded = [f1, f2, f3].flatMap((fate, i) =>
                fate.source?.excluded &&
                fate.desired?.excluded &&
                fate.source.key === fate.desired.key
                  ? [names[i] as string]
                  : [],
              );
              let end: Catalog;
              try {
                end = replay(sqls, catalogOf(from), (catalog, sql) => {
                  // a plan can commit between statements, so such a table
                  // must not be published after any of them
                  for (const name of alwaysExcluded) {
                    if (catalog.publication?.except.has(name) === false) {
                      throw new Error(`${name} is published after: ${sql}`);
                    }
                  }
                });
              } catch (error) {
                throw new Error(`${(error as Error).message}\n${label}`);
              }
              const want = catalogOf(to);
              expect(end.publication, label).toBeDefined();
              expect(
                [...(end.publication?.except ?? [])].sort(),
                label,
              ).toEqual([...(want.publication?.except ?? [])].sort());
              expect(end.publication?.allSequences, label).toBe(toSequences);
              expect([...end.tables].sort(), label).toEqual(
                [...want.tables].sort(),
              );
              // a list edit never costs the publication itself
              if (fromSequences === toSequences) {
                expect(sqls, label).not.toContain(`DROP PUBLICATION "p"`);
              }
              plans++;
            }
    expect(plans).toBe(TABLE_FATES.length ** 3 * 4);
  });
});
