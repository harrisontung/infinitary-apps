import { expect, it } from "vitest";
import { saysGone } from "./gone";

// Intent: #2900. A read a busy or failing disk, a lock or a permission refused was taken for a removed file.
it("only an answer that there is no such file says it is gone", () => {
  const failed = (code: string) => Object.assign(new Error(code), { code });
  expect(["ENOENT", "ENOTDIR"].map((code) => saysGone(failed(code)))).toEqual([true, true]);
  for (const code of ["EACCES", "EPERM", "EBUSY", "EIO", "EMFILE", "ENFILE", "EAGAIN", "ELOOP"])
    expect(saysGone(failed(code)), code).toBe(false);
  expect(saysGone(new Error("no code"))).toBe(false);
});
