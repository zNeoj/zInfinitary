/**
 * Two GitHub accounts on one host, each project's changes going through its
 * own (docs/forge.md, "The project's account"). The home's real wiring is
 * here - its sign-in store, its project rows and the three factories - and
 * the host itself is the stand-in that answers as GitHub does, with one
 * account per token, so the pull request each project opens arrives under
 * that project's account. Nothing reaches github.com.
 */
import { join } from "node:path";
import { projectAccountCardId } from "@shared/forges";
import { afterEach, expect, it, vi } from "vitest";
import {
  GITHUB_STUB_KEY,
  type GitHubStub,
  STUB_LOGIN,
  STUB_SECOND_LOGIN,
  seedGitHubSignIn,
  seedSecondGitHubSignIn,
  startGitHubStub,
} from "../../../tests/e2e/githubStub";
import { fakeCrewmate, setup } from "../../../tests/helpers/crewHarness";
import { SettingsStore } from "../storage/settingsStore";
import { seedProject } from "../workspace/seedProject";
import { startHomeForges } from "./homeForges";

const OCTO_PROJECT = "repo-meterlab";
const HUBOT_PROJECT = "repo-hubot-lab";

let github: GitHubStub | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  await github?.close();
  github = undefined;
});

function stubbed(stub: GitHubStub): void {
  for (const [name, value] of Object.entries(stub.env)) vi.stubEnv(name, value);
}

async function twoProjects() {
  github = await startGitHubStub();
  github.setProjects([
    { fullName: `${STUB_LOGIN}/meterlab`, private: true },
    { fullName: `${STUB_SECOND_LOGIN}/hubot-lab`, private: true },
  ]);
  // Each repository belongs to its account alone, as two private projects do.
  github.restrictRepository(`${STUB_LOGIN}/meterlab`, STUB_LOGIN);
  github.restrictRepository(`${STUB_SECOND_LOGIN}/hubot-lab`, STUB_SECOND_LOGIN);
  stubbed(github);
  const ctx = setup(fakeCrewmate());
  seedGitHubSignIn(ctx.paths.userData, GITHUB_STUB_KEY);
  seedSecondGitHubSignIn(ctx.paths.userData);
  seedProject(ctx.db, {
    id: OCTO_PROJECT,
    name: "meterlab",
    path: join(ctx.paths.userData, "meterlab"),
    origin: `https://github.com/${STUB_LOGIN}/meterlab.git`,
  });
  seedProject(ctx.db, {
    id: HUBOT_PROJECT,
    name: "hubot-lab",
    path: join(ctx.paths.userData, "hubot-lab"),
    origin: `https://github.com/${STUB_SECOND_LOGIN}/hubot-lab.git`,
  });
  const forges = startHomeForges({
    host: {
      app: { packaged: false, appDir: ctx.paths.fleetDir, resourcesDir: ctx.paths.fleetDir },
    } as unknown as Parameters<typeof startHomeForges>[0]["host"],
    paths: ctx.paths,
    repos: ctx.repos,
    namingRule: () => null,
    push: () => {},
  });
  forges.attachCrew({
    supervisor: ctx.supervisor,
    tasks: ctx.tasks,
    broadcastEvent: () => {},
    settings: new SettingsStore(ctx.db),
  });
  return { ctx, forges };
}

it("reads each project's account from the owner of its address, one account per token", async () => {
  const { ctx, forges } = await twoProjects();
  await forges.assignProjectAccount(OCTO_PROJECT);
  await forges.assignProjectAccount(HUBOT_PROJECT);
  expect(ctx.repos.get(OCTO_PROJECT)?.forgeAccount).toEqual({
    login: STUB_LOGIN,
    how: "detected",
    because: "owner",
  });
  expect(ctx.repos.get(HUBOT_PROJECT)?.forgeAccount).toEqual({
    login: STUB_SECOND_LOGIN,
    how: "detected",
    because: "owner",
  });
  // Each account counts its own projects, and the other counts none of them.
  const rows = forges.signIns.view().signIns.filter((row) => row.host === "github.com");
  expect(rows.map((row) => [row.login, row.projects])).toEqual([
    [STUB_LOGIN, 1],
    [STUB_SECOND_LOGIN, 1],
  ]);
});

it("opens each project's pull request with that project's account, and never another account's", async () => {
  const { ctx, forges } = await twoProjects();
  await forges.assignProjectAccount(OCTO_PROJECT);
  await forges.assignProjectAccount(HUBOT_PROJECT);
  github?.headOf((branch) => `sha-${branch}`);
  const sha = "6a1f9c2e4b7d8a0c3f5e2b1d9a8c7f6e5d4c3b2a";
  for (const id of [OCTO_PROJECT, HUBOT_PROJECT]) {
    const repo = ctx.repos.get(id);
    if (!repo) throw new Error("the project is not here");
    await forges.forgeFor(repo).openChange({
      branch: `inf/${id}`,
      title: `A change in ${repo.name}`,
      body: "",
      base: "main",
    });
  }
  expect(github?.pulls().map((pull) => [pull.branch, pull.author])).toEqual([
    [`inf/${OCTO_PROJECT}`, STUB_LOGIN],
    [`inf/${HUBOT_PROJECT}`, STUB_SECOND_LOGIN],
  ]);
  void sha;
});

