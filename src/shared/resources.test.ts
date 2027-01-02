import { describe, expect, it } from "vitest";
import { inLanguage } from "./i18n/current";
import { macBookResourcesView } from "./macBookResourceReading";
import { panelComputerResources } from "./panelResources";
import { type ResourceNetwork, taskResourceWords, validMemoryUsedBytes } from "./resources";

describe("panelComputerResources", () => {
  it("gives a panel installed memory, the figure and pressure, and no raw counts", () => {
    const projected = panelComputerResources(macBookResourcesView);
    const fresh = projected.computers[0]?.reading;
    expect(fresh).toEqual({
      status: "fresh",
      ageMs: 40,
      memoryUsedBytes: 16_436_215_808,
      observation: {
        status: "sampled",
        epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
        sequence: 1,
        sampleMs: 250,
        cpu: { logicalCpus: 10, idleFraction: 0.4 },
        memory: { totalBytes: 25_769_803_776, memoryPressure: "normal" },
      },
    });
    expect(projected.computers[1]?.reading).toEqual({ status: "unknown", reason: "stale" });
  });

  it("omits the figure when the reading has none, rather than reporting zero", () => {
    const first = macBookResourcesView.computers[0];
    if (first?.reading.status !== "fresh") throw new Error("fixture");
    const { memoryUsedBytes: _dropped, ...reading } = first.reading;
    const projected = panelComputerResources({
      computers: [{ ...first, reading }],
    });
    const fresh = projected.computers[0]?.reading;
    expect(fresh?.status).toBe("fresh");
    expect(fresh && "memoryUsedBytes" in fresh).toBe(false);
  });

  // The captain: "the panel should display network usage as "net" as well" (network-use.md).
  it("hands on the computer's network use and the task that fills its link, and none where it is unknown", () => {
    const first = macBookResourcesView.computers[0];
    if (first?.reading.status !== "fresh") throw new Error("fixture");
    const { reading } = first;
    const use = {
      receivedBytesPerSecond: 11_600_000,
      sentBytesPerSecond: 100_000,
      link: { bytesPerSecond: 11_600_000, receivedShare: 1 },
    };
    const fills = {
      taskId: "voice",
      receivedBytesPerSecond: 10_000_000,
      part: 0.86,
      lateMs: 430,
      overMs: 60_000,
    };
    const handed = (network: ResourceNetwork | undefined) => {
      const observation = { ...reading.observation, ...(network ? { network } : {}) };
      const given = panelComputerResources({
        computers: [{ ...first, reading: { ...reading, observation } }],
      }).computers[0]?.reading;
      return given?.status === "fresh" ? given.observation : undefined;
    };
    expect(
      handed({ ...use, filledBy: { ...fills, download: "5f0c9a1be2d47733", paced: true } })
        ?.network,
    ).toEqual({ ...use, filledBy: fills });
    expect(handed(undefined)).not.toHaveProperty("network");
  });
});

describe("validMemoryUsedBytes", () => {
  it("accepts a figure up to installed memory and refuses one past it", () => {
    expect(validMemoryUsedBytes(100, undefined)).toBe(true);
    expect(validMemoryUsedBytes(100, 100)).toBe(true);
    expect(validMemoryUsedBytes(100, 101)).toBe(false);
  });
});

// INF-1621: the real new Use row exposed "1 processes"; numeric readouts keep singular units singular.
describe("task resource words", () => {
  it("renders one process and processor distinctly from plural counts", () => {
    const residentBytes = 48_807_936;
    expect(taskResourceWords({ cpuCores: 1, residentBytes, processCount: 1 })).toMatch(
      /^1\.00 processor\s.*\s1 process$/,
    );
    expect(taskResourceWords({ cpuCores: 0, residentBytes, processCount: 2 })).toMatch(
      /^0\.00 processors\s.*\s2 processes$/,
    );
  });

  // Intent (INF-17525): "the values under a task record's Load and Cost labels
  // read in the window's language from the catalog". The large share
  // is the Mac mini reading src/core/placed/resourcePressure.test.ts holds.
  it("words a share in the window's language, with its own decimals and plural forms", () => {
    const large = { cpuCores: 1.62, residentBytes: 41_613_053_133, processCount: 977 };
    const small = { residentBytes: 46_137_344, processCount: 1 };
    const words = (tag: string) =>
      inLanguage(tag, () => [taskResourceWords(large), taskResourceWords(small)]);
    expect(words("en")).toEqual([
      "1.62 processors\u200338.76 GB resident\u2003977 processes",
      "Processor use unavailable\u200344.0 MB resident\u20031 process",
    ]);
    expect(words("de")).toEqual([
      "1,62 Prozessoren\u200338,76 GB im Speicher\u2003977 Prozesse",
      "Prozessorauslastung nicht verfügbar\u200344,0 MB im Speicher\u20031 Prozess",
    ]);
    expect(words("ru")).toEqual([
      "1,62 процессора\u200338,76\u00a0ГБ в памяти\u2003977 процессов",
      "Нагрузка на процессор недоступна\u200344,0\u00a0МБ в памяти\u20031 процесс",
    ]);
  });
});
