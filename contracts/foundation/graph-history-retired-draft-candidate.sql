/*
 * Graph Foundation history follow-up: retired candidate Drafts
 *
 * Migration id: foundation-graph-history.retired-draft-candidate.v1
 * Requires:     foundation-graph-history.v1 (contracts/foundation/graph-history.sql)
 *
 * graph-history.sql is already applied and recorded by its SHA-256, so it is
 * never edited.  This additive migration only replaces
 * public.assert_graph_foundation_payload(text, text, jsonb).
 *
 * The canonical retirement writer turns a Draft into adoptionState='retired'
 * while keeping storage='candidate' and authorizedUses=['draft'].  The v1
 * function relaxed type-specific fields only for adoptionState='draft', so
 * retiring a Draft whose type-specific fields were still unresolved raised
 * GRAPH_FOUNDATION_HISTORY_<TYPE>_FIELDS_INVALID (23514).  The relaxation now
 * also covers adoptionState='retired' for the exact same candidate contract.
 * storage='ontology' rows (approved, and approved rows that were retired) and
 * any row whose authorizedUses is not exactly ['draft'] stay on the strict
 * type-specific checks.  Present Draft fields keep their JSON type checks.
 *
 * The host applies this file inside the same single transaction as its
 * ledger record and readback.  Do not add BEGIN/COMMIT here.
 */

LOCK TABLE public.graph_entities IN SHARE ROW EXCLUSIVE MODE;

DO $graph_history_retired_draft_requires_v1$
BEGIN
  IF to_regclass('public.graph_foundation_revisions') IS NULL
     OR to_regprocedure('public.assert_graph_foundation_payload(text,text,jsonb)') IS NULL
     OR to_regprocedure('public.capture_graph_foundation_revision()') IS NULL THEN
    RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_RETIRED_DRAFT_REQUIRES_V1: apply contracts/foundation/graph-history.sql first'
      USING ERRCODE = 'undefined_object';
  END IF;
END;
$graph_history_retired_draft_requires_v1$;

CREATE OR REPLACE FUNCTION public.assert_graph_foundation_payload(
  p_entity_id text,
  p_entity_type text,
  p_payload jsonb
)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $assert_graph_foundation_payload$
DECLARE
  foundation jsonb;
  draft_candidate boolean;
  required_key text;
  required_keys text[];
