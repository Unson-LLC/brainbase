---- MODULE Outbox ----
\* One queued knowledge event, as deliverCore treats it on each run.
\* The destination (endpoint + credential, e.g. a Bearer token) may change
\* between runs while the record is still queued.

VARIABLES st, legacyOrigin, hasAck, conflict, receipt, dest, postBudget, rbBudget,
          posted, read, lastConfirm, everConfirmed, deadReason
vars == <<st, legacyOrigin, hasAck, conflict, receipt, dest, postBudget, rbBudget,
          posted, read, lastConfirm, everConfirmed, deadReason>>

Live == {"Pending", "ReadbackPending", "CleanupPending"}
Dests == {"A", "B"}

Init ==
  /\ st \in {"LegacyPending", "Corrupt", "Pending", "ReadbackPending"}
  /\ legacyOrigin = (st = "LegacyPending")
  /\ hasAck \in BOOLEAN
  /\ (st = "ReadbackPending") => hasAck
  /\ (st = "Pending") => ~hasAck
  /\ conflict \in BOOLEAN
  /\ dest = "A"                          \* A and B are symmetric
  \* The record's own confirmed receipt and the scope it records:
  \* a destination, "unscoped" (written before scopes, or a partial scope), or none.
  /\ receipt \in {"none", "unscoped"} \cup Dests
  /\ (receipt # "none") => hasAck
  /\ (st = "Corrupt") => (receipt = "none" /\ ~hasAck)
  /\ postBudget \in BOOLEAN
  /\ rbBudget \in BOOLEAN
  \* Values that cannot matter are fixed, so equal behaviours are one state:
  \* an acked record never reads its POST budget; a held record reads nothing.
  /\ hasAck => postBudget
  /\ conflict => (receipt = "none" /\ postBudget /\ rbBudget)
  /\ posted = FALSE /\ read = FALSE
  /\ lastConfirm = "none" /\ everConfirmed = FALSE
  /\ deadReason = "none"

Confirmed == receipt # "none"            \* own receipt, any destination
ExactScope == receipt = dest             \* own receipt for the current destination
Reuse == Confirmed /\ ExactScope /\ ~legacyOrigin

Keep(v) == UNCHANGED v

\* [G0] parse
Corrupt == st = "Corrupt" /\ st' = "DeadLetter" /\ deadReason' = "corrupt"
  /\ Keep(<<legacyOrigin, hasAck, conflict, receipt, dest, postBudget, rbBudget, posted, read, lastConfirm, everConfirmed>>)
Upgrade == st = "LegacyPending"
  /\ st' = (IF hasAck THEN "ReadbackPending" ELSE "Pending")
  /\ Keep(<<legacyOrigin, hasAck, conflict, receipt, dest, postBudget, rbBudget, posted, read, lastConfirm, everConfirmed, deadReason>>)
\* Between runs: the port now points at another destination.
SwitchDest == st \in Live
  /\ dest' \in Dests \ {dest}
  /\ Keep(<<st, legacyOrigin, hasAck, conflict, receipt, postBudget, rbBudget, posted, read, lastConfirm, everConfirmed, deadReason>>)
\* [G1] organization conflict: held, nothing sent, nothing written
Conflict == st \in Live /\ conflict /\ st' = "Held"
  /\ Keep(<<legacyOrigin, hasAck, conflict, receipt, dest, postBudget, rbBudget, posted, read, lastConfirm, everConfirmed, deadReason>>)
\* [G3] receipt short-circuit: canonical origin, own ACK, exact scope
ReceiptReuse == st \in Live /\ ~conflict /\ Reuse
  /\ st' = "Confirming" /\ lastConfirm' = "receipt"
  /\ Keep(<<legacyOrigin, hasAck, conflict, receipt, dest, postBudget, rbBudget, posted, read, everConfirmed, deadReason>>)
\* [G4] POST budget
BudgetDead == st = "Pending" /\ ~conflict /\ ~hasAck /\ ~postBudget
  /\ st' = "DeadLetter" /\ deadReason' = "post_budget"
  /\ Keep(<<legacyOrigin, hasAck, conflict, receipt, dest, postBudget, rbBudget, posted, read, lastConfirm, everConfirmed>>)
PostOk == st = "Pending" /\ ~conflict /\ ~hasAck /\ postBudget
  /\ st' = "ReadbackPending" /\ hasAck' = TRUE /\ posted' = TRUE
  /\ Keep(<<legacyOrigin, conflict, receipt, dest, postBudget, rbBudget, read, lastConfirm, everConfirmed, deadReason>>)
PostFail == st = "Pending" /\ ~conflict /\ ~hasAck /\ postBudget
  /\ postBudget' = FALSE /\ posted' = TRUE
  /\ Keep(<<st, legacyOrigin, hasAck, conflict, receipt, dest, rbBudget, read, lastConfirm, everConfirmed, deadReason>>)
ReadbackGuard == st \in {"ReadbackPending", "CleanupPending"} /\ ~conflict /\ hasAck /\ ~Reuse
ReadbackOk == ReadbackGuard
  /\ st' = "Confirming" /\ read' = TRUE /\ lastConfirm' = "get" /\ receipt' = dest
  /\ Keep(<<legacyOrigin, hasAck, conflict, dest, postBudget, rbBudget, posted, everConfirmed, deadReason>>)
\* [G5] a confirmed record is never charged or dead-lettered
ReadbackFail == ReadbackGuard /\ read' = TRUE
  /\ (IF Confirmed
        THEN Keep(<<st, rbBudget, deadReason>>)
        ELSE IF rbBudget
          THEN /\ rbBudget' = FALSE /\ Keep(<<st, deadReason>>)
          ELSE /\ st' = "DeadLetter" /\ deadReason' = "readback_budget" /\ Keep(rbBudget))
  /\ Keep(<<legacyOrigin, hasAck, conflict, receipt, dest, postBudget, posted, lastConfirm, everConfirmed>>)
\* finishConfirmed
UnlinkOk == st = "Confirming" /\ st' = "Delivered" /\ everConfirmed' = TRUE
  /\ Keep(<<legacyOrigin, hasAck, conflict, receipt, dest, postBudget, rbBudget, posted, read, lastConfirm, deadReason>>)
UnlinkFail == st = "Confirming" /\ st' = "CleanupPending" /\ everConfirmed' = TRUE
  /\ Keep(<<legacyOrigin, hasAck, conflict, receipt, dest, postBudget, rbBudget, posted, read, lastConfirm, deadReason>>)
Done == st \in {"Delivered", "DeadLetter", "Held"} /\ UNCHANGED vars

Next == Corrupt \/ Upgrade \/ SwitchDest \/ Conflict \/ ReceiptReuse \/ BudgetDead \/ PostOk \/ PostFail
        \/ ReadbackOk \/ ReadbackFail \/ UnlinkOk \/ UnlinkFail \/ Done


\* Rules the reader agreed to
ConflictSendsNothing == conflict => (~posted /\ ~read /\ st \notin {"Confirming", "Delivered", "CleanupPending"} /\ deadReason \in {"none", "corrupt"})
LegacyConfirmedOnlyByGet == (legacyOrigin /\ st \in {"Confirming", "Delivered"}) => lastConfirm = "get"
ReceiptOnlyExactScope == (st \in {"Confirming", "Delivered"} /\ lastConfirm = "receipt") => (hasAck /\ ExactScope /\ ~legacyOrigin)
ConfirmedNeverDeadLetters == (Confirmed \/ everConfirmed) => st # "DeadLetter"
====
