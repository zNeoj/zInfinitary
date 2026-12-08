import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { DATABASE_VERSION, openDatabase } from "./db";

// The captain's approved plan (ZINF-4, "cuenta-por-proyecto"): a project may
// name the GitHub account its changes go through, saved in `repos.forge_account`
// and null on every project from before it. A saved home gains the column once
// and keeps everything it held.

function columns(database: ReturnType<typeof openDatabase>, table: string): string[] {
  return (database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
    (column) => column.name,
  );
}

function applied(database: ReturnType<typeof openDatabase>): number[] {
  return (
    database.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as {
      version: number;
    }[]
  ).map((row) => row.version);
}

it("adds the project's account column to a saved home, once, keeping its projects as they were", () => {
  const userDataDir = scratchDir("infinitary-forge-account-migration-");
  // A home saved by the version before accounts: no column, one project whose
  // settings must survive the upgrade.
  const older = openDatabase(userDataDir, DATABASE_VERSION - 1);
  expect(columns(older, "repos")).not.toContain("forge_account");
  const path = join(userDataDir, "meterlab");
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "README.md"), "meterlab\n");
  older
    .prepare(
      `INSERT INTO repos (id, path, name, setup_kind, kind, origin, forge_kind, forge_host, delivery, autonomy, added_at, project_id)
       VALUES ('repo-meterlab', ?, 'meterlab', 'clone', 'project', 'https://github.com/octo/meterlab.git', 'github', 'github.com', 'queue-pr', 1, 1, 'p-meterlab')`,
    )
    .run(path);
  older.close();

  const upgraded = openDatabase(userDataDir);
  expect(columns(upgraded, "repos")).toContain("forge_account");
  const row = upgraded
    .prepare(
      "SELECT name, delivery, autonomy, forge_host, forge_account FROM repos WHERE id = 'repo-meterlab'",
    )
    .get() as {
    name: string;
    delivery: string;
    autonomy: number;
    forge_host: string;
    forge_account: string | null;
  };
  expect(row).toEqual({
    name: "meterlab",
    delivery: "queue-pr",
    autonomy: 1,
    forge_host: "github.com",
    forge_account: null,
  });
  // The upgrade ran the newest step alone, and opening the same home again
  // runs nothing.
  const afterUpgrade = applied(upgraded);
  expect(afterUpgrade).toEqual(Array.from({ length: DATABASE_VERSION }, (_, index) => index + 1));
  upgraded.close();
  const reopened = openDatabase(userDataDir);
  expect(applied(reopened)).toEqual(afterUpgrade);
  expect((reopened.prepare("SELECT count(*) AS n FROM repos").get() as { n: number }).n).toBe(1);
  reopened.close();
});

it("gives a fresh home the same column, so no home reads it as missing", () => {
  const userDataDir = scratchDir("infinitary-forge-account-fresh-");
  const fresh = openDatabase(userDataDir);
  expect(columns(fresh, "repos")).toContain("forge_account");
  fresh.close();
});
