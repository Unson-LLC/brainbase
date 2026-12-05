# Learning adoption: versioned append_revision and retire_and_supersede — unreleased

Unreleased; publish needs separate approval. RFC-003 (#635).

- Candidates may name `proposedChange.operation`: `append_revision` or
  `retire_and_supersede`. Omitting it remains a legacy `append_revision`.
- `proposedChange.reviewPromiseV1` (metric, threshold, reviewDate,
  onBreachAction) is copied into the adoption receipt and checked on readback.
  `reviewDate` must be RFC 3339 with an explicit offset; lowercase `t`/`z` and
  any 4-digit year are accepted, and a leap second (`:60`) is accepted when it
  falls on 23:59:60 UTC on the last day of a month. A candidate with a review promise uses the
  versioned contract even without an explicit operation, so its authorization
  decision must echo the subject digest.
- Atomic adoption sets live on the new `CompanyOsLearningAdoptionSetStore`
  (`adoptSet`, `readAdoptionSet`), which extends `CompanyOsLearningAdoptionStore`.
  The existing store interface gains no required members, so existing
  implementations keep type-checking. `createCompanyOsLearningAdoptionStore`
  now returns the extended type, which is assignable to the old one.
- Candidates created under 0.2.0 with an operation or a review promise store
  `contractVersion: '0.2.0'` (covered by the candidate digest).
- Versioned adoption receipts also store `contractVersion: '0.2.0'`.
  Earlier 0.2.0 receipts are recognized by the candidate version or adoption set.
- Legacy candidates keep their 0.1.0 adoption behavior even when their
  free-form data contains `operation` or `reviewPromiseV1`. Legacy receipts
  remain readable and replayable without changing their request digest.
