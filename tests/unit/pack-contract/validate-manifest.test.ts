import { describe, expect, it } from 'vitest';
import {
  findForbiddenClaims,
  isBillingKey,
  isSemVer,
  isSemVerRange,
  validatePackManifestV1,
  type PackContractIssue,
} from '../../../packages/pack-contract/src/index.js';
import { mutable, validManifest } from './fixtures.js';

function codes(input: unknown): string[] {
  const result = validatePackManifestV1(input);
  return result.ok ? [] : result.errors.map((error: PackContractIssue) => error.code);
}

function errorsOf(input: unknown): PackContractIssue[] {
  const result = validatePackManifestV1(input);
  return result.ok ? [] : result.errors;
}

describe('validatePackManifestV1: valid manifests', () => {
  it('accepts a complete manifest and returns it unchanged', () => {
    const manifest = validManifest();
    const result = validatePackManifestV1(manifest);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual(validManifest());
  });

  it('accepts optional fields when they are well-formed', () => {
    const manifest = mutable();
    manifest.eval_gate.non_clinical_integration_only = true;
    manifest.modules[0].optional_adapters[0].app_slot_mount = { slot_id: 'side', embed_path: '/embed' };
    manifest.company_questions[0].ai_draft_hint_ja = '正式名称でなくて構いません。';
    manifest.ontology.seeds[0].ai_auto_promotion_allowed = false;
    expect(validatePackManifestV1(manifest).ok).toBe(true);
  });
});

describe('validatePackManifestV1: shape, ids, and versions', () => {
  it('rejects non-objects', () => {
    expect(codes(null)).toEqual(['ERR_NOT_OBJECT']);
    expect(codes([])).toEqual(['ERR_NOT_OBJECT']);
    expect(codes('pack')).toEqual(['ERR_NOT_OBJECT']);
  });

  it('rejects a wrong schema version', () => {
    const manifest = mutable();
    manifest.schema_version = 'pack_manifest.v2';
    expect(codes(manifest)).toContain('ERR_SCHEMA_VERSION');
  });

  it('reports every missing required field', () => {
    const manifest = mutable();
    delete manifest.pack_id;
    delete manifest.eval_gate;
    delete manifest.ontology.seeds;
    const errors = errorsOf(manifest);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'ERR_REQUIRED_FIELD', path: '/pack_id' }),
        expect.objectContaining({ code: 'ERR_REQUIRED_FIELD', path: '/eval_gate' }),
        expect.objectContaining({ code: 'ERR_REQUIRED_FIELD', path: '/ontology/seeds' }),
      ]),
    );
  });

  it('rejects unknown top-level fields', () => {
    const manifest = mutable();
    manifest.install_script = 'run.sh';
    expect(errorsOf(manifest)).toContainEqual(expect.objectContaining({ code: 'ERR_UNKNOWN_FIELD', path: '/install_script' }));
  });

  it.each([
    ['pack_id', 'lodging'],
    ['pack_id', 'pack:Lodging'],
    ['pack_id', 'pack:'],
  ])('rejects malformed %s %s', (field, value) => {
    const manifest = mutable();
    manifest[field] = value;
    expect(codes(manifest)).toContain('ERR_INVALID_ID');
  });

  it('rejects entity type keys outside the pack namespace', () => {
    const manifest = mutable();
    manifest.ontology.entity_types[0].type_key = 'pack:other:room';
    expect(errorsOf(manifest)).toContainEqual(expect.objectContaining({ code: 'ERR_INVALID_ID', path: '/ontology/entity_types/0/type_key' }));
  });

  it('rejects module ids that do not belong to the pack', () => {
    const manifest = mutable();
    manifest.modules[0].module_id = 'other:housekeeping';
    manifest.display_roles[0].priority_module_ids = ['other:housekeeping'];
    manifest.bot_templates[0].module_id = 'other:housekeeping';
    expect(codes(manifest)).toContain('ERR_INVALID_ID');
  });

  it('rejects unknown component, adapter, guard, environment, and AI route ids', () => {
    const manifest = mutable();
    manifest.modules[0].required_components[0].component_id = 'billing-core-x';
    manifest.modules[0].optional_adapters[0].adapter_id = 'room-board';
    manifest.data_boundary.guard_ids = ['no-pii'];
    manifest.data_boundary.ai_route_allowlist_by_env = { laptop: 'ai_route:unson_standard_paid_only', customer_prod: 'ai_route:any' };
    const errors = errorsOf(manifest);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: '/modules/0/required_components/0/component_id', code: 'ERR_INVALID_VALUE' }),
        expect.objectContaining({ path: '/modules/0/optional_adapters/0/adapter_id', code: 'ERR_INVALID_ID' }),
        expect.objectContaining({ path: '/data_boundary/guard_ids/0', code: 'ERR_INVALID_ID' }),
        expect.objectContaining({ path: '/data_boundary/ai_route_allowlist_by_env/laptop', code: 'ERR_INVALID_VALUE' }),
        expect.objectContaining({ path: '/data_boundary/ai_route_allowlist_by_env/customer_prod', code: 'ERR_INVALID_VALUE' }),
      ]),
    );
  });

  it('rejects duplicate ids and dangling module references', () => {
    const manifest = mutable();
    manifest.modules[1].module_id = manifest.modules[0].module_id;
    manifest.display_roles[0].priority_module_ids = ['example-lodging:missing'];
    manifest.company_questions[0].question_id = 'room-count';
    const result = codes(manifest);
    expect(result).toContain('ERR_DUPLICATE_ID');
    expect(result).toContain('ERR_UNKNOWN_REFERENCE');
  });

  it('rejects a non-SemVer version and a malformed core range', () => {
    const manifest = mutable();
    manifest.version = 'v1.2';
    manifest.core_range = 'latest';
    const result = codes(manifest);
    expect(result).toContain('ERR_INVALID_SEMVER');
    expect(result).toContain('ERR_INVALID_SEMVER_RANGE');
  });

  it('checks SemVer versions and ranges', () => {
    expect(isSemVer('1.0.0')).toBe(true);
    expect(isSemVer('1.0.0-rc.1+build.5')).toBe(true);
    expect(isSemVer('01.0.0')).toBe(false);
    expect(isSemVer('1.0')).toBe(false);
    expect(isSemVerRange('^1.2.0')).toBe(true);
    expect(isSemVerRange('>=1.0.0 <2.0.0 || 3.x')).toBe(true);
    expect(isSemVerRange('1.0.0 - 1.4.0')).toBe(true);
    expect(isSemVerRange('*')).toBe(true);
    expect(isSemVerRange('')).toBe(false);
    expect(isSemVerRange('>= one')).toBe(false);
  });

  it('rejects allowed tiers that are also blocked, and tiers that can never be allowed', () => {
    const manifest = mutable();
    manifest.data_boundary.allowed_tiers = ['internal', 'pii', 'H2', 'unknown'];
    manifest.data_boundary.blocked_tiers = ['pii'];
    const result = codes(manifest);
    expect(result).toContain('ERR_TIER_CONFLICT');
    expect(result.filter((code) => code === 'ERR_TIER_NOT_ALLOWABLE')).toHaveLength(2);
  });

  it('rejects an unapproved module that is enabled on install', () => {
    const manifest = mutable();
    manifest.modules[1].default_enabled_on_install = true;
    expect(codes(manifest)).toContain('ERR_MODULE_UNAPPROVED_DEFAULT_ON');
  });

  it('rejects display roles that reuse authorization role names', () => {
    const manifest = mutable();
    manifest.display_roles[0].role_key = 'gm';
    expect(codes(manifest)).toContain('ERR_INVALID_ID');
  });
});

