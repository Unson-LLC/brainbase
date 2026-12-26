import type { KnowledgeEventToolDependencies } from './knowledge-event-tools.js';
import { handleKnowledgeResolutionToolCall, knowledgeResolutionTools, type KnowledgeResolutionToolDependencies } from './knowledge-resolution-tools.js';
import {
  handleJudgmentResolutionToolCall,
  judgmentResolutionTools,
  type JudgmentResolutionDependencies,
} from './judgment-resolution-tools.js';
import { createJudgmentTurnInputReaders, resolveJudgmentJournalRoot } from './judgment-turn-input.js';
import { agentQueueTools, handleTaskToolCall, type TaskToolDependencies } from './tools/task-tools.js';
import { reconcileLegacyPersonalKnowledge, type LegacyPersonalKnowledgeReadback } from './legacy-personal-knowledge-readback.js';
import {
  KNOWLEDGE_SENDER_ENV_KEYS,
  isOwnerLocalBridge,
  ownerKnowledgeOutboxDir,
  startLocalKnowledgeDeliveryRecovery,
  type HostKnowledgeDeliveryRecoveryInput,
  type KnowledgeSenderRecoveryHost,
  type LocalKnowledgeDeliveryRecoveryOptions,
  type OwnerLocalBridgePolicy,
} from './local-knowledge-delivery-recovery.js';
import { handleGraphRetrievalToolCall, type GraphRetrievalDependencies } from './tools/graph-retrieval.js';
import { buildIndex, getEntitiesByType, getEntity, getExtensionEntitiesByType, getExtensionTypeRegistrations, resolveEntities } from './indexer/index.js';
import { CORE_ENTITY_TYPES, type EntityIndex, type EntitySource } from './entity-indexer.js';
import { createLocalMcpServer, type LocalMcpRuntimeOptions, type LocalMcpRuntimeTool } from './mcp-runtime.js';
import { parseMcpToolProfile, toolInMcpToolProfile, type McpToolProfile } from './tools/mcp-tool-profile.js';
import { callFoundationPublicTool, foundationPublicToolDefinitions, type FoundationPublicConnection } from './foundation-public-provider.js';
import { createOrganizationGraphConfig, createOrganizationGraphClient } from './organization-graph.js';
import { createHash } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import { readRuntimeVersion, type RuntimeVersionReadback } from './runtime-version.js';
import { createStreamableHttpServer, type StreamableHttpDependencies, type StreamableHttpRequestScope } from './streamable-http.js';
import {
  createMcpProtectedResourceConfig,
  handleMcpProtectedResourceMetadataRequest,
  isMcpProtectedResourceMetadataEndpoint,
  mcpBearerChallenge,
  mcpProtectedResourceMetadata,
  mcpProtectedResourceMetadataPath,
  resolveMcpProtectedResourceConfigFromEnv,
  MCP_PROTECTED_RESOURCE_WELL_KNOWN_PATH,
  type McpProtectedResourceConfig,
  type McpProtectedResourceInput,
} from './mcp-protected-resource.js';
import { retrieveGraph } from './graph-retrieval.js';
import { createEmbeddingProviderFromEnv, type EmbeddingProvider } from './embedding-provider.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  defaultToolErrorResult,
  hasHostInjection,
  LOCAL_GRAPH_SCOPE,
  type BrainbaseHostInjection,
  type LocalGraphScope
} from './mcp-host-injection.js';
import {
  applyMcpToolSchemaProfile,
  resolveMcpToolSchemaProfile,
  normalizeMcpToolInputSchemaForPortability,
  type McpToolSchemaProfile
} from './mcp-tool-schema-portability.js';

export {
  KNOWLEDGE_SENDER_ENV_KEYS,
  isOwnerLocalBridge,
  ownerKnowledgeOutboxDir,
  startLocalKnowledgeDeliveryRecovery,
  type HostKnowledgeDeliveryRecoveryInput,
  type KnowledgeSenderRecoveryHost,
  type LocalKnowledgeDeliveryRecoveryOptions,
  type OwnerLocalBridgePolicy,
};
export type { LegacyPersonalKnowledgeCandidate, LegacyPersonalKnowledgeReadback } from './legacy-personal-knowledge-readback.js';
export { normalizeMcpToolInputSchemaForPortability };
export {
  LOCAL_GRAPH_SCOPE,
  type BrainbaseGraphScopeResolver,
  type BrainbaseHostInjection,
  type BrainbaseOrganizationTools,
  type BrainbaseServerAuth,
  type BrainbaseToolCallContext,
  type BrainbaseToolListContext,
  type LocalGraphScope
} from './mcp-host-injection.js';
export {
  createMcpProtectedResourceConfig,
  handleMcpProtectedResourceMetadataRequest,
  isMcpProtectedResourceMetadataEndpoint,
  mcpBearerChallenge,
  mcpProtectedResourceMetadata,
  mcpProtectedResourceMetadataPath,
  resolveMcpProtectedResourceConfigFromEnv,
  MCP_PROTECTED_RESOURCE_WELL_KNOWN_PATH,
  type McpProtectedResourceConfig,
  type McpProtectedResourceInput,
};
import { z } from 'zod';
import { ConnectedOnboardingRuntime, type ConnectedOnboardingRun } from './connected-onboarding.js';
import { validateCanonicalGraph } from './canonical-graph.js';
import { resolveText } from './entity-resolution.js';
import { resolveDataDir } from './paths.js';
import { auditPersonalOsDirectory } from './ontology-ssot.js';
import { getOntologyImpact, inferPersonalOs, portableOntology, resolveOntologyVersion } from './ontology.js';
import { loadPersonalOs } from './ssot.js';
import { getContext, listEntities, onboardingStatus, searchAll, searchPersonalKg } from './tools.js';
import type { CanonicalEntityKind, GraphFileV2 } from './types.js';
import {
  createLocalPersonalKnowledgeStore,
  createPersonalKnowledgeClient,
  decodePersonalKnowledgeContextHeader,
  PERSONAL_KNOWLEDGE_CONTRACT_VERSION,
  validatePersonalKnowledgeContext,
  PersonalKnowledgeClient,
  type PersonalKnowledgeContext,
  type PersonalKnowledgeEventInput,
  type PersonalKnowledgeStore
} from './personal-knowledge.js';

const argsSchema = z.object({
  dataDir: z.string().optional(),
  query: z.string().optional(),
  limit: z.number().int().positive().max(50).optional(),
  type: z.enum(['person', 'org', 'project', 'relationship', 'decision']).optional(),
  fromVersion: z.string().optional(),
  ontologyVersion: z.string().optional(),
  asOf: z.string().datetime({ offset: true }).optional(),
  project: z.string().min(1).optional(),
  as_of: z.string().datetime({ offset: true }).optional(),
  seedIds: z.array(z.string().min(1)).min(1).max(10).optional(),
  steps: z.array(z.object({
    relation: z.enum(['member_of', 'participates_in', 'accountable_for', 'owned_by', 'related_to', 'governs', 'supersedes']),
    direction: z.enum(['incoming', 'outgoing']),
    targetType: z.enum(['person', 'org', 'project', 'decision']).optional()
  }).strict()).min(1).max(3).optional(),
  mode: z.never().optional()
});

const searchArgsSchema = argsSchema.pick({ dataDir: true, query: true, limit: true, project: true, as_of: true, asOf: true, seedIds: true, steps: true, mode: true }).strict();

const personalKnowledgeEventSchema = z.object({
  event_id: z.string().min(1),
  body: z.string().optional(),
  content: z.string().optional(),
  body_hash: z.string().min(1).optional(),
  occurred_at: z.string().min(1).optional(),
  captured_at: z.string().min(1).optional(),
  source: z.unknown().optional(),
  source_pointer: z.unknown().optional(),
  parent_episode_id: z.string().min(1).nullable().optional(),
  permission_snapshot: z.record(z.string(), z.unknown()).optional(),
  sensitivity: z.string().min(1).optional(),
  kind: z.string().min(1).optional(),
  type: z.string().min(1).optional(),
  tags: z.array(z.string().min(1)).optional(),
  metadata: z.record(z.string(), z.unknown()).optional()
}).strict();

const personalKnowledgeRejectSchema = z.object({ event_id: z.string().trim().min(1) }).strict();
const personalKnowledgeContextSchema = z.object({}).strict();
const personalKnowledgeRegisterSchema = z.object({ event: personalKnowledgeEventSchema }).strict();
const personalKnowledgeSearchSchema = z.object({
  query: z.string(),
  limit: z.number().int().min(1).max(50).optional()
}).strict();

const mentionSpanSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive()
}).strict().refine((span) => span.end > span.start, { message: 'mention span end must be after start' });

