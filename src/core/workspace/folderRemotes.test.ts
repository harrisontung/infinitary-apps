import { expect, it, vi } from "vitest";
import { foldersOf, pushAddresses, pushedTo, withFolderRemotes } from "./folderRemotes";

it.each([
  ["/work/origin.git", "/work/origin.git"],
  ["../origin", "/work/origin"],
  ["file:///work/an%20origin", "/work/an origin"],
  ["./odd:name", "/work/copy/odd:name"],
  ["git@example.com:me/meter.git", undefined],
  ["example.com:meter", undefined],
  ["ssh://git@example.com/me/meter.git", undefined],
  ["https://example.com/me/meter.git", undefined],
  ["ext::sh -c x", undefined],
])("reads the address %s as the folder %s, as git does", (address, folder) => {
  expect(foldersOf([address], "/work/copy")).toEqual(folder ? [folder] : []);
});

it("names no receiving end for a remote that pushes to a host too", () => {
  expect(foldersOf(["/work/origin", "git@example.com:me/meter.git"], "/work")).toEqual([]);
});

it.each([
  [["origin", "main"], "origin"],
  [["--quiet", "--push-option", "ci.skip", "origin", ":main"], "origin"],
  [["--force-with-lease=main:", "--", "/work/origin", "main"], "/work/origin"],
  [["--quiet"], undefined],
])("finds the remote of a push in %j", (words, remote) => {
  expect(pushedTo(words)).toBe(remote);
});

it("names the receiving end of each folder alone, after the settings the app was started with", () => {
  const remotes = pushAddresses(
    [
      "origin\t/work/a b (fetch)",
      "origin\t/work/a b (push)",
      "fork\tgit@example.com:me/meter.git (fetch)",
      "fork\tgit@example.com:me/meter.git (push)",
    ].join("\n"),
  );
  vi.stubEnv("GIT_CONFIG_COUNT", "1");
  try {
    expect(withFolderRemotes({ env: { KEY: "kept" }, path: ["/bin"] }, remotes, "/work")).toEqual({
      env: {
        KEY: "kept",
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_1: "remote.origin.receivepack",
        GIT_CONFIG_VALUE_1: "git -c receive.autogc=false receive-pack",
      },
      path: ["/bin"],
    });
  } finally {
    vi.unstubAllEnvs();
  }
});
