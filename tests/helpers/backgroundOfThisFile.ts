/** Setup for the cohort whose files share a worker: a file waits for none of the work an earlier one left. */
import { letGoOfEarlierWork } from "./backgroundEnds";

letGoOfEarlierWork();
