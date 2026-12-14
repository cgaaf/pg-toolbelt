/**
 * A subscription reconstructed from a REDACTED extraction has a placeholder
 * conninfo (real host/credentials are unrecoverable) but keeps `enabled=true`.
 * Emitting the `ALTER SUBSCRIPTION … ENABLE` follow-up starts a replication
 * worker against a bogus host that fails asynchronously forever, while catalog
 * convergence still passes. The redacted CREATE must therefore stay DISABLED
 * and surface a note telling the operator to set a real CONNECTION and enable
 * it manually. Unredacted enabled creates are unchanged. Pure rule/plan level —
 * no DB.
 */
import { describe, expect, test } from "bun:test";
import { buildFactBase, type Fact } from "../../core/fact.ts";
import type { StableId } from "../../core/stable-id.ts";
import { SUBSCRIPTION_CONNINFO_PLACEHOLDER } from "../../extract/sensitive-options.ts";
import { plan } from "../plan.ts";

const subId: StableId = { kind: "subscription", name: "s" };

const subFact = (overrides: Record<string, unknown> = {}): Fact => ({
  id: subId,
  payload: {
    _serverMajor: 18,
    enabled: true,
    conninfo: "dbname=app host=real.example.com user=repl password=hunter2",
    slotName: null,
    publications: ["p"],
    binary: false,
    streaming: "off",
    synchronousCommit: "off",
    disableOnError: false,
    twoPhase: false,
    runAsOwner: false,
    origin: "any",
    ...overrides,
  },
});

const createActions = (fact: Fact): string[] =>
  plan(buildFactBase([], []), buildFactBase([fact], [])).actions.map(
    (a) => a.sql,
  );

const twoPhaseAlter = (from: Fact, to: Fact): string[] =>
  plan(buildFactBase([from], []), buildFactBase([to], [])).actions.map(
    (a) => a.sql,
  );

describe("subscription create redaction gate", () => {
  test("an unredacted enabled subscription still emits the ENABLE follow-up", () => {
    const sqls = createActions(subFact());
    expect(sqls.some((s) => s.startsWith(`CREATE SUBSCRIPTION "s"`))).toBe(
      true,
    );
    expect(sqls).toContain(`ALTER SUBSCRIPTION "s" ENABLE`);
  });

  test("a redacted (placeholder-conninfo) enabled subscription stays disabled with a note", () => {
    const sqls = createActions(
      subFact({ conninfo: SUBSCRIPTION_CONNINFO_PLACEHOLDER }),
    );
    const create = sqls.find((s) => s.includes(`CREATE SUBSCRIPTION "s"`));
    expect(create).toBeDefined();
    // no worker is started against the bogus placeholder host
    expect(sqls).not.toContain(`ALTER SUBSCRIPTION "s" ENABLE`);
    // and the operator is told what to do
    expect(create).toMatch(/redacted/i);
    expect(create).toMatch(/ENABLE/);
  });
});

describe("subscription two_phase change is not a destructive replace", () => {
  test("on PG18+ it alters in place (DISABLE → SET), never DROP/CREATE", () => {
    const sqls = twoPhaseAlter(
      subFact({ _serverMajor: 18, enabled: false, twoPhase: false }),
      subFact({ _serverMajor: 18, enabled: false, twoPhase: true }),
    );
    expect(sqls.some((s) => s.startsWith("DROP SUBSCRIPTION"))).toBe(false);
    expect(sqls.some((s) => s.startsWith("CREATE SUBSCRIPTION"))).toBe(false);
    expect(sqls).toContain(`ALTER SUBSCRIPTION "s" DISABLE`);
    expect(sqls).toContain(`ALTER SUBSCRIPTION "s" SET (two_phase = true)`);
  });

  test("re-enables afterward when the desired state is enabled", () => {
    const sqls = twoPhaseAlter(
      subFact({ _serverMajor: 18, enabled: true, twoPhase: false }),
      subFact({ _serverMajor: 18, enabled: true, twoPhase: true }),
    );
    // DISABLE and ENABLE bracket the SET, in emission order.
    expect(sqls).toContain(`ALTER SUBSCRIPTION "s" ENABLE`);
    const dis = sqls.indexOf(`ALTER SUBSCRIPTION "s" DISABLE`);
    const set = sqls.indexOf(`ALTER SUBSCRIPTION "s" SET (two_phase = true)`);
    const en = sqls.indexOf(`ALTER SUBSCRIPTION "s" ENABLE`);
    expect(dis).toBeGreaterThanOrEqual(0);
    expect(dis).toBeLessThan(set);
    expect(set).toBeLessThan(en);
  });

  test("on PG < 18 it fails loudly at plan time instead of dropping the slot", () => {
    expect(() =>
      twoPhaseAlter(
        subFact({ _serverMajor: 17, twoPhase: false }),
        subFact({ _serverMajor: 17, twoPhase: true }),
      ),
    ).toThrow(/two_phase requires PostgreSQL 18/);
  });
});

