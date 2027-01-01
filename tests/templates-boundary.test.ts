import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { portableOntology } from '../src/ontology.js';
import { canonicalRelationRegistry } from '../src/relation-registry.js';
import {
  canonicalGraphOntologyRelease,
  emptyGraph,
  emptyRelationships,
  schemaTemplates
} from '../src/templates.js';
import type { GraphFileV2, RelationshipsFile } from '../src/types.js';

type JsonSchemaNode = {
  type?: string;
  required?: string[];
  properties?: Record<string, JsonSchemaNode>;
  items?: JsonSchemaNode;
  enum?: unknown[];
  const?: unknown;
  minLength?: number;
  format?: string;
};

function schema(fileName: string): JsonSchemaNode {
  const value = schemaTemplates[fileName];
  if (!value || typeof value !== 'object') throw new Error(`missing schema template ${fileName}`);
  return value as JsonSchemaNode;
}

function digestOf(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
}

function collectObjects(value: unknown, into: Set<object> = new Set()): Set<object> {
  if (value && typeof value === 'object' && !into.has(value)) {
    into.add(value);
    for (const nested of Object.values(value as Record<string, unknown>)) collectObjects(nested, into);
  }
  return into;
}

function isDeepFrozen(value: unknown, seen: Set<object> = new Set()): boolean {
  if (!value || typeof value !== 'object' || seen.has(value)) return true;
  seen.add(value);
  if (!Object.isFrozen(value)) return false;
  return Object.values(value as Record<string, unknown>).every((nested) => isDeepFrozen(nested, seen));
}

/** Walks every node of a schema and reports each `required` key that has no property definition. */
function requiredWithoutProperty(node: JsonSchemaNode, path = '$'): string[] {
  const problems: string[] = [];
  for (const key of node.required ?? []) {
    if (!node.properties || !Object.hasOwn(node.properties, key)) problems.push(`${path}.${key}`);
  }
  for (const [key, child] of Object.entries(node.properties ?? {})) {
    problems.push(...requiredWithoutProperty(child, `${path}.${key}`));
  }
  if (node.items) problems.push(...requiredWithoutProperty(node.items, `${path}[]`));
  return problems;
}

