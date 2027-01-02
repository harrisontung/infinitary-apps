# A container's work at a removal

`src/core/helper/cleanUpContainers.integration.test.ts` runs real git over a real stream:
it removes a computer whose one container holds each of five kinds of work, side by side,
and tries again for every answer after which the container's app stops.
It does so once with the task's clone there, once with the clone's folder gone and once with every working copy gone,
then with a stopped container that a person emptied of what it stayed for,
then with a folder a person worked in since it was left to them, for each of four ways a container came to stay there,
and then after a try that could not list the tasks' folder,
at the run's own priority.
Each of these has a budget of 180 s (Mac 44 s for the longest, 110 programs waiting to run).
