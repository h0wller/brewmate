#!/usr/bin/env python3
"""Standalone, deterministic synthetic registry validation; standard library only.
No runtime imports, access to user data, writes, or network.
"""
import argparse
import json
import math
import re
from datetime import date
from urllib.parse import urlparse
from pathlib import Path

HERE = Path(__file__).resolve().parent
EVIDENCE = {'technical-fact', 'author-recommendation', 'taste-hypothesis', 'sensory-synthesis', 'culinary-association', 'product-synthesis'}
ACTIONS = {'clarify_goal', 'keep_plan', 'keep_explicit_goal', 'verify_equipment', 'reconcile_water', 'measure_buffer', 'clarify_units', 'offer_water_profile_test', 'abstain_comparison', 'describe_user_verdict', 'do_not_infer_taste', 'keep_unchanged', 'silence', 'block_candidate', 'ask_verdict'}
TOPICS = {'goal', 'water', 'compare', 'descriptor'}
COMPARISON_GOALS = {'less_strength','less_bitterness','less_dryness','unpleasant_acidity'}
COMPARISON_VERDICTS = {'better','worse','same','unknown'}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f'duplicate JSON key: {key}')
        result[key] = value
    return result


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'), object_pairs_hook=unique_pairs, parse_constant=lambda x: (_ for _ in ()).throw(ValueError(f'not finite: {x}')))


def keys(obj, expected, optional=()):
    require(isinstance(obj, dict), 'expected object')
    require(set(expected) <= obj.keys() <= set(expected) | set(optional), f'unexpected/missing keys: {sorted(obj)} expected {expected}')


def nonempty(x):
    return isinstance(x, str) and bool(x.strip())


def strings(x):
    return isinstance(x, list) and bool(x) and all(nonempty(i) for i in x) and len(x) == len(set(x))


def validate_action(action):
    keys(action, ['action','variable','message'], ['verdictMessages'])
    require(action['action'] in ACTIONS, 'bad action')
    require(action['message'] is None if action['action']=='silence' else nonempty(action['message']), 'silent outcome must have no card text')
    if action['action']=='describe_user_verdict':
        messages=action.get('verdictMessages'); require(isinstance(messages,dict) and set(messages)==COMPARISON_VERDICTS and all(nonempty(m) for m in messages.values()) and len(set(messages.values()))==4,'explicit distinct verdict messages required')
    else: require('verdictMessages' not in action,'unrelated verdict messages')
    require(action['variable'] == ('water_profile' if action['action']=='offer_water_profile_test' else None), 'only water-profile trial can propose a variable; never write')


