---
type: Engineering Case Study
title: Waiting on long test and experiment runs
description: Long experiments and tests overlapped while repeated waiting notices consumed attention; use coordinated runs and report meaningful results.
status: observation
---

# Waiting on long test and experiment runs

**Outcome:** During Plan 013 phase 13.2b, long experiments and test suites overlapped while repeated waiting notices produced no results. The recorded lesson is to coordinate heavy work, preserve results and report meaningful changes. The impact and workflow improvements have not been independently measured.

## Context and problem

The phase involved long physics experiments and the full Rust and TypeScript test suites. A subagent started runs one by one and waited while the parent session repeatedly responded to waiting notices. The original account estimates about forty minutes and dozens of turns with no result in those notices.

## Investigation and evidence

The original account reports that three TypeScript tests failed on timing while tests and experiments ran together, requiring a rerun. Overlap is a plausible contributor, but the available records linked below do not establish it as the cause of the failures. The account also reports that two model sessions stayed active and the user had to point out the waste; no independent token or cost measurement is recorded.

The [phase 13.2b results](../research/damping-stability-consensus.md) document the experiments and their engineering conclusion; they do not verify the waiting history or timing failures described here.

## Outcome and verification

The experience was recorded as a process lesson. This case study does not establish that a new waiting workflow was implemented or tested, nor that the timing failures were caused by overlap. No transcript or test output was available here to independently verify the original account.

## Lessons and next time

- Run timed or heavy work through the machine's test queue, and avoid overlapping resource-intensive steps when interpreting timings.
- When useful, use a script to run related steps in sequence, save results under the gitignored `artifacts/<topic>/` directory, and print a concise summary with failures and key numbers.
- Use a background job and completion notification when the available tools support them. Otherwise use the available waiting mechanism; do not assume a particular tool or notification exists.
- Communicate a result, failure, decision or meaningful change rather than repeating unchanged status. Continue to follow the session's own communication and waiting requirements.
- Apply the same principle to delegated work: do not keep another session active merely to relay unchanged waiting notices.

## Related

- [Plan 013](../plans/013_damping_and_stability.md), phase 13.2b.
- [Engineering Record 013](../engineering-records/013_damping_and_stability.md), for the experiment history.
- [Consensus and experiment results](../research/damping-stability-consensus.md).
