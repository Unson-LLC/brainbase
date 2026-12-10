# Knowledge-event outbox: state charts

Two TLA+ models of `deliverCore` in `src/judgment-event-outbox.ts`, checked
with the pstack `statechart` skill.

- `Outbox.tla` / `Outbox.cfg` / `view.mjs` → `chart.mmd`: one queued record
  per run. Between runs the port may point at another destination
  (endpoint + credential, e.g. a Bearer switch), and a receipt may record
  another event body than the queued one.
- `OutboxFairness.tla` / `OutboxFairness.cfg` / `fairness-view.mjs` →
  `fairness-chart.mmd`: several records (3, limit 2) competing for the
  delivery limit of one run.

## One record (TLC: 340 states, all rules hold, no deadlock)

- `ConflictSendsNothing`: when the event and the port name different
  organizations, nothing is posted, read back, confirmed, or dead-lettered.
- `LegacyConfirmedOnlyByGet`: a legacy-origin record is confirmed only by a
  GET readback, never by a receipt alone.
- `ReceiptOnlyExactScope`: a record confirmed without a GET is
  canonical-origin, carries its own `post_ack`, and its receipt records this
  body and the current destination exactly. A receipt with no or a partial
  scope never short-circuits.
- `ConfirmedNeverDeadLetters`: a record with its own confirmed receipt for
  this body (any destination), or one confirmed in this run, is never
  dead-lettered, whatever a later re-check GET returns.
- `BudgetExemptOnlyForSameBody`: the budget exemption applies only when the
  receipt records this body (`event_digest`). A receipt for another body
  gives no exemption: the normal readback budget applies.
- `OtherBodyNeverReplaced`: with an ACK carried over from the queue file, a
  confirmed receipt for another body is never replaced (a body POSTed in
  this run has its own ACK and may be confirmed).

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
  s9: Confirmed for another destination, file kept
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
  s3 --> s4: GET fails or the receipt is for another body, and the read-back budget is spent [not confirmed for this body]
  s3 --> s6: own ACK and exact-scope receipt [canonical record] or GET read-back confirms
  s3 --> s5: event and port name different organizations
  s6 --> s7: removing the queue file fails
  s6 --> s8: the queue file is removed
  s7 --> s6: own ACK and exact-scope receipt [canonical record] or GET read-back confirms
  s7 --> s9: the port now points at another destination
  s9 --> s7: the port now points at another destination
  s9 --> s6: GET read-back confirms
  class s0 blue
  class s1 blue
  class s2 blue
  class s3 blue
  class s4 pink
  class s5 yellow
  class s6 teal
  class s7 blue
  class s8 teal
  class s9 blue
```

## Records competing for the delivery limit (TLC: 452 states, all rules hold, no deadlock)

- `NoStarvation`: every run that starts with an unsent record attempts at
  least one unsent record. The limit is spent first on records whose
  attempt changes their state (POST/GET with a budget, or success); held
  conflicts and receipt cleanups take no slot; re-checks of confirmed
  records (which never change state on failure) use only the slots left.
  Each attempt on an unsent record either removes it or spends its budget,
  so every unsent record leaves the queue within a bounded number of runs.
- `ConfirmedNeverDeadLetters`: a confirmed record is never dead-lettered.

```mermaid
---
title: "Records competing for the delivery limit (3 records, limit 2)"
---
stateDiagram-v2
  state "Legend" as legend {
    lg0: sending
    lg1: settled
  }
  class lg0 blue
  class lg1 teal
  s0: Only held or nothing queued
  s1: Unsent records queued
  s2: Only confirmed re-checks queued
  s3: Unsent and confirmed records queued
  [*] --> s0
  [*] --> s1
  [*] --> s2
  [*] --> s3
  s1 --> s0: a run delivers or dead-letters an unsent record
  s2 --> s0: a run re-checks confirmed records
  s3 --> s1: a run charges an unsent record and settles a re-check
  s3 --> s2: a run delivers or dead-letters an unsent record
  s3 --> s0: a run delivers or dead-letters an unsent record
  class s0 teal
  class s1 blue
  class s2 teal
  class s3 blue
```

## Checks that the rules catch the review findings

Models outside the repo, one change each:

- Protect only receipts for the current destination ((b) R1 P1-2):
  `ConfirmedNeverDeadLetters` breaks. With no initial receipt the shortest
  path is the reviewed one: legacy file read, rewritten, GET confirms,
  removing the file fails, the port now points at another destination, GET
  fails and the read-back budget is spent, dead-letter.
- Let a receipt without scope short-circuit ((b) R1 P1-1):
  `ReceiptOnlyExactScope` breaks.
- Exempt a receipt for another body from the budget ((b) R2 P1-1):
  `BudgetExemptOnlyForSameBody` breaks.
- Let GET confirm (and replace) a receipt for another body ((b) R2 P1-1):
  `OtherBodyNeverReplaced` breaks.
- Spend the limit on the first records in file order, whatever they are
  ((b) R2 P1-2): `NoStarvation` breaks in one run.

## What the models leave out

The one-record model fixes values that cannot change a behaviour (initial
destination A, by symmetry; the POST budget of an acked record; budgets and
receipts of a held record). The models leave out backoff deferral and
project-scope skipping (no slot), the 409 dead-letter, and transport errors
(they stop the run without charging a budget). The fairness model gives each
unsent record a budget of one retry.

Regenerate with the pstack `statechart` skill:

```sh
statechart Outbox.tla --config Outbox.cfg --view view.mjs --out <new dir>
statechart OutboxFairness.tla --config OutboxFairness.cfg --view fairness-view.mjs --out <new dir>
```
