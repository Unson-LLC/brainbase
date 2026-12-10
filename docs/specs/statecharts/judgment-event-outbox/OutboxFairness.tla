---- MODULE OutboxFairness ----
\* Several queued records competing for the delivery limit of one run.
\* Records are visited in file order. Each run is one step.
EXTENDS Naturals, FiniteSets

CONSTANTS N, Limit
Recs == 1..N
VARIABLES kind, budget, confirmedOnce, hadUnsent, touchedUnsent
vars == <<kind, budget, confirmedOnce, hadUnsent, touchedUnsent>>

\* unsent: not confirmed, needs POST/GET (charges a budget on failure)
\* confirmed: confirmed once, needs a re-check GET (never charged)
\* held: organization conflict (no network)
Init ==
  /\ kind \in [Recs -> {"unsent", "confirmed", "held"}]
  /\ budget = [i \in Recs |-> 1]
  /\ confirmedOnce = [i \in Recs |-> kind[i] = "confirmed"]
  /\ hadUnsent = FALSE /\ touchedUnsent = FALSE

Count(S) == Cardinality(S)
Unsent == {i \in Recs : kind[i] = "unsent"}
\* [G6] pass 1: unsent records in file order, up to Limit; held records and
\* receipt cleanups take no slot. Pass 2: confirmed re-checks, remaining slots.
Pass1 == {i \in Unsent : Count({j \in Unsent : j <= i}) <= Limit}
Pass2 == {i \in Recs : kind[i] = "confirmed"
            /\ Count(Pass1) + Count({j \in Recs : j <= i /\ kind[j] = "confirmed"}) <= Limit}
Attempted == Pass1 \cup Pass2

\* Outcome per attempted record: TRUE = confirmed and removed, FALSE = fails.
Run == \E ok \in [Recs -> BOOLEAN] :
  /\ kind' = [i \in Recs |->
        IF i \notin Attempted THEN kind[i]
        ELSE IF ok[i] THEN "gone"
        ELSE IF kind[i] = "confirmed" THEN "confirmed"            \* never charged
        ELSE IF budget[i] = 0 THEN "dead" ELSE "unsent"]
  /\ budget' = [i \in Recs |->
        IF i \in Pass1 /\ ~ok[i] /\ budget[i] > 0 THEN budget[i] - 1 ELSE budget[i]]
  /\ UNCHANGED confirmedOnce
  /\ hadUnsent' = (Unsent # {})
  /\ touchedUnsent' = (Attempted \cap Unsent # {})

Next == Run

\* Rules
\* Every run that starts with an unsent record attempts one of them.
NoStarvation == hadUnsent => touchedUnsent
\* A confirmed record is never dead-lettered.
ConfirmedNeverDeadLetters == \A i \in Recs : confirmedOnce[i] => kind[i] # "dead"
====