def validate_registry(r):
    keys(r, ['schemaVersion','registryVersion','base','mode','sources','methods','inputs','derivedInputs','rules','default','defaultsByTopic','claims'])
    require(type(r['schemaVersion']) is int and r['schemaVersion']==3 and r['registryVersion']=='0.3.0-rd' and r['mode']=='read-only-synthetic-rd','unsupported registry version/mode')
    keys(r['base'], ['commit','tree']); require(r['base']=={'commit':'1f6f971c05911a58eaef1869d876d74f43e60dd9','tree':'2523e4358dbf585c0809ecbc8e0e601a7b704c94'},'wrong scope base')
    require(strings(r['methods']) and 'unknown' in r['methods'],'bad methods')
    require(isinstance(r['sources'],dict) and 5<=len(r['sources'])<=128,'sources')
    for source in r['sources'].values():
        keys(source,['title','authors','edition'],['url','checkedAt']); require(all(nonempty(v) for v in source.values()),'source reference empty')
        if 'url' in source or 'checkedAt' in source:
            require('url' in source and 'checkedAt' in source and re.fullmatch(r'\d{4}-\d{2}-\d{2}', source['checkedAt']),'source URL/date')
            date.fromisoformat(source['checkedAt'])
            url=urlparse(source['url']);require(source['url'].startswith('https://') and url.scheme=='https' and url.netloc and not url.username and not url.password and not url.query and not url.fragment,'unsafe source URL')
    require(isinstance(r['claims'],list) and 1<=len(r['claims'])<=128,'claims not curated')
    claim_ids=set()
    for c in r['claims']:
        keys(c,['id','topic','evidence','refs','finding','scope','limits','recipeAuthority','ruleIds','methods'])
        require(nonempty(c['id']) and re.fullmatch(r'EC-[A-Z]+-\d{2}',c['id']) and c['id'] not in claim_ids,'duplicate/invalid claim ID');claim_ids.add(c['id'])
        require(c['topic'] in ['variety','terroir','sensory','extraction','water','equipment','espresso','roast'],'claim topic')
        require(c['evidence'] in ['catalog','observational-field','vocabulary','controlled-brew','controlled-lab','model','mechanistic','manufacturer'],'claim evidence')
        require(all(nonempty(c[k]) and len(c[k])<=700 for k in ['finding','scope','limits']),'claim finding/scope/limits')
        require(c['recipeAuthority'] in ['context-only','guard-only'],'claim cannot authorize recipe action')
        require(strings(c['methods']) and (c['methods']==['all'] or all(m!='unknown' and m in r['methods'] for m in c['methods'])),'claim method scope')
        require(isinstance(c['ruleIds'],list) and (not c['ruleIds'] or strings(c['ruleIds'])),'claim rule links')
        require(isinstance(c['refs'],list) and 1<=len(c['refs'])<=8,'claim missing source')
        for ref in c['refs']:
            keys(ref,['source','locator']);require(nonempty(ref['source']) and ref['source'] in r['sources'] and nonempty(ref['locator']),'claim citation missing')
    for field,d in r['inputs'].items():
        if 'values' in d:
            keys(d,['values','source'],['default']); require(strings(d['values']) and nonempty(d['source']),f'bad enum {field}')
            if field!='task': require(d.get('default','unknown') in d['values'],f'field needs explicit unknown/default: {field}')
        elif 'anchorPair' in d:
            keys(d,['anchorPair','source']); require(d['anchorPair'] is True and nonempty(d['source']),'bad anchor-pair declaration')
        else:
            keys(d,['measure','units','source']); require(d['measure']=='carbonate-equivalent' and strings(d['units']) and nonempty(d['source']),f'bad measure {field}')
    require(set(r['inputs']['task']['values'])==TOPICS and r['inputs']['method']['values']==r['methods'],'task or method schema mismatch')
    keys(r['derivedInputs'],['comparisonGate']); gate=r['derivedInputs']['comparisonGate']; keys(gate,['values','source']); require(gate['values']==['not_requested','untrusted','verified'] and nonempty(gate['source']),'bad derived input contract')
    validate_action(r['default']); require(r['default']['action']=='keep_unchanged','default must abstain')
    keys(r['defaultsByTopic'],['goal','compare','descriptor']);
    for a in r['defaultsByTopic'].values(): validate_action(a); require(a['action']=='silence','no unsolicited card')
    all_inputs=dict(r['inputs'],**r['derivedInputs'])
    require(isinstance(r['rules'],list) and 8<=len(r['rules'])<=16,'registry not curated')
    ids=set(); priorities=set(); benchmarks=set(); covered_topics=set()
    for rule in r['rules']:
        keys(rule,['id','version','topic','evidence','refs','methods','equipment','requiredInputs','priority','when','allowed','unknownConflict','contraindications','forbiddenClaims','feedback','benchmark'])
        require(nonempty(rule['id']) and rule['id'].startswith('EK-') and rule['id'] not in ids,'duplicate/invalid rule ID'); ids.add(rule['id'])
        require(type(rule['version']) is int and rule['version'] in (1,2),'rule version')
        require(rule['topic'] in TOPICS and rule['evidence'] in EVIDENCE,'unknown topic/evidence'); covered_topics.add(rule['topic'])
        require(type(rule['priority']) is int and rule['priority']>0 and (rule['topic'],rule['priority']) not in priorities,'ambiguous rule priority'); priorities.add((rule['topic'],rule['priority']))
        require(strings(rule['methods']) and set(rule['methods'])<=set(r['methods']),'methods invalid')
        require(strings(rule['requiredInputs']) and set(rule['requiredInputs'])<=set(all_inputs),'invalid required inputs')
        require(all(nonempty(rule[k]) for k in ('equipment','unknownConflict','feedback','benchmark')) and rule['benchmark'] not in benchmarks,'missing safety/benchmark info'); benchmarks.add(rule['benchmark'])
        require(strings(rule['contraindications']) and strings(rule['forbiddenClaims']),'missing restrictions')
        require(isinstance(rule['refs'],list) and rule['refs'],'missing reference')
        for ref in rule['refs']:
            keys(ref,['source','locator'],['relation']); require(ref['source'] in r['sources'] and nonempty(ref['locator']),'bad source locator')
            if rule['evidence']=='product-synthesis': require(ref.get('relation')=='background_not_implementation','product synthesis is not attributed to source author')
        require(isinstance(rule['when'],list) and rule['when'],'empty rule gate'); fields=set()
        for gate in rule['when']:
            op=gate.get('op')
            if op in ('eq','in'):
                keys(gate,['op','field','value' if op=='eq' else 'values']); f=gate['field']; fields.add(f)
                require(f in all_inputs and 'values' in all_inputs[f],'bad enum gate')
                values=[gate['value']] if op=='eq' else gate['values']
                require(strings(values) and set(values)<=set(all_inputs[f]['values']),'bad gate enum values')
            elif op in ('lt_same_unit','different_known_units','missing_measurement'):
                keys(gate,['op','left','right']); left,right=gate['left'],gate['right']; fields.update((left,right))
                require(left!=right and all(x in r['inputs'] and 'measure' in r['inputs'][x] for x in (left,right)),'bad measure gate')
            else: raise ValueError('unknown gate op')
        require(fields<=set(rule['requiredInputs']),'gate undeclared input')
        validate_action(rule['allowed'])
        if rule['allowed']['action']=='offer_water_profile_test':
            require(rule['id']=='EK-W05' and rule['methods']==['v60'] and rule['evidence']=='taste-hypothesis','water trial scope')
            essential=[('equipment','verified'),('waterEvidence','measured_both'),('goal','unpleasant_acidity'),('trialContext','planned_single_water_change'),('waterTrialIntent','explicit'),('bufferContext','baseline_lower_than_personal_reference'),('waterRequestKind','candidate')]
            require(all({'op':'eq','field':f,'value':v} in rule['when'] for f,v in essential),'missing trial guard')
            require({'op':'lt_same_unit','left':'baselineKH','right':'candidateKH'} in rule['when'],'water trial comparable units and higher candidate buffer required')
        if rule['allowed']['action'] in ('ask_verdict','describe_user_verdict'):
            require(rule['topic']=='compare' and rule['evidence']=='product-synthesis' and {'op':'eq','field':'comparisonGate','value':'verified'} in rule['when'],'missing trusted comparison gate')
            verdict_gate={'op':'eq','field':'verdict','value':'missing'} if rule['allowed']['action']=='ask_verdict' else {'op':'in','field':'verdict','values':['better','worse','same','unknown']}
            require(verdict_gate in rule['when'],'incorrect comparison verdict gate')
        if rule['allowed']['action'] in ('block_candidate','verify_equipment'):
            status='contraindicated' if rule['allowed']['action']=='block_candidate' else 'unknown'
            require({'op':'eq','field':'waterRequestKind','value':'candidate'} in rule['when'] and {'op':'eq','field':'equipment','value':status} in rule['when'],'missing prospective/compatibility guard')
    require(covered_topics==TOPICS,'uncovered topic')
    require(all(link in ids for c in r['claims'] for link in c['ruleIds']),'claim references unknown rule')


