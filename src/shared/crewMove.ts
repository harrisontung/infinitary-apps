import { z } from "zod";

/**
 * A started task's move for the crew animation (docs/crew-orbits.md, "A task
 * that moves between computers"), while it waits or its work crosses. Each
 * end is a device id, `this-mac`, or a sandbox's provider after `cloud:`
 * (`CLOUD_GROUP`), so a reader seats it without names; one that does not
 * know an end draws no move. Its words are `ComputerMoveView`'s.
 */
export const crewMoveSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  state: z.enum(["waiting", "moving"]),
});
export type CrewMoveFact = z.infer<typeof crewMoveSchema>;
