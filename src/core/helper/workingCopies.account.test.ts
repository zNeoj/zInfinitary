import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ForgeSignInStore } from "../forge";
import { projectsOf } from "../forge/projectsFile";
import { configureGitSignIn } from "../hostEnv";
import { ForgeAuthRequiredError } from "../workspace/forgeAuth";
import { WorkingCopies } from "./workingCopies";

/**
 * A computer that runs work cloning with the account its project's changes
 * go through (docs/forge.md, "The project's account"; ZINF-4 part 4): the
 * prepare order's `account` reaches the clone's git as
 * `INFINITARY_GIT_ACCOUNT`, the computer writes its own `projects.json`,
 * and a project account with no sign-in there is a typed refusal naming
 * that account rather than a clone as the default one.
 *
 * Real git against a local HTTPS host that asks for a sign-in the way a
 * forge does: a 401 with a Basic challenge. The host stands where a project
 * on GitHub stands, and nothing reaches the network.
 */

vi.setConfig({ testTimeout: 10_000 });

const ASKPASS = join(__dirname, "../../../resources/git-askpass");
const LOCAL = "127.0.0.1";

let tls: { key: string; cert: string };
let server: Server | undefined;

beforeAll(() => {
  const dir = scratchDir("infinitary-copies-account-tls-");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      join(dir, "key.pem"),
      "-out",
      join(dir, "cert.pem"),
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  tls = {
    key: readFileSync(join(dir, "key.pem"), "utf8"),
    cert: readFileSync(join(dir, "cert.pem"), "utf8"),
  };
});