it("says which project and account were refused, offers the two ways out, and retries with neither account", async () => {
  const { ctx, forges } = await twoProjects();
  await forges.assignProjectAccount(OCTO_PROJECT);
  await forges.assignProjectAccount(HUBOT_PROJECT);
  // GitHub now hides the second account's repository from every sign-in, as it
  // hides a private repository a sign-in may not see.
  github?.denyRepository(`${STUB_SECOND_LOGIN}/hubot-lab`);
  github?.headOf((branch) => `sha-${branch}`);
  const repo = ctx.repos.get(HUBOT_PROJECT);
  if (!repo) throw new Error("the project is not here");
  await expect(
    forges.forgeFor(repo).openChange({
      branch: "inf/hubot-lab",
      title: "A change in hubot-lab",
      body: "",
      base: "main",
    }),
  ).rejects.toThrow();

  await vi.waitFor(() =>
    expect(
      ctx
        .cards()
        .some(
          (shown) =>
            shown.id === projectAccountCardId("github.com", STUB_SECOND_LOGIN, HUBOT_PROJECT),
        ),
    ).toBe(true),
  );
  const card = ctx
    .cards()
    .find(
      (shown) => shown.id === projectAccountCardId("github.com", STUB_SECOND_LOGIN, HUBOT_PROJECT),
    );
  expect(card?.title).toContain(STUB_SECOND_LOGIN);
  expect(card?.title).toContain("hubot-lab");
  expect(card?.actions?.map((action) => action.effect)).toEqual([
    { kind: "open", target: "projects", signIn: "github.com" },
    { kind: "open", target: "projects" },
  ]);
  // Nothing asked GitHub again for that repository under the other account.
  const asked = (github?.calls() ?? []).filter((call) =>
    call.path.startsWith(`/repos/${STUB_SECOND_LOGIN}/hubot-lab`),
  );
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.every((call) => call.login === STUB_SECOND_LOGIN)).toBe(true);
});

it("asks for a sign-in only when the project's own repository is refused, not when a path under it is missing", async () => {
  const { ctx, forges } = await twoProjects();
  await forges.assignProjectAccount(HUBOT_PROJECT);
  const repo = ctx.repos.get(HUBOT_PROJECT);
  if (!repo) throw new Error("the project is not here");
  const api = forges.forgeFor(repo).api;
  if (!api) throw new Error("the forge has no API here");
  const cardId = projectAccountCardId("github.com", STUB_SECOND_LOGIN, HUBOT_PROJECT);
  // A path under the repository that is simply not there answers 404 for its
  // own reason, as a missing CODEOWNERS file or branch protection does.
  const missing = await api.call(
    "GET",
    `/repos/${STUB_SECOND_LOGIN}/hubot-lab/branches/main/protection`,
  );
  expect(missing.status).toBe(404);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(ctx.cards().some((shown) => shown.id === cardId)).toBe(false);
  // The repository itself hidden: that is the account's refusal, and the card
  // names it after one read of the repository.
  github?.denyRepository(`${STUB_SECOND_LOGIN}/hubot-lab`);
  expect((await api.call("GET", `/repos/${STUB_SECOND_LOGIN}/hubot-lab`)).status).toBe(404);
  await vi.waitFor(() => expect(ctx.cards().some((shown) => shown.id === cardId)).toBe(true));
});

it("takes the projects an account signs in to after the app has started", async () => {
  github = await startGitHubStub();
  github.setProjects([{ fullName: `${STUB_SECOND_LOGIN}/hubot-lab`, private: true }]);
  github.restrictRepository(`${STUB_SECOND_LOGIN}/hubot-lab`, STUB_SECOND_LOGIN);
  stubbed(github);
  const ctx = setup(fakeCrewmate());
  seedGitHubSignIn(ctx.paths.userData, GITHUB_STUB_KEY);
  seedProject(ctx.db, {
    id: HUBOT_PROJECT,
    name: "hubot-lab",
    path: join(ctx.paths.userData, "hubot-lab"),
    origin: `https://github.com/${STUB_SECOND_LOGIN}/hubot-lab.git`,
  });
  const forges = startHomeForges({
    host: {
      app: { packaged: false, appDir: ctx.paths.fleetDir, resourcesDir: ctx.paths.fleetDir },
    } as unknown as Parameters<typeof startHomeForges>[0]["host"],
    paths: ctx.paths,
    repos: ctx.repos,
    namingRule: () => null,
    push: () => {},
  });
  forges.attachCrew({
    supervisor: ctx.supervisor,
    tasks: ctx.tasks,
    broadcastEvent: () => {},
    settings: new SettingsStore(ctx.db),
  });
  // The one account signed in cannot see the project, so it is not its owner's.
  await forges.signIns.checkHealth();
  expect(ctx.repos.get(HUBOT_PROJECT)?.forgeAccount?.login).not.toBe(STUB_SECOND_LOGIN);
  // The person signs the second account in: the host's answer reads the
  // projects again, and the project goes to the account that owns it.
  seedSecondGitHubSignIn(ctx.paths.userData);
  await forges.signIns.checkNow("github.com", STUB_SECOND_LOGIN);
  await vi.waitFor(() =>
    expect(ctx.repos.get(HUBOT_PROJECT)?.forgeAccount).toEqual({
      login: STUB_SECOND_LOGIN,
      how: "detected",
      because: "owner",
    }),
  );
});

