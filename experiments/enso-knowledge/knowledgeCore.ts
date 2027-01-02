/** Offline pure R0.2 interpreter. registry.json is the ONLY rule definition source. */
import canonical from './registry.json' with { type: 'json' };
const topics = ['goal', 'water', 'compare', 'descriptor'] as const;
const actions = ['clarify_goal', 'keep_plan', 'keep_explicit_goal', 'verify_equipment', 'reconcile_water', 'measure_buffer', 'clarify_units', 'offer_water_profile_test', 'abstain_comparison', 'describe_user_verdict', 'do_not_infer_taste', 'keep_unchanged', 'silence', 'block_candidate', 'ask_verdict'] as const;
const evidence = ['technical-fact', 'author-recommendation', 'taste-hypothesis', 'sensory-synthesis', 'culinary-association', 'product-synthesis'] as const;
const comparisonGoals = ['less_strength', 'less_bitterness', 'less_dryness', 'unpleasant_acidity'] as const;
const verdicts = ['better', 'worse', 'same', 'unknown'] as const;
export type KnowledgeVerdict = typeof verdicts[number];
export type KnowledgeMethod = 'v60' | 'hario-switch' | 'moccamaster' | 'espresso' | 'unknown';
export type KnowledgeGoal = 'soft_ambiguous' | typeof comparisonGoals[number] | 'pleasant_acidity' | 'unknown';
export type KnowledgeAnchor = Readonly<{
    logId: string;
    createdAt: string;
    startedAt: string;
}>;
export type KnowledgePair = Readonly<{
    sourceAnchor: KnowledgeAnchor;
    childAnchor: KnowledgeAnchor;
}>;
export type KnowledgeMeasure = Readonly<{
    value: number | null;
    unit: 'mg/L_as_CaCO3' | 'mg/kg_as_CaCO3' | 'dKH';
}>;
/** All request fields are claims, never grants of trusted provenance. */
export interface KnowledgeRequest {
    task: typeof topics[number];
    method?: KnowledgeMethod;
    goal?: KnowledgeGoal;
    waterEvidence?: 'measured_both' | 'tds_only' | 'ph_only' | 'profile_only' | 'missing' | 'conflicting' | 'unknown';
    baselineKH?: KnowledgeMeasure | null;
    candidateKH?: KnowledgeMeasure | null;
    equipment?: 'verified' | 'contraindicated' | 'unknown';
    comparisonContext?: 'verified' | 'changed_goal' | 'changed_conditions' | 'conflicting' | 'unknown';
    verdict?: KnowledgeVerdict | 'skip' | 'missing';
    descriptorOrigin?: 'user_report' | 'coffee_label' | 'culinary_association' | 'unknown';
    trialContext?: 'planned_single_water_change' | 'other_changes' | 'unknown';
    waterTrialIntent?: 'explicit' | 'skip' | 'unknown';
    bufferContext?: 'baseline_lower_than_personal_reference' | 'not_established' | 'unknown';
    waterRequestKind?: 'educational' | 'candidate' | 'unknown';
    comparisonOptIn?: 'explicit' | 'skip' | 'unknown';
    comparisonPair?: KnowledgePair | null;
}
export interface KnowledgeDecision {
    readonly ruleId: string | null;
    readonly action: typeof actions[number];
    readonly variable: 'water_profile' | null;
    readonly message: string | null;
    readonly reportedVerdict?: KnowledgeVerdict;
}
type Row = Record<string, unknown>;
type EnumSpec = {
    values: string[];
    source: string;
    default?: string;
};
type MeasureSpec = {
    measure: string;
    units: string[];
    source: string;
};
type PairSpec = {
    anchorPair: true;
    source: string;
};
type Gate = {
    op: 'eq';
    field: string;
    value: string;
} | {
    op: 'in';
    field: string;
    values: string[];
} | {
    op: 'lt_same_unit' | 'different_known_units' | 'missing_measurement';
    left: string;
    right: string;
};
type Action = {
    action: typeof actions[number];
    variable: 'water_profile' | null;
    message: string | null;
    verdictMessages?: Record<KnowledgeVerdict, string>;
};
type Rule = {
    id: string;
    version: number;
    topic: typeof topics[number];
    evidence: string;
    refs: {
        source: string;
        locator: string;
        relation?: string;
    }[];
    methods: string[];
    equipment: string;
    requiredInputs: string[];
    priority: number;
    when: Gate[];
    allowed: Action;
    unknownConflict: string;
    contraindications: string[];
    forbiddenClaims: string[];
    feedback: string;
    benchmark: string;
};
export interface EvidenceClaim {
 readonly id:string; readonly topic:string; readonly evidence:string;
 readonly refs:ReadonlyArray<{source:string;locator:string}>; readonly finding:string;
 readonly scope:string; readonly limits:string; readonly methods:readonly string[]; readonly recipeAuthority:'context-only'|'guard-only'; readonly ruleIds:readonly string[];
}
interface Registry {
    schemaVersion: number;
    registryVersion: string;
    mode: string;
    base: {
        commit: string;
        tree: string;
    };
    sources: Record<string, {
        title: string;
        authors: string;
        edition: string;
        url?: string;
        checkedAt?: string;
    }>;
    claims: EvidenceClaim[];
    methods: string[];
    inputs: Record<string, EnumSpec | MeasureSpec | PairSpec>;
    derivedInputs: Record<string, EnumSpec>;
    rules: Rule[];
    default: Action;
    defaultsByTopic: Record<'goal' | 'compare' | 'descriptor', Action>;
}
const own = (o: object, k: string) => Object.hasOwn(o, k);
function check(c: unknown, m: string): asserts c { if (!c)
    throw new Error(m); }
