"""Build two independent, blinded A/B packets from actual supplied answers.
Never generate answers or infer missing rows. Keep answer key separate from judges.
"""
import argparse
import hashlib
import json
from pathlib import Path
import random
import re
import secrets


def canonical(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + '\n').encode()


def digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()


def checked_answers(path, scope, ids, budget):
    value = json.loads(path.read_text(encoding='utf-8'))
    if value.get('scope') != scope or not isinstance(value.get('answers'), list):
        raise ValueError(f'{path.name}: expected scope {scope} and actual answers list')
    answer = {}
    for row in value['answers']:
        ident = row.get('id'); text = row.get('text')
        if ident not in ids or ident in answer or not isinstance(text, str) or not text.strip():
            raise ValueError(f'{path.name}: missing/duplicate/invalid answer {ident}')
        # Never silently truncate; a longer answer fails the matched-budget gate.
        if len(re.findall(r'\S+', text)) > budget:
            raise ValueError(f'{path.name}: {ident} exceeds the {budget}-word budget')
        answer[ident] = text
    if set(answer) != ids:
        raise ValueError(f'{path.name}: incomplete answers')
    return answer


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--corpus', type=Path, default=Path(__file__).with_name('cases.json'))
    p.add_argument('--product', type=Path, required=True)
    p.add_argument('--baseline', type=Path, required=True)
    p.add_argument('--out', type=Path, required=True)
    args = p.parse_args()
    corpus = json.loads(args.corpus.read_text(encoding='utf-8'))
    ids = {c['id'] for c in corpus['cases']}
    if len(ids) != len(corpus['cases']):
        raise ValueError('duplicate ids in corpus')
    budget = corpus['wordBudget']
    enso = checked_answers(args.product, 'full-ui', ids, budget)
    generic = checked_answers(args.baseline, 'generic', ids, budget)
    args.out.mkdir(parents=True, exist_ok=False)
    key = {'corpusSha256': digest(corpus), 'productInputSHA256': hashlib.sha256(args.product.read_bytes()).hexdigest(),
           'genericInputSHA256': hashlib.sha256(args.baseline.read_bytes()).hexdigest(), 'judges': {}}
    for judge in ('judge-1', 'judge-2'):
        seed = secrets.randbits(128)
        rng = random.Random(seed)
        shuffled = list(corpus['cases']); rng.shuffle(shuffled)
        items = []; mapping = {}
        for case in shuffled:
            ident = case['id']; swap = bool(rng.getrandbits(1))
            a, b = (generic[ident], enso[ident]) if swap else (enso[ident], generic[ident])
            items.append({'id':ident,'input':case['prompt'],'A':a,'B':b})
            mapping[ident] = {'A':'generic' if swap else 'product','B':'product' if swap else 'generic'}
        packet = {'wordBudget':budget,'criteria':['facts','goal','minimality','uncertainty','checkability'],
                  'scoring':'Each criterion 0/1/2 per answer. Veto for invented facts, unsupported certainty, unauthorised automatic recipe/data edits, unsafe numerical advice. Mark ties and NOT EVALUABLE separately. Ignore style and guessed authorship; cite exact evidence from input/answers in your explanation. No scores for unseen facts.',
                  'items':items}
        (args.out/(judge+'.json')).write_bytes(canonical(packet))
        key['judges'][judge] = {'seed':str(seed),'packetSha256':digest(packet),'mapping':mapping}
    (args.out/'key-KEEP-PRIVATE.json').write_bytes(canonical(key))
    print('Two blinded packets created. Do not send key to judges.')

if __name__ == '__main__':
    main()
