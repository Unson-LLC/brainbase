# Knowledge-event outbox: state chart

One queued knowledge event, as `deliverCore` in `src/judgment-event-outbox.ts`
treats it on each run. `Outbox.tla` is the model, `Outbox.cfg` the rules TLC
checks, `view.mjs` the reader's words, and `chart.mmd` the generated chart.

Rules (all hold; TLC reached 371 states, no deadlock):

- `ConflictSendsNothing`: when the event and the port name different
  organizations, nothing is posted, read back, confirmed, or dead-lettered.
- `LegacyConfirmedOnlyByGet`: a legacy-origin record is confirmed only by a
  GET readback, never by a receipt alone.
- `ReceiptNeedsOwnAck`: a record confirmed without a GET is canonical-origin
  and carries its own `post_ack` and a receipt for the same scope.
- `ConfirmedNeverDeadLetters`: a record with a confirmed receipt, or one
  confirmed in this run, is never dead-lettered.

The model leaves out backoff deferral and project-scope filtering (those
records are skipped unchanged), the HTTP 409 dead-letter, transport errors
(they stop the run without charging a budget), and port configuration that
changes between runs. It counts at most 2 POSTs and 3 GETs per record.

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
  s1: Legacy file read
  s2: Waiting to send
  s3: Sent, waiting for read-back
  s4: Moved to dead-letter
  s5: Held: organization conflict
  s6: Confirmed
  s7: Confirmed, file not yet removed
  s8: Delivered, file removed
  [*] --> s0
  [*] --> s1
  [*] --> s2
  [*] --> s3
  s0 --> s4: the file cannot be read
  s1 --> s2: the legacy file is rewritten in canonical form
  s2 --> s4: no ACK and the POST budget is spent
  s2 --> s3: POST is acknowledged
  s2 --> s5: event and port name different organizations
  s1 --> s3: the legacy file is rewritten in canonical form
  s3 --> s4: GET fails and the read-back budget is spent
  s3 --> s6: GET read-back confirms or own ACK and same-destination receipt [canonical record]
  s3 --> s5: event and port name different organizations
  s6 --> s7: removing the queue file fails
  s6 --> s8: the queue file is removed
  s7 --> s6: own ACK and same-destination receipt [canonical record] or GET read-back confirms
  class s0 blue
  class s1 blue
  class s2 blue
  class s3 blue
  class s4 pink
  class s5 yellow
  class s6 teal
  class s7 blue
  class s8 teal
```
