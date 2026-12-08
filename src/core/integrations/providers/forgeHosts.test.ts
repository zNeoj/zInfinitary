import type { ForgesView } from "@shared/forges";
import { describe, expect, it } from "vitest";
import { forgeHostIntegration } from "./forgeHosts";

/**
 * Whether a forge server's sign-in is here, for a first launch that may follow its first mate's
 * computer (docs/view.md, "Following along"; the review of INF-5409): read from the store's own
 * listing, never a view that opens each token-bearing file.
 */
describe("forgeHostIntegration saved", () => {
  /** A sign-in store whose view and token reads fail the test, listing `present`. */
  const binding = (kind: "gitlab" | "github-enterprise", present: string[] | null) =>
    forgeHostIntegration(kind, {
      signIns: {
        view: () => {
          throw new Error("built a view of the sign-ins");
        },
        presentHosts: () => present,
      } as never,
      gateway: () => {
        throw new Error("asked a host");
      },
    });

  it("counts a server's sign-in file without opening it", () => {
    expect(binding("github-enterprise", ["github.example.com"]).saved?.()).toBe(true);
    expect(binding("gitlab", ["gitlab.com"]).saved?.()).toBe(true);
  });

  it("counts none only from a listing that found none of its hosts", () => {
    expect(binding("github-enterprise", []).saved?.()).toBe(false);
    // GitHub's public host is its own integration's, not a server row.
    expect(binding("github-enterprise", ["github.com"]).saved?.()).toBe(false);
    // A store that cannot be listed may hold one.
    expect(binding("gitlab", null).saved?.()).toBe(true);
  });
});

/**
 * A server host that holds more than one account keeps one row there: the
 * host's id is its own (`forgeIntegrationId`), so a second row would share
 * an id, describe the default and sign it out when removed (ZINF-5's review,
 * `server-host-second-account-duplicate-rows`).
 */
describe("forgeHostIntegration rows of a server with several accounts", () => {
  const view = (signIns: ForgesView["signIns"]) =>
    ({ signIns, hosts: [] }) as unknown as ForgesView;
  const rows = (signIns: ForgesView["signIns"]) => {
    const binding = forgeHostIntegration("github-enterprise", {
      signIns: {
        view: () => view(signIns),
        presentHosts: () => ["github.example.com"],
        stateOf: () => "ok",
        loginOf: () => "octo",
        checkNow: async () => {},
        signOut: () => {},
      },
      gateway: () => ({}) as never,
    });
    return binding.connections().map((connection) => [connection.id, connection.account]);
  };

  it("lists the default account once, not both", () => {
    const row = (account: string | null, isDefault?: boolean) => ({
      host: "github.example.com",
      server: { kind: "github", name: "GitHub Enterprise" },
      account,
      ...(isDefault === undefined ? {} : { default: isDefault }),
      name: "github.example.com",
      login: account,
      state: "ok" as const,
      since: 1,
      projects: 0,
    });
    const listed = rows([row("octo", true), row("hubot", false)]);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.[1]).toBe("octo");
  });
});