describe('validatePackManifestV1: D-114 billing fields', () => {
  it.each([
    'price',
    'pricing',
    'billing',
    'seat',
    'seats',
    'plan_price',
    'monthly_fee',
    'unit_price',
    'cost_per_seat',
    'subscription_plan',
    'pricePerSeat',
    'invoice_email',
  ])('rejects "%s" at the top level', (key) => {
    const manifest = mutable();
    manifest[key] = 1000;
    expect(errorsOf(manifest)).toContainEqual(expect.objectContaining({ code: 'ERR_D114_BILLING_FIELD', path: `/${key}` }));
  });

  it('rejects billing keys nested anywhere in the manifest', () => {
    const manifest = mutable();
    manifest.modules[0].required_components[0].seat_limit = 5;
    manifest.data_boundary.ai_route_allowlist_by_env.billing = 'ai_route:unson_standard_paid_only';
    manifest.ontology.seeds[0].pricing = { monthly: 1 };
    const errors = errorsOf(manifest).filter((error) => error.code === 'ERR_D114_BILLING_FIELD');
    expect(errors.map((error) => error.path).sort()).toEqual([
      '/data_boundary/ai_route_allowlist_by_env/billing',
      '/modules/0/required_components/0/seat_limit',
      '/ontology/seeds/0/pricing',
    ]);
  });

  it('does not flag ordinary words that merely contain the letters', () => {
    expect(isBillingKey('seating_chart')).toBe(false);
    expect(isBillingKey('research_notes')).toBe(false);
    expect(isBillingKey('feedback')).toBe(false);
    expect(isBillingKey('cost_per_seat')).toBe(true);
    expect(isBillingKey('monthlyFee')).toBe(true);
  });
});