function text(v: unknown): v is string { return typeof v === 'string' && v.trim().length > 0; }
function oneOf<T extends string>(v: unknown, arr: readonly T[]): v is T { return typeof v === 'string' && arr.some(x => x === v); }
function list(v: unknown): v is string[] { return Array.isArray(v) && v.length > 0 && v.every(text) && new Set(v).size === v.length; }
function sameList(a: readonly string[], b: readonly string[]) { return a.length === b.length && a.every((x, i) => x === b[i]); }
/** Snapshot data descriptors. Neither accessor properties nor inherited fields supply input. */
function row(v: unknown): Row { check(v !== null && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v)), 'expected object'); const out: Row = Object.create(null); for (const k of Reflect.ownKeys(v)) {
    const d = Object.getOwnPropertyDescriptor(v, k);
    check(typeof k === 'string' && d?.enumerable && own(d, 'value'), 'expected plain JSON data');
    out[k] = d.value;
} return out; }
function exact(v: unknown, req: readonly string[], opt: readonly string[] = []): Row { const o = row(v); check(req.every(k => own(o, k)) && Object.keys(o).every(k => req.includes(k) || opt.includes(k)), 'unexpected/missing keys'); return o; }
function arr(v: unknown): unknown[] { check(Array.isArray(v), 'expected array'); return v; }
function enumSpec(v: unknown, key: string): EnumSpec { const x = exact(v, ['values', 'source'], ['default']); check(list(x.values) && text(x.source), `bad enum ${key}`); if (key !== 'task' && key !== 'comparisonGate')
    check(oneOf(x.default ?? 'unknown', x.values), `missing enum default ${key}`); return x as unknown as EnumSpec; }
function validateAction(v: unknown) { const a = exact(v, ['action', 'variable', 'message'], ['verdictMessages']); check(oneOf(a.action, actions), 'bad action'); check(a.action === 'silence' ? a.message === null : text(a.message), 'silent outcome must have no card text'); check(a.variable === (a.action === 'offer_water_profile_test' ? 'water_profile' : null), 'invalid variable'); if (a.action === 'describe_user_verdict') {
    const m = exact(a.verdictMessages, verdicts);
    check(Object.values(m).every(text) && new Set(Object.values(m)).size === 4, 'distinct verdict messages required');
}
else
    check(!own(a, 'verdictMessages'), 'unrelated verdict messages'); }