BEGIN
  IF p_entity_type NOT IN ('objective', 'variable', 'model', 'constraint') THEN
    IF p_entity_type = 'philosophy' AND jsonb_typeof(p_payload) = 'object' THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_INVALID_ENTITY_TYPE: %', p_entity_type
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_FOUNDATION_PAYLOAD_MUST_BE_OBJECT: %', p_entity_id
      USING ERRCODE = 'check_violation';
  END IF;

  foundation := p_payload -> 'foundation';
  IF foundation IS NULL OR jsonb_typeof(foundation) <> 'object' THEN
    RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_FOUNDATION_DEFINITION_REQUIRED: %/%', p_entity_type, p_entity_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF foundation ->> 'id' IS DISTINCT FROM p_entity_id THEN
    RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_FOUNDATION_ID_MISMATCH: %/%', p_entity_type, p_entity_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF foundation ->> 'type' IS DISTINCT FROM p_entity_type THEN
    RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_FOUNDATION_TYPE_MISMATCH: %/%', p_entity_type, p_entity_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF foundation ->> 'revision' IS NULL
     OR foundation ->> 'revision' !~ '^[1-9][0-9]*$' THEN
    RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_FOUNDATION_REVISION_INVALID: %/%', p_entity_type, p_entity_id
      USING ERRCODE = 'check_violation';
  END IF;

  required_keys := ARRAY[
    'id', 'type', 'revision', 'meaning', 'adoptionState', 'authorizedUses',
    'acl', 'storage', 'provenance', 'scope'
  ];
  FOREACH required_key IN ARRAY required_keys LOOP
    IF NOT (foundation ? required_key)
       OR jsonb_typeof(foundation -> required_key) = 'null' THEN
      RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_FOUNDATION_FIELD_REQUIRED: %/% %',
        p_entity_type, p_entity_id, required_key
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  IF jsonb_typeof(foundation -> 'meaning') <> 'string'
     OR jsonb_typeof(foundation -> 'adoptionState') <> 'string'
     OR jsonb_typeof(foundation -> 'authorizedUses') <> 'array'
     OR jsonb_typeof(foundation -> 'provenance') <> 'array'
     OR jsonb_typeof(foundation -> 'acl') <> 'object'
     OR jsonb_typeof(foundation -> 'scope') <> 'object' THEN
    RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_FOUNDATION_BASE_INVALID: %/%', p_entity_type, p_entity_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NOT (foundation -> 'acl' ? 'ownerId')
     OR NOT (foundation -> 'acl' ? 'visibility')
     OR NOT (foundation -> 'acl' ? 'readerIds')
     OR NOT (foundation -> 'acl' ? 'writerIds')
     OR jsonb_typeof(foundation -> 'acl' -> 'ownerId') <> 'string'
     OR jsonb_typeof(foundation -> 'acl' -> 'visibility') <> 'string'
     OR jsonb_typeof(foundation -> 'acl' -> 'readerIds') <> 'array'
     OR jsonb_typeof(foundation -> 'acl' -> 'writerIds') <> 'array' THEN
    RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_FOUNDATION_ACL_INVALID: %/%', p_entity_type, p_entity_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NOT (foundation -> 'scope' ? 'subjectIds')
     OR NOT (foundation -> 'scope' ? 'validFrom')
     OR jsonb_typeof(foundation -> 'scope' -> 'subjectIds') <> 'array'
     OR jsonb_typeof(foundation -> 'scope' -> 'validFrom') <> 'string'
     OR ((foundation -> 'scope') ? 'validUntil'
         AND jsonb_typeof(foundation -> 'scope' -> 'validUntil') <> 'string') THEN
    RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_FOUNDATION_SCOPE_INVALID: %/%', p_entity_type, p_entity_id
      USING ERRCODE = 'check_violation';
  END IF;

  /*
   * Keep history capture aligned with the canonical draft writer.  A draft
   * is relaxed only for the exact candidate contract; an approved/proposed
   * row must continue through the strict type-specific checks below.
   * Retiring a Draft keeps storage='candidate' and authorizedUses=['draft'],
   * so a retired candidate Draft stays on the same relaxed checks.  A retired
   * ontology row (for example, a retired approved row) stays strict.
   */
  draft_candidate := foundation ->> 'adoptionState' IN ('draft', 'retired')
    AND foundation ->> 'storage' = 'candidate'
    AND (foundation -> 'authorizedUses') = '["draft"]'::jsonb;

  IF p_entity_type = 'objective' THEN
    IF draft_candidate THEN
      IF ((foundation ? 'beneficiaryIds') AND jsonb_typeof(foundation -> 'beneficiaryIds') IS DISTINCT FROM 'array')
         OR ((foundation ? 'desiredState') AND jsonb_typeof(foundation -> 'desiredState') IS DISTINCT FROM 'string')
         OR ((foundation ? 'criteria') AND jsonb_typeof(foundation -> 'criteria') IS DISTINCT FROM 'array')
         OR ((foundation ? 'evaluationPeriod') AND jsonb_typeof(foundation -> 'evaluationPeriod') IS DISTINCT FROM 'object')
         OR ((foundation ? 'accountableId') AND jsonb_typeof(foundation -> 'accountableId') IS DISTINCT FROM 'string') THEN
        RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_OBJECTIVE_FIELDS_INVALID: %/%', p_entity_type, p_entity_id
          USING ERRCODE = 'check_violation';
      END IF;
    ELSIF NOT (foundation ? 'beneficiaryIds')
       OR NOT (foundation ? 'desiredState')
       OR NOT (foundation ? 'criteria')
       OR NOT (foundation ? 'evaluationPeriod')
       OR jsonb_typeof(foundation -> 'beneficiaryIds') <> 'array'
       OR jsonb_typeof(foundation -> 'desiredState') <> 'string'
       OR jsonb_typeof(foundation -> 'criteria') <> 'array'
       OR jsonb_typeof(foundation -> 'evaluationPeriod') <> 'object' THEN
      RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_OBJECTIVE_FIELDS_INVALID: %/%', p_entity_type, p_entity_id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF p_entity_type = 'variable' THEN
    IF draft_candidate THEN
      IF ((foundation ? 'subject') AND jsonb_typeof(foundation -> 'subject') IS DISTINCT FROM 'string')
         OR ((foundation ? 'valueKind') AND jsonb_typeof(foundation -> 'valueKind') IS DISTINCT FROM 'string')
         OR ((foundation ? 'unit') AND jsonb_typeof(foundation -> 'unit') IS DISTINCT FROM 'string')
         OR ((foundation ? 'aggregation') AND jsonb_typeof(foundation -> 'aggregation') IS DISTINCT FROM 'string')
         OR ((foundation ? 'granularity') AND jsonb_typeof(foundation -> 'granularity') IS DISTINCT FROM 'string')
         OR ((foundation ? 'measurementMethod') AND jsonb_typeof(foundation -> 'measurementMethod') IS DISTINCT FROM 'string') THEN
        RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_VARIABLE_FIELDS_INVALID: %/%', p_entity_type, p_entity_id
          USING ERRCODE = 'check_violation';
      END IF;
    ELSIF NOT (foundation ? 'subject')
       OR NOT (foundation ? 'valueKind')
       OR NOT (foundation ? 'aggregation')
       OR NOT (foundation ? 'granularity')
       OR NOT (foundation ? 'measurementMethod')
       OR jsonb_typeof(foundation -> 'subject') <> 'string'
       OR jsonb_typeof(foundation -> 'valueKind') <> 'string'
       OR jsonb_typeof(foundation -> 'aggregation') <> 'string'
       OR jsonb_typeof(foundation -> 'granularity') <> 'string'
       OR jsonb_typeof(foundation -> 'measurementMethod') <> 'string' THEN
      RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_VARIABLE_FIELDS_INVALID: %/%', p_entity_type, p_entity_id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF p_entity_type = 'model' THEN
    IF draft_candidate THEN
      IF NOT (foundation ? 'epistemicState')
         OR jsonb_typeof(foundation -> 'epistemicState') IS DISTINCT FROM 'string'
         OR ((foundation ? 'inputVariableRefs') AND jsonb_typeof(foundation -> 'inputVariableRefs') IS DISTINCT FROM 'array')
         OR ((foundation ? 'outputVariableRefs') AND jsonb_typeof(foundation -> 'outputVariableRefs') IS DISTINCT FROM 'array')
         OR ((foundation ? 'applicability') AND jsonb_typeof(foundation -> 'applicability') IS DISTINCT FROM 'object')
         OR ((foundation ? 'relationship') AND jsonb_typeof(foundation -> 'relationship') IS DISTINCT FROM 'string')
         OR ((foundation ? 'uncertainty') AND jsonb_typeof(foundation -> 'uncertainty') IS DISTINCT FROM 'string')
         OR ((foundation ? 'validationState') AND jsonb_typeof(foundation -> 'validationState') IS DISTINCT FROM 'string') THEN
        RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_MODEL_FIELDS_INVALID: %/%', p_entity_type, p_entity_id
          USING ERRCODE = 'check_violation';
      END IF;
    ELSIF NOT (foundation ? 'epistemicState')
       OR NOT (foundation ? 'inputVariableRefs')
       OR NOT (foundation ? 'outputVariableRefs')
       OR NOT (foundation ? 'applicability')
       OR NOT (foundation ? 'relationship')
       OR NOT (foundation ? 'uncertainty')
       OR NOT (foundation ? 'validationState')
       OR jsonb_typeof(foundation -> 'epistemicState') <> 'string'
       OR jsonb_typeof(foundation -> 'inputVariableRefs') <> 'array'
       OR jsonb_typeof(foundation -> 'outputVariableRefs') <> 'array'
       OR jsonb_typeof(foundation -> 'applicability') <> 'object'
       OR jsonb_typeof(foundation -> 'relationship') <> 'string'
       OR jsonb_typeof(foundation -> 'uncertainty') <> 'string'
       OR jsonb_typeof(foundation -> 'validationState') <> 'string' THEN
      RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_MODEL_FIELDS_INVALID: %/%', p_entity_type, p_entity_id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF p_entity_type = 'constraint' THEN
    IF draft_candidate THEN
      IF ((foundation ? 'condition') AND jsonb_typeof(foundation -> 'condition') IS DISTINCT FROM 'string')
         OR ((foundation ? 'appliesTo') AND jsonb_typeof(foundation -> 'appliesTo') IS DISTINCT FROM 'array')
         OR ((foundation ? 'exceptions') AND jsonb_typeof(foundation -> 'exceptions') IS DISTINCT FROM 'array')
         OR ((foundation ? 'adoptionBasis') AND jsonb_typeof(foundation -> 'adoptionBasis') IS DISTINCT FROM 'array') THEN
        RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_CONSTRAINT_FIELDS_INVALID: %/%', p_entity_type, p_entity_id
          USING ERRCODE = 'check_violation';
      END IF;
    ELSIF NOT (foundation ? 'condition')
       OR NOT (foundation ? 'appliesTo')
       OR NOT (foundation ? 'exceptions')
       OR NOT (foundation ? 'adoptionBasis')
       OR jsonb_typeof(foundation -> 'condition') <> 'string'
       OR jsonb_typeof(foundation -> 'appliesTo') <> 'array'
       OR jsonb_typeof(foundation -> 'exceptions') <> 'array'
       OR jsonb_typeof(foundation -> 'adoptionBasis') <> 'array' THEN
      RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_CONSTRAINT_FIELDS_INVALID: %/%', p_entity_type, p_entity_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