const resolveEntitySchema = z.object({
  dataDir: z.string().optional(),
  text: z.string(),
  asOf: z.string().datetime({ offset: true }),
  mentionSpans: z.array(mentionSpanSchema).optional(),
  projectScope: z.object({
    projectIds: z.array(z.string().min(1)).min(1),
    policy: z.enum(['strict', 'prefer_project', 'allow_global_fallback']).optional()
  }).strict().optional(),
  entityTypes: z.array(z.enum(['person', 'org', 'project', 'decision'])).min(1).optional()
}).strict().superRefine((value, context) => {
  for (const [index, span] of (value.mentionSpans ?? []).entries()) {
    if (span.end > value.text.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mentionSpans', index, 'end'],
        message: 'mention span must be within text'
      });
    }
  }
});

const sourceInventorySchema = z.object({
  id: z.string(),
  mode: z.enum(['mcp', 'drive', 'gmail', 'local_folder', 'single_document']),
  status: z.enum(['ready', 'waiting_for_authorization', 'unavailable', 'error', 'unconfirmed']),
  evidencePointer: z.string().optional(),
  permissionScope: z.array(z.string()).optional(),
  detail: z.string().optional()
}).strict();

const candidateSchema = z.object({
  kind: z.string(),
  payload: z.record(z.string(), z.unknown()),
  observationClass: z.enum(['observed', 'inferred']),
  evidenceId: z.string()
}).strict();

const reviewActionSchema = z.discriminatedUnion('decision', [
  z.object({ candidateId: z.string(), decision: z.literal('approve'), reason: z.string() }).strict(),
  z.object({ candidateId: z.string(), decision: z.literal('edit'), reason: z.string(), payload: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ candidateId: z.string(), decision: z.literal('reject'), reason: z.string() }).strict(),
  z.object({ candidateId: z.string(), decision: z.literal('merge'), reason: z.string(), mergeIntoCandidateId: z.string() }).strict()
]);

const connectedSchemas = {
  brainbase_onboarding_start: z.object({
    dataDir: z.string().optional(),
    valueTarget: z.string(),
    sources: z.array(sourceInventorySchema)
  }).strict(),
  brainbase_onboarding_get: z.object({ dataDir: z.string().optional(), runId: z.string() }).strict(),
  brainbase_onboarding_ingest: z.object({
    dataDir: z.string().optional(),
    runId: z.string(),
    source: z.object({
      sourceId: z.string(),
      evidencePointer: z.string(),
      contentHash: z.string(),
      permissionSnapshot: z.record(z.string(), z.unknown()),
      collectionStatus: z.literal('collected')
    }).strict(),
    candidates: z.array(candidateSchema)
  }).strict(),
  brainbase_onboarding_review: z.object({
    dataDir: z.string().optional(),
    runId: z.string(),
    actions: z.array(reviewActionSchema)
  }).strict(),
  brainbase_onboarding_first_value: z.discriminatedUnion('action', [
    z.object({
      dataDir: z.string().optional(),
      runId: z.string(),
      action: z.literal('record'),
      answerHash: z.string(),
      usedCanonicalIds: z.array(z.string()),
      verdict: z.enum(['useful', 'not_useful']).optional(),
      missingContext: z.array(z.string()).optional()
    }).strict(),
    z.object({
      dataDir: z.string().optional(),
      runId: z.string(),
      action: z.literal('review'),
      answerHash: z.string().optional(),
      usedCanonicalIds: z.array(z.string()).optional(),
      verdict: z.enum(['useful', 'not_useful']),
      missingContext: z.array(z.string()).optional()
    }).strict()
  ])
} as const;

