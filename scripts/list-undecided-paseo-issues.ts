import { runMain } from "./releases/common.ts";
import { runListCommand } from "./upstream-issues/common.ts";

runMain(import.meta.url, () => runListCommand("upstream:paseo"));
