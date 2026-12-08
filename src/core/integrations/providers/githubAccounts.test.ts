import { describe, expect, it } from "vitest";
import type { GithubIntegrationGateway } from "./github";
import { githubIntegration } from "./github";

/**
 * A second GitHub account's row acts as itself (ZINF-5's review,
 * `account-row-actions-act-as-default`): the row names its account and the
 * gateway must reach GitHub with that account's sign-in, not the default's.
 * The gateway here records which account each call carried; the token that
 * sign-in then answers with is the gateway's own business.
 */
function row(account: string | null) {
  const calls: string[] = [];
  const gateway: GithubIntegrationGateway = {
    read: async (taskId, input, through) => {
      calls.push(`task ${taskId} ${through.account ?? "default"} ${input.path}`);
      return "[]";
    },
    write: async (taskId, input, through) => {
      calls.push(`task ${taskId} ${through.account ?? "default"} ${input.method} ${input.path}`);
      return "{}";
    },
    readAsSeat: async (input, as) => {
      calls.push(`seat ${as ?? "default"} ${input.path}`);
      return "[]";
    },
    writeAsSeat: async (input, as) => {
      calls.push(`seat ${as ?? "default"} ${input.method} ${input.path}`);
      return "{}";
    },
    readAsPanel: async (panel, input, as) => {
      calls.push(`panel ${panel} ${as ?? "default"} ${input.path}`);
      return "[]";
    },
    writeAsPanel: async (panel, input, as) => {
      calls.push(`panel ${panel} ${as ?? "default"} ${input.method} ${input.path}`);
      return "{}";
    },
  };
  const id = account ? `github-${account}` : "github";
  const binding = githubIntegration(
    {
      signIns: {
        stateOf: () => "ok",
        loginOf: () => account ?? "octo",
        checkNow: async () => {},
        signOut: () => {},
      },
      gateway,
    },
    {
      host: "github.com",
      id,
      name: account ? `GitHub · ${account}` : "GitHub",
      label: "GitHub",
      kind: "github",
      account,
    },
  );
  const ask = (caller: Parameters<typeof binding.call>[3]) =>
    binding.call(id, "read", { path: "/user" }, caller);
  const write = (caller: Parameters<typeof binding.call>[3]) =>
    binding.call(id, "write", { method: "POST", path: "/repos/a/b", body: "{}" }, caller);
  return { calls, ask, write };
}

describe("a GitHub account's integration row", () => {
  it("reads and writes as its own account, not the default one", async () => {
    const second = row("hubot");
    await second.ask({ kind: "firstmate" });
    await second.write({ kind: "firstmate" });
    await second.ask({ kind: "panel", panel: { key: "panel-1" } } as never);
    await second.write({ kind: "panel", panel: { key: "panel-1" } } as never);
    expect(second.calls).toEqual([
      "seat hubot /user",
      "seat hubot POST /repos/a/b",
      "panel panel-1 hubot /user",
      "panel panel-1 hubot POST /repos/a/b",
    ]);
    // A task reaches GitHub through the row's own account too.
    const task = { kind: "task", taskId: "task-1" } as never;
    await second.ask(task);
    await second.write(task);
    expect(second.calls.slice(4)).toEqual([
      "task task-1 hubot /user",
      "task task-1 hubot POST /repos/a/b",
    ]);
  });

  it("reads as the default account through the default row, and a task as itself as before", async () => {
    const first = row(null);
    await first.ask({ kind: "firstmate" });
    await first.ask({ kind: "task", taskId: "task-1" } as never);
    expect(first.calls).toEqual(["seat default /user", "task task-1 default /user"]);
  });
});
