"""Prüft den gemeinsamen Korpus (backend/test/fixtures/planV2Corpus.json) gegen die
Referenz check.py — dieselben Fälle laufen in backend/test/planV2.test.js gegen Zod.
Aufruf (Python 3.10+, jsonschema 4.x): python docs/plan-v2/corpus_check.py"""
import copy, json, sys
from pathlib import Path

here = Path(__file__).parent
sys.path.insert(0, str(here))
from check import validate  # noqa: E402

root = here.parent.parent / 'backend' / 'test' / 'fixtures'
plan = json.loads((root / 'foundation.v2.json').read_text(encoding='utf-8'))
cases = json.loads((root / 'planV2Corpus.json').read_text(encoding='utf-8'))['cases']
bad = []
for case in cases:
    q = copy.deepcopy(plan)
    at = q
    *prefix, last = case['path'].split('.')
    for x in prefix:
        at = at[int(x) if x.isdigit() else x]
    at[int(last) if last.isdigit() and isinstance(at, list) else last] = case['value']
    try:
        validate(q)
        ok = True
    except (ValueError, KeyError, TypeError, IndexError):
        ok = False
    if ok != case['valid']:
        bad.append(case)
print('OK' if not bad else f'MISMATCH: {bad}', f'({len(cases)} Fälle)')
sys.exit(1 if bad else 0)
