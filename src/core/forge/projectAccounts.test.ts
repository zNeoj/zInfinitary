import { describe, expect, it } from "vitest";
import { pickProjectAccount } from "./projectAccounts";

// The captain's approved plan (ZINF-4's "cuenta-por-proyecto" and answer 1 on
// its card): the account follows typed facts - the person's own choice, else
// the owner of the address, else the one account that can read it, and on a
// tie the default, which the project's page says. No other rule exists.

const accounts = ["octo", "hubot"];

describe("the account a project's changes go through", () => {
  it("follows the login that owns the address, whatever else can read it", () => {
    expect(
      pickProjectAccount({
        owner: "hubot",
        accounts,
        defaultLogin: "octo",
        readable: () => true,
      }),
    ).toEqual({ login: "hubot", because: "owner" });
  });

  it("takes the owner whatever case the address and the login are written in", () => {
    expect(
      pickProjectAccount({
        owner: "Hubot",
        accounts: ["octo", "Hubot"],
        defaultLogin: "octo",
        readable: () => false,
      }),
    ).toEqual({ login: "Hubot", because: "owner" });
  });

  it("takes the one account that can read a repository its owner's login does not match", () => {
    expect(
      pickProjectAccount({
        owner: "some-org",
        accounts,
        defaultLogin: "octo",
        readable: (login) => login === "hubot",
      }),
    ).toEqual({ login: "hubot", because: "access" });
  });

  it("uses the default account when more than one can read it, and says so", () => {
    expect(
      pickProjectAccount({
        owner: "some-org",
        accounts,
        defaultLogin: "hubot",
        readable: () => true,
      }),
    ).toEqual({ login: "hubot", because: "tie" });
  });

  it("uses the default account when no account can read it", () => {
    expect(
      pickProjectAccount({
        owner: "some-org",
        accounts,
        defaultLogin: "octo",
        readable: () => false,
      }),
    ).toEqual({ login: "octo", because: "default" });
  });

  it("counts a read that failed as unknown, never as one that cannot see it", () => {
    // One reader is known, the other's read failed: the known reader answers,
    // rather than the tie the failed one would have made.
    expect(
      pickProjectAccount({
        owner: "some-org",
        accounts,
        defaultLogin: "octo",
        readable: (login) => (login === "hubot" ? true : undefined),
      }),
    ).toEqual({ login: "hubot", because: "access" });
  });

  it("names no account when none is signed in", () => {
    expect(
      pickProjectAccount({
        owner: "octo",
        accounts: [],
        defaultLogin: null,
        readable: () => false,
      }),
    ).toBeNull();
  });

  it("still answers the default when the accounts' logins were never read", () => {
    // A sign-in whose login GitHub has not named yet: the rule cannot match an
    // owner, and the default answers until it can.
    expect(
      pickProjectAccount({
        owner: "octo",
        accounts: ["hubot"],
        defaultLogin: "hubot",
        readable: () => undefined,
      }),
    ).toEqual({ login: "hubot", because: "default" });
  });
});