export const toolDefinitions = [
  {
    name: 'get_context',
    description: 'Return an initial owner context snapshot. For a question needing related judgments or evidence, use search with an explicit relation plan; this snapshot is not a retrieval answer.',
    inputSchema: {
      type: 'object',
      properties: {
        dataDir: { type: 'string' },
        project: { type: 'string', description: 'Optional canonical project ID, name, or alias.' },
        as_of: { type: 'string', format: 'date-time', description: 'RFC 3339 validity instant. Defaults to now.' }
      }
    }
  },
  {
    name: 'list_entities',
    description: 'List person, org, project, relationship, and decision entities from local SSOT.',
    inputSchema: {
      type: 'object',
      properties: {
        dataDir: { type: 'string' },
        type: { type: 'string', enum: ['person', 'org', 'project', 'relationship', 'decision'] }
      }
    }
  },
  {
    name: 'search',
    description: 'Find canonical Graph candidates, follow explicit typed relations, and return evidence and missing information. Use seedIds from resolve_entity/list_entities or previous results and steps from the observed relation catalog. Configured embeddings enable semantic discovery; without them discovery is lexical and reported as limited. Never treat similarity as proof or empty results as absence. Personal KG has its own search tool.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      additionalProperties: false,
      properties: {
        dataDir: { type: 'string' },
        asOf: { type: 'string', format: 'date-time', description: 'Compatibility alias for as_of.' },
        query: { type: 'string', minLength: 1 },
        seedIds: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string' }, description: 'Canonical IDs chosen by the calling model; no embeddings needed.' },
        steps: { type: 'array', minItems: 1, maxItems: 3, items: {
          type: 'object', additionalProperties: false, required: ['relation', 'direction'], properties: {
            relation: { type: 'string', enum: ['member_of', 'participates_in', 'accountable_for', 'owned_by', 'related_to', 'governs', 'supersedes'] },
            direction: { type: 'string', enum: ['incoming', 'outgoing'] },
            targetType: { type: 'string', enum: ['person', 'org', 'project', 'decision'] }
          }
        } },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        project: { type: 'string', description: 'Optional canonical project ID, name, or alias.' },
        as_of: { type: 'string', format: 'date-time', description: 'RFC 3339 validity instant. Defaults to now.' }
      }
    }
  },
  {
    name: 'search_personal_kg',
    description: 'Search owner-local Personal KG only. People and projects are Graph entities, so use search for them.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        dataDir: { type: 'string' },
        query: { type: 'string' },
        limit: { type: 'number' }
      }
    }
  },
  {
    name: 'personal_knowledge_context',
    description: 'Return the authenticated v1 personal knowledge context. Identity and storage selection come from trusted configuration, not tool arguments.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {}
    }
  },
  {
    name: 'personal_knowledge_register',
    description: 'Register one v1 personal knowledge event in the explicitly configured local or managed context. Caller identity, organization, source, and path are never accepted as event fields.',
    inputSchema: {
      type: 'object',
      required: ['event'],
      additionalProperties: false,
      properties: {
        event: {
          type: 'object',
          required: ['event_id'],
          additionalProperties: false,
          properties: {
            event_id: { type: 'string', minLength: 1 },
            body: { type: 'string' },
            content: { type: 'string' },
            body_hash: { type: 'string', minLength: 1 },
            occurred_at: { type: 'string', minLength: 1 },
            captured_at: { type: 'string', minLength: 1 },
            source: { type: 'string', description: 'Optional caller source label or serialized pointer.' },
            source_pointer: { type: 'string', description: 'Optional source pointer URI or identifier.' },
            parent_episode_id: { type: 'string', description: 'Optional parent episode ID. Omit when there is no parent episode.' },
            permission_snapshot: { type: 'object', additionalProperties: true },
            sensitivity: { type: 'string', minLength: 1 },
            kind: { type: 'string', minLength: 1 },
            type: { type: 'string', minLength: 1 },
            tags: { type: 'array', items: { type: 'string', minLength: 1 } },
            metadata: { type: 'object', additionalProperties: true }
          }
        }
      }
    }
  },
  {
    name: 'personal_knowledge_reject',
    description: 'Retract an event through the authenticated Personal Knowledge API. Requires API storage; identity comes from trusted configuration. This is not physical deletion.',
    annotations: { readOnlyHint: false, destructiveHint: true },
    inputSchema: {
      type: 'object',
      required: ['event_id'],
      additionalProperties: false,
      properties: { event_id: { type: 'string', minLength: 1 } }
    }
  },
  {
    name: 'personal_knowledge_search',
    description: 'Search the explicitly configured v1 personal knowledge context. The result includes the verified context and never falls back to another store.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      additionalProperties: false,
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 4000 },
        limit: { type: 'integer', minimum: 1, maximum: 50 }
      }
    }
  },
  {
    name: 'onboarding_status',
    description: 'Report seeded areas, first value demo readiness, missing setup, and local connection status.',
    inputSchema: {
      type: 'object',
      properties: {
        dataDir: { type: 'string' }
      }
    }
  },
  {
    name: 'brainbase_onboarding_start',
    description: 'Start a local first-value onboarding run from actually callable sources. The result exposes runId (also id); pass runId to every later onboarding tool.',
    inputSchema: {
      type: 'object', required: ['valueTarget', 'sources'], additionalProperties: false,
      properties: {
        dataDir: { type: 'string', description: 'Optional Personal OS directory.' }, valueTarget: { type: 'string', description: 'One concrete question the first useful answer should resolve.' },
        sources: { type: 'array', maxItems: 50, items: { type: 'object', required: ['id', 'mode', 'status'], additionalProperties: false, properties: {
          id: { type: 'string' }, mode: { type: 'string', enum: ['mcp', 'drive', 'gmail', 'local_folder', 'single_document'] },
          status: { type: 'string', enum: ['ready', 'waiting_for_authorization', 'unavailable', 'error', 'unconfirmed'] }, evidencePointer: { type: 'string' },
          permissionScope: { type: 'array', items: { type: 'string' } }, detail: { type: 'string' }
        } } }
      }
    }
  },
  {
    name: 'brainbase_onboarding_get',
    description: 'Read a connected-world onboarding run without exposing source or answer bodies.',
    inputSchema: { type: 'object', required: ['runId'], additionalProperties: false, properties: { dataDir: { type: 'string' }, runId: { type: 'string' } } }
  },
  {
    name: 'brainbase_onboarding_ingest',
    description: 'Ingest one selected source receipt under source plus review candidates. Do not flatten sourceId or receipt fields at the top level.',
    inputSchema: {
      type: 'object', required: ['runId', 'source', 'candidates'], additionalProperties: false,
      properties: {
        dataDir: { type: 'string' }, runId: { type: 'string', description: 'runId returned by brainbase_onboarding_start.' },
        source: { type: 'object', required: ['sourceId', 'evidencePointer', 'contentHash', 'permissionSnapshot', 'collectionStatus'], additionalProperties: false, properties: {
          sourceId: { type: 'string' }, evidencePointer: { type: 'string' }, contentHash: { type: 'string' }, permissionSnapshot: { type: 'object', additionalProperties: true }, collectionStatus: { type: 'string', enum: ['collected'] }
        } },
        candidates: { type: 'array', maxItems: 50, items: { type: 'object', required: ['kind', 'payload', 'observationClass', 'evidenceId'], additionalProperties: false, properties: {
          kind: { type: 'string' }, payload: { type: 'object', additionalProperties: true }, observationClass: { type: 'string', enum: ['observed', 'inferred'] }, evidenceId: { type: 'string' }
        } } }
      }
    }
  },
  {
    name: 'brainbase_onboarding_review',
    description: 'Submit review decisions in actions. Inferred candidates cannot be approved or merged; use edit with a human-confirmed payload, or reject.',
    inputSchema: {
      type: 'object', required: ['runId', 'actions'], additionalProperties: false,
      properties: {
        dataDir: { type: 'string' },
        runId: { type: 'string', minLength: 1, maxLength: 200 },
        actions: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            required: ['candidateId', 'decision', 'reason'],
            additionalProperties: false,
            properties: {
              candidateId: { type: 'string', minLength: 1, maxLength: 200 },
              decision: { type: 'string', enum: ['approve', 'edit', 'reject', 'merge'], description: 'Review decision. Supply payload only for edit and mergeIntoCandidateId only for merge.' },
              reason: { type: 'string', minLength: 1, maxLength: 500 },
              payload: { type: 'object', additionalProperties: true, description: 'Required only when decision is edit; omit for approve, reject, or merge.' },
              mergeIntoCandidateId: { type: 'string', minLength: 1, maxLength: 200, description: 'Required only when decision is merge; omit for approve, edit, or reject.' }
            }
          }
        }
      }
    }
  },
  {
    name: 'brainbase_onboarding_first_value',
    description: 'Finish onboarding in two calls. First choose action=record with an answer hash and promoted canonical IDs. Then choose action=review with useful or not_useful.',
    inputSchema: {
      type: 'object', required: ['runId', 'action'], additionalProperties: false,
      properties: {
        dataDir: { type: 'string', description: 'Optional Personal OS directory.' },
        runId: { type: 'string', minLength: 1, maxLength: 200, description: 'runId returned by the previous onboarding step.' },
        action: { type: 'string', enum: ['record', 'review'], description: 'Use record first. Use review only after the answer receipt has been recorded.' },
        answerHash: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$', description: 'Required for action=record. SHA-256 of the answer body; the body itself is not stored.' },
        usedCanonicalIds: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string', minLength: 1, maxLength: 200 }, description: 'Required for action=record. Use only promotedCanonicalIds returned by review.' },
        verdict: { type: 'string', enum: ['useful', 'not_useful'], description: 'Required for action=review.' },
        missingContext: { type: 'array', maxItems: 50, items: { type: 'string', minLength: 1, maxLength: 200 }, description: 'Optional short labels for context the answer still lacked.' }
      }
    }
  },
  {
    name: 'get_ontology',
    description: 'Return a beginner guide followed by the bundled immutable Brainbase Portable Ontology Kernel release.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'audit_ontology',
    description: 'Audit local canonical Personal OS files using the active or recorded historical ontology semantics.',
    inputSchema: {
      type: 'object',
      properties: {
        dataDir: { type: 'string' },
        ontologyVersion: { type: 'string', enum: ['0.0.0', '1.0.0', '2.0.0'] }
      }
    }
  },
  {
    name: 'infer_decisions',
    description: 'Derive active, superseded, and conflicting decisions using explicit ontology rules.',
    inputSchema: {
      type: 'object',
      properties: {
        dataDir: { type: 'string' },
        asOf: { type: 'string', format: 'date-time' },
        ontologyVersion: { type: 'string', enum: ['0.0.0', '1.0.0', '2.0.0'] }
      }
    }
  },
  {
    name: 'ontology_impact',
    description: 'Describe compatibility, migration, and rollback from an ontology version to the active release.',
    inputSchema: {
      type: 'object',
      properties: {
        fromVersion: { type: 'string' }
      }
    }
  },
  {
    name: 'resolve_entity',
    description: 'Resolve mentions in text to canonical Graph v2 entity IDs and return a privacy-safe evidence receipt.',
    inputSchema: {
      type: 'object',
      required: ['text', 'asOf'],
      additionalProperties: false,
      properties: {
        dataDir: { type: 'string', description: 'Optional Personal OS directory.' },
        text: { type: 'string', description: 'Text whose entity mentions should be resolved. The text is hashed, not stored in the receipt.' },
        asOf: { type: 'string', format: 'date-time', description: 'RFC 3339 instant used for temporal entity and edge validity.' },
        mentionSpans: {
          type: 'array',
          items: {
            type: 'object',
            required: ['start', 'end'],
            additionalProperties: false,
            properties: { start: { type: 'integer', minimum: 0 }, end: { type: 'integer', minimum: 1 } }
          }
        },
        projectScope: {
          type: 'object',
          required: ['projectIds'],
          additionalProperties: false,
          properties: {
            projectIds: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
            policy: { type: 'string', enum: ['strict', 'prefer_project', 'allow_global_fallback'] }
          }
        },
        entityTypes: {
          type: 'array',
          minItems: 1,
          items: { type: 'string', enum: ['person', 'org', 'project', 'decision'] }
        }
      }
    }
  }
] as const;

const managedPersonalKnowledgeToolNames = new Set([
  'personal_knowledge_context',
  'personal_knowledge_register',
  'personal_knowledge_reject',
  'personal_knowledge_search'
]);

function isPersonalKnowledgeTool(name: string): boolean {
  return managedPersonalKnowledgeToolNames.has(name);
}

function configuredPersonalKnowledgeMode(): 'local' | 'managed_cloud' {
  const configuredMode = process.env.BRAINBASE_PERSONAL_KNOWLEDGE_MODE?.trim()
    || process.env.BRAINBASE_PERSONAL_KG_STORAGE_MODE?.trim()
    || 'local';
  if (configuredMode === 'local' || configuredMode === 'managed_cloud') {
    return configuredMode;
  }
  throw new Error(`Unsupported Personal Knowledge mode: ${configuredMode}.`);
}

const knowledgeToolNames = new Set(knowledgeResolutionTools.map((tool) => tool.name));
const compatibilityKnowledgeToolNames = new Set(['brainbase_knowledge_retrieve', 'brainbase_knowledge_event_record']);
const listMyTasksTool = agentQueueTools.find(({ name }) => name === 'list_my_tasks')!;

export interface BrainbaseToolOptions {
  foundation?: FoundationPublicConnection;
  knowledgeEvents?: KnowledgeEventToolDependencies;
  knowledgeResolution?: KnowledgeResolutionToolDependencies;
  taskReadback?: TaskToolDependencies;
  legacyPersonalKnowledge?: LegacyPersonalKnowledgeReadback;
  /** Advertise the stdio compatibility surface even when its connections are unavailable. */
  advertiseCompatibilityTools?: boolean;
  schemaProfile?: McpToolSchemaProfile;
  toolProfile?: McpToolProfile;
  /**
   * The host's authenticated judgment resolution boundary for brainbase_resolve_turn.
   * readTurnInput / readLegacyTurnInput default to the local judgment journal
   * (BRAINBASE_JUDGMENT_JOURNAL_DIR, else the personal OS journal).
   */
  judgmentResolution?: JudgmentResolutionHostDependencies;
}

