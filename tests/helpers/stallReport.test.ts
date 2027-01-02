import { afterEach, describe, expect, it, TestRunner, vi } from "vitest";
import { HELPER_LET_GO_MS } from "../../src/core/helper/runOptions";
import { StallReport } from "./stallReport";

// Intent: the next placed case that stalls in any run says what it waited on, where two
// batches were held by one that failed with only "Test timed out in 20000ms".

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function printed() {
  const wrote = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  return () => wrote.mock.calls.map(([text]) => String(text)).join("");
}

describe("what a placed world says of a stall", () => {
  it("names the order its computer never answered and the last lines logged, once the stop was cut", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const said = printed();
    const stall = new StallReport();
    stall.follow("inf:session:roster", [{}], Promise.resolve());
    stall.follow("inf:working-copy:bundle", [{ task: "t-lena" }], new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(3_000);
    void stall.close(async () => {});
    const stopped = stall.stop({
      stop: async () => {
        await new Promise((resolve) => setTimeout(resolve, HELPER_LET_GO_MS));
        stall.said("computer", "what this computer held did not let go in time");
      },
    });
    await vi.advanceTimersByTimeAsync(HELPER_LET_GO_MS);
    await stopped;

    expect(said()).toContain("the computer's stop was cut");
    expect(said()).toContain("the orders it has not answered");
    expect(said()).toContain("inf:working-copy:bundle for t-lena, asked 23.0 s ago");
    expect(said()).not.toContain("inf:session:roster");
    expect(said()).toContain("[computer] what this computer held did not let go in time");
  });

  it("gives a failed case the home's own reason, though its computer let go at once", async () => {
    const said = printed();
    const stall = new StallReport();
    stall.said("home", "could not bring t-lena's branch home: it is taken in this project");
    vi.spyOn(TestRunner, "getCurrentTest").mockReturnValue({
      result: { state: "fail" },
    } as ReturnType<typeof TestRunner.getCurrentTest>);
    await stall.stop({ stop: async () => {} });

    expect(said()).toContain("the case failed");
    expect(said()).toContain("[home] could not bring t-lena's branch home");
  });

  it("says nothing of a case that passed and a stop that let go", async () => {
    const said = printed();
    await new StallReport().stop({ stop: async () => {} });
    expect(said()).toBe("");
  });
});
