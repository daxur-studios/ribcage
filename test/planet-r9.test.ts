/**
 * Purpose: Plan 020 phase 20.7 R9 in WebAssembly, shard 1 of 4 (see planet-r9-lib.ts). Also holds
 * the guard that the shards cover every tape once.
 * Value: the four shards run side by side.
 */
import { tapeGuards, tapeTests } from "./planet-r9-lib.ts";

tapeGuards();
tapeTests(0);
