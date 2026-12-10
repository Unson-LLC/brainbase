---- MODULE Outbox ----
\* One queued knowledge event, as deliverCore treats it on each run.
\* The destination (endpoint + credential, e.g. a Bearer token) may change
\* between runs while the record is still queued. Fairness between records
\* competing for the delivery limit is in OutboxFairness.tla.

VARIABLES st, legacyOrigin, hasAck, ackFresh, conflict, receipt, sameBody, dest,
          postBudget, rbBudget, posted, read, lastConfirm, everConfirmed,
          deadReason, overwrote, exemptOther
vars == <<st, legacyOrigin, hasAck, ackFresh, conflict, receipt, sameBody, dest,
          postBudget, rbBudget, posted, read, lastConfirm, everConfirmed,
          deadReason, overwrote, exemptOther>>

Live == {"Pending", "ReadbackPending", "CleanupPending"}
Dests == {"A", "B"}

Init ==
  /\ st \in {"LegacyPending", "Corrupt", "Pending", "ReadbackPending"}
  /\ legacyOrigin = (st = "LegacyPending")
  /\ hasAck \in BOOLEAN
  /\ (st = "ReadbackPending") => hasAck
  /\ (st = "Pending") => ~hasAck
  /\ ackFresh = FALSE                     \* an ACK read from the queue file
  /\ conflict \in BOOLEAN
  /\ dest = "A"                           \* A and B are symmetric
  \* The record's own confirmed receipt and the scope it records:
  \* a destination, "unscoped" (no or a partial scope), or none.
  /\ receipt \in {"none", "unscoped"} \cup Dests
  /\ (receipt # "none") => hasAck
  \* Does the receipt's event_digest equal this record's body? A scoped
  \* receipt may record another body (re-queued with a changed body but the
  \* old ACK). An unscoped receipt proves no body.
  /\ sameBody \in BOOLEAN
  /\ (receipt \in {"none", "unscoped"}) => ~sameBody
  /\ (st = "Corrupt") => (receipt = "none" /\ ~hasAck)
  /\ postBudget \in BOOLEAN
  /\ rbBudget \in BOOLEAN
  \* Values that cannot matter are fixed, so equal behaviours are one state:
  \* an acked record never reads its POST budget; a held record reads nothing.
  /\ hasAck => postBudget
  /\ conflict => (receipt = "none" /\ postBudget /\ rbBudget)
  /\ posted = FALSE /\ read = FALSE
  /\ lastConfirm = "none" /\ everConfirmed = FALSE
  /\ deadReason = "none" /\ overwrote = FALSE /\ exemptOther = FALSE

Confirmed == receipt \in Dests /\ sameBody   \* own receipt for this body, any destination
ExactScope == receipt = dest /\ sameBody     \* ... and for the current destination
OtherBody == receipt \in Dests /\ ~sameBody  \* a receipt for another body
Reuse == ExactScope /\ ~legacyOrigin

\* [G0] parse
Corrupt == st = "Corrupt" /\ st' = "DeadLetter" /\ deadReason' = "corrupt"
  /\ UNCHANGED <<legacyOrigin, hasAck, ackFresh, conflict, receipt, sameBody, dest, postBudget, rbBudget, posted, read, lastConfirm, everConfirmed, overwrote, exemptOther>>
Upgrade == st = "LegacyPending"
  /\ st' = (IF hasAck THEN "ReadbackPending" ELSE "Pending")
  /\ UNCHANGED <<legacyOrigin, hasAck, ackFresh, conflict, receipt, sameBody, dest, postBudget, rbBudget, posted, read, lastConfirm, everConfirmed, deadReason, overwrote, exemptOther>>
\* Between runs: the port now points at another destination.
SwitchDest == st \in Live /\ dest' \in Dests \ {dest} /\ ackFresh' = FALSE
  /\ UNCHANGED <<st, legacyOrigin, hasAck, conflict, receipt, sameBody, postBudget, rbBudget, posted, read, lastConfirm, everConfirmed, deadReason, overwrote, exemptOther>>
\* [G1] organization conflict: held, nothing sent, nothing written
Conflict == st \in Live /\ conflict /\ st' = "Held"
  /\ UNCHANGED <<legacyOrigin, hasAck, ackFresh, conflict, receipt, sameBody, dest, postBudget, rbBudget, posted, read, lastConfirm, everConfirmed, deadReason, overwrote, exemptOther>>
\* [G3] receipt short-circuit: canonical origin, own ACK, same body, exact scope
ReceiptReuse == st \in Live /\ ~conflict /\ Reuse
  /\ st' = "Confirming" /\ lastConfirm' = "receipt"
  /\ UNCHANGED <<legacyOrigin, hasAck, ackFresh, conflict, receipt, sameBody, dest, postBudget, rbBudget, posted, read, everConfirmed, deadReason, overwrote, exemptOther>>
\* [G4] POST budget
BudgetDead == st = "Pending" /\ ~conflict /\ ~hasAck /\ ~postBudget
  /\ st' = "DeadLetter" /\ deadReason' = "post_budget"
  /\ UNCHANGED <<legacyOrigin, hasAck, ackFresh, conflict, receipt, sameBody, dest, postBudget, rbBudget, posted, read, lastConfirm, everConfirmed, overwrote, exemptOther>>
PostOk == st = "Pending" /\ ~conflict /\ ~hasAck /\ postBudget
  /\ st' = "ReadbackPending" /\ hasAck' = TRUE /\ ackFresh' = TRUE /\ posted' = TRUE
  /\ UNCHANGED <<legacyOrigin, conflict, receipt, sameBody, dest, postBudget, rbBudget, read, lastConfirm, everConfirmed, deadReason, overwrote, exemptOther>>
PostFail == st = "Pending" /\ ~conflict /\ ~hasAck /\ postBudget
  /\ postBudget' = FALSE /\ posted' = TRUE
  /\ UNCHANGED <<st, legacyOrigin, hasAck, ackFresh, conflict, receipt, sameBody, dest, rbBudget, read, lastConfirm, everConfirmed, deadReason, overwrote, exemptOther>>
ReadbackGuard == st \in {"ReadbackPending", "CleanupPending"} /\ ~conflict /\ hasAck /\ ~Reuse
\* A carried-over ACK with a receipt for another body: GET cannot confirm this body.
BodyBlocked == OtherBody /\ ~ackFresh
ReadbackOk == ReadbackGuard /\ ~BodyBlocked
  /\ st' = "Confirming" /\ read' = TRUE /\ lastConfirm' = "get"
  /\ receipt' = dest /\ sameBody' = TRUE /\ ackFresh' = FALSE
  /\ overwrote' = (overwrote \/ (OtherBody /\ ~ackFresh))
  /\ UNCHANGED <<legacyOrigin, hasAck, conflict, dest, postBudget, rbBudget, posted, everConfirmed, deadReason, exemptOther>>
\* GET fails, or GET answers but the receipt is for another body.
\* [G5] a confirmed record (same body) is never charged or dead-lettered.
ReadbackFail == ReadbackGuard /\ read' = TRUE /\ ackFresh' = FALSE
  /\ exemptOther' = (exemptOther \/ (Confirmed /\ ~(receipt \in Dests /\ sameBody)))
  /\ (IF Confirmed
        THEN UNCHANGED <<st, rbBudget, deadReason>>
        ELSE IF rbBudget
          THEN /\ rbBudget' = FALSE /\ UNCHANGED <<st, deadReason>>
          ELSE /\ st' = "DeadLetter" /\ deadReason' = "readback_budget" /\ UNCHANGED rbBudget)
  /\ UNCHANGED <<legacyOrigin, hasAck, conflict, receipt, sameBody, dest, postBudget, posted, lastConfirm, everConfirmed, overwrote>>
\* finishConfirmed
UnlinkOk == st = "Confirming" /\ st' = "Delivered" /\ everConfirmed' = TRUE
  /\ UNCHANGED <<legacyOrigin, hasAck, ackFresh, conflict, receipt, sameBody, dest, postBudget, rbBudget, posted, read, lastConfirm, deadReason, overwrote, exemptOther>>
UnlinkFail == st = "Confirming" /\ st' = "CleanupPending" /\ everConfirmed' = TRUE
  /\ UNCHANGED <<legacyOrigin, hasAck, ackFresh, conflict, receipt, sameBody, dest, postBudget, rbBudget, posted, read, lastConfirm, deadReason, overwrote, exemptOther>>
Done == st \in {"Delivered", "DeadLetter", "Held"} /\ UNCHANGED vars

Next == Corrupt \/ Upgrade \/ SwitchDest \/ Conflict \/ ReceiptReuse \/ BudgetDead \/ PostOk \/ PostFail
        \/ ReadbackOk \/ ReadbackFail \/ UnlinkOk \/ UnlinkFail \/ Done

\* Rules the reader agreed to
ConflictSendsNothing == conflict => (~posted /\ ~read /\ st \notin {"Confirming", "Delivered", "CleanupPending"} /\ deadReason \in {"none", "corrupt"})
LegacyConfirmedOnlyByGet == (legacyOrigin /\ st \in {"Confirming", "Delivered"}) => lastConfirm = "get"
ReceiptOnlyExactScope == (st \in {"Confirming", "Delivered"} /\ lastConfirm = "receipt") => (hasAck /\ ExactScope /\ ~legacyOrigin)
ConfirmedNeverDeadLetters == (Confirmed \/ everConfirmed) => st # "DeadLetter"
OtherBodyNeverReplaced == ~overwrote
BudgetExemptOnlyForSameBody == ~exemptOther
====