it("answers a tool with no project as the default account, and reads every account for the panel", async () => {
  const { forges } = await twoProjects();
  const api = forges.accountForge().api;
  if (!api) throw new Error("the forge has no API here");
  // The boot's own health reads settle first, so every later call is the test's.
  await forges.signIns.checkHealth();
  const asked = (github?.calls() ?? []).length;
  await expect(api.call("GET", "/user")).resolves.toBeTruthy();
  expect(
    (github?.calls() ?? [])
      .slice(asked)
      .filter((call) => call.path === "/user")
      .map((call) => call.login),
  ).toEqual([STUB_LOGIN]);
  github?.setOpenChanges([{ number: 12, title: "A change only the second account sees" }]);
  const before = (github?.calls() ?? []).length;
  await forges.changes();
  const read = (github?.calls() ?? []).slice(before).filter((call) => call.path === "/graphql");
  expect(new Set(read.map((call) => call.login))).toEqual(new Set([STUB_LOGIN, STUB_SECOND_LOGIN]));
});

it("reads a project again when the default account changes", async () => {
  github = await startGitHubStub();
  // A project neither account owns but both can read: the tie falls to the
  // default, so a new default moves it (docs/forge.md, "The project's account").
  github.setProjects([{ fullName: "other/shared", private: true }]);
  stubbed(github);
  const ctx = setup(fakeCrewmate());
  seedGitHubSignIn(ctx.paths.userData, GITHUB_STUB_KEY);
  seedSecondGitHubSignIn(ctx.paths.userData);
  seedProject(ctx.db, {
    id: "repo-shared",
    name: "shared",
    path: join(ctx.paths.userData, "shared"),
    origin: "https://github.com/other/shared.git",
  });
  const forges = startHomeForges({
    host: {
      app: { packaged: false, appDir: ctx.paths.fleetDir, resourcesDir: ctx.paths.fleetDir },
    } as unknown as Parameters<typeof startHomeForges>[0]["host"],
    paths: ctx.paths,
    repos: ctx.repos,
    namingRule: () => null,
    push: () => {},
  });
  forges.attachCrew({
    supervisor: ctx.supervisor,
    tasks: ctx.tasks,
    broadcastEvent: () => {},
    settings: new SettingsStore(ctx.db),
  });
  await forges.assignProjectAccount("repo-shared");
  expect(ctx.repos.get("repo-shared")?.forgeAccount).toEqual({
    login: STUB_LOGIN,
    how: "detected",
    because: "tie",
  });
  // The read this host's accounts already had, with octo as the default, is
  // the one a changed default has to differ from.
  await forges.refreshProjectAccounts("github.com");
  // The person makes the other account the default: the project the tie left
  // on the old default follows it.
  forges.signIns.setDefaultAccount("github.com", STUB_SECOND_LOGIN);
  await forges.refreshProjectAccounts("github.com");
  expect(ctx.repos.get("repo-shared")?.forgeAccount).toEqual({
    login: STUB_SECOND_LOGIN,
    how: "detected",
    because: "tie",
  });
});

it("stops a clone for an account this host holds no sign-in for, and names it", async () => {
  // The account's list offered the repository, and it signed out before Add
  // ran: the clone answers as that account or not at all, never as the
  // default (`docs/forge.md`, "The project's account").
  const ctx = setup(fakeCrewmate());
  seedGitHubSignIn(ctx.paths.userData, GITHUB_STUB_KEY);
  startHomeForges({
    host: {
      app: { packaged: false, appDir: ctx.paths.fleetDir, resourcesDir: ctx.paths.fleetDir },
    } as unknown as Parameters<typeof startHomeForges>[0]["host"],
    paths: ctx.paths,
    repos: ctx.repos,
    namingRule: () => null,
    push: () => {},
  });
  await expect(
    ctx.repos.setup({
      kind: "clone",
      name: "hubot-lab-clone",
      origin: `https://ghe.invalid/${STUB_SECOND_LOGIN}/hubot-lab.git`,
      account: STUB_SECOND_LOGIN,
    }),
  ).rejects.toThrow(`${STUB_SECOND_LOGIN} account is not signed in on ghe.invalid`);
});
