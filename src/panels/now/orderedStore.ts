import type { PanelProps } from "@infinitary/contracts";

/**
 * The panel's store, for a key the panel changes by a press. The app tells
 * of a save after the next press may have drawn, so a read asked before a
 * later save of its key answers with what that press replaced. Such an
 * answer is dropped: the panel already shows the later save.
 */
export function orderedStore(store: Pick<PanelProps["store"], "get" | "set">) {
  const saves = new Map<string, number>();
  return {
    load(key: string, use: (value: unknown) => void): Promise<void> {
      const asked = saves.get(key);
      return store.get(key).then((value) => {
        if (saves.get(key) === asked) use(value);
      });
    },
    save(key: string, value: Parameters<PanelProps["store"]["set"]>[1]): Promise<void> {
      saves.set(key, (saves.get(key) ?? 0) + 1);
      return store.set(key, value);
    },
  };
}