describe('validatePackManifestV1: overclaims and the limitation notice', () => {
  it('rejects an empty limitation notice', () => {
    const manifest = mutable();
    manifest.data_boundary.limitation_notice_ja = '   ';
    expect(codes(manifest)).toContain('ERR_EMPTY_LIMITATION_NOTICE');
  });

  it('rejects a missing limitation notice', () => {
    const manifest = mutable();
    delete manifest.data_boundary.limitation_notice_ja;
    expect(errorsOf(manifest)).toContainEqual(expect.objectContaining({ code: 'ERR_REQUIRED_FIELD', path: '/data_boundary/limitation_notice_ja' }));
  });

  it.each(['個人情報の漏洩を完全に防ぐ仕組みです。', '誤送信を１００％防ぐ。', '絶対安全な運用です。', '漏洩ゼロを保証します。', '完全に 防ぐ'])(
    'rejects the overclaim in the limitation notice: %s',
    (text) => {
      const manifest = mutable();
      manifest.data_boundary.limitation_notice_ja = text;
      expect(errorsOf(manifest)).toContainEqual(expect.objectContaining({ code: 'ERR_FORBIDDEN_CLAIM', path: '/data_boundary/limitation_notice_ja' }));
    },
  );

  it('rejects overclaims in other Japanese descriptions', () => {
    const manifest = mutable();
    manifest.summary_ja = '情報漏洩を完全に防止します。';
    manifest.modules[0].required_components[0].label_overrides_ja.manual = '絶対安全な手順書';
    const paths = errorsOf(manifest)
      .filter((error) => error.code === 'ERR_FORBIDDEN_CLAIM')
      .map((error) => error.path);
    expect(paths).toEqual(expect.arrayContaining(['/summary_ja', '/modules/0/required_components/0/label_overrides_ja/manual']));
  });

  it('finds phrases after NFKC normalization', () => {
    expect(findForbiddenClaims('１００％ 防ぐ')).toEqual(['100%防ぐ']);
    expect(findForbiddenClaims('検査には限界があります。')).toEqual([]);
  });
});

describe('validatePackManifestV1: seed promotion', () => {
  it('rejects seeds that are not candidates', () => {
    const manifest = mutable();
    manifest.ontology.seeds[0].initial_proposal_status = 'adopted';
    expect(errorsOf(manifest)).toContainEqual(
      expect.objectContaining({ code: 'ERR_SEED_PROMOTION_FORBIDDEN', path: '/ontology/seeds/0/initial_proposal_status' }),
    );
  });

  it('rejects seeds that skip human approval', () => {
    const manifest = mutable();
    manifest.ontology.seeds[0].requires_human_approval = false;
    expect(errorsOf(manifest)).toContainEqual(
      expect.objectContaining({ code: 'ERR_SEED_PROMOTION_FORBIDDEN', path: '/ontology/seeds/0/requires_human_approval' }),
    );
    const missing = mutable();
    delete missing.ontology.seeds[0].requires_human_approval;
    expect(codes(missing)).toContain('ERR_SEED_PROMOTION_FORBIDDEN');
  });

  it.each(['aiAutoPromotionAllowed', 'ai_auto_promotion_allowed'])('rejects %s: true on a seed or anywhere else', (key) => {
    const onSeed = mutable();
    onSeed.ontology.seeds[0][key] = true;
    expect(errorsOf(onSeed)).toContainEqual(expect.objectContaining({ code: 'ERR_SEED_PROMOTION_FORBIDDEN', path: `/ontology/seeds/0/${key}` }));

    const elsewhere = mutable();
    elsewhere.modules[0][key] = 'yes';
    expect(codes(elsewhere)).toContain('ERR_SEED_PROMOTION_FORBIDDEN');
  });
});

describe('validatePackManifestV1: D-50 question owners', () => {
  it.each(['member', 'admin', 'clinic_director', undefined])('rejects company question owner %s', (role) => {
    const manifest = mutable();
    if (role === undefined) delete manifest.company_questions[0].owner_role;
    else manifest.company_questions[0].owner_role = role;
    const result = codes(manifest);
    expect(result.some((code) => code === 'ERR_FORBIDDEN_QUESTION_OWNER' || code === 'ERR_REQUIRED_FIELD')).toBe(true);
  });

  it('rejects a module question owned by member', () => {
    const manifest = mutable();
    manifest.modules[0].module_questions[0].owner_role = 'member';
    expect(errorsOf(manifest)).toContainEqual(
      expect.objectContaining({ code: 'ERR_FORBIDDEN_QUESTION_OWNER', path: '/modules/0/module_questions/0/owner_role' }),
    );
  });

  it('accepts ceo and gm owners', () => {
    const manifest = mutable();
    manifest.company_questions[0].owner_role = 'gm';
    manifest.modules[0].module_questions[0].owner_role = 'ceo';
    expect(validatePackManifestV1(manifest).ok).toBe(true);
  });
});
