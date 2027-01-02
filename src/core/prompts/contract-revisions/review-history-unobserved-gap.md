# The review history says when no run has observed an approved gap's check

An approved gap's line in the review history said "it does not cover the latest run, where that check did not stay untested" whenever the validation record held no run, or its latest run held no observation of that gap's check.
Both read as if a run had tested the check, though none had: a planned gap is accepted with the plan before any run, and stands while no run observes its check failing (`standingGap`), and a run may observe only other checks.

What the first mate is now told: in the findings wake's review history, and the reviewer's assignment, such a gap's line ends "; no run has observed that check yet" when the record holds no run, and "; the latest run holds no observation of that check" when the latest run did not observe it.
A latest run that left the check untested still reads "; it covers the latest run", and one that passed or failed it still reads "; it does not cover the latest run, where that check did not stay untested".

Home: the findings wake's history section (`reviewHistory`, `src/core/orchestrator/reviewHistory.ts`).
The fixed context does not grow; the line appears only when such a gap exists.
No served sentence is removed or altered: the two endings are new, and the existing ones keep their words for the runs that observed the check.
