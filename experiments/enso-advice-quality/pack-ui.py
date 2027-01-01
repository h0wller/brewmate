"""Build only the product side. Never substitute the pure output for missing rows."""
import hashlib
import json
from pathlib import Path
from prepare_judges import checked_answers

corpus = Path('cases.json').read_bytes()
assert hashlib.sha256(corpus).hexdigest() == '7a83563cb899e766cadb3a37689495e3a832791838ef3bffe81bc7d820f99892'
cases = json.loads(corpus)['cases']
answers, audit = [], []
for case in cases:
    ident = case['id']
    row = json.loads(Path(f'/tmp/enso-{ident}.json').read_text())
    assert row['id'] == ident
    text = row.pop('text')
    answers.append(dict(id=ident, text=text))
    audit.append(dict(**row, endpoint=case['endpoint'], words=len(text.split()),
                      sha256=hashlib.sha256(text.encode()).hexdigest()))
product = Path('product.json')
product.write_text(json.dumps(dict(scope='full-ui', answers=answers), ensure_ascii=False, indent=2)+'\n')
Path('audit.json').write_text(json.dumps(audit, ensure_ascii=False, indent=2)+'\n')
checked_answers(product, 'full-ui', {c['id'] for c in cases}, 150)
