# Knowledge-event outbox: state chart

One queued knowledge event, as `deliverCore` in `src/judgment-event-outbox.ts`
treats it on each run. Between runs the port may point at another
destination (endpoint + credential, e.g. a Bearer switch). `Outbox.tla` is the
model, `Outbox.cfg` the rules TLC checks, `view.mjs` the reader's words, and
`chart.mmd` the generated chart.

Rules (all hold; TLC reached 296 states, no deadlock, no state bound):

- `ConflictSendsNothing`: when the event and the port name different
  organizations, nothing is posted, read back, confirmed, or dead-lettered.
- `LegacyConfirmedOnlyByGet`: a legacy-origin record is confirmed only by a
  GET readback, never by a receipt alone.
- `ReceiptOnlyExactScope`: a record confirmed without a GET is
  canonical-origin, carries its own `post_ack`, and its receipt's scope equals
  the current destination exactly. A receipt with no or a partial scope
  (`unscoped`) never short-circuits.
- `ConfirmedNeverDeadLetters`: a record with its own confirmed receipt (for
  any destination), or one confirmed in this run, is never dead-lettered,
  whatever a later re-check GET returns.

Checks that the rules catch the review findings (models outside the repo,
one change each):

- Protect only receipts for the current destination (the code before this
  fix): `ConfirmedNeverDeadLetters` breaks. With no initial receipt the
  shortest path is the reviewed one: legacy file read, rewritten, GET
  confirms, removing the file fails, the port now points at another
  destination, GET fails and the read-back budget is spent, dead-letter.
- Let a receipt without scope short-circuit: `ReceiptOnlyExactScope` breaks.

The model fixes values that cannot change a behaviour (initial destination
A, by symmetry; the POST budget of an acked record; budgets and receipts of
a held record). It leaves out backoff deferral and project-scope skipping,
the 409 dead-letter, and transport errors (they stop the run without
charging a budget).

Regenerate with the pstack `statechart` skill:

```sh
statechart Outbox.tla --config Outbox.cfg --view view.mjs --out <new dir>
```

```mermaid
---
title: "One queued knowledge event per run"
---
stateDiagram-v2
  state "Legend" as legend {
    lg0: done
    lg1: dead
    lg2: held
    lg3: work
  }
  class lg0 teal
  class lg1 pink
  class lg2 yellow
  class lg3 blue
  s0: Unreadable file
  s1: Waiting to send
  s2: Sent, waiting for read-back
  s3: Legacy file read
  s4: Confirmed
  s5: Moved to dead-letter
  s6: Held: organization conflict
  s7: Confirmed, file not yet removed
  s8: Delivered, file removed
  s9: Confirmed for another destination, file kept
  [*] --> s0
  [*] --> s1
  [*] --> s2
  [*] --> s3
  s0 --> s5: the file cannot be read
  s1 --> s5: no ACK and the POST budget is spent
  s1 --> s2: POST is acknowledged
  s1 --> s6: event and port name different organizations
  s2 --> s4: own ACK and exact-scope receipt [canonical record] or GET read-back confirms
  s2 --> s5: GET fails and the read-back budget is spent [never confirmed]
  s2 --> s6: event and port name different organizations
  s3 --> s1: the legacy file is rewritten in canonical form
  s3 --> s2: the legacy file is rewritten in canonical form
  s4 --> s7: removing the queue file fails
  s4 --> s8: the queue file is removed
  s7 --> s9: the port now points at another destination
  s7 --> s4: own ACK and exact-scope receipt [canonical record] or GET read-back confirms
  s9 --> s7: the port now points at another destination
  s9 --> s4: GET read-back confirms
  class s0 blue
  class s1 blue
  class s2 blue
  class s3 blue
  class s4 teal
  class s5 pink
  class s6 yellow
  class s7 blue
  class s8 teal
  class s9 blue
```
