// Moved from brainbase-unson server/services/ontology-release-trust.js without changing behavior.
// Only type annotations were added; values stay open JSON objects as in the original.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import {
    canonicalJson,
    publicationReceiptContractErrors,
    sha256,
    verifyPublicationReceipt
} from './ontology-publication.js';

const SHA256_DIGEST = /^[a-f0-9]{64}$/;
const RECEIPT_FIELDS = ['receipt_path', 'receipt_digest_algorithm', 'receipt_digest'];

export function hasReceiptMetadata(entry: any = {}) {
    return RECEIPT_FIELDS.some((field: any) => Object.prototype.hasOwnProperty.call(entry, field));
}

export function hasCompleteReceiptMetadata(entry: any = {}) {
    return typeof entry.receipt_path === 'string'
        && entry.receipt_path.trim().length > 0
        && entry.receipt_digest_algorithm === 'sha256'
        && typeof entry.receipt_digest === 'string'
        && SHA256_DIGEST.test(entry.receipt_digest);
}

function invalid(reason: any, details: any = {}) {
    return { verified: false, reason, details };
}

function isContained(parent: any, child: any) {
    const relative = path.relative(parent, child);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export function loadTrustedPublicKeys(configDir: any) {
    const trustStorePath = path.join(configDir, 'trusted-public-keys.json');
    if (!existsSync(trustStorePath)) return {};

    const trustStore = JSON.parse(readFileSync(trustStorePath, 'utf8'));
    if (trustStore.schema_version !== '1.0.0'
        || !trustStore.keys
        || Array.isArray(trustStore.keys)
        || typeof trustStore.keys !== 'object') {
        throw new Error('Ontology trusted public keys must use the 1.0.0 key map schema');
    }
    for (const [keyId, key] of Object.entries<any>(trustStore.keys)) {
        if (!keyId
            || key?.algorithm !== 'ed25519'
            || typeof key.public_key_pem !== 'string'
            || !key.public_key_pem.includes('-----BEGIN PUBLIC KEY-----')) {
            throw new Error(`Invalid ontology trusted public key: ${keyId || '<empty>'}`);
        }
    }
    return trustStore.keys;
}

export function verifyPublishedReceipt({
    configDir,
    entry = {},
    manifest,
    publicKeyPem = '',
    trustedPublicKeys = {}
}: any): any {
    if (!hasCompleteReceiptMetadata(entry)) {
        return invalid(hasReceiptMetadata(entry) ? 'incomplete_metadata' : 'missing_metadata');
    }

    const publicationsDir = path.resolve(configDir, 'publications');
    const receiptPath = path.resolve(configDir, entry.receipt_path);
    if (!isContained(publicationsDir, receiptPath)) {
        return invalid('path_escape');
    }

    let realPublicationsDir;
    let realReceiptPath;
    let receiptBytes;
    try {
        realPublicationsDir = realpathSync(publicationsDir);
        realReceiptPath = realpathSync(receiptPath);
        if (!isContained(realPublicationsDir, realReceiptPath) || !statSync(realReceiptPath).isFile()) {
            return invalid('path_escape_or_not_file');
        }
        receiptBytes = readFileSync(realReceiptPath);
    } catch {
        return invalid('receipt_unavailable');
    }

    const actualDigest = sha256(receiptBytes);
    if (actualDigest !== entry.receipt_digest) {
        return invalid('digest_mismatch', { expected: entry.receipt_digest, actual: actualDigest });
    }

    let receipt;
    try {
        receipt = JSON.parse(receiptBytes.toString('utf8'));
    } catch {
        return invalid('invalid_json');
    }
    const contractErrors = publicationReceiptContractErrors(receipt);
    if (contractErrors.length) {
        return invalid('contract_mismatch', { fields: contractErrors });
    }
    const trustedPublicKeyPem = publicKeyPem || trustedPublicKeys[receipt.key_id]?.public_key_pem || '';
    if (!trustedPublicKeyPem) {
        return invalid('public_key_unavailable');
    }
    try {
        if (!verifyPublicationReceipt(receipt, trustedPublicKeyPem)) {
            return invalid('signature_invalid');
        }
    } catch {
        return invalid('signature_invalid');
    }

    const governance = manifest?.governance || {};
    const expectedBindings = {
        release_version: entry.version,
        release_digest: entry.content_digest,
        source_commit_sha: entry.source_commit_sha,
        decision_id: governance.decision_id,
        scope_entity_id: governance.scope_entity_id,
        proposer_entity_id: governance.proposer_entity_id,
        decider_entity_id: governance.decider_entity_id,
        applier_entity_id: governance.applier_entity_id,
        actor_entity_id: governance.applier_entity_id
    };
    const mismatches = Object.entries<any>(expectedBindings)
        .filter(([key, value]: any) => !value || receipt.payload?.[key] !== value)
        .map(([key]: any) => key);
    const manifestImpactScope = canonicalJson(manifest?.impact_scope);
    if (canonicalJson(receipt.payload?.impact_scope) !== manifestImpactScope
        || (entry.impact_scope && canonicalJson(entry.impact_scope) !== manifestImpactScope)) {
        mismatches.push('impact_scope');
    }
    if (mismatches.length) {
        return invalid('binding_mismatch', { fields: mismatches });
    }
    return { verified: true, receipt, receipt_path: realReceiptPath, receipt_digest: actualDigest };
}

export const ROLLBACK_ALLOWED_FILES = Object.freeze([
    'config/ontology/index.json',
    'config/ontology/brainbase-ontology.v1.json'
]);

const ROLLBACK_BINDING_FIELDS = [
    'version', 'path', 'content_digest', 'receipt_path', 'receipt_digest', 'source_commit_sha', 'impact_scope'
];

function rollbackFail(message: string): never {
    throw new Error(`rollback rejected: ${message}`);
}

function parseJsonBytes(bytes: any, label: string): any {
    try {
        return JSON.parse(Buffer.from(bytes).toString('utf8'));
    } catch {
        return rollbackFail(`${label} is not valid JSON`);
    }
}

function entryMap(index: any, label: string): Map<string, any> {
    if (!Array.isArray(index?.releases)) rollbackFail(`${label} index has no releases list`);
    const map = new Map<string, any>();
    for (const entry of index.releases) {
        // First entry wins, matching OntologyRegistry.resolve; any duplicate version is ambiguous and rejected.
        if (map.has(entry?.version)) rollbackFail(`${label} index has duplicate release version: ${entry?.version}`);
        map.set(entry?.version, entry);
    }
    return map;
}

function bytesEqual(left: any, right: any): boolean {
    return Buffer.isBuffer(left) && Buffer.isBuffer(right) && left.equals(right);
}

/**
 * Pure decision for a pull request that returns `current` to the immediately preceding published release.
 * All repository reads are passed in by the caller. Returns `{ rollback: false, reason }` when the change is
 * not a rollback candidate, `{ rollback: true, ... }` when every condition holds, and throws on any violation.
 *
 * Inputs: baseIndex/headIndex (parsed index.json), changedFiles (paths touched in the whole range),
 * readBaseBytes/readHeadBytes(relativePath) -> Buffer (paths relative to config/ontology/ unless prefixed
 * with config/), trustedPublicKeys (key map), publicKeyPem (optional injected key).
 */
export function evaluatePreviousReleaseRollback({
    baseIndex,
    headIndex,
    changedFiles,
    readBaseBytes,
    readHeadBytes,
    publicKeyPem = '',
    trustedPublicKeys = {}
}: any): any {
    const fromVersion = baseIndex?.current;
    const toVersion = headIndex?.current;
    if (!fromVersion || !toVersion || fromVersion === toVersion) {
        return { rollback: false, reason: 'current did not move between two published releases' };
    }
    const baseEntries = entryMap(baseIndex, 'base');
    const headEntries = entryMap(headIndex, 'head');
    const baseFrom = baseEntries.get(fromVersion);
    const baseTo = baseEntries.get(toVersion);
    if (!hasCompleteReceiptMetadata(baseTo)) {
        // A normal publication introduces the receipt for the newly active release in the same change.
        // If the target gains no receipt here, the change is an activation of an unsigned release: reject.
        const headTo = headEntries.get(toVersion);
        if (baseTo && headTo && !hasCompleteReceiptMetadata(headTo)) {
            rollbackFail(`target has no signed publication: ${toVersion}`);
        }
        return { rollback: false, reason: 'target is not a previously published release' };
    }
    if (!baseFrom || !hasCompleteReceiptMetadata(baseFrom) || baseFrom.status !== 'active') {
        rollbackFail(`source must be the active published release: ${fromVersion}`);
    }
    if (baseTo.status !== 'retired') rollbackFail(`target must be a retired published release: ${toVersion}`);

    const at = (p: string) => (p.startsWith('config/') ? p : `config/ontology/${p}`);
    const fromRelease = parseJsonBytes(readBaseBytes(at(baseFrom.path)), `source release ${fromVersion}`);
    const declared = [fromRelease?.rollback?.target_version, fromRelease?.rollback?.previous_version, fromRelease?.previous_version]
        .filter((value: any) => value !== undefined && value !== null);
    if (!declared.length) rollbackFail(`source release declares no rollback target: ${fromVersion}`);
    if (declared.some((value: any) => value !== toVersion)) {
        rollbackFail(`target is not the declared previous release: ${toVersion}`);
    }

    if (baseEntries.size !== headEntries.size) rollbackFail('must not add or remove releases');
    for (const [version, baseEntry] of baseEntries) {
        const headEntry = headEntries.get(version);
        if (!headEntry) rollbackFail(`release disappeared: ${version}`);
        let expectedStatus = baseEntry.status;
        if (version === fromVersion) expectedStatus = 'retired';
        if (version === toVersion) expectedStatus = 'active';
        if (headEntry.status !== expectedStatus) {
            rollbackFail(`status changed outside the allowed lifecycle transition: ${version}`);
        }
        if (hasCompleteReceiptMetadata(baseEntry)) {
            for (const field of ROLLBACK_BINDING_FIELDS) {
                if (canonicalJson(baseEntry[field]) !== canonicalJson(headEntry[field])) {
                    rollbackFail(`publication binding changed: ${version}.${field}`);
                }
            }
        }
        if (canonicalJson({ ...baseEntry, status: expectedStatus }) !== canonicalJson(headEntry)) {
            rollbackFail(`release entry changed outside the allowed lifecycle transition: ${version}`);
        }
    }
    const strip = ({ current, releases, ...rest }: any) => canonicalJson(rest);
    if (strip(baseIndex) !== strip(headIndex)) rollbackFail('index fields other than current and lifecycle changed');

    const touched = [...new Set<string>((changedFiles || []).filter(Boolean))];
    if (!touched.length || touched.some((file) => !ROLLBACK_ALLOWED_FILES.includes(file))) {
        rollbackFail('changed files outside the index and compatibility view');
    }
    for (const entry of baseEntries.values()) {
        if (!hasCompleteReceiptMetadata(entry)) continue;
        for (const relativePath of [at(entry.path), at(entry.receipt_path)]) {
            if (!bytesEqual(readBaseBytes(relativePath), readHeadBytes(relativePath))) {
                rollbackFail(`published object mutated: ${relativePath}`);
            }
        }
    }

    const releaseBytes = readHeadBytes(at(baseTo.path));
    if (!Buffer.isBuffer(releaseBytes) || sha256(releaseBytes) !== baseTo.content_digest) {
        rollbackFail(`target release digest mismatch: ${toVersion}`);
    }
    if (!bytesEqual(readHeadBytes('config/ontology/brainbase-ontology.v1.json'), releaseBytes)) {
        rollbackFail('compatibility view does not match the target release');
    }
    const receiptBytes = readHeadBytes(at(baseTo.receipt_path));
    if (!Buffer.isBuffer(receiptBytes) || sha256(receiptBytes) !== baseTo.receipt_digest) {
        rollbackFail(`target receipt digest mismatch: ${toVersion}`);
    }
    const receipt = parseJsonBytes(receiptBytes, `target receipt ${toVersion}`);
    const release = parseJsonBytes(releaseBytes, `target release ${toVersion}`);
    const contractErrors = publicationReceiptContractErrors(receipt);
    if (contractErrors.length) rollbackFail(`target receipt contract mismatch: ${contractErrors.join(', ')}`);
    if (receipt.payload.source_commit_sha !== baseTo.source_commit_sha
        || receipt.payload.release_version !== baseTo.version
        || receipt.payload.release_digest !== baseTo.content_digest) {
        rollbackFail(`target receipt binding mismatch: ${toVersion}`);
    }
    const governance = release?.governance || {};
    const expected: any = {
        decision_id: governance.decision_id,
        scope_entity_id: governance.scope_entity_id,
        proposer_entity_id: governance.proposer_entity_id,
        decider_entity_id: governance.decider_entity_id,
        applier_entity_id: governance.applier_entity_id,
        actor_entity_id: governance.applier_entity_id
    };
    const mismatched = Object.entries(expected)
        .filter(([key, value]: any) => !value || receipt.payload[key] !== value)
        .map(([key]) => key);
    if (canonicalJson(receipt.payload.impact_scope) !== canonicalJson(release?.impact_scope)) mismatched.push('impact_scope');
    if (mismatched.length) rollbackFail(`target receipt governance mismatch: ${mismatched.join(', ')}`);
    const pem = publicKeyPem || trustedPublicKeys?.[receipt.key_id]?.public_key_pem || '';
    if (!pem) rollbackFail(`target trusted public key is unavailable: ${receipt.key_id}`);
    let signatureOk = false;
    try {
        signatureOk = verifyPublicationReceipt(receipt, pem) === true;
    } catch {
        signatureOk = false;
    }
    if (!signatureOk) rollbackFail(`target receipt signature is invalid: ${toVersion}`);
    return { rollback: true, base_current: fromVersion, head_current: toVersion };
}
