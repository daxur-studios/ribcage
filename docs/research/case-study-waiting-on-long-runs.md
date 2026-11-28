# Case study: how not to wait for long test and experiment runs

**Status:** lesson recorded during Plan 013 phase 13.2b. For agents who start or wait on slow work.

## What happened

Phase 13.2b ran a set of long physics experiments (many simulated minutes each) plus the full Rust and TypeScript test suites. The work was handed to a subagent that started the runs one by one and waited on them itself. Every time that agent stopped to wait, the parent session received a "still running" notice and answered it with a status line, and once ran `git log` to look for progress. That went on for about forty minutes and dozens of turns. No notice carried any result.

Costs of doing it this way:

- Two model sessions (one of them the expensive design model) were awake for a job that needed no thinking while it ran.
- Each notice triggered a reply, so the parent spent tokens on messages with no information in them.
- The test runs were started at the same time as the experiments, so the machine was overloaded. Three TypeScript tests then failed on timing, which made the results harder to trust and forced a rerun.
- The user had to read dozens of "still running" lines and finally had to point out the waste.

## What to do instead

1. **Write one script that runs everything in order**, for example `scripts/run-13-2b.ps1`. It runs the experiments first and the test suites after, never together, and writes each result to a file under the gitignored `artifacts/<topic>/` folder.
2. **Start it once in the background** (`run_in_background`), so the harness notifies the session when the script exits. Do not poll, do not sleep, do not check the repository.
3. **Think only when it is done.** One notice, then read the result files and decide.
4. **Run it alone.** Nothing else heavy on the machine while timing-sensitive tests run, so a failure means something.
5. **Have the script print one summary line per step** (name, pass or fail, key numbers) so the result can be read in a few seconds.
6. **A subagent should not wait on slow runs either.** Give it the script and tell it to start it, end its turn, and be woken by the exit notice. A subagent that waits and reports "still running" burns the same tokens as the parent.
7. **If a notice arrives and nothing has finished, do not reply.** A reply is only worth sending when it carries a result, a failure or a decision.

## Checklist before starting slow work

- Is there a single script that does the whole thing and exits?
- Does it run in the background with an exit notification?
- Does it write results to files and print a short summary?
- Are the heavy steps run one after another, not at once?
- Does the brief say "do not wait, do not poll"?

## Related

- [Plan 013](../plans/013_damping_and_stability.md), phase 13.2b.
- [Consensus doc](damping-stability-consensus.md), which holds the experiments being run.