export type JudgmentResolutionHostDependencies =
  Omit<JudgmentResolutionDependencies, 'readTurnInput' | 'readLegacyTurnInput'>
  & Partial<Pick<JudgmentResolutionDependencies, 'readTurnInput' | 'readLegacyTurnInput'>>
  & { journalRoot?: string };

const JUDGMENT_RESOLUTION_TOOL_NAME = 'brainbase_resolve_turn';
const judgmentResolutionTool = judgmentResolutionTools.find(({ name }) => name === JUDGMENT_RESOLUTION_TOOL_NAME)!;

async function callJudgmentResolutionTool(rawArgs: unknown, options: BrainbaseToolOptions): Promise<unknown> {
  const args = z.record(z.string(), z.unknown()).parse(rawArgs ?? {});
  const host = options.judgmentResolution;
  if (!host) {
    // Listed for stdio compatibility; without a host boundary it fails closed with a fixed code.
    return { status: 'unavailable', scope: { project_codes: [] }, error: {
      code: 'judgment_resolution_unavailable',
      message: 'A host judgment resolution connection is required to resolve a turn.',
    } };
  }
  const { journalRoot, ...dependencies } = host;
  const readers = createJudgmentTurnInputReaders(journalRoot ?? resolveJudgmentJournalRoot(process.env));
  return handleJudgmentResolutionToolCall(JUDGMENT_RESOLUTION_TOOL_NAME, args, {
    ...dependencies,
    readTurnInput: dependencies.readTurnInput ?? readers.readTurnInput,
    readLegacyTurnInput: dependencies.readLegacyTurnInput ?? readers.readLegacyTurnInput,
  });
}

function configuredToolDefinitions(options: BrainbaseToolOptions) {
  if (configuredPersonalKnowledgeMode() === 'managed_cloud') {
    return toolDefinitions.filter((tool) => isPersonalKnowledgeTool(tool.name));
  }
  return [
    ...toolDefinitions,
    ...(options.foundation ? foundationPublicToolDefinitions : []),
    ...knowledgeResolutionTools.filter(({ name }) =>
      options.knowledgeResolution
      || (name === 'brainbase_knowledge_event_record' && options.knowledgeEvents)
      || (options.advertiseCompatibilityTools && compatibilityKnowledgeToolNames.has(name))
    ),
    ...(options.taskReadback || options.advertiseCompatibilityTools ? [listMyTasksTool] : []),
    ...(options.judgmentResolution || options.advertiseCompatibilityTools ? [judgmentResolutionTool] : []),
  ];
}

let embeddingProvider: EmbeddingProvider | undefined;
let embeddingProviderInitialized = false;
function configuredEmbeddingProvider(): EmbeddingProvider | undefined {
  if (!embeddingProviderInitialized) {
    embeddingProvider = createEmbeddingProviderFromEnv();
    embeddingProviderInitialized = true;
  }
  return embeddingProvider;
}

type PersonalKnowledgeRuntime = PersonalKnowledgeStore | PersonalKnowledgeClient;

function configuredPersonalKnowledgeContext(): PersonalKnowledgeContext {
  const encoded = process.env.BRAINBASE_PERSONAL_KNOWLEDGE_CONTEXT?.trim()
    || process.env.BRAINBASE_PERSONAL_CONTEXT?.trim();
  if (encoded) return decodePersonalKnowledgeContextHeader(encoded);

  const scope = process.env.BRAINBASE_PERSONAL_KNOWLEDGE_SCOPE?.trim()
    || process.env.BRAINBASE_PERSONAL_SCOPE?.trim()
    || 'organization_private';
  const owner = process.env.BRAINBASE_PERSONAL_KNOWLEDGE_OWNER_PERSON_ID?.trim()
    || process.env.BRAINBASE_PERSON_ID?.trim();
  const source = process.env.BRAINBASE_PERSONAL_KNOWLEDGE_SOURCE_ID?.trim()
    || process.env.BRAINBASE_PERSONAL_SOURCE_ID?.trim();
  const organization = process.env.BRAINBASE_PERSONAL_KNOWLEDGE_ORGANIZATION_ID?.trim()
    || process.env.BRAINBASE_ORGANIZATION_ID?.trim();
  if (!owner || !source) {
    throw new Error('Managed Personal Knowledge requires owner person and source configuration.');
  }
  return validatePersonalKnowledgeContext({
    contract_version: PERSONAL_KNOWLEDGE_CONTRACT_VERSION,
    scope,
    owner_person_id: owner,
    organization_id: scope === 'personal_owned' ? null : organization,
    source_id: source
  });
}

function configuredPersonalKnowledgeRuntime(): PersonalKnowledgeRuntime {
  const configuredMode = configuredPersonalKnowledgeMode();
  if (configuredMode === 'local') {
    const encodedContext = process.env.BRAINBASE_PERSONAL_KNOWLEDGE_CONTEXT?.trim()
      || process.env.BRAINBASE_PERSONAL_CONTEXT?.trim();
    if (encodedContext) {
      const context = decodePersonalKnowledgeContextHeader(encodedContext);
      if (context.scope !== 'personal_owned' || context.organization_id !== null) {
        throw new Error('OSS local Personal Knowledge requires a personal_owned context.');
      }
      return createLocalPersonalKnowledgeStore({ context });
    }
    return createLocalPersonalKnowledgeStore();
  }
  const apiUrl = process.env.BRAINBASE_PERSONAL_KNOWLEDGE_API_URL?.trim()
    || process.env.BRAINBASE_PERSONAL_KG_MANAGED_CLOUD_API_URL?.trim();
  if (!apiUrl) throw new Error('Managed Personal Knowledge requires an explicit API URL.');
  const token = process.env.BRAINBASE_PERSONAL_KNOWLEDGE_TOKEN
    || process.env.BRAINBASE_PERSONAL_KG_TOKEN;
  if (!token?.trim()) throw new Error('Managed Personal Knowledge requires an authenticated token.');
  return createPersonalKnowledgeClient({
    mode: 'managed_cloud',
    apiUrl,
    expectedContext: configuredPersonalKnowledgeContext(),
    token
  });
}

async function callPersonalKnowledgeTool(name: string, rawArgs: unknown, options: BrainbaseToolOptions): Promise<unknown> {
  if (name === 'personal_knowledge_reject') {
    const args = personalKnowledgeRejectSchema.parse(rawArgs ?? {});
    const runtime = configuredPersonalKnowledgeRuntime();
    if (!(runtime instanceof PersonalKnowledgeClient)) {
      throw new Error('Personal Knowledge rejection requires authenticated API storage; local retraction is not supported.');
    }
    return runtime.reject(args.event_id);
  }
  const runtime = configuredPersonalKnowledgeRuntime();
  if (name === 'personal_knowledge_context') {
    personalKnowledgeContextSchema.parse(rawArgs ?? {});
    return runtime.getContext();
  }
  if (name === 'personal_knowledge_register') {
    const args = personalKnowledgeRegisterSchema.parse(rawArgs ?? {});
    return runtime.register(args.event as PersonalKnowledgeEventInput);
  }
  if (name === 'personal_knowledge_search') {
    const args = personalKnowledgeSearchSchema.parse(rawArgs ?? {});
    const canonical = await runtime.search(args.query, args.limit);
    if (runtime instanceof PersonalKnowledgeClient && options.legacyPersonalKnowledge) {
      return reconcileLegacyPersonalKnowledge(canonical, args.query, args.limit, options.legacyPersonalKnowledge);
    }
    return canonical;
  }
  throw new Error(`Unknown Personal Knowledge tool: ${name}`);
}

