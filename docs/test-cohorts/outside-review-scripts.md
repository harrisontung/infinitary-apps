# Scripts of GitHub's review jobs

`tests/outside-review-scripts.integration.test.ts` runs bash and Node over each job of `outside-review.yml`:
it loads the job's scripts from a scratch copy with no `node_modules`,
plus only what the job's own `npm install` steps put there through a stand-in npm.
It keeps the 5 s default.