const hasEq = (r: Rule, field: string, value: string) => r.when.some(g => g.op === 'eq' && g.field === field && g.value === value);
/** Schema + safety invariants, not a second registry. */
export function validateKnowledgeRegistry(v: unknown): Registry {
    const o = exact(v, ['schemaVersion', 'registryVersion', 'base', 'mode', 'sources', 'methods', 'inputs', 'derivedInputs', 'rules', 'default', 'defaultsByTopic', 'claims']);
    check(o.schemaVersion === 3 && o.registryVersion === '0.3.0-rd' && o.mode === 'read-only-synthetic-rd', 'unsupported registry version/mode');
    const b = exact(o.base, ['commit', 'tree']);
    check(b.commit === '1f6f971c05911a58eaef1869d876d74f43e60dd9' && b.tree === '2523e4358dbf585c0809ecbc8e0e601a7b704c94', 'wrong registry scope base');
    check(list(o.methods) && o.methods.includes('unknown'), 'bad methods');
    const sources = row(o.sources);
    check(Object.keys(sources).length >= 5 && Object.keys(sources).length <= 128, 'sources');
    for (const item of Object.values(sources)) {
        const source = exact(item, ['title', 'authors', 'edition'], ['url','checkedAt']);
        check(Object.values(source).every(text), 'source reference empty');
        if(own(source,'url') || own(source,'checkedAt')) {
            check(text(source.url) && text(source.checkedAt) && /^\d{4}-\d{2}-\d{2}$/.test(source.checkedAt), 'source URL/date');
            const day=new Date(source.checkedAt+'T00:00:00Z');check(Number.isFinite(+day)&&day.toISOString().slice(0,10)===source.checkedAt,'source URL/date');
            check(/^https:\/\//.test(source.url),'unsafe source URL');const url=new URL(source.url); check(url.protocol==='https:' && !url.username && !url.password && !url.search && !url.hash,'unsafe source URL');
        }
    }
    const claimIds=new Set<string>();
    const claims=arr(o.claims);check(claims.length>0&&claims.length<=128,'claims not curated');
    for(const value of claims){
        const c=exact(value,['id','topic','evidence','refs','finding','scope','limits','recipeAuthority','ruleIds','methods']);
        check(text(c.id)&&/^EC-[A-Z]+-\d{2}$/.test(c.id)&&!claimIds.has(c.id),'duplicate/invalid claim ID');claimIds.add(c.id);
        check(oneOf(c.topic,['variety','terroir','sensory','extraction','water','equipment','espresso','roast']), 'claim topic');
        check(oneOf(c.evidence,['catalog','observational-field','vocabulary','controlled-brew','controlled-lab','model','mechanistic','manufacturer']), 'claim evidence');
        check([c.finding,c.scope,c.limits].every(v=>text(v)&&v.length<=700), 'claim finding/scope/limits');
        check(oneOf(c.recipeAuthority,['context-only','guard-only']),'claim cannot authorize recipe action');
        check(list(c.methods)&&(sameList(c.methods,['all'])||c.methods.every(m=>m!=='unknown'&&(o.methods as string[]).includes(m))),'claim method scope');
        check(Array.isArray(c.ruleIds)&&(c.ruleIds.length===0||list(c.ruleIds)), 'claim rule links');
        const refs=arr(c.refs);check(refs.length>0&&refs.length<=8,'claim missing source');
        for(const v of refs){const ref=exact(v,['source','locator']);check(text(ref.source)&&own(sources,ref.source)&&text(ref.locator),'claim citation missing');}
    }
    const inputs = row(o.inputs);
    for (const [k, v] of Object.entries(inputs)) {
        const s = row(v);
        if (own(s, 'values'))
            enumSpec(s, k);
        else if (own(s, 'anchorPair')) {
            const p = exact(s, ['anchorPair', 'source']);
            check(p.anchorPair === true && text(p.source), 'bad anchor-pair declaration');
        }
        else {
            const m = exact(s, ['measure', 'units', 'source']);
            check(m.measure === 'carbonate-equivalent' && list(m.units) && text(m.source), `bad measure ${k}`);
        }
    }
    check(sameList([...enumSpec(inputs.task, 'task').values].sort(), [...topics].sort()) && sameList(enumSpec(inputs.method, 'method').values, o.methods), 'task/method schema mismatch');
    const derived = exact(o.derivedInputs, ['comparisonGate']);
    check(sameList(enumSpec(derived.comparisonGate, 'comparisonGate').values, ['not_requested', 'untrusted', 'verified']), 'bad derived input contract');
    const all = { ...inputs, ...derived };
    validateAction(o.default);
    check(row(o.default).action === 'keep_unchanged', 'default must abstain');
    for (const a of Object.values(exact(o.defaultsByTopic, ['goal', 'compare', 'descriptor']))) {
        validateAction(a);
        check(row(a).action === 'silence', 'no unsolicited card');
    }
    const rs = arr(o.rules);
    check(rs.length >= 8 && rs.length <= 16, 'registry not curated');
    const ids = new Set(), priorities = new Set(), benches = new Set(), covered = new Set();
    for (const val of rs) {
        const r = exact(val, ['id', 'version', 'topic', 'evidence', 'refs', 'methods', 'equipment', 'requiredInputs', 'priority', 'when', 'allowed', 'unknownConflict', 'contraindications', 'forbiddenClaims', 'feedback', 'benchmark']);
        check(text(r.id) && r.id.startsWith('EK-') && !ids.has(r.id), 'duplicate/invalid rule ID');
        ids.add(r.id);
        check(r.version === 1 || r.version === 2, 'rule version');
        check(oneOf(r.topic, topics) && oneOf(r.evidence, evidence), 'unknown topic/evidence');
        covered.add(r.topic);
        check(typeof r.priority === 'number' && Number.isInteger(r.priority) && r.priority > 0, 'bad priority');
        const p = `${r.topic}:${r.priority}`;
        check(!priorities.has(p), 'ambiguous rule priority');
        priorities.add(p);
        check(list(r.methods) && r.methods.every(m => (o.methods as string[]).includes(m)), 'methods invalid');
        check(list(r.requiredInputs) && r.requiredInputs.every(x => own(all, x)), 'invalid required inputs');
        check([r.equipment, r.unknownConflict, r.feedback, r.benchmark].every(text) && !benches.has(r.benchmark), 'missing safety/benchmark info');
        benches.add(r.benchmark);
        check(list(r.contraindications) && list(r.forbiddenClaims), 'missing restrictions');
        const refs = arr(r.refs);
        check(refs.length, 'missing reference');
        for (const v of refs) {
            const s = exact(v, ['source', 'locator'], ['relation']);
            check(text(s.source) && own(sources, s.source) && text(s.locator), 'bad source locator');
            if (r.evidence === 'product-synthesis')
                check(s.relation === 'background_not_implementation', 'source implementation attribution');
        }
        const gs = arr(r.when);
        check(gs.length, 'empty rule gate');
        const fields = new Set<string>();
        for (const g0 of gs) {
            const g = row(g0);
            if (g.op === 'eq' || g.op === 'in') {
                exact(g, ['op', 'field', g.op === 'eq' ? 'value' : 'values']);
                check(text(g.field) && own(all, g.field), 'bad enum gate');
                fields.add(g.field);
                const d = enumSpec(all[g.field], g.field), vs = g.op === 'eq' ? [g.value] : g.values;
                check(list(vs) && vs.every(x => d.values.includes(x)), 'bad gate enum values');
            }
            else if (oneOf(g.op, ['lt_same_unit', 'different_known_units', 'missing_measurement'])) {
                exact(g, ['op', 'left', 'right']);
                check(text(g.left) && text(g.right) && g.left !== g.right && [g.left, g.right].every(x => own(inputs, x) && own(row(inputs[x]), 'measure')), 'bad measure gate');
                fields.add(g.left);
                fields.add(g.right);
            }
            else
                throw new Error('unknown gate op');
        }
        check([...fields].every(x => (r.requiredInputs as string[]).includes(x)), 'gate undeclared input');
        validateAction(r.allowed);
        const rule = r as unknown as Rule;
        if (rule.allowed.action === 'offer_water_profile_test') {
            check(rule.id === 'EK-W05' && sameList(rule.methods, ['v60']) && rule.evidence === 'taste-hypothesis', 'water trial scope');
            for (const [f, v] of [['equipment', 'verified'], ['waterEvidence', 'measured_both'], ['goal', 'unpleasant_acidity'], ['trialContext', 'planned_single_water_change'], ['waterTrialIntent', 'explicit'], ['bufferContext', 'baseline_lower_than_personal_reference'], ['waterRequestKind', 'candidate']])
                check(hasEq(rule, f, v), 'missing trial guard');
            check(rule.when.some(g => g.op === 'lt_same_unit' && g.left === 'baselineKH' && g.right === 'candidateKH'), 'water trial comparable units and higher candidate buffer required');
        }
        if (rule.allowed.action === 'ask_verdict' || rule.allowed.action === 'describe_user_verdict') {
            check(rule.topic === 'compare' && rule.evidence === 'product-synthesis' && hasEq(rule, 'comparisonGate', 'verified'), 'missing trusted comparison gate');
            check(rule.allowed.action === 'ask_verdict' ? hasEq(rule, 'verdict', 'missing') : rule.when.some(g => g.op === 'in' && g.field === 'verdict' && sameList(g.values, ['better', 'worse', 'same', 'unknown'])), 'incorrect comparison verdict gate');
        }
        if (rule.allowed.action === 'block_candidate' || rule.allowed.action === 'verify_equipment')
            check(hasEq(rule, 'waterRequestKind', 'candidate') && hasEq(rule, 'equipment', rule.allowed.action === 'block_candidate' ? 'contraindicated' : 'unknown'), 'missing prospective/compatibility guard');
    }
    check(covered.size === topics.length, 'uncovered topic');
    for(const value of claims)for(const id of row(value).ruleIds as string[])check(ids.has(id),'claim references unknown rule');
    return v as Registry;
}
function freeze<T>(value: T): T { if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value))
        freeze(child);
    Object.freeze(value);
} return value; }
const registry = freeze(validateKnowledgeRegistry(structuredClone(canonical)));
/** Optional Why? read-only explanation. Never selects an action or grants authority. */
export function evidenceForKnowledgeRule(ruleId:string|null,method?:KnowledgeMethod) {
    if(ruleId===null)return null;
    const rule=registry.rules.find(r=>r.id===ruleId);if(!rule)return null;
    const claims=registry.claims.filter(c=>c.ruleIds.includes(ruleId)&&(c.methods.includes('all')||method!==undefined&&c.methods.includes(method)));
    const relevant=new Set([...rule.refs.map(r=>r.source),...claims.flatMap(c=>c.refs.map(r=>r.source))]);
    return {ruleId,registryVersion:registry.registryVersion,claims,sources:Object.fromEntries([...relevant].map(id=>[id,registry.sources[id]])),ruleRefs:rule.refs};
}