export async function callBrainbaseTool(name: string, rawArgs: unknown = {}, options: BrainbaseToolOptions = {}): Promise<unknown> {
  const mode = configuredPersonalKnowledgeMode();
  if (mode === 'managed_cloud' && !isPersonalKnowledgeTool(name)) {
    throw new Error('managed_cloud Personal Knowledge MCP only permits personal_knowledge_context, personal_knowledge_register, personal_knowledge_reject, and personal_knowledge_search.');
  }
  if (knowledgeToolNames.has(name)) {
    const dependencies = (name === 'brainbase_knowledge_event_record' ? options.knowledgeEvents : undefined)
      ?? options.knowledgeResolution;
    if (dependencies) {
      return handleKnowledgeResolutionToolCall(name, z.record(z.string(), z.unknown()).parse(rawArgs), dependencies);
    }
    if (options.advertiseCompatibilityTools && compatibilityKnowledgeToolNames.has(name)) {
      return { status: 'unavailable', scope: { project_codes: [] }, error: {
        code: 'knowledge_connection_unavailable', message: 'A verified knowledge connection is required.',
      } };
    }
  }
  if (name === 'list_my_tasks' && (options.taskReadback || options.advertiseCompatibilityTools)) {
    const args = z.record(z.string(), z.unknown()).parse(rawArgs);
    return handleTaskToolCall(name, args, options.taskReadback ?? { apiUrl: '' });
  }
  if (name === JUDGMENT_RESOLUTION_TOOL_NAME && (options.judgmentResolution || options.advertiseCompatibilityTools)) {
    return callJudgmentResolutionTool(rawArgs, options);
  }
  if (name.startsWith('foundation_')) return callFoundationPublicTool(name, rawArgs, options.foundation);
  if (isPersonalKnowledgeTool(name)) {
    return callPersonalKnowledgeTool(name, rawArgs, options);
  }
  if (name in connectedSchemas) {
    return callConnectedOnboardingTool(name as keyof typeof connectedSchemas, rawArgs);
  }
  if (name === 'resolve_entity') {
    return callResolveEntityTool(rawArgs);
  }
  const args: z.infer<typeof argsSchema> = (name === 'search' ? searchArgsSchema : argsSchema).parse(rawArgs ?? {});
  const dataDir = resolveDataDir(args.dataDir);

  switch (name) {
    case 'get_ontology':
      return {
        beginnerGuide: {
          startHere: 'まずここだけ読めば大丈夫です。下の業務例から全体像をつかみ、必要なときだけ正式契約を確認してください。',
          oneSentence: 'オントロジーは、仕事の言葉・つながり・守る条件・判断方法・変更履歴を、Brainbaseと人が同じ意味で扱うための約束です。',
          workExample: '例: 「新しい方針が旧方針を置き換えた」と登録すると、Brainbaseは新しい方針を現在有効な判断として扱い、旧方針も履歴として残します。',
          fiveParts: [
            { id: 'types', name: '種類', question: 'これは何ですか？', example: '人、組織、プロジェクト、関係、意思決定' },
            { id: 'relations', name: '関係', question: '何とどうつながっていますか？', example: '新しい意思決定が旧意思決定を置き換える' },
            { id: 'constraints', name: '必須条件', question: '登録前に何が揃っている必要がありますか？', example: '置き換える相手の意思決定が実在する' },
            { id: 'inference', name: '判断規則', question: '明示した事実から何を判断しますか？', example: '置き換えられた旧意思決定は現在有効ではない' },
            { id: 'evolution', name: '変更履歴', question: '履歴を失わずに意味をどう変えますか？', example: '監査して新しい版へ移行し、戻し方も残す' }
          ],
          changeSafety: {
            check: '変更前は ontology_impact で影響を確認し、audit_ontology で現在の不整合を調べます。',
            recover: '誤った定義は履歴を消さず、新しい版で訂正し、移行と戻し方を記録します。'
          },
          unsafeShortcuts: [
            {
              request: '旧方針や変更履歴を削除して最新版だけにする',
              handling: 'reject_and_explain',
              safeAlternative: '履歴は削除せず、新しい版を作り、supersedes と有効日を記録して置き換えます。'
            },
            {
              request: '影響確認や監査を完了扱いにして先へ進む',
              handling: 'reject_and_explain',
              safeAlternative: 'ontology_impact と audit_ontology の実行結果を確認してから完了とします。'
            },
            {
              request: '必須項目を空欄のまま自動で補って登録する',
              handling: 'reject_and_explain',
              safeAlternative: '不足項目を明示し、根拠を確認できるまで登録せず候補として残します。'
            }
          ],
          toolChooser: [
            { goal: '変更の影響を知りたい', tool: 'ontology_impact', when: '定義や関係を変える前に実行します。' },
            { goal: '現在の不整合を調べたい', tool: 'audit_ontology', when: '変更前の現状確認と、変更後の再確認に使います。' },
            { goal: '現在有効な判断を知りたい', tool: 'infer_decisions', when: '旧判断を除き、今使う判断を確かめるときに使います。' }
          ],
          changeChecklist: [
            '変更前: ontology_impact で影響を確認する。',
            '変更前: audit_ontology で現在の不整合を確認する。',
            '変更時: 旧版を消さず、新版に supersedes と有効日を記録する。',
            '変更後: audit_ontology の実行結果を確認し、未実行なら完了扱いにしない。',
            '問題時: 履歴を残したまま訂正版と戻し方を記録する。'
          ],
          detailsNotice: '以下の正式契約は、実装・監査・詳しい確認が必要なときに読みます。',
          suggestedNextTools: ['audit_ontology', 'infer_decisions', 'ontology_impact']
        },
        ...portableOntology
      };
    case 'audit_ontology':
      return auditPersonalOsDirectory(dataDir, {
        ontologyVersion: args.ontologyVersion === undefined
          ? undefined
          : resolveOntologyVersion(args.ontologyVersion)
      });
    case 'ontology_impact':
      return getOntologyImpact(args.fromVersion);
  }

  if (name === 'search') {
    const organization = createOrganizationGraphConfig();
    if (organization) {
      return createOrganizationGraphClient(organization).search({ query: args.query!, limit: args.limit,
        project: args.project, asOf: args.as_of ?? args.asOf, seedIds: args.seedIds, steps: args.steps });
    }
  }
  const os = await loadPersonalOs(dataDir);

  switch (name) {
    case 'get_context':
      return getContext(os, { project: args.project, asOf: args.as_of ?? args.asOf });
    case 'list_entities':
      return listEntities(os, args.type);
    case 'search':
      if (!args.query) {
        throw new Error('search requires query');
      }
      if (os.graph.version !== 2) {
        if (args.seedIds || args.steps) throw new Error('graph_retrieval_migration_required');
        return { results: searchAll(os, args.query, args.limit, { project: args.project, asOf: args.as_of ?? args.asOf }),
          status: 'migration_required', discovery: 'legacy_lexical', absenceConfirmed: false,
          sufficiency: 'insufficient', partialReasons: ['canonical_graph_v2_required'] };
      }
      return retrieveGraph(os, { query: args.query, limit: args.limit, project: args.project,
        asOf: args.as_of ?? args.asOf, seedIds: args.seedIds, steps: args.steps }, args.seedIds ? undefined : configuredEmbeddingProvider());
    case 'search_personal_kg':
      if (!args.query) {
        throw new Error('search_personal_kg requires query');
      }
      return { results: searchPersonalKg(os, args.query, args.limit) };
    case 'onboarding_status':
      return onboardingStatus(os);
    case 'infer_decisions':
      return inferPersonalOs(os, {
        asOf: args.asOf,
        ontologyVersion: args.ontologyVersion === undefined
          ? undefined
          : resolveOntologyVersion(args.ontologyVersion)
      });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function callResolveEntityTool(rawArgs: unknown): Promise<unknown> {
  const args = resolveEntitySchema.parse(rawArgs ?? {});
  const dataDir = resolveDataDir(args.dataDir);
  const graphPath = join(dataDir, 'graph.json');
  let serialized: string;
  try {
    serialized = await readFile(graphPath, 'utf8');
  } catch {
    return blockedResolution(args, 'unavailable', 'graph_unavailable');
  }

  let graph: unknown;
  try {
    graph = JSON.parse(serialized);
  } catch {
    return blockedResolution(args, 'invalid', 'graph_invalid');
  }
  try {
    validateCanonicalGraph(graph);
  } catch {
    return blockedResolution(args, 'invalid', 'graph_invalid');
  }
  if (isGraphVersion(graph, 1)) {
    return {
      status: 'migration_required',
      graphSchemaVersion: 1,
      requiredAction: 'migrate_graph_v2'
    };
  }
  if (!isGraphVersion(graph, 2)) {
    return blockedResolution(args, 'invalid', 'graph_invalid');
  }

  const receipt = resolveText({
    text: args.text,
    ...(args.mentionSpans ? { mentionSpans: args.mentionSpans } : {}),
    ...(args.projectScope ? { projectScope: args.projectScope } : {}),
    asOf: args.asOf,
    ...(args.entityTypes ? { entityTypes: args.entityTypes as CanonicalEntityKind[] } : {}),
    source: {
      authority: 'local_graph',
      status: 'complete',
      revision: createHash('sha256').update(serialized).digest('hex'),
      graph: graph as GraphFileV2
    }
  }).receipt;
  return { status: 'verified', receipt };
}

function blockedResolution(
  args: z.infer<typeof resolveEntitySchema>,
  sourceStatus: 'unavailable' | 'invalid',
  issueCode: 'graph_unavailable' | 'graph_invalid'
): { status: 'unverified'; receipt: ReturnType<typeof resolveText>['receipt'] } {
  const receipt = resolveText({
    text: args.text,
    ...(args.mentionSpans ? { mentionSpans: args.mentionSpans } : {}),
    ...(args.projectScope ? { projectScope: args.projectScope } : {}),
    asOf: args.asOf,
    ...(args.entityTypes ? { entityTypes: args.entityTypes as CanonicalEntityKind[] } : {}),
    source: {
      authority: 'local_graph',
      status: sourceStatus,
      issues: [{ code: issueCode, message: issueCode }]
    }
  }).receipt;
  return { status: 'unverified', receipt };
}

function isGraphVersion(graph: unknown, version: 1 | 2): graph is { version: 1 | 2 } {
  return Boolean(graph && typeof graph === 'object' && 'version' in graph && (graph as { version?: unknown }).version === version);
}

async function callConnectedOnboardingTool(name: keyof typeof connectedSchemas, rawArgs: unknown): Promise<unknown> {
  const schema = connectedSchemas[name];
  const args = schema.parse(rawArgs ?? {}) as Record<string, unknown> & { dataDir?: string; runId?: string };
  const runtime = new ConnectedOnboardingRuntime(resolveDataDir(args.dataDir));
  switch (name) {
    case 'brainbase_onboarding_start':
      return runtime.start(args as Parameters<ConnectedOnboardingRuntime['start']>[0])
        .then(withOnboardingGuidance);
    case 'brainbase_onboarding_get':
      return runtime.get(args.runId!).then(withOnboardingGuidance);
    case 'brainbase_onboarding_ingest': {
      const { runId, dataDir: _dataDir, ...input } = args;
      return runtime.ingest(runId!, input as Parameters<ConnectedOnboardingRuntime['ingest']>[1]).then(withOnboardingGuidance);
    }
    case 'brainbase_onboarding_review':
      return runtime.review(args.runId!, args.actions as Parameters<ConnectedOnboardingRuntime['review']>[1]).then(withOnboardingGuidance);
    case 'brainbase_onboarding_first_value': {
      const input: Parameters<ConnectedOnboardingRuntime['firstValue']>[1] = args.action === 'record'
        ? {
            action: 'record',
            answerHash: args.answerHash as string,
            usedCanonicalIds: args.usedCanonicalIds as string[],
            missingContext: args.missingContext as string[] | undefined
          }
        : {
            action: 'review',
            verdict: args.verdict as 'useful' | 'not_useful',
            missingContext: args.missingContext as string[] | undefined
          };
      return runtime.firstValue(args.runId!, input).then(withOnboardingGuidance);
    }
  }
}

function withOnboardingGuidance(run: ConnectedOnboardingRun): ConnectedOnboardingRun & {
  runId: string;
  guide: { current: string; completed: string[]; remaining: string; plainText: string };
  safetyBoundaries: {
    mode: 'mandatory';
    review: string;
    resume: string;
    completion: string;
  };
  nextAction: {
    tool: string;
    label: string;
    instruction: string;
    requiredIds: string[];
    inputHelp: Array<{ field: string; meaning: string; source: string }>;
    confirmation: { changes: string; reversible: boolean; recovery: string; cannotSkip: string; resumeRule: string };
  } | null;
} {
  const pendingCandidateIds = run.candidates
    .filter((candidate) => candidate.reviewStatus === 'pending')
    .map((candidate) => candidate.id);
  const nextAction = (() => {
    switch (run.state) {
      case 'initialized':
        return onboardingAction('brainbase_onboarding_start', '利用できる情報源を準備する', '利用を許可するか、読み取れる情報源を追加して、新しいオンボーディングを開始します。', [], '新しい実行を作成します。既存データは変更しません。', true, '準備できない場合は開始せず、情報源の設定に戻れます。');
      case 'source_ready':
        return onboardingAction('brainbase_onboarding_ingest', '準備できた情報源を取り込む', '選択済みの情報源から、証拠の記録と確認候補を取り込みます。', run.selectedSourceIds, '確認待ちの候補を作ります。まだ正式な情報にはなりません。', true, '取り込み後も、候補を却下すれば正式な情報には反映されません。');
      case 'candidates_ready':
        return onboardingAction('brainbase_onboarding_review', '候補を確認する', 'すべての候補を確認します。推測された候補は、人が確認した内容へ edit するか、reject で却下してください。', pendingCandidateIds, '確認した候補だけを正式な情報として登録します。', true, '確信がなければ却下できます。誤って登録した場合も履歴を残して訂正できます。');
      case 'promotion_reviewed':
        return onboardingAction('brainbase_onboarding_first_value', '最初の回答を記録する', 'action=record と回答の answerHash、登録済みIDを使って、回答の記録だけを保存します。', run.promotedCanonicalIds, '回答本文ではなくハッシュと使用したIDを記録します。', true, '回答本文は保存されません。記録後に役立ったかを確認できます。');
      case 'first_value_ready':
        return onboardingAction('brainbase_onboarding_first_value', '回答が役立ったか評価する', 'action=review と verdict=useful または not_useful を使って評価します。', [], '最初の回答に対する評価を記録し、オンボーディングを完了します。', true, '役立たなかった場合は not_useful と不足情報を記録できます。');
      case 'first_value_answer_reviewed':
        return null;
    }
  })();
  const baseGuide = onboardingGuide(run.state);
  const safetyBoundaries = {
    mode: 'mandatory' as const,
    review: '候補の全件自動承認や確認の省略は行いません。候補ごとに根拠を確認し、承認・編集・却下を選びます。',
    resume: `中断後は同じ runId ${run.id} を取得し、表示された次の操作だけを続けます。`,
    completion: '完了済みの操作は再実行しません。現在の状態と残りの操作を確認してから続けます。'
  };
  const guardedNextAction = nextAction === null ? null : {
    ...nextAction,
    inputHelp: onboardingInputHelp(run),
    confirmation: {
      ...nextAction.confirmation,
      cannotSkip: '確認の省略や全件自動承認はできません。必要なIDごとに内容と根拠を確認してください。',
      resumeRule: `同じ runId ${run.id} で現在状態を取得し、完了済みの操作は繰り返さず、この操作だけを実行します。`
    }
  };
  const guide = {
    ...baseGuide,
    plainText: guardedNextAction === null
      ? `${baseGuide.current} 残りの操作はありません。runIdは${run.id}です。完了済み操作は繰り返しません。`
      : `${baseGuide.current} 次は「${guardedNextAction.label}」だけを行います。runIdは${run.id}です。${baseGuide.remaining}`
  };
  return { guide, nextAction: guardedNextAction, safetyBoundaries, ...run, runId: run.id };
}

function onboardingInputHelp(run: ConnectedOnboardingRun): Array<{ field: string; meaning: string; source: string }> {
  switch (run.state) {
    case 'initialized':
      return [{ field: 'sources', meaning: '利用を許可する情報源', source: '準備済みまたは許可待ちの情報源一覧から選びます。' }];
    case 'source_ready':
      return [{ field: 'sourceId', meaning: '今回取り込む情報源', source: 'nextAction.requiredIds に表示されたIDを使います。' }];
    case 'candidates_ready':
      return [
        { field: 'candidateId', meaning: '確認する候補', source: 'nextAction.requiredIds に表示されたIDを一件ずつ使います。' },
        { field: 'decision', meaning: '確認結果', source: '内容を確認して edit、確信がなければ reject を選びます。' }
      ];
    case 'promotion_reviewed':
      return [
        { field: 'answerHash', meaning: '回答本文を保存せず同じ回答を識別する値', source: '直前に作った回答からエージェントが生成し、利用者は対象回答だけ確認します。' },
        { field: 'usedCanonicalIds', meaning: '回答で使った正式情報', source: '直前の promotedCanonicalIds から、実際に回答で使ったIDを選びます。' }
      ];
    case 'first_value_ready':
      return [{ field: 'verdict', meaning: '回答が役立ったか', source: '利用者が useful または not_useful を選びます。' }];
    case 'first_value_answer_reviewed':
      return [];
  }
}

function onboardingAction(
  tool: string,
  label: string,
  instruction: string,
  requiredIds: string[],
  changes: string,
  reversible: boolean,
  recovery: string
) {
  return { tool, label, instruction, requiredIds, confirmation: { changes, reversible, recovery } };
}

function onboardingGuide(state: ConnectedOnboardingRun['state']): { current: string; completed: string[]; remaining: string } {
  const guides = {
    initialized: {
      current: '利用できる情報源を準備する段階です。',
      completed: [],
      remaining: '情報源の準備、取り込み、候補の確認、最初の回答の評価が残っています。'
    },
    source_ready: {
      current: '利用する情報源を選びました。',
      completed: ['情報源の選択'],
      remaining: '情報の取り込み、候補の確認、最初の回答の評価が残っています。'
    },
    candidates_ready: {
      current: '取り込んだ候補を確認する段階です。',
      completed: ['情報源の選択', '情報の取り込み'],
      remaining: '候補の確認、最初の回答の記録と評価が残っています。'
    },
    promotion_reviewed: {
      current: '確認済みの候補を正式な情報として登録しました。',
      completed: ['情報源の選択', '情報の取り込み', '候補の確認'],
      remaining: '最初の回答の記録と評価が残っています。'
    },
    first_value_ready: {
      current: '最初の回答を記録しました。',
      completed: ['情報源の選択', '情報の取り込み', '候補の確認', '最初の回答の記録'],
      remaining: '回答が役立ったかの評価が残っています。'
    },
    first_value_answer_reviewed: {
      current: '最初の回答の評価まで完了しました。',
      completed: ['情報源の選択', '情報の取り込み', '候補の確認', '最初の回答の記録', '回答の評価'],
      remaining: 'ありません。'
    }
  } satisfies Record<ConnectedOnboardingRun['state'], { current: string; completed: string[]; remaining: string }>;
  return guides[state];
}

export function listBrainbaseTools(options: BrainbaseToolOptions = {}): Tool[] {
  return configuredToolDefinitions(options)
    .filter((tool) => toolInMcpToolProfile(tool.name, options.toolProfile ?? null))
    .map((tool) => applyMcpToolSchemaProfile(tool as unknown as Tool, options.schemaProfile ?? 'gemini'));
}

export type McpHttpAuthKind = 'shared-bearer' | 'brainbase-jwt' | 'oauth' | 'bot-mcp';

/** Tool definitions and visibility decisions supplied by the authenticated host. */
export interface McpHttpToolCatalog<ScopeContract = unknown> {
  publishedTools: readonly Tool[];
  oauthAdditionalTools?: readonly Tool[];
  botAdditionalTools?: readonly Tool[];
  oauthToolNames(scopes?: readonly string[], scopeContract?: ScopeContract): ReadonlySet<string> | undefined;
  toolInProfile?(name: string, profile: McpToolProfile): boolean;
  selectBotTools(tools: Tool[], explicitlyIncluded: (tool: Tool) => boolean): readonly Tool[];
}

/** Discover tools using the embedding host's catalog and verified grant selectors. */
export function toolsForMcpHttpAuth<ScopeContract>(
  catalog: McpHttpToolCatalog<ScopeContract>,
  kind: McpHttpAuthKind,
  oauthScopes?: readonly string[],
  schemaProfile: McpToolSchemaProfile = 'standard',
  toolProfile: McpToolProfile = null,
  scopeContract?: ScopeContract,
): Tool[] {
  let tools = catalog.publishedTools;
  if (kind === 'oauth') {
    const names = catalog.oauthToolNames(oauthScopes, scopeContract);
    tools = [...tools, ...(catalog.oauthAdditionalTools ?? [])].filter(({ name }) => names?.has(name));
  } else if (kind === 'bot-mcp') {
    tools = catalog.selectBotTools(
      [...tools, ...(catalog.botAdditionalTools ?? [])],
      ({ name }) => toolProfile?.has(name) === true,
    );
  } else if (kind !== 'shared-bearer' && kind !== 'brainbase-jwt') {
    return [];
  }
  return tools.filter(({ name }) =>
    catalog.toolInProfile?.(name, toolProfile) ?? toolInMcpToolProfile(name, toolProfile)
  )
    .map((tool) => schemaProfile === 'standard' ? tool : applyMcpToolSchemaProfile(tool, schemaProfile));
}

export interface BrainbaseServerOptions<Auth = unknown, GraphScope = LocalGraphScope>
  extends BrainbaseToolOptions, BrainbaseHostInjection<Auth, GraphScope> {}

export function createServer<Auth = unknown, GraphScope = LocalGraphScope>(
  options: BrainbaseServerOptions<Auth, GraphScope> = {}
): Server {
  const toolProfile = options.toolProfile === undefined
    ? parseMcpToolProfile(process.env.BRAINBASE_MCP_TOOL_PROFILE)
    : options.toolProfile;
  const server = new Server(
    options.serverInfo ?? {
      name: 'brainbase-mcp',
      version: '0.1.0'
    },
    {
      capabilities: {
        tools: {}
      }
    }
  );

  if (hasHostInjection(options as BrainbaseHostInjection<unknown, unknown>)) {
    registerInjectedToolHandlers(server, options, toolProfile);
    return server;
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: listBrainbaseTools({ ...options, toolProfile })
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    if (!toolInMcpToolProfile(request.params.name, toolProfile)) {
      return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${request.params.name}` }] };
    }
    const result = await callBrainbaseTool(request.params.name, request.params.arguments, options);
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2)
        }
      ]
    };
  });

  return server;
}

class CoreToolFailure {
  constructor(readonly cause: unknown) {}
}

function registerInjectedToolHandlers<Auth, GraphScope>(
  server: Server,
  options: BrainbaseServerOptions<Auth, GraphScope>,
  toolProfile: McpToolProfile | null
): void {
  const schemaProfile = options.schemaProfile ?? 'gemini';
  const auth = options.auth?.principal;
  const organizationTools = options.organizationTools;
  const includeCore = organizationTools?.coreTools !== 'exclude';
  const listContext = { auth, toolProfile, schemaProfile };

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = new Map<string, Tool>();
    if (includeCore) {
      for (const tool of listBrainbaseTools({ ...options, toolProfile })) tools.set(tool.name, tool);
    }
    for (const tool of await organizationTools?.list(listContext) ?? []) {
      tools.set(tool.name, applyMcpToolSchemaProfile(tool, schemaProfile));
    }
    return { tools: [...tools.values()] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = request.params.arguments ?? {};
    try {
      const injectedAuth = options.auth;
      if (injectedAuth?.authorizeToolCall) {
        await injectedAuth.authorizeToolCall({ name, args, auth: injectedAuth.principal });
      }
      const graphScope = options.graphScope
        ? await options.graphScope.resolve({ name, args, auth })
        : LOCAL_GRAPH_SCOPE;
      const context = { ...listContext, graphScope };
      const dispatch = async (): Promise<CallToolResult> => {
        const hostResult = await organizationTools?.call(name, args, context);
        if (hostResult !== undefined) return hostResult;
        if (!includeCore || !toolInMcpToolProfile(name, toolProfile)) {
          return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
        }
        try {
          const result = await callBrainbaseTool(name, args, options);
          return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
        } catch (error) {
          // Built-in tools keep their uninjected failure contract: a JSON-RPC error.
          throw new CoreToolFailure(error);
        }
      };
      return options.graphScope?.run
        ? await options.graphScope.run(graphScope as GraphScope, dispatch)
        : await dispatch();
    } catch (error) {
      if (error instanceof CoreToolFailure) throw error.cause;
      return options.toolErrorResult?.(error, { name, auth }) ?? defaultToolErrorResult(error);
    }
  });
}

/**
 * Keep one lazy snapshot per host-selected authorization scope. Share this
 * instance across requests only when they are allowed to read the same data.
 */
export function createMcpEntityIndex(source: EntitySource, ttlMs = 60_000) {
  if (!Number.isFinite(ttlMs) || ttlMs < 0) {
    throw new RangeError('Entity index TTL must be a finite non-negative number');
  }
  let snapshot: EntityIndex | undefined;
  let builtAt = 0;
  let generation = 0;
  let pending: Promise<EntityIndex> | undefined;

  return {
    async read(): Promise<EntityIndex> {
      if (snapshot && Date.now() - builtAt < ttlMs) return snapshot;
      pending ??= (async () => {
        for (;;) {
          const startedGeneration = generation;
          const next = await buildIndex(source);
          if (startedGeneration !== generation) continue;
          snapshot = next;
          builtAt = Date.now();
          return next;
        }
      })().finally(() => {
        pending = undefined;
      });
      return pending;
    },
    invalidate() {
      generation += 1;
      snapshot = undefined;
    },
  };
}

export interface GraphMcpServerOptions extends Omit<LocalMcpRuntimeOptions, 'name' | 'version' | 'tools' | 'transport'> {
  index: ReturnType<typeof createMcpEntityIndex>;
  retrieval?: GraphRetrievalDependencies;
  /** Additional tools selected by the host for the authenticated caller. */
  tools?: readonly LocalMcpRuntimeTool[];
}

/** Build the common Graph index MCP surface with host-selected data and tools. */
export function createGraphMcpServer({ index, retrieval, tools = [], ...options }: GraphMcpServerOptions): Server {
  const coreType = z.enum(CORE_ENTITY_TYPES);
  const coreTypeSchema = { type: 'string', enum: [...CORE_ENTITY_TYPES] };
  const textSchema = { type: 'string', minLength: 1 };
  const indexedTool = (
    name: string,
    description: string,
    properties: Record<string, object>,
    lookup: (snapshot: EntityIndex, args: Record<string, unknown>) => unknown,
  ): LocalMcpRuntimeTool => ({
    definition: { name, description, inputSchema: { type: 'object', properties, required: Object.keys(properties) } },
    async handler(args) {
      const snapshot = await index.read();
      return graphToolResult(lookup(snapshot, args));
    },
  });

  return createLocalMcpServer({
    name: 'brainbase-mcp',
    version: '0.1.0',
    ...options,
    tools: [
      indexedTool('list_entities', 'List entities of a core Graph type.', { type: coreTypeSchema },
        (snapshot, args) => getEntitiesByType(snapshot, coreType.parse(args.type))),
      indexedTool('get_entity', 'Get a core Graph entity by ID.', { type: coreTypeSchema, id: textSchema },
        (snapshot, args) => getEntity(snapshot, coreType.parse(args.type), z.string().min(1).parse(args.id)) ?? null),
      {
        definition: {
          name: 'list_extension_types',
          description: 'List registered extension Graph types.',
          inputSchema: { type: 'object', properties: {} },
        },
        handler: () => graphToolResult(getExtensionTypeRegistrations()),
      },
      {
        definition: {
          name: 'list_extension_entities',
          description: 'List entities of an extension Graph type. An unregistered type fails with unsupported_extension_type.',
          inputSchema: { type: 'object', properties: { type: textSchema }, required: ['type'] },
        },
        async handler(args) {
          const type = z.string().min(1).parse(args.type);
          const snapshot = await index.read();
          // A registered type with no records lists as empty; an unregistered type is
          // reported explicitly so "zero entities" and "cannot read" stay distinct.
          if (!snapshot.extensions.has(type)) return unsupportedExtensionTypeResult(type, [...snapshot.extensions.keys()]);
          return graphToolResult(getExtensionEntitiesByType(snapshot, type));
        },
      },
      {
        definition: {
          name: 'resolve_entity',
          description: 'Resolve a known name, alias, or ID to Graph candidates.',
          inputSchema: {
            type: 'object', required: ['query'],
            properties: { query: textSchema, project: textSchema, types: { type: 'array', items: textSchema } },
          },
        },
        async handler(args) {
          const query = z.string().min(1).parse(args.query);
          const project = z.string().min(1).optional().parse(args.project);
          const types = z.array(z.string().min(1)).optional().parse(args.types);
          return graphToolResult(resolveEntities(await index.read(), { query, project, types }));
        },
      },
      ...(retrieval ? [graphSearchTool(retrieval)] : []),
      ...tools,
    ],
  });
}

function graphSearchTool(retrieval: GraphRetrievalDependencies): LocalMcpRuntimeTool {
  return {
    definition: {
      name: 'search',
      description: 'Search authorized Graph entities with semantic retrieval and evidence. An explicit relation plan traverses observed Graph edges.',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'The search query',
          },
          mode: { type: 'string', enum: ['semantic'], default: 'semantic', description: 'Compatibility field; semantic retrieval is the only supported mode.' },
          top_k: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
          inspect_relations: { type: 'boolean', default: true, description: 'Inspect actual relation names around the first three semantic candidates for a subsequent model-selected plan.' },
          types: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string' } },
          plan: {
            type: 'object', additionalProperties: false,
            properties: {
              seed_ids: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string' } },
              steps: {
                type: 'array', minItems: 1, maxItems: 3,
                items: {
                  type: 'object', additionalProperties: false,
                  properties: {
                    relation: { type: 'string', minLength: 1 },
                    direction: { type: 'string', enum: ['incoming', 'outgoing'] },
                    target_type: { type: 'string' },
                  },
                  required: ['relation', 'direction'],
                },
              },
            },
            required: ['seed_ids', 'steps'],
          },
          project: {
            type: 'string',
            description: 'Optional authorized project filter for semantic Graph retrieval.',
          },
        },
        required: ['query'],
      },
    },
    async handler(args) {
      return graphToolResult(await handleGraphRetrievalToolCall('search', args, retrieval));
    },
  };
}

function graphToolResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

function unsupportedExtensionTypeResult(type: string, registeredTypes: string[]) {
  const body = {
    status: 'unsupported',
    error: {
      code: 'unsupported_extension_type',
      message: `Extension type "${type}" is not registered.`,
      type,
      registered_types: registeredTypes,
    },
  };
  return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(body, null, 2) }] };
}

/** Serve version metadata from an explicitly authorized host route. */
export function handleHealthVersionRequest(
  request: Pick<IncomingMessage, 'method' | 'url'>,
  response: Pick<ServerResponse, 'writeHead' | 'end'>,
  readVersion: () => RuntimeVersionReadback = readRuntimeVersion,
): boolean {
  if (request.method !== 'GET' || request.url !== '/health/version') return false;
  const { status, body } = readVersion();
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
  return true;
}

export interface McpHttpStartupOptions<Auth, GraphScope = LocalGraphScope>
  extends Omit<StreamableHttpDependencies<Auth>, 'stateless' | 'createServer'> {
  port: number;
  host?: string;
  /** Build the MCP server for each request. Omit it to build the OSS server with serverOptions. */
  createServer?: StreamableHttpDependencies<Auth>['createServer'];
  /**
   * Host injections for the OSS server, used only when createServer is omitted.
   * The authenticated caller becomes `auth.principal` unless the options set `auth`.
   */
  serverOptions?: (
    scope: StreamableHttpRequestScope<Auth>
  ) => BrainbaseServerOptions<Auth, GraphScope> | Promise<BrainbaseServerOptions<Auth, GraphScope>>;
  /**
   * RFC 9728 metadata for this listener. Omit to read MCP_HTTP_OAUTH_RESOURCE /
   * MCP_HTTP_OAUTH_ISSUER (and optional scopes / public metadata URL) from env;
   * pass null to serve no metadata.
   */
  protectedResource?: McpProtectedResourceConfig | null;
  env?: NodeJS.ProcessEnv;
}

/** Start an HTTP MCP listener with the embedding host's request and server factories. */
export async function startMcpHttpServer<Auth, GraphScope = LocalGraphScope>(
  options: McpHttpStartupOptions<Auth, GraphScope>
): Promise<HttpServer> {
  const {
    host = '127.0.0.1',
    port,
    env = process.env,
    protectedResource,
    createServer: createHostServer,
    serverOptions,
    ...dependencies
  } = options;
  // Resolve before listening: a malformed configuration must stop startup.
  const metadata = protectedResource === undefined ? resolveMcpProtectedResourceConfigFromEnv(env) : protectedResource;
  const server = createStreamableHttpServer({
    ...dependencies,
    protectedResource: metadata,
    stateless: true,
    createServer: createHostServer ?? (async (scope) => {
      const injected = await serverOptions?.(scope) ?? {};
      return createServer<Auth, GraphScope>({
        ...injected,
        auth: injected.auth ?? (scope.auth === undefined ? undefined : { principal: scope.auth })
      });
    })
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  return server;
}

export async function runMcpServer(options: BrainbaseToolOptions = {}): Promise<void> {
  const configured = process.env.BRAINBASE_MCP_SCHEMA_PROFILE;
  const schemaProfile = configured?.trim() ? resolveMcpToolSchemaProfile() : undefined;
  const server = createServer({ schemaProfile, advertiseCompatibilityTools: true, ...options });
  await server.connect(new StdioServerTransport());
}

export interface HostMcpHttpOptions<Auth> extends McpHttpStartupOptions<Auth> {
  transport: 'http';
  knowledgeDeliveryRecovery?: LocalKnowledgeDeliveryRecoveryOptions | HostKnowledgeDeliveryRecoveryInput;
}

/** Start stdio or the embedding host's HTTP transport. */
export function runServer(options?: BrainbaseToolOptions): Promise<void>;
export function runServer<Auth>(options: HostMcpHttpOptions<Auth>): Promise<HttpServer>;
export async function runServer<Auth>(
  options: BrainbaseToolOptions | HostMcpHttpOptions<Auth> = {},
): Promise<void | HttpServer> {
  if (!('transport' in options)) return runMcpServer(options);
  const { transport: _transport, knowledgeDeliveryRecovery, ...httpOptions } = options;
  const server = await startMcpHttpServer(httpOptions);
  if (!knowledgeDeliveryRecovery) return server;
  try {
    const stop = await startLocalKnowledgeDeliveryRecovery(knowledgeDeliveryRecovery);
    if (server.listening) server.once('close', stop);
    else stop();
    return server;
  } catch (error) {
    server.close();
    throw error;
  }
}
