---- MODULE Outbox ----
\* One queued knowledge event, as deliverCore treats it on each run.
EXTENDS Naturals

VARIABLES st, legacyOrigin, hasAck, conflict, receipt, postBudget, rbBudget,
          posts, gets, confirmedByGet, everConfirmed, deadReason
vars == <<st, legacyOrigin, hasAck, conflict, receipt, postBudget, rbBudget,
          posts, gets, confirmedByGet, everConfirmed, deadReason>>

Live == {"Pending", "ReadbackPending", "CleanupPending"}

Init ==
  /\ st \in {"LegacyPending", "Corrupt", "Pending", "ReadbackPending"}
  /\ legacyOrigin = (st = "LegacyPending")
  /\ hasAck \in BOOLEAN
  /\ (st = "ReadbackPending") => hasAck
  /\ (st = "Pending") => ~hasAck
  /\ conflict \in BOOLEAN
  \* "own": confirmed, own post_ack, exact scope (org, destination, digest)
  /\ receipt \in {"none", "own", "other"}
  /\ (receipt = "own") => hasAck
  /\ (st = "Corrupt") => (receipt = "none" /\ ~hasAck)
  /\ postBudget \in BOOLEAN
  /\ rbBudget \in BOOLEAN
  /\ posts = 0 /\ gets = 0
  /\ confirmedByGet = FALSE /\ everConfirmed = FALSE
  /\ deadReason = "none"

OwnReceipt == receipt = "own"

\* [G0] parse
Corrupt == st = "Corrupt" /\ st' = "DeadLetter" /\ deadReason' = "corrupt"
           /\ UNCHANGED <<legacyOrigin, hasAck, conflict, receipt, postBudget, rbBudget, posts, gets, confirmedByGet, everConfirmed>>
Upgrade == st = "LegacyPending"
           /\ st' = (IF hasAck THEN "ReadbackPending" ELSE "Pending")
           /\ UNCHANGED <<legacyOrigin, hasAck, conflict, receipt, postBudget, rbBudget, posts, gets, confirmedByGet, everConfirmed, deadReason>>
\* [G1] organization conflict: held, nothing sent, nothing written
Conflict == st \in Live /\ conflict /\ st' = "Held"
           /\ UNCHANGED <<legacyOrigin, hasAck, conflict, receipt, postBudget, rbBudget, posts, gets, confirmedByGet, everConfirmed, deadReason>>
\* [G3] canonical origin + own receipt
ReceiptReuse == st \in Live /\ ~conflict /\ OwnReceipt /\ ~legacyOrigin
           /\ st' = "Confirmed"
           /\ UNCHANGED <<legacyOrigin, hasAck, conflict, receipt, postBudget, rbBudget, posts, gets, confirmedByGet, everConfirmed, deadReason>>
\* [G4] POST budget
BudgetDead == st = "Pending" /\ ~conflict /\ ~hasAck /\ ~postBudget
           /\ st' = "DeadLetter" /\ deadReason' = "post_budget"
           /\ UNCHANGED <<legacyOrigin, hasAck, conflict, receipt, postBudget, rbBudget, posts, gets, confirmedByGet, everConfirmed>>
PostOk == st = "Pending" /\ ~conflict /\ ~hasAck /\ postBudget
           /\ st' = "ReadbackPending" /\ hasAck' = TRUE /\ posts' = posts + 1
           /\ UNCHANGED <<legacyOrigin, conflict, receipt, postBudget, rbBudget, gets, confirmedByGet, everConfirmed, deadReason>>
PostFail == st = "Pending" /\ ~conflict /\ ~hasAck /\ postBudget
           /\ postBudget' = FALSE /\ posts' = posts + 1
           /\ UNCHANGED <<st, legacyOrigin, hasAck, conflict, receipt, rbBudget, gets, confirmedByGet, everConfirmed, deadReason>>
ReadbackGuard == st \in {"ReadbackPending", "CleanupPending"} /\ ~conflict /\ hasAck
                 /\ ~(OwnReceipt /\ ~legacyOrigin)
ReadbackOk == ReadbackGuard
           /\ st' = "Confirmed" /\ gets' = gets + 1 /\ confirmedByGet' = TRUE /\ receipt' = "own"
           /\ UNCHANGED <<legacyOrigin, hasAck, conflict, postBudget, rbBudget, posts, everConfirmed, deadReason>>
\* [G5] readback budget, never when the own receipt already confirms
ReadbackFail == ReadbackGuard /\ gets' = gets + 1
           /\ (IF OwnReceipt \/ rbBudget
                THEN /\ rbBudget' = (IF OwnReceipt THEN rbBudget ELSE FALSE)
                     /\ UNCHANGED <<st, deadReason>>
                ELSE /\ st' = "DeadLetter" /\ deadReason' = "readback_budget"
                     /\ UNCHANGED rbBudget)
           /\ UNCHANGED <<legacyOrigin, hasAck, conflict, receipt, postBudget, posts, confirmedByGet, everConfirmed>>
\* finishConfirmed
UnlinkOk == st = "Confirmed" /\ st' = "Delivered" /\ everConfirmed' = TRUE
           /\ UNCHANGED <<legacyOrigin, hasAck, conflict, receipt, postBudget, rbBudget, posts, gets, confirmedByGet, deadReason>>
UnlinkFail == st = "Confirmed" /\ st' = "CleanupPending" /\ everConfirmed' = TRUE
           /\ UNCHANGED <<legacyOrigin, hasAck, conflict, receipt, postBudget, rbBudget, posts, gets, confirmedByGet, deadReason>>
Done == st \in {"Delivered", "DeadLetter", "Held"} /\ UNCHANGED vars

Next == Corrupt \/ Upgrade \/ Conflict \/ ReceiptReuse \/ BudgetDead \/ PostOk \/ PostFail
        \/ ReadbackOk \/ ReadbackFail \/ UnlinkOk \/ UnlinkFail \/ Done

Constraint == posts <= 2 /\ gets <= 3

\* Rules the reader agreed to
ConflictSendsNothing == conflict => (posts = 0 /\ gets = 0 /\ st \notin {"Confirmed", "Delivered", "CleanupPending"} /\ deadReason \in {"none", "corrupt"})
LegacyConfirmedOnlyByGet == (legacyOrigin /\ st \in {"Confirmed", "Delivered"}) => confirmedByGet
ReceiptNeedsOwnAck == (st \in {"Confirmed", "Delivered"} /\ ~confirmedByGet) => (hasAck /\ OwnReceipt /\ ~legacyOrigin)
ConfirmedNeverDeadLetters == (OwnReceipt \/ everConfirmed) => st # "DeadLetter"
====
