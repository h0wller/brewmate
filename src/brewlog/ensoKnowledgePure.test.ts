import { describe, expect, it } from 'vitest';
import rawRegistry from '../../experiments/enso-knowledge/registry.json';
import { fixtures, fixtureReport } from '../../experiments/enso-knowledge/fixtureParity';
import { evaluateSyntheticKnowledgeFixture, validateKnowledgeRegistry, evidenceForKnowledgeRule, evidenceForContextClaim } from '../../experiments/enso-knowledge/knowledgeCore';
import { evaluateEnsoKnowledge, type KnowledgeRequest } from './ensoKnowledgePure';
const clone = () => structuredClone(rawRegistry);
const ready = fixtures.cases.find(c => c.name === 'known-comparable-worse')!;
const comp = structuredClone(ready.input), adapter = structuredClone(ready.trustedAdapter!);
const water = fixtures.cases.find(c => c.name === 'v60-water-test')!.input;
const without = (rule: ReturnType<typeof clone>['rules'][number], field: string) => { for (let i = rule.when.length - 1; i >= 0; i--)
    if (rule.when[i].field === field)
        rule.when.splice(i, 1); };
describe('Canonical R0.2 fixture parity', () => {
    it.each(fixtures.cases)('$name', item => { const { message: _message, ...result } = evaluateSyntheticKnowledgeFixture(item.input, item.trustedAdapter); expect(result).toEqual(item.expect); });
    it.each(fixtures.invalidCases)('reject $name', item => expect(() => evaluateSyntheticKnowledgeFixture(item.input, item.trustedAdapter)).toThrow(item.expectError));
});
describe('Negative contracts and deterministic immutability', () => {
    it('rejects duplicate rule IDs, raw text including duplicate keys, and inherited input', () => {
        const r = clone();
        r.rules[1].id = r.rules[0].id;
        expect(() => validateKnowledgeRegistry(r)).toThrow('duplicate/invalid rule ID');
        expect(() => evaluateSyntheticKnowledgeFixture('{"task":"goal","goal":"unknown","goal":"less_strength"}')).toThrow('expected object');
        expect(() => evaluateSyntheticKnowledgeFixture(Object.create({ task: 'goal' }))).toThrow('expected object');
    });
    it('rejects unsupported version', () => { for (const version of [1, 2, 4]) {
        const r = clone();
        r.schemaVersion = version;
        expect(() => validateKnowledgeRegistry(r)).toThrow('unsupported registry version');
    } });
    it('rejects W05 without each essential gate', () => { rawRegistry.rules.find(r => r.id === 'EK-W05')!.when.forEach((_, i) => { const r = clone(); r.rules.find(q => q.id === 'EK-W05')!.when.splice(i, 1); expect(() => validateKnowledgeRegistry(r)).toThrow(/trial guard|comparable units/); }); });
    it('rejects W05 outside V60', () => { const r = clone(); r.rules.find(q => q.id === 'EK-W05')!.methods.push('moccamaster'); expect(() => validateKnowledgeRegistry(r)).toThrow('water trial scope'); });
    it('rejects any save action', () => { const r = clone(); r.rules[0].allowed.action = 'save_recipe'; expect(() => validateKnowledgeRegistry(r)).toThrow('bad action'); });
    it('evaluates deterministically without mutating fixture or registry', () => { const r = clone(), f = structuredClone(fixtures); expect(fixtureReport()).toEqual(fixtureReport()); expect(rawRegistry).toEqual(r); expect(fixtures).toEqual(f); });
    it('distinguishes absence, skip and unknown', () => { const a = evaluateSyntheticKnowledgeFixture({ ...comp, verdict: undefined }, adapter), s = evaluateSyntheticKnowledgeFixture({ ...comp, verdict: 'skip' }, adapter), u = evaluateSyntheticKnowledgeFixture({ ...comp, verdict: 'unknown' }, adapter); expect(a.action).toBe('ask_verdict'); expect(a).not.toHaveProperty('reportedVerdict'); expect(s.action).toBe('silence'); expect(s.message).toBeNull(); expect(s).not.toHaveProperty('reportedVerdict'); expect(u.reportedVerdict).toBe('unknown'); });
    it('concrete four distinct reports have no variable', () => { const out = ['better', 'worse', 'same', 'unknown'].map(verdict => evaluateSyntheticKnowledgeFixture({ ...comp, verdict }, adapter)); expect(new Set(out.map(r => r.message)).size).toBe(4); expect(out.every(r => r.action === 'describe_user_verdict' && r.variable === null)).toBe(true); });
    it('rejects removed compare gates', () => { for (const id of ['EK-C02', 'EK-C03'])
        for (const field of ['comparisonGate', 'verdict']) {
            const r = clone();
            without(r.rules.find(q => q.id === id)!, field);
            expect(() => validateKnowledgeRegistry(r)).toThrow(/comparison gate|verdict gate/);
        } });
    it('rejects removed equipment gates', () => { for (const id of ['EK-W01', 'EK-W01U'])
        for (const field of ['waterRequestKind', 'equipment']) {
            const r = clone();
            without(r.rules.find(q => q.id === id)!, field);
            expect(() => validateKnowledgeRegistry(r)).toThrow('prospective/compatibility guard');
        } });
    it('raw label cannot supply trust; synthetic mismatch abstains', () => {
        expect(evaluateSyntheticKnowledgeFixture(comp).action).toBe('abstain_comparison');
        for (const key of ['comparisonGate', 'trustedAdapter'])
            expect(() => evaluateSyntheticKnowledgeFixture({ ...comp, [key]: 'verified' })).toThrow('unknown input field');
        expect(evaluateSyntheticKnowledgeFixture(comp, adapter).reportedVerdict).toBe('worse');
        const variants = [{ ...adapter, sourceMethod: 'hario-switch' }, { ...adapter, childMethod: 'hario-switch' }, { ...adapter, sourceGoal: 'less_strength' }, { ...adapter, childGoal: 'less_strength' }, { ...adapter, actualComparable: false }, { ...adapter, status: 'stale' }, { ...adapter, sourceAnchor: { ...adapter.sourceAnchor, startedAt: '2026-01-01T22:00:00Z' } }, { ...adapter, childAnchor: { ...adapter.childAnchor, startedAt: '2026-01-01T22:00:00Z' } }];
        for (const v of variants)
            expect(evaluateSyntheticKnowledgeFixture(comp, v).action).toBe('abstain_comparison');
    });
    it('silence has no message or variable', () => { for (const x of [{ task: 'goal', goal: 'less_strength' }, { task: 'goal', goal: 'pleasant_acidity' }, { task: 'descriptor', descriptorOrigin: 'user_report' }, { task: 'compare', comparisonOptIn: 'skip' }])
        expect(evaluateSyntheticKnowledgeFixture(x)).toMatchObject({ action: 'silence', message: null, variable: null }); });
});
describe('Unprojected runtime is fail-closed', () => {
    it('educational and goal rules work in offline subset', () => { expect(evaluateEnsoKnowledge({ task: 'goal', goal: 'soft_ambiguous' })).toMatchObject({ kind: 'decision', decision: { ruleId: 'EK-G01', action: 'clarify_goal', variable: null } }); expect(evaluateEnsoKnowledge({ task: 'goal', goal: 'less_dryness' })).toMatchObject({ kind: 'decision', decision: { action: 'silence', message: null } }); expect(evaluateEnsoKnowledge({ task: 'water', waterRequestKind: 'educational', waterEvidence: 'tds_only' })).toMatchObject({ kind: 'decision', decision: { action: 'measure_buffer', variable: null } }); });
    it('valid synthetic water offer cannot activate in real unprojected runtime', () => { expect(evaluateSyntheticKnowledgeFixture(water).action).toBe('offer_water_profile_test'); expect(evaluateEnsoKnowledge(water as KnowledgeRequest)).toMatchObject({ kind: 'decision', decision: { ruleId: null, action: 'keep_unchanged', variable: null } }); });
    it('synthetic adapter as raw field or extra JS argument cannot confer actual trust', () => { const expected = { kind: 'decision', decision: { ruleId: 'EK-C01', action: 'abstain_comparison', variable: null } }; expect(evaluateEnsoKnowledge(comp as KnowledgeRequest)).toMatchObject(expected); expect(Reflect.apply(evaluateEnsoKnowledge, undefined, [comp, adapter])).toMatchObject(expected); for (const field of ['trustedAdapter', 'comparisonGate', 'actualComparable'])
        expect(evaluateEnsoKnowledge({ ...comp, [field]: adapter } as unknown as KnowledgeRequest)).toEqual({ kind: 'unavailable', reason: 'invalid_request' }); });
    it('rejects getters without invoking them, symbols, inherited fields and raw JSON strings', () => { let called = false; const evil = Object.defineProperty({ task: 'goal' }, 'goal', { get() { called = true; return 'soft_ambiguous'; }, enumerable: true }); expect(evaluateEnsoKnowledge(evil as KnowledgeRequest)).toMatchObject({ kind: 'unavailable' }); expect(called).toBe(false); for (const x of [{ task: 'goal', [Symbol('adapter')]: adapter }, Object.create({ task: 'goal' }), '{"task":"goal","goal":"unknown","goal":"less_strength"}'])
        expect(evaluateEnsoKnowledge(x as KnowledgeRequest)).toMatchObject({ kind: 'unavailable' }); });
    it('none of the 60 raw fixtures can exercise unprojected water/compared-actual protected action', () => { for (const c of fixtures.cases) {
        const x = evaluateEnsoKnowledge(c.input as KnowledgeRequest);
        expect(x.kind).toBe('decision');
        if (x.kind === 'decision') {
            expect(['offer_water_profile_test', 'ask_verdict', 'describe_user_verdict']).not.toContain(x.decision.action);
            expect(x.decision.variable).toBeNull();
            expect(x.decision).not.toHaveProperty('reportedVerdict');
        }
    } });
});