def validate_anchor(anchor):
    keys(anchor,['logId','createdAt','startedAt']); require(all(nonempty(v) for v in anchor.values()),'malformed exact pair anchor')

def normalize(r, raw):
    require(isinstance(raw,dict) and 'task' in raw,'task explicitly required'); require(not (set(raw)-set(r['inputs'])),'unknown input field')
    result={}
    for field,d in r['inputs'].items():
        value=raw.get(field)
        if 'values' in d:
            if value is None: value=d.get('default','unknown')
            require(isinstance(value,str) and value in d['values'],f'invalid enum {field}')
        elif 'anchorPair' in d:
            if value is not None:
                keys(value,['sourceAnchor','childAnchor']); validate_anchor(value['sourceAnchor']); validate_anchor(value['childAnchor'])
        elif value is not None:
            keys(value,['value','unit'])
            require(value['value'] is None or (type(value['value']) in (int,float) and math.isfinite(value['value']) and value['value']>=0),f'invalid measurement {field}')
            require(value['unit'] in d['units'],f'unknown unit {field}; no guessing')
            value=dict(value)
        result[field]=value
    return result


def match(gate, x):
    op=gate['op']
    if op=='eq': return x[gate['field']]==gate['value']
    if op=='in': return x[gate['field']] in gate['values']
    l,r=x[gate['left']],x[gate['right']]
    present=all(m is not None and m['value'] is not None for m in (l,r))
    if op=='missing_measurement': return not present
    if op=='different_known_units': return present and l['unit']!=r['unit']
    if op=='lt_same_unit': return present and l['unit']==r['unit'] and l['value']<r['value']
    raise AssertionError('unreachable unknown op')


