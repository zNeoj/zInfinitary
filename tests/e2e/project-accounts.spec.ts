import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { seedGitHubSignIn, seedRepo, seedSecondGitHubSignIn, startGitHubStub } from "./githubStub";
import { launchApp } from "./launch";
import { seedProject } from "./projectSeed";
import { openProject } from "./projects";
import { readSavedData } from "./savedData";
import { pressKey } from "./windowKeys";

/**
 * A project's GitHub account (docs/forge.md, "The project's account"): with
 * two accounts signed in, the project's page names the account its changes go
 * through, why the app chose it, and lets the person choose another; Add
 * project lists each account's own repositories, and each account counts the
 * projects that go through it. The host is a disposable GitHub with two
 * accounts and two private projects, one of each account; nothing reaches
 * github.com and no real sign-in is made.
 */
test("a project's page chooses its GitHub account, and each account lists and counts its own projects", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-project-accounts-");
  const { repoDir } = seedRepo(userDataDir);
  const github = await startGitHubStub();
  github.setProjects([
    { fullName: "octo/meterlab", private: true },
    { fullName: "hubot/hubot-lab", private: true },
  ]);
  github.restrictRepository("octo/meterlab", "octo");
  github.restrictRepository("hubot/hubot-lab", "hubot");
  seedGitHubSignIn(userDataDir);
  seedSecondGitHubSignIn(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: repoDir,
    name: "meterlab",
    setupKind: "clone",
    origin: "https://github.com/octo/meterlab.git",
    runsOn: null,
    delivery: "direct-pr",
    rigor: "standard",
  });
  seedProject(db, {
    id: "repo-hubot-lab",
    path: `${repoDir}-hubot`,
    name: "hubot-lab",
    setupKind: "clone",
    origin: "https://github.com/hubot/hubot-lab.git",
    runsOn: null,
    delivery: "direct-pr",
    rigor: "standard",
  });
  db.close();
  const launched = await launchApp({ withMockProvider: true, userDataDir, env: github.env });
  try {
    const { page } = launched;
    const savedAccount = (id: string) =>
      readSavedData(userDataDir, (read) => {
        const row = read.prepare("SELECT forge_account FROM repos WHERE id = ?").get(id) as
          | { forge_account: string | null }
          | undefined;
        return row?.forge_account ?? null;
      });
    // The app names each project's account from the facts it already holds.
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await window.infinitary.repos.list())
            .filter((repo) => repo.kind !== "personal")
            .map((repo) => [
              repo.id,
              repo.forgeAccount?.login ?? null,
              repo.forgeAccount?.because ?? null,
            ]),
        ),
      )
      .toEqual([
        ["repo-meterlab", "octo", "owner"],
        ["repo-hubot-lab", "hubot", "owner"],
      ]);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Projects", exact: true }).click();

    // The project whose address the second account owns says so, and shows
    // both accounts beside Automatic.
    await openProject(page, "repo-hubot-lab");
    const row = page.locator('[data-policy-row="forge-account"]');
    await expect(row).toContainText(m.settingsProjectsForgeAccountTitle({ host: "GitHub" }));
    const why = page.locator("[data-forge-account-why]");
    await expect(why).toHaveText(m.settingsProjectsForgeAccountOwner({ account: "hubot" }));
    const group = page.locator('[data-forge-account] [role="radiogroup"]');
    const automatic = group.getByRole("radio", { name: "Automatic", exact: true });
    const octo = group.getByRole("radio", { name: "octo", exact: true });
    const hubot = group.getByRole("radio", { name: "hubot", exact: true });
    await expect(automatic).toBeChecked();
    await expect(hubot).toBeVisible();

    // The captain chooses the other account with the keyboard, and the project
    // keeps it as a choice no reading moves.
    await pressKey(octo, " ");
    await expect(octo).toBeChecked();
    await expect(why).toHaveText(m.settingsProjectsForgeAccountChosen({ account: "octo" }));
    await expect
      .poll(() => savedAccount("repo-hubot-lab"))
      .toBe(JSON.stringify({ login: "octo", how: "chosen" }));

    // The open-changes panel reads every account: the host is asked once per
    // account, each with its own sign-in, and the panel keeps what they saw.
    github.setOpenChanges([{ number: 12, title: "Keep the panel's rows per account" }]);
    const panel = await page.evaluate(async () => window.infinitary.forges.changes());
    expect(panel.changes.map((change) => change.title)).toContain(
      "Keep the panel's rows per account",
    );
    const panelReads = github.calls().filter((call) => call.path === "/graphql");
    expect([...new Set(panelReads.map((call) => call.login))].sort()).toEqual(["hubot", "octo"]);

    // Each account counts the projects that go through it.
    const counts = await page.evaluate(async () =>
      (await window.infinitary.forges.list()).signIns
        .filter((row) => row.host === "github.com")
        .map((row) => [row.login, row.projects]),
    );
    expect(counts).toEqual([
      ["octo", 2],
      ["hubot", 0],
    ]);

    // Add project lists each account's own repositories, under its name.
    await page.locator("[data-project-back]").click();
    await page.getByRole("button", { name: "GitHub repo", exact: true }).click();
    const lists = page.locator("[data-add-project-account]");
    await expect(lists).toHaveCount(2);
    await expect(lists.nth(0)).toContainText(m.settingsAddProjectAccountRepos({ account: "octo" }));
    await expect(lists.nth(0)).toContainText("octo/meterlab");
    await expect(lists.nth(1)).toContainText(
      m.settingsAddProjectAccountRepos({ account: "hubot" }),
    );
    await expect(lists.nth(1)).toContainText("hubot/hubot-lab");
    await expect(lists.nth(1)).not.toContainText("octo/meterlab");
  } finally {
    await launched.close();
    await github.close();
  }
});