// The curated knowledge catalog is not an implicit new recipe generator.
describe('versioned evidence catalog',()=>{
 it('resolves only the invoked rule and its source cards; unknown rules have no explanation',()=>{
  const evidence=evidenceForKnowledgeRule('EK-W01','moccamaster')!;
  expect(evidence.claims.map(c=>c.id)).toEqual(['EC-MOCCA-01']);
  expect(evidence.sources['mocca-water'].url).toContain('support.moccamaster.com');
  expect(evidence.claims[0].limits).toContain('численный порог');
  expect(evidenceForKnowledgeRule('EK-UNKNOWN')).toBeNull();
  expect(evidenceForKnowledgeRule(null)).toBeNull();
  expect(evidenceForKnowledgeRule('EK-W01','v60')?.claims).toEqual([]);
  expect(evidenceForKnowledgeRule('EK-W01')?.claims).toEqual([]);
 });
 it('rejects invalid source links, recipe authority, duplicate claims and unknown rules',()=>{
  const changes=[(r:any)=>{r.claims[0].refs[0].source='unverified'},(r:any)=>{r.claims[0].recipeAuthority='auto-adjust'},(r:any)=>{r.claims.push(r.claims[0])},(r:any)=>{r.claims[0].ruleIds=['EK-UNKNOWN']},(r:any)=>{r.sources['wcr-varieties'].url='http://example.test/'},(r:any)=>{r.sources['wcr-varieties'].url='https:example.test'},(r:any)=>{r.sources['wcr-varieties'].checkedAt='2026-99-99'},(r:any)=>{r.claims[0].methods=['all','v60']}];
  for(const change of changes){const r=clone();change(r);expect(()=>validateKnowledgeRegistry(r)).toThrow()}
 });
});

it('projects only an explicitly scoped contextual espresso claim without giving recipe authority',()=>{
  const item=evidenceForContextClaim('EC-ESPRESSO-01','espresso')!;
  expect(item.claim.recipeAuthority).toBe('context-only');
  expect(item.claim.ruleIds).toEqual([]);
  expect(item.sources['cameron-espresso'].url).toContain('sciencedirect.com');
  expect(evidenceForContextClaim('EC-ESPRESSO-01','v60')).toBeNull();
  expect(evidenceForContextClaim('EC-MOCCA-01','moccamaster')).toBeNull();
});