describe('canonicalGraphOntologyRelease', () => {
  it('binds the release digest to the SHA-256 of the serialized manifest', () => {
    const { manifest, binding } = canonicalGraphOntologyRelease;
    expect(binding.releaseDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(binding.releaseDigest).toBe(digestOf(manifest));
  });

  it('derives the digest deterministically from the public ontology and relation registry', () => {
    const rebuilt = {
      id: 'brainbase-personal-os',
      version: portableOntology.version,
      ontology: portableOntology,
      relationRegistry: canonicalRelationRegistry
    };
    expect(digestOf(rebuilt)).toBe(canonicalGraphOntologyRelease.binding.releaseDigest);
    expect(digestOf(JSON.parse(JSON.stringify(rebuilt)))).toBe(canonicalGraphOntologyRelease.binding.releaseDigest);
  });

  it('changes the digest when any manifest field changes', () => {
    const manifest = JSON.parse(JSON.stringify(canonicalGraphOntologyRelease.manifest));
    const original = digestOf(manifest);
    expect(digestOf({ ...manifest, version: `${manifest.version}-next` })).not.toBe(original);
    expect(digestOf({ ...manifest, id: 'other-os' })).not.toBe(original);
    expect(digestOf({ ...manifest, relationRegistry: {} })).not.toBe(original);
  });

  it('keeps the binding consistent with the manifest identity', () => {
    const { manifest, binding } = canonicalGraphOntologyRelease;
    expect(Object.keys(binding).sort()).toEqual(['id', 'releaseDigest', 'version']);
    expect(binding.id).toBe('brainbase-personal-os');
    expect(binding.id).toBe(manifest.id);
    expect(binding.version).toBe(manifest.version);
    expect(manifest.version).toBe(portableOntology.version);
    expect(manifest.ontology).toBe(portableOntology);
    expect(manifest.relationRegistry).toBe(canonicalRelationRegistry);
  });

  it('is deeply frozen so the published binding cannot drift at runtime', () => {
    expect(isDeepFrozen(canonicalGraphOntologyRelease)).toBe(true);
    expect(() => {
      (canonicalGraphOntologyRelease.binding as { releaseDigest: string }).releaseDigest = 'sha256:tampered';
    }).toThrow(TypeError);
    expect(canonicalGraphOntologyRelease.binding.releaseDigest).toBe(digestOf(canonicalGraphOntologyRelease.manifest));
  });
});

describe('emptyGraph', () => {
  it('is a version 2 graph with no entities or edges and an empty owner', () => {
    expect(emptyGraph).toEqual({
      version: 2,
      ontology: {
        id: 'brainbase-personal-os',
        version: portableOntology.version,
        releaseDigest: canonicalGraphOntologyRelease.binding.releaseDigest
      },
      owner: {},
      entities: [],
      edges: []
    });
  });

  it('uses the frozen canonical binding as its ontology reference', () => {
    expect(emptyGraph.ontology).toBe(canonicalGraphOntologyRelease.binding);
    expect(Object.isFrozen(emptyGraph.ontology)).toBe(true);
  });

  it('produces fully independent copies when cloned, leaving the template untouched', () => {
    const copy: GraphFileV2 = structuredClone(emptyGraph);
    const templateObjects = collectObjects(emptyGraph);
    for (const object of collectObjects(copy)) expect(templateObjects.has(object)).toBe(false);

    copy.entities.push({ id: 'person-a', type: 'person', name: 'A' });
    copy.edges.push({ id: 'edge-a', fromId: 'person-a', relation: 'related_to', toId: 'person-a' });
    copy.owner = { name: 'Someone' };
    copy.ontology.version = '0.0.0';

    expect(emptyGraph.entities).toEqual([]);
    expect(emptyGraph.edges).toEqual([]);
    expect(emptyGraph.owner).toEqual({});
    expect(emptyGraph.ontology.version).toBe(portableOntology.version);
  });

  it('round-trips through JSON without losing or adding fields', () => {
    expect(JSON.parse(JSON.stringify(emptyGraph))).toEqual(emptyGraph);
  });
});

describe('emptyRelationships', () => {
  it('is a version 1 file with no relationships', () => {
    expect(emptyRelationships).toEqual({ version: 1, relationships: [] });
    expect(Object.keys(emptyRelationships).sort()).toEqual(['relationships', 'version']);
  });

  it('produces independent copies when cloned, leaving the template untouched', () => {
    const copy: RelationshipsFile = structuredClone(emptyRelationships);
    expect(copy).not.toBe(emptyRelationships);
    expect(copy.relationships).not.toBe(emptyRelationships.relationships);

    copy.relationships.push({ id: 'rel-a', person: 'A', context: 'example' });
    expect(emptyRelationships.relationships).toEqual([]);
  });

  it('shares no array or object references with emptyGraph', () => {
    const graphObjects = collectObjects(emptyGraph);
    for (const object of collectObjects(emptyRelationships)) expect(graphObjects.has(object)).toBe(false);
  });
});

describe('schemaTemplates', () => {
  const expectedFiles = [
    'decisions.schema.json',
    'graph.schema.json',
    'personal-kg.schema.json',
    'relationships.schema.json'
  ];

  it('publishes exactly the four schema files as JSON-serializable objects', () => {
    expect(Object.keys(schemaTemplates).sort()).toEqual(expectedFiles);
    for (const fileName of expectedFiles) {
      const node = schema(fileName);
      expect(node.type).toBe('object');
      expect(JSON.parse(JSON.stringify(node))).toEqual(node);
    }
  });

  it('defines a property for every required key at every nesting level', () => {
    for (const fileName of expectedFiles) {
      expect(requiredWithoutProperty(schema(fileName)), fileName).toEqual([]);
    }
  });

  it('has no duplicate required keys or enum values', () => {
    const visit = (node: JsonSchemaNode, path: string) => {
      if (node.required) expect(new Set(node.required).size, `${path}.required`).toBe(node.required.length);
      if (node.enum) expect(new Set(node.enum).size, `${path}.enum`).toBe(node.enum.length);
      for (const [key, child] of Object.entries(node.properties ?? {})) visit(child, `${path}.${key}`);
      if (node.items) visit(node.items, `${path}[]`);
    };
    for (const fileName of expectedFiles) visit(schema(fileName), fileName);
  });

  it('accepts the empty graph against the graph schema top level', () => {
    const graphSchema = schema('graph.schema.json');
    for (const key of graphSchema.required ?? []) expect(Object.hasOwn(emptyGraph, key), key).toBe(true);
    expect(graphSchema.properties?.version?.const).toBe(emptyGraph.version);

    const ontologySchema = graphSchema.properties?.ontology;
    for (const key of ontologySchema?.required ?? []) expect(Object.hasOwn(emptyGraph.ontology, key), key).toBe(true);
    expect(ontologySchema?.properties?.id?.const).toBe(canonicalGraphOntologyRelease.binding.id);
    expect(canonicalGraphOntologyRelease.binding.version.length).toBeGreaterThanOrEqual(
      ontologySchema?.properties?.version?.minLength ?? 0
    );
  });

  it('accepts the empty relationships file against the relationships schema top level', () => {
    const relationshipsSchema = schema('relationships.schema.json');
    for (const key of relationshipsSchema.required ?? []) expect(Object.hasOwn(emptyRelationships, key), key).toBe(true);
    expect(relationshipsSchema.properties?.version?.const).toBe(emptyRelationships.version);
  });

  it('lists exactly the canonical relation registry in the graph edge relation enum', () => {
    const relationEnum = schema('graph.schema.json').properties?.edges?.items?.properties?.relation?.enum;
    expect([...(relationEnum ?? [])].sort()).toEqual(Object.keys(canonicalRelationRegistry).sort());
  });

  it('restricts graph entity types to the canonical entity kinds', () => {
    const typeEnum = schema('graph.schema.json').properties?.entities?.items?.properties?.type?.enum;
    expect([...(typeEnum ?? [])].sort()).toEqual(['decision', 'org', 'person', 'project']);
  });

  it('requires non-empty identifiers wherever an id is required', () => {
    const visit = (node: JsonSchemaNode, path: string) => {
      if (node.required?.includes('id')) {
        const idSchema = node.properties?.id;
        const constrained = idSchema?.const !== undefined || (idSchema?.minLength ?? 0) >= 1;
        expect(constrained, `${path}.id`).toBe(true);
      }
      for (const [key, child] of Object.entries(node.properties ?? {})) visit(child, `${path}.${key}`);
      if (node.items) visit(node.items, `${path}[]`);
    };
    for (const fileName of expectedFiles) visit(schema(fileName), fileName);
  });

  it('marks timestamp fields that carry a format as date-time', () => {
    const graphEdge = schema('graph.schema.json').properties?.edges?.items?.properties;
    expect(graphEdge?.validFrom?.format).toBe('date-time');
    expect(graphEdge?.validTo?.format).toBe('date-time');
    expect(schema('decisions.schema.json').properties?.effectiveAt?.format).toBe('date-time');
  });
});