/** Explicit contextual evidence, never authority or an implied recipe rule. */
export function evidenceForContextClaim(claimId:string,method:KnowledgeMethod) {
    const claim=registry.claims.find(c=>c.id===claimId&&c.recipeAuthority==='context-only'&&c.ruleIds.length===0&&(c.methods.includes('all')||c.methods.includes(method)));
    if(!claim)return null;
    return {claim, sources:Object.fromEntries(claim.refs.map(r=>[r.source,registry.sources[r.source]]))};
}

function anchor(v: unknown): KnowledgeAnchor { const a = exact(v, ['logId', 'createdAt', 'startedAt']); check(Object.values(a).every(text), 'malformed exact pair anchor'); return a as unknown as KnowledgeAnchor; }
function pair(v: unknown): KnowledgePair { const p = exact(v, ['sourceAnchor', 'childAnchor']); return { sourceAnchor: anchor(p.sourceAnchor), childAnchor: anchor(p.childAnchor) }; }
const sameAnchor = (a: KnowledgeAnchor, b: KnowledgeAnchor) => a.logId === b.logId && a.createdAt === b.createdAt && a.startedAt === b.startedAt;
function normalize(raw: unknown): Row { const r = row(raw); check(own(r, 'task'), 'task explicitly required'); check(Object.keys(r).every(k => own(registry.inputs, k)), 'unknown input field'); const out: Row = Object.create(null); for (const [k, d] of Object.entries(registry.inputs)) {
    const v = r[k] ?? null;
    if ('values' in d) {
        const x = v ?? d.default ?? 'unknown';
        check(oneOf(x, d.values), `invalid enum ${k}`);
        out[k] = x;
    }
    else if ('anchorPair' in d)
        out[k] = v === null ? null : pair(v);
    else if (v === null)
        out[k] = null;
    else {
        const m = exact(v, ['value', 'unit']);
        check(m.value === null || (typeof m.value === 'number' && Number.isFinite(m.value) && m.value >= 0), `invalid measurement ${k}`);
        check(oneOf(m.unit, d.units), `unknown unit ${k}; no guessing`);
        out[k] = { value: m.value, unit: m.unit };
    }
} return out; }
function match(g: Gate, x: Row) { if (g.op === 'eq')
    return x[g.field] === g.value; if (g.op === 'in')
    return oneOf(x[g.field], g.values); const l = x[g.left] as KnowledgeMeasure | null, r = x[g.right] as KnowledgeMeasure | null; const present = l !== null && r !== null && l.value !== null && r.value !== null; if (g.op === 'missing_measurement')
    return !present; if (!present)
    return false; if (g.op === 'different_known_units')
    return l.unit !== r.unit; return l.unit === r.unit && l.value < r.value; }