def comparison_gate(r,x,adapter):
    """Synthetic trust seam: adapter data is a SEPARATE input, never a UI/raw label.
    This validates shape and equality, not actual journal/CAS provenance. A future adapter must
    establish that independently before calling; only hand-authored synthetic fixtures call here.
    """
    if adapter is not None:
        keys(adapter,['kind','status','sourceAnchor','childAnchor','sourceMethod','childMethod','sourceGoal','childGoal','actualComparable'])
        require(adapter['kind']=='synthetic_trusted_adapter','unsupported adapter provenance')
        require(adapter['status'] in ('verified_current','stale','unknown'),'bad adapter status')
        for anchor in (adapter['sourceAnchor'],adapter['childAnchor']):
            validate_anchor(anchor)
        require(all(adapter[k] in r['methods'] for k in ('sourceMethod','childMethod')),'bad adapter method')
        require(all(adapter[k] in r['inputs']['goal']['values'] for k in ('sourceGoal','childGoal')),'bad adapter goal')
        require(type(adapter['actualComparable']) is bool,'bad adapter comparison attestation')
    if x['comparisonOptIn']!='explicit' or x['verdict']=='skip': return 'not_requested'
    if x['comparisonContext']!='verified' or x['method']=='unknown' or x['goal'] not in COMPARISON_GOALS or adapter is None or x['comparisonPair'] is None: return 'untrusted'
    if (adapter['status']!='verified_current' or not adapter['actualComparable'] or
        adapter['sourceAnchor']['logId']==adapter['childAnchor']['logId'] or
        adapter['sourceAnchor']!=x['comparisonPair']['sourceAnchor'] or adapter['childAnchor']!=x['comparisonPair']['childAnchor'] or
        adapter['sourceMethod']!=x['method'] or adapter['childMethod']!=x['method'] or
        adapter['sourceGoal']!=x['goal'] or adapter['childGoal']!=x['goal']): return 'untrusted'
    return 'verified'


def evaluate(r,raw,*,trusted_adapter=None):
    """Returns a single educational result, never persists anything.
    A plain label cannot establish trusted comparison provenance.
    """
    x=normalize(r,raw)
    if x['task']!='compare': require(trusted_adapter is None,'comparison adapter only on compare task')
    else: x['comparisonGate']=comparison_gate(r,x,trusted_adapter)
    candidates=sorted((z for z in r['rules'] if z['topic']==x['task'] and x['method'] in z['methods']), key=lambda z:z['priority'])
    chosen=next((z for z in candidates if all(match(g,x) for g in z['when'])),None)
    action=chosen['allowed'] if chosen else r['defaultsByTopic'].get(x['task'],r['default'])
    result={'ruleId':chosen['id'] if chosen else None,'action':action['action'],'variable':action['variable'],'message':action['message']}
    if result['action']=='describe_user_verdict':
        result['reportedVerdict']=x['verdict']
        result['message']=action['verdictMessages'][x['verdict']]
    return result


def run_benchmarks(r,cases):
    require(isinstance(cases,list) and len(cases)>=8,'at least 8 benchmark fixtures')
    names=set(); covered=set(); records=[]
    for case in cases:
        keys(case,['name','input','expect'],['note','trustedAdapter']); require(nonempty(case['name']) and case['name'] not in names,'duplicate fixture name'); names.add(case['name'])
        want=case['expect']; keys(want,['ruleId','action','variable'],['reportedVerdict'])
        actual=evaluate(r,case['input'],trusted_adapter=case.get('trustedAdapter')); check={k:v for k,v in actual.items() if k!='message'}
        require(check==want,f'{case["name"]}: expected {want!r}, got {check!r}'); records.append({'case':case['name'],**check});
        if actual['ruleId']: covered.add((case['name'],actual['ruleId']))
    for rule in r['rules']:
        require((rule['benchmark'],rule['id']) in covered,f'rule benchmark not witnessed: {rule["id"]}')
    return records


def run_invalid(r,cases):
    names=set(); results=[]
    for case in cases:
        keys(case,['name','input','expectError'],['trustedAdapter']); require(nonempty(case['name']) and case['name'] not in names,'duplicate invalid-case name'); names.add(case['name'])
        try: evaluate(r,case['input'],trusted_adapter=case.get('trustedAdapter'))
        except ValueError as exc:
            require(case['expectError'] in str(exc),f'wrong rejection: {case["name"]}: {exc}'); results.append({'case':case['name'],'rejected':True})
        else: raise AssertionError(f'malformed input accepted: {case["name"]}')
    return results


def main():
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('--json',action='store_true'); args=parser.parse_args()
    registry=read_json(HERE/'registry.json'); fixtures=read_json(HERE/'fixtures.json'); keys(fixtures,['schemaVersion','cases','invalidCases']); require(fixtures['schemaVersion']==2,'fixture version')
    validate_registry(registry)
    valid=run_benchmarks(registry,fixtures['cases']); invalid=run_invalid(registry,fixtures['invalidCases'])
    report={'registryVersion':registry['registryVersion'],'rules':len(registry['rules']),'validPassed':len(valid),'malformedRejected':len(invalid),'results':valid,'invalidResults':invalid}
    if args.json: print(json.dumps(report,ensure_ascii=False,indent=2))
    else:
        print(f"PASS: {report['rules']} rules, {report['validPassed']} synthetic fixtures, {report['malformedRejected']} malformed rejected")
        for item in valid: print(item['case'],item['ruleId'] or 'DEFAULT',item['action'])
        for item in invalid: print(item['case'],'REJECTED')

if __name__=='__main__': main()