END;
$assert_graph_foundation_payload$;

/*
 * Readback inside the applying transaction: the replaced function relaxes
 * only retired candidate Drafts and keeps every other boundary strict.
 */
DO $graph_history_retired_draft_readback$
DECLARE
  fn record;
  base jsonb := jsonb_build_object(
    'revision', '2',
    'meaning', 'readback',
    'acl', jsonb_build_object('ownerId', 'readback', 'visibility', 'private', 'readerIds', '[]'::jsonb, 'writerIds', '[]'::jsonb),
    'provenance', '[]'::jsonb,
    'scope', jsonb_build_object('subjectIds', '[]'::jsonb, 'validFrom', '2026-01-01')
  );
  entity_type text;
  strict_case jsonb;
  candidate jsonb;
BEGIN
  SELECT p.provolatile, p.prosecdef, p.proconfig, l.lanname
    INTO fn
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
  WHERE p.oid = to_regprocedure('public.assert_graph_foundation_payload(text,text,jsonb)');
  IF fn IS NULL
     OR fn.provolatile <> 'i'
     OR fn.prosecdef
     OR fn.lanname <> 'plpgsql'
     OR fn.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public']::text[] THEN
    RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_RETIRED_DRAFT_READBACK_FAILED: function attributes'
      USING ERRCODE = 'invalid_object_definition';
  END IF;

  FOREACH entity_type IN ARRAY ARRAY['objective', 'variable', 'model', 'constraint'] LOOP
    candidate := base || jsonb_build_object(
      'id', 'readback-' || entity_type,
      'type', entity_type,
      'adoptionState', 'retired',
      'storage', 'candidate',
      'authorizedUses', '["draft"]'::jsonb
    ) || CASE WHEN entity_type = 'model' THEN '{"epistemicState":"hypothesis"}'::jsonb ELSE '{}'::jsonb END;
    PERFORM public.assert_graph_foundation_payload(
      'readback-' || entity_type, entity_type, jsonb_build_object('foundation', candidate)
    );

    FOREACH strict_case IN ARRAY ARRAY[
      '{"adoptionState":"approved","storage":"ontology","authorizedUses":["judgment"]}'::jsonb,
      '{"adoptionState":"retired","storage":"ontology","authorizedUses":["draft"]}'::jsonb,
      '{"adoptionState":"retired","storage":"candidate","authorizedUses":["judgment"]}'::jsonb,
      '{"adoptionState":"proposed","storage":"candidate","authorizedUses":["draft"]}'::jsonb
    ] LOOP
      BEGIN
        PERFORM public.assert_graph_foundation_payload(
          'readback-' || entity_type, entity_type, jsonb_build_object('foundation', candidate || strict_case)
        );
        RAISE EXCEPTION 'GRAPH_FOUNDATION_HISTORY_RETIRED_DRAFT_READBACK_FAILED: % % was relaxed', entity_type, strict_case
          USING ERRCODE = 'invalid_object_definition';
      EXCEPTION WHEN check_violation THEN
        IF SQLERRM NOT LIKE 'GRAPH_FOUNDATION_HISTORY_' || upper(entity_type) || '_FIELDS_INVALID:%' THEN
          RAISE;
        END IF;
      END;
    END LOOP;
  END LOOP;
END;
$graph_history_retired_draft_readback$;
