/**
 * Purpose: plan 009 phase 9.0 wall tripwire, shard 1 of 4 (see effects-wall-lib.ts). Also holds the
 * two guards that run once.
 * Value: the four shards run side by side.
 */
import { wallGuards, wallTests } from "./effects-wall-lib.ts";

wallGuards();
wallTests(0);
