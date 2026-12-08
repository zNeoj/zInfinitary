import type { DeviceSignIns } from "@shared/signIns";
import { describe, expect, it } from "vitest";
import { computerForgeRowView, deviceForgeRows } from "./DeviceForgeRows";

/**
 * Settings -> Integrations, for each computer that
 * runs work (design skill components/devices/SignInOnAMac, "GitHub on
 * another device"): a row per computer and host, its words, and the code to
 * read in the aside under it.
 */

const GITHUB = { host: "github.com", name: "GitHub" };

function computer(over: Partial<DeviceSignIns> & Pick<DeviceSignIns, "deviceId">): DeviceSignIns {
  return {
    name: "Mac mini",
    onThisMac: false,
    reach: "in-reach",
    signIns: { providers: [], accounts: [], quota: null, forges: { signIns: [], hosts: [GITHUB] } },
    ...over,
  };
}

describe("a computer's own GitHub row", () => {
  it("reads 'GitHub · login' over where it runs and what it does, in its health's tone", () => {
    const signedIn = (state: "ok" | "needs_reauth" | "unavailable") =>
      deviceForgeRows([
        computer({
          deviceId: "builder",
          name: "This Mac",
          user: "builder",
          onThisMac: true,
          signIns: {
            providers: [],
            accounts: [],
            quota: null,
            forges: {
              signIns: [{ host: "github.com", name: "GitHub", login: "octo", state, since: 1 }],
              hosts: [GITHUB],
            },
          },
        }),
      ])[0];
    const ok = signedIn("ok");
    expect(ok && computerForgeRowView(ok)).toEqual({
      tone: "ok",
      label: "signed in",
      title: "GitHub · octo",
      line: "Running as Builder · clones and pushes its own work",
      reauth: false,
    });
    const refused = signedIn("needs_reauth");
    expect(refused && computerForgeRowView(refused)).toMatchObject({
      tone: "danger",
      reauth: true,
    });
    const away = signedIn("unavailable");
    expect(away && computerForgeRowView(away)).toMatchObject({
      tone: "ring",
      label: "signed in · could not reach GitHub",
    });
  });

  // ZINF-4 part 4: a computer that keeps several accounts of one host gets
  // one row for each, each named by its own login.
  it("draws one row per account a computer reports, its default among them", () => {
    const rows = deviceForgeRows([
      computer({
        deviceId: "mini",
        forgeAccounts: true,
        signIns: {
          providers: [],
          accounts: [],
          quota: null,
          forges: {
            signIns: [
              {
                host: "github.com",
                account: "octo",
                default: true,
                name: "GitHub",
                login: "octo",
                state: "ok",
                since: 1,
              },
              {
                host: "github.com",
                account: "hubot",
                default: false,
                name: "GitHub",
                login: "hubot",
                state: "ok",
                since: 2,
              },
            ],
            hosts: [GITHUB],
          },
        },
      }),
    ]);
    expect(rows.map((row) => row.account)).toEqual(["octo", "hubot"]);
    expect(rows.map((row) => computerForgeRowView(row).title)).toEqual([
      "GitHub · octo",
      "GitHub · hubot",
    ]);
  });

  it("says a computer is out of reach, and draws nothing for one that never said its hosts", () => {
    const rows = deviceForgeRows([
      computer({ deviceId: "mini", reach: "out-of-reach" }),
      computer({ deviceId: "older", signIns: { providers: [], accounts: [], quota: null } }),
      computer({ deviceId: "silent", signIns: null }),
    ]);
    expect(rows.map((row) => row.deviceId)).toEqual(["mini"]);
    expect(rows[0] && computerForgeRowView(rows[0]).line).toBe(
      "not signed in to GitHub · out of reach",
    );
  });

  it("says a computer whose connection is being made is connecting", () => {
    const [row] = deviceForgeRows([computer({ deviceId: "mini", reach: "connecting" })]);
    expect(row && computerForgeRowView(row).line).toBe("not signed in to GitHub · connecting");
  });

  // docs/devices.md, "Restarting": its sign-ins name a restart as one.
  it("says a computer whose restart the home follows is restarting", () => {
    const [row] = deviceForgeRows([
      computer({ deviceId: "mini", reach: "out-of-reach", updating: true, restarting: true }),
    ]);
    expect(row && computerForgeRowView(row).line).toBe("not signed in to GitHub · restarting");
  });
});