// ── PG19: CREATE / ALTER SUBSCRIPTION … SERVER (pg_subscription.subserver) ──
// A server-based subscription carries `server` (absent otherwise) and a null
// conninfo, plus a `depends` edge to the server (pg_depend has it; the generic
// resolver does not read pg_subscription, so extraction pushes it).
const fdwId: StableId = { kind: "fdw", name: "w" };
const serverId = (name: string): StableId => ({ kind: "server", name });
const fdwFact: Fact = {
  id: fdwId,
  payload: { handler: null, validator: null, options: [] },
};
const serverFact = (name: string, overrides: Record<string, unknown> = {}) =>
  ({
    id: serverId(name),
    parent: fdwId,
    payload: { fdw: "w", type: null, version: null, options: [], ...overrides },
  }) satisfies Fact;
const serverSub = (server: string, overrides: Record<string, unknown> = {}) =>
  subFact({ _serverMajor: 19, conninfo: null, server, ...overrides });
const usesServer = (server: string) => ({
  from: subId,
  to: serverId(server),
  kind: "depends" as const,
});
const planSql = (
  from: { facts: Fact[]; edges?: ReturnType<typeof usesServer>[] },
  to: { facts: Fact[]; edges?: ReturnType<typeof usesServer>[] },
): string[] =>
  plan(
    buildFactBase(from.facts, from.edges ?? []),
    buildFactBase(to.facts, to.edges ?? []),
  ).actions.map((a) => a.sql);
const subStatements = (sqls: string[]): string[] =>
  sqls.filter((s) => /SUBSCRIPTION "s"/.test(s));

