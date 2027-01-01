# The budget of the check on a batch pass's priority

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/batches/passPriority.git.test.ts` | real git against a bare host: a batch formed, a practice run on the next one, three more with and without a due batch, two combines and two pushes, at the run's own priority | 30 s per test |