/** Separate synthetic fixture witness ONLY. It does not authenticate journal evidence. */
function syntheticGate(x: Row, w: unknown): 'not_requested' | 'untrusted' | 'verified' {
    let a: Row | undefined, s: KnowledgeAnchor | undefined, c: KnowledgeAnchor | undefined;
    if (w !== null && w !== undefined) {
        a = exact(w, ['kind', 'status', 'sourceAnchor', 'childAnchor', 'sourceMethod', 'childMethod', 'sourceGoal', 'childGoal', 'actualComparable']);
        check(a.kind === 'synthetic_trusted_adapter', 'unsupported adapter provenance');
        check(oneOf(a.status, ['verified_current', 'stale', 'unknown']), 'bad adapter status');
        s = anchor(a.sourceAnchor);
        c = anchor(a.childAnchor);
        check([a.sourceMethod, a.childMethod].every(v => oneOf(v, registry.methods)), 'bad adapter method');
        const goals = enumSpec(registry.inputs.goal, 'goal').values;
        check([a.sourceGoal, a.childGoal].every(v => oneOf(v, goals)), 'bad adapter goal');
        check(typeof a.actualComparable === 'boolean', 'bad adapter comparison attestation');
    }
    if (x.comparisonOptIn !== 'explicit' || x.verdict === 'skip')
        return 'not_requested';
    const p = x.comparisonPair as KnowledgePair | null;
    if (x.comparisonContext !== 'verified' || x.method === 'unknown' || !oneOf(x.goal, comparisonGoals) || !a || !s || !c || !p)
        return 'untrusted';
    if (a.status !== 'verified_current' || !a.actualComparable || s.logId === c.logId || !sameAnchor(s, p.sourceAnchor) || !sameAnchor(c, p.childAnchor) || a.sourceMethod !== x.method || a.childMethod !== x.method || a.sourceGoal !== x.goal || a.childGoal !== x.goal)
        return 'untrusted';
    return 'verified';
}
function choose(x: Row, mode: 'synthetic' | 'unprojected'): KnowledgeDecision { const chosen = registry.rules.filter(r => r.topic === x.task && oneOf(x.method, r.methods)).sort((a, b) => a.priority - b.priority).find(r => r.when.every(g => match(g, x))); const rule = mode === 'unprojected' && chosen?.allowed.action === 'offer_water_profile_test' ? undefined : chosen; const action = rule?.allowed ?? registry.defaultsByTopic[x.task as keyof Registry['defaultsByTopic']] ?? registry.default; const result = { ruleId: rule?.id ?? null, action: action.action, variable: action.variable, message: action.message }; if (action.action === 'describe_user_verdict') {
    check(oneOf(x.verdict, verdicts) && action.verdictMessages, 'invalid report');
    return { ...result, reportedVerdict: x.verdict, message: action.verdictMessages[x.verdict] };
} return result; }
/** Experiment-only fixture parity; never imported by existing app. */
export function evaluateSyntheticKnowledgeFixture(raw: unknown, witness?: unknown): KnowledgeDecision { const x = normalize(raw); if (x.task === 'compare')
    x.comparisonGate = syntheticGate(x, witness);
else
    check(witness === undefined || witness === null, 'comparison adapter only on compare task'); return choose(x, 'synthetic'); }
/** Runtime unprojected subset has no accepted witness/authority argument. */
export function evaluateUnprojectedRuntimeKnowledge(raw: unknown): KnowledgeDecision { const x = normalize(raw); if (x.task === 'compare')
    x.comparisonGate = x.comparisonOptIn !== 'explicit' || x.verdict === 'skip' ? 'not_requested' : 'untrusted'; return choose(x, 'unprojected'); }