afterEach(async () => {
  configureGitSignIn(undefined);
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

/**
 * The test's host has a certificate no store knows: git is told not to check
 * it for this one call, and the environment is put back before the test ends
 * so no other test inherits it.
 */
async function withoutCertificateCheck<T>(run: () => Promise<T>): Promise<T> {
  const before = process.env.GIT_SSL_NO_VERIFY;
  process.env.GIT_SSL_NO_VERIFY = "1";
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.GIT_SSL_NO_VERIFY;
    else process.env.GIT_SSL_NO_VERIFY = before;
  }
}

async function challengingHost(): Promise<{ port: number; auths: string[] }> {
  const auths: string[] = [];
  server = createServer(tls, (req, res) => {
    const auth = req.headers.authorization;
    if (auth) auths.push(Buffer.from(auth.replace(/^Basic /, ""), "base64").toString("utf8"));
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Forge"' });
    res.end();
  });
  const listening = server;
  await new Promise<void>((resolve) => listening.listen(0, LOCAL, () => resolve()));
  return { port: (listening.address() as AddressInfo).port, auths };
}

/** A computer's own store with octo as its default account and hubot beside it. */
function computer(port: number) {
  const dataDir = scratchDir("infinitary-copies-account-");
  const store = new ForgeSignInStore(join(dataDir, "forges"));
  store.write(LOCAL, { token: "gho_octo", scopes: [], login: "octo", createdAt: 1 });
  store.write(LOCAL, { token: "gho_hubot", scopes: [], login: "hubot", createdAt: 2 }, "hubot");
  configureGitSignIn({ askpass: ASKPASS, signInDir: store.root, hosts: [LOCAL] });
  const copies = new WorkingCopies(dataDir, {
    // The local host stands where a project on GitHub stands; its git answers
    // as github.com's does, so a refusal is the typed one.
    knownHosts: () => [{ host: LOCAL, kind: "github" }],
    fetchTimeoutMs: 10_000,
  });
  return { dataDir, copies, origin: `https://${LOCAL}:${port}/octo/website.git` };
}

describe("a computer's clone of a project's own account", () => {
  it("clones with that account and writes its own projects file, whatever the default is", async () => {
    const host = await challengingHost();
    const at = computer(host.port);
    await expect(
      withoutCertificateCheck(() =>
        at.copies.prepare("t-hubot", { origin: at.origin, account: "hubot" }),
      ),
    ).rejects.toBeInstanceOf(ForgeAuthRequiredError);
    // The account reached git, not the host's default account.
    expect(host.auths).toContain("x-access-token:gho_hubot");
    expect(host.auths.join("\n")).not.toContain("gho_octo");
    // The computer wrote the file its own git helper and sessions read.
    expect(projectsOf(join(at.dataDir, "forges"), LOCAL)).toEqual({
      "octo/website": "hubot",
    });
  });

  it("answers a named account with no sign-in there with nothing, and names that account", async () => {
    const host = await challengingHost();
    const at = computer(host.port);
    const refused = withoutCertificateCheck(() =>
      at.copies.prepare("t-ghost", { origin: at.origin, account: "ghost" }),
    );
    await expect(refused).rejects.toMatchObject({ account: "ghost", host: LOCAL });
    // It never fell back to the default account, so the host was asked nothing.
    expect(host.auths.join("\n")).not.toContain("gho_");
    expect(projectsOf(join(at.dataDir, "forges"), LOCAL)).toEqual({
      "octo/website": "ghost",
    });
  });

  it("keeps the default account when the project names none", async () => {
    const host = await challengingHost();
    const at = computer(host.port);
    await expect(
      withoutCertificateCheck(() => at.copies.prepare("t-default", { origin: at.origin })),
    ).rejects.toBeInstanceOf(ForgeAuthRequiredError);
    expect(host.auths).toContain("x-access-token:gho_octo");
    expect(host.auths.join("\n")).not.toContain("gho_hubot");
  });

  it("writes the account before reusing a working copy already here", async () => {
    const at = computer(1);
    // A project where it lives, and this computer's bare clone of it already
    // at the name the clone would use, so prepare reuses it without a network.
    const root = scratchDir("infinitary-copies-reuse-");
    const local = join(root, "origin.git");
    execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", local]);
    const seed = join(root, "seed");
    execFileSync("git", ["clone", "--quiet", local, seed]);
    writeFileSync(join(seed, "README.md"), "# website\n");
    execFileSync("git", ["-C", seed, "add", "-A"]);
    execFileSync("git", [
      "-C",
      seed,
      "-c",
      "user.name=Builder",
      "-c",
      "user.email=builder@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "chore: start",
    ]);
    execFileSync("git", ["-C", seed, "push", "--quiet", "origin", "HEAD:main"]);
    const cloneDir = join(
      at.dataDir,
      "repos",
      createHash("sha256").update(at.origin).digest("hex").slice(0, 16),
    );
    mkdirSync(dirname(cloneDir), { recursive: true });
    execFileSync("git", ["clone", "--quiet", "--bare", local, cloneDir]);
    execFileSync("git", ["-C", cloneDir, "remote", "set-url", "origin", at.origin]);

    const made = await at.copies.prepare("t-reuse", { origin: at.origin, account: "hubot" });
    expect(existsSync(made.dir)).toBe(true);
    expect(projectsOf(join(at.dataDir, "forges"), LOCAL)).toEqual({
      "octo/website": "hubot",
    });

    // A later prepare finds the copy already there; the account still reaches
    // the file its session reads, before the early return.
    await at.copies.prepare("t-reuse", { origin: at.origin, account: "ghost" });
    expect(projectsOf(join(at.dataDir, "forges"), LOCAL)).toEqual({
      "octo/website": "ghost",
    });
  });

  it("removes the project's account when it goes back to the default", async () => {
    const host = await challengingHost();
    const at = computer(host.port);
    await expect(
      withoutCertificateCheck(() =>
        at.copies.prepare("t-hubot", { origin: at.origin, account: "hubot" }),
      ),
    ).rejects.toBeInstanceOf(ForgeAuthRequiredError);
    expect(projectsOf(join(at.dataDir, "forges"), LOCAL)).toEqual({
      "octo/website": "hubot",
    });

    host.auths.length = 0;
    await expect(
      withoutCertificateCheck(() => at.copies.prepare("t-default", { origin: at.origin })),
    ).rejects.toBeInstanceOf(ForgeAuthRequiredError);
    // The old entry is gone, so the clone's git answers the default again.
    expect(host.auths).toContain("x-access-token:gho_octo");
    expect(host.auths.join("\n")).not.toContain("gho_hubot");
    expect(projectsOf(join(at.dataDir, "forges"), LOCAL)).toEqual({});
  });
});