describe("server-based subscription (PG19)", () => {
  test("create renders SERVER, no placeholder note, and runs after CREATE SERVER", () => {
    const sqls = planSql(
      { facts: [fdwFact] },
      {
        facts: [fdwFact, serverFact("srv"), serverSub("srv")],
        edges: [usesServer("srv")],
      },
    );
    const create = sqls.find((s) => s.includes(`CREATE SUBSCRIPTION "s"`));
    expect(create).toBe(
      `CREATE SUBSCRIPTION "s" SERVER "srv" PUBLICATION "p" WITH (connect = false, enabled = false, slot_name = NONE, binary = false, streaming = 'off', synchronous_commit = 'off', disable_on_error = false, run_as_owner = false, two_phase = false, origin = 'any')`,
    );
    // enabled + server-based: not redacted, so the ENABLE follow-up stays
    expect(sqls).toContain(`ALTER SUBSCRIPTION "s" ENABLE`);
    const createServer = sqls.findIndex((s) => s.startsWith("CREATE SERVER"));
    expect(createServer).toBeGreaterThanOrEqual(0);
    expect(createServer).toBeLessThan(sqls.indexOf(create!));
  });

  test("CONNECTION → SERVER is one ALTER … SERVER, after the server's create", () => {
    const sqls = planSql(
      { facts: [fdwFact, subFact({ _serverMajor: 19, enabled: false })] },
      {
        facts: [
          fdwFact,
          serverFact("srv"),
          serverSub("srv", { enabled: false }),
        ],
        edges: [usesServer("srv")],
      },
    );
    expect(subStatements(sqls)).toEqual([
      `ALTER SUBSCRIPTION "s" SERVER "srv"`,
    ]);
    expect(sqls.findIndex((s) => s.startsWith("CREATE SERVER"))).toBeLessThan(
      sqls.indexOf(`ALTER SUBSCRIPTION "s" SERVER "srv"`),
    );
  });

  test("ALTER … SERVER runs after a same-plan user mapping it needs", () => {
    const mapping: Fact = {
      id: { kind: "userMapping", server: "srv", role: "PUBLIC" },
      parent: serverId("srv"),
      payload: { options: [] },
    };
    const sqls = planSql(
      {
        facts: [
          fdwFact,
          serverFact("srv"),
          subFact({ _serverMajor: 19, enabled: false }),
        ],
      },
      {
        facts: [
          fdwFact,
          serverFact("srv"),
          mapping,
          serverSub("srv", { enabled: false }),
        ],
        edges: [usesServer("srv")],
      },
    );
    const createMapping = sqls.findIndex((s) =>
      s.startsWith("CREATE USER MAPPING"),
    );
    expect(createMapping).toBeGreaterThanOrEqual(0);
    expect(createMapping).toBeLessThan(
      sqls.indexOf(`ALTER SUBSCRIPTION "s" SERVER "srv"`),
    );
  });

  test("SERVER → CONNECTION is one ALTER … CONNECTION, before DROP SERVER", () => {
    const conninfo = "host=localhost dbname=postgres";
    const sqls = planSql(
      {
        facts: [
          fdwFact,
          serverFact("srv"),
          serverSub("srv", { enabled: false }),
        ],
        edges: [usesServer("srv")],
      },
      {
        facts: [
          fdwFact,
          subFact({ _serverMajor: 19, enabled: false, conninfo }),
        ],
      },
    );
    expect(subStatements(sqls)).toEqual([
      `ALTER SUBSCRIPTION "s" CONNECTION '${conninfo}'`,
    ]);
    expect(
      sqls.indexOf(`ALTER SUBSCRIPTION "s" CONNECTION '${conninfo}'`),
    ).toBeLessThan(sqls.findIndex((s) => s.startsWith("DROP SERVER")));
  });

  test("server A → B is one ALTER … SERVER, between CREATE SERVER b and DROP SERVER a", () => {
    const sqls = planSql(
      {
        facts: [fdwFact, serverFact("a"), serverSub("a", { enabled: false })],
        edges: [usesServer("a")],
      },
      {
        facts: [fdwFact, serverFact("b"), serverSub("b", { enabled: false })],
        edges: [usesServer("b")],
      },
    );
    expect(subStatements(sqls)).toEqual([`ALTER SUBSCRIPTION "s" SERVER "b"`]);
    const alter = sqls.indexOf(`ALTER SUBSCRIPTION "s" SERVER "b"`);
    expect(
      sqls.indexOf(`CREATE SERVER "b" FOREIGN DATA WRAPPER "w"`),
    ).toBeLessThan(alter);
    expect(alter).toBeLessThan(sqls.indexOf(`DROP SERVER "a"`));
  });

  test("a wrapper gaining CONNECTION in the same plan is altered first", () => {
    // 19 refuses a SERVER subscription on a wrapper without a connection
    // function, so ALTER FOREIGN DATA WRAPPER … CONNECTION must come first.
    const withConn: Fact = {
      ...fdwFact,
      payload: { ...fdwFact.payload, connection: "app.fdw_conn" },
    };
    for (const from of [
      { facts: [fdwFact, serverFact("srv")] },
      {
        facts: [
          fdwFact,
          serverFact("srv"),
          subFact({ _serverMajor: 19, enabled: false }),
        ],
      },
    ]) {
      const sqls = planSql(from, {
        facts: [
          withConn,
          serverFact("srv"),
          serverSub("srv", { enabled: false }),
        ],
        edges: [usesServer("srv")],
      });
      const fdwAlter = sqls.indexOf(
        `ALTER FOREIGN DATA WRAPPER "w" CONNECTION app.fdw_conn`,
      );
      expect(fdwAlter).toBeGreaterThanOrEqual(0);
      expect(fdwAlter).toBeLessThan(
        sqls.findIndex((s) =>
          /SUBSCRIPTION "s" (SERVER|.*SERVER "srv")/.test(s),
        ),
      );
    }
  });

  test("dropping a subscription and its server drops the subscription first", () => {
    const sqls = planSql(
      {
        facts: [
          fdwFact,
          serverFact("srv"),
          serverSub("srv", { enabled: false }),
        ],
        edges: [usesServer("srv")],
      },
      { facts: [fdwFact] },
    );
    const dropSub = sqls.indexOf(`DROP SUBSCRIPTION "s"`);
    expect(dropSub).toBeGreaterThanOrEqual(0);
    expect(dropSub).toBeLessThan(sqls.indexOf(`DROP SERVER "srv"`));
  });

  test("replacing a server a subscription keeps using fails at plan time", () => {
    // changing a server's FDW replaces it (DROP SERVER + CREATE SERVER), which
    // PostgreSQL refuses while a subscription depends on the server, and a
    // subscription cannot be rebuilt without dropping the publisher's slot.
    const otherFdw: Fact = { ...fdwFact, id: { kind: "fdw", name: "w2" } };
    expect(() =>
      planSql(
        {
          facts: [
            fdwFact,
            otherFdw,
            serverFact("srv"),
            serverSub("srv", { enabled: false }),
          ],
          edges: [usesServer("srv")],
        },
        {
          facts: [
            fdwFact,
            otherFdw,
            { ...serverFact("srv", { fdw: "w2" }), parent: otherFdw.id },
            serverSub("srv", { enabled: false }),
          ],
          edges: [usesServer("srv")],
        },
      ),
    ).toThrow(/subscription "s" uses server "srv"/);
    // unsetting VERSION has no ALTER SERVER form either (replaceWhen)
    const kept = serverSub("srv", { enabled: false });
    expect(() =>
      planSql(
        {
          facts: [fdwFact, serverFact("srv", { version: "1" }), kept],
          edges: [usesServer("srv")],
        },
        {
          facts: [fdwFact, serverFact("srv"), kept],
          edges: [usesServer("srv")],
        },
      ),
    ).toThrow(/subscription "s" uses server "srv"/);
    // a subscription that moves off the server in the same plan does not block
    const sqls = planSql(
      {
        facts: [
          fdwFact,
          serverFact("a", { version: "1" }),
          serverSub("a", { enabled: false }),
        ],
        edges: [usesServer("a")],
      },
      {
        facts: [
          fdwFact,
          serverFact("a"),
          serverFact("b"),
          serverSub("b", { enabled: false }),
        ],
        edges: [usesServer("b")],
      },
    );
    expect(sqls.indexOf(`ALTER SUBSCRIPTION "s" SERVER "b"`)).toBeLessThan(
      sqls.indexOf(`DROP SERVER "a"`),
    );
  });

  test("a redacted SERVER → CONNECTION switch keeps the subscription disabled with a note", () => {
    const sqls = planSql(
      {
        facts: [
          fdwFact,
          serverFact("srv"),
          serverSub("srv", { enabled: true }),
        ],
        edges: [usesServer("srv")],
      },
      {
        facts: [
          fdwFact,
          serverFact("srv"),
          subFact({
            _serverMajor: 19,
            enabled: true,
            conninfo: SUBSCRIPTION_CONNINFO_PLACEHOLDER,
          }),
        ],
      },
    );
    const subs = subStatements(sqls);
    expect(subs[0]).toBe(`ALTER SUBSCRIPTION "s" DISABLE`);
    expect(subs[1]).toMatch(/redacted/i);
    expect(subs[1]).toContain(
      `ALTER SUBSCRIPTION "s" CONNECTION '${SUBSCRIPTION_CONNINFO_PLACEHOLDER}'`,
    );
    expect(subs).toHaveLength(2);
  });

  // The switch leaves the subscription disabled, so no other attribute of the
  // same plan may enable it against the placeholder host.
  const redactedSwitch = (
    source: Record<string, unknown>,
    desired: Record<string, unknown>,
  ): string[] =>
    subStatements(
      planSql(
        {
          facts: [fdwFact, serverFact("srv"), serverSub("srv", source)],
          edges: [usesServer("srv")],
        },
        {
          facts: [
            fdwFact,
            serverFact("srv"),
            subFact({
              _serverMajor: 19,
              conninfo: SUBSCRIPTION_CONNINFO_PLACEHOLDER,
              ...desired,
            }),
          ],
        },
      ),
    );

  test("a redacted switch is not followed by ENABLE when enabled also changes", () => {
    const subs = redactedSwitch({ enabled: false }, { enabled: true });
    // already disabled on the source: no DISABLE needed either
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatch(/redacted/i);
    expect(subs[0]).toContain(
      `ALTER SUBSCRIPTION "s" CONNECTION '${SUBSCRIPTION_CONNINFO_PLACEHOLDER}'`,
    );
  });

  test("a redacted switch disables a running subscription once, whatever enabled becomes", () => {
    const subs = redactedSwitch({ enabled: true }, { enabled: false });
    expect(subs[0]).toBe(`ALTER SUBSCRIPTION "s" DISABLE`);
    expect(subs[1]).toContain(`ALTER SUBSCRIPTION "s" CONNECTION`);
    expect(subs).toHaveLength(2);
  });

  test("a redacted switch is not re-enabled by a two_phase change", () => {
    const subs = redactedSwitch(
      { enabled: true, twoPhase: false },
      { enabled: true, twoPhase: true },
    );
    expect(subs).toContain(`ALTER SUBSCRIPTION "s" SET (two_phase = true)`);
    expect(subs).not.toContain(`ALTER SUBSCRIPTION "s" ENABLE`);
  });
});
