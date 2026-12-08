import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { INTEGRATIONS_WORDS } from "../../src/shared/integrations";
import { scratchDir } from "../helpers/scratchDirs";
import {
  GITHUB_STUB_KEY,
  GITHUB_STUB_SECOND_KEY,
  STUB_LOGIN,
  STUB_SECOND_LOGIN,
  STUB_USER_CODE,
  seedGitHubSignIn,
  startGitHubStub,
} from "./githubStub";
import { type LaunchedApp, launchApp } from "./launch";
import { pressKey } from "./windowKeys";

/**
 * Several GitHub accounts where projects live (docs/forge.md, "The store"):
 * the file an earlier build left is the default account, Add another account
 * keeps a second beside it, each row speaks for its own account, and signing
 * one out leaves the other as it was. The Settings UI is the subject, so the
 * journey needs no project.
 */
let launched: LaunchedApp;
let github: Awaited<ReturnType<typeof startGitHubStub>>;
let userDataDir: string;

test.beforeEach(async () => {
  test.setTimeout(180_000);
  userDataDir = scratchDir("infinitary-github-accounts-");
  seedGitHubSignIn(userDataDir, GITHUB_STUB_KEY);
  github = await startGitHubStub();
  launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: {
      INFINITARY_GITHUB_API_URL: github.url,
      INFINITARY_GITHUB_OAUTH_URL: github.url,
    },
  });
});

test.afterEach(async () => {
  await launched?.close();
  await github?.close();
});

test("a second GitHub account signs in beside the first, and each row speaks for its own", async () => {
  const { page } = launched;
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: INTEGRATIONS_WORDS.title }).click();
  const rows = page.locator('[data-forge-row="github.com"]');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(STUB_LOGIN);

  // Add another account: the code, with the line saying GitHub signs in the
  // account the browser has open, which the app cannot choose for the person.
  // The control is reached and pressed by keyboard (docs/keyboard.md).
  await pressKey(page.getByRole("button", { name: "Add another account", exact: true }), "Enter");
  await expect(page.locator("[data-forge-other-account-notice]")).toBeVisible();
  await expect(page.locator("[data-code-step-code]")).toHaveText(STUB_USER_CODE);
  github.device.approve(GITHUB_STUB_SECOND_KEY);

  await expect(rows).toHaveCount(2, { timeout: 15_000 });
  const other = rows.filter({ hasText: STUB_SECOND_LOGIN });
  await expect(other).toContainText(`GitHub · ${STUB_SECOND_LOGIN}`);

  // The first account keeps the file every earlier build reads; the second
  // lives in its own 0700 folder and 0600 file.
  const ownFile = join(userDataDir, "forges", "github.com", "sign-in.json");
  const otherDir = join(userDataDir, "forges", "github.com", "accounts", STUB_SECOND_LOGIN);
  expect(JSON.parse(readFileSync(ownFile, "utf8")).login).toBe(STUB_LOGIN);
  expect(statSync(join(userDataDir, "forges", "github.com", "accounts")).mode & 0o777).toBe(0o700);
  expect(statSync(otherDir).mode & 0o777).toBe(0o700);
  expect(JSON.parse(readFileSync(join(otherDir, "sign-in.json"), "utf8")).login).toBe(
    STUB_SECOND_LOGIN,
  );
  expect(statSync(join(otherDir, "sign-in.json")).mode & 0o777).toBe(0o600);

  // The second account becomes the default by name alone: no file moves.
  await pressKey(
    other.getByRole("button", { name: `GitHub · ${STUB_SECOND_LOGIN} actions` }),
    "Enter",
  );
  await pressKey(page.getByRole("menuitem", { name: "Use as default" }), "Enter");
  await expect
    .poll(() => readFileSync(join(userDataDir, "forges", "github.com", "default-account"), "utf8"))
    .toContain(STUB_SECOND_LOGIN);
  expect(JSON.parse(readFileSync(ownFile, "utf8")).login).toBe(STUB_LOGIN);
  // The rows answer the move on screen, not only in the view: the account
  // that is now default is the row titled "GitHub" and wears the badge,
  // and the account that was default is named by its login.
  await expect(rows.filter({ hasText: /Default/i })).toContainText(STUB_SECOND_LOGIN);
  await expect(rows.filter({ hasText: `GitHub · ${STUB_LOGIN}` })).toHaveCount(1);
  await expect(rows.filter({ hasText: `GitHub · ${STUB_SECOND_LOGIN}` })).toHaveCount(0);
  const view = await page.evaluate(() => window.infinitary.forges.list());
  expect(
    view.signIns
      .filter((row) => row.host === "github.com")
      .map((row) => [row.account, row.default]),
  ).toEqual([
    [STUB_SECOND_LOGIN, true],
    [STUB_LOGIN, false],
  ]);

  // The account that was default is now the named one, and signing it out
  // leaves the other exactly as it was.
  const first = rows.filter({ hasText: STUB_LOGIN });
  await pressKey(first.getByRole("button", { name: `GitHub · ${STUB_LOGIN} actions` }), "Enter");
  await pressKey(page.getByRole("menuitem", { name: "Sign out and remove" }), "Enter");
  await expect(rows).toHaveCount(1, { timeout: 15_000 });
  expect(existsSync(ownFile)).toBe(false);
  expect(JSON.parse(readFileSync(join(otherDir, "sign-in.json"), "utf8")).login).toBe(
    STUB_SECOND_LOGIN,
  );
  await expect(rows.first()).toContainText(STUB_SECOND_LOGIN);
  // Nothing here ever prints a sign-in.
  expect(JSON.stringify(view)).not.toContain("gho_");
});
