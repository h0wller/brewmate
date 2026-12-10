"""R1 directional/coverage arithmetic over the frozen primary ledger.

Research only. Input ECDs are nominal projected *visible* footprints supplied
by an upstream candidate, not independently authenticated measurements here.
This module cannot certify optical/annotation quality or authorize R2/release.
"""
from collections import Counter
from fractions import Fraction
import math
import re
from .manifest import selected_attempts

MAX_INSTANCES=512
MIN_INSTANCES=50
DEADBAND=Fraction(11,10)
MIN_ECD=Fraction(3,10)
OUTCOMES=('correct','reverse','indistinguishable','false_direction','incomparable')


def _diameters(values):
    if not isinstance(values,list) or len(values)>MAX_INSTANCES:
        raise ValueError('invalid ECD list or instance budget exceeded')
    result=[]
    for value in values:
        try:
            if type(value) not in (int,float) or not math.isfinite(value):
                raise ValueError('invalid ECD')
            v=Fraction(str(value))
        except (OverflowError,ValueError,TypeError) as e:
            raise ValueError('invalid ECD') from e
        if v<MIN_ECD: raise ValueError('sub-floor ECD in resolved inputs')
        result.append(v)
    return sorted(result)


def _median(sorted_values):
    n=len(sorted_values);return (sorted_values[(n-1)//2]+sorted_values[n//2])/2


def _candidate(item):
    if not isinstance(item,dict): raise ValueError('invalid candidate result')
    if item.get('status')=='incomparable':
        reason=item.get('reason')
        if set(item)!={'status','reason'} or not isinstance(reason,str) or not re.fullmatch(r'[a-z][a-z0-9-]{0,63}',reason):
            raise ValueError('invalid candidate refusal')
        return None,None,reason
    if item.get('status')!='ok' or set(item)!={'status','left_ecd_mm','right_ecd_mm'}:
        raise ValueError('invalid candidate output contract')
    left=_diameters(item['left_ecd_mm']);right=_diameters(item['right_ecd_mm'])
    if min(len(left),len(right))<MIN_INSTANCES:return None,None,'count'
    return _median(left),_median(right),None


def evaluate_primary(ledger,results):
    """Score all 12 slots, retaining every failure and stopped slot.

    ``results`` must contain exactly one result per selected acquisition SHA,
    never per discarded retry. Side order follows the immutable ledger. The
    score uses number median ECD and a symmetric 10% ratio deadband, inclusive
    of the boundary. Decimal spellings of finite input values are interpreted
    as exact rational numbers for threshold comparisons (not uncertainty).
    Directional gate only; upstream truth, quality, independence, evidence
    binding and complete candidate instance lists are separate prerequisites.
    Invalid contracts raise ValueError, never silently count as abstentions.
    """
    selected=selected_attempts(ledger)
    expected={v for v in selected.values() if v is not None}
    if not isinstance(results,dict) or set(results)!=expected:
        raise ValueError('candidate results do not match selected acquisition hashes')
    slots={};counts=Counter({k:0 for k in OUTCOMES});summary={};first=0
    for session in ledger['sessions']:
        sid=session['id'];session_slots=[]
        for shot in session['shots']:
            key=sid+'/'+shot['slot'];h=selected[key];ordered=shot['slot'].startswith('O')
            if shot['attempts'] and shot['attempts'][0]['status']=='pass':first+=1
            row={'sha256':h,'kind':'ordered' if ordered else 'same-material','outcome':'incomparable',
                 'reason':None,'d50_A_mm':None,'d50_B_mm':None,'log_ratio_B_A':None}
            if h is None:
                row['reason']='stopped' if not shot['attempts'] else 'acquisition-failed'
            else:
                left,right,reason=_candidate(results[h]);row['reason']=reason
                if reason is None:
                    # Ordered A1/B1; negative uses A2/A3 as stable control identities.
                    a,b=(left,right) if shot['left']==('A1' if ordered else 'A2') else (right,left)
                    separated=max(a,b)>DEADBAND*min(a,b)
                    outcome=('correct' if b>a else 'reverse') if separated and ordered else ('false_direction' if separated else 'indistinguishable')
                    row.update(outcome=outcome,d50_A_mm=float(a),d50_B_mm=float(b),log_ratio_B_A=math.log(float(b))-math.log(float(a)))
            slots[key]=row;counts[row['outcome']]+=1;session_slots.append(row)
        ordered_ok=all(x['outcome']=='correct' for x in session_slots if x['kind']=='ordered')
        usable_neg=sum(x['outcome']!='incomparable' for x in session_slots if x['kind']=='same-material')
        bad=any(x['outcome'] in ('reverse','false_direction') for x in session_slots)
        summary[sid]={'ordered_correct':ordered_ok,'usable_negative_slots':usable_neg,'direction_failure':bad}
    ordered_sessions=sum(x['ordered_correct'] for x in summary.values())
    failures=sum(x['direction_failure'] for x in summary.values());usable=len(slots)-counts['incomparable']
    ordered_counts=Counter({k:0 for k in ('correct','reverse','indistinguishable','incomparable')})
    negative_counts=Counter({k:0 for k in ('false_direction','indistinguishable','incomparable')})
    for row in slots.values():
        (ordered_counts if row['kind']=='ordered' else negative_counts)[row['outcome']]+=1
    directional=ordered_counts['correct']+ordered_counts['reverse']
    rates={'ordered_correct_all':ordered_counts['correct']/6,
           'reverse_among_directional':ordered_counts['reverse']/directional if directional else None,
           'false_direction_all_same_material':negative_counts['false_direction']/6,
           'usable_all':usable/12}
    gate=ledger.get('stop_reason') is None and ordered_sessions==3 and counts['false_direction']==0 and usable>=10 and all(x['usable_negative_slots']>=1 for x in summary.values())
    return {'kind':'r1-directional-arithmetic-only','synthetic_declared':ledger.get('synthetic') is True,
            'counts':dict(counts),'ordered_counts':dict(ordered_counts),'same_material_counts':dict(negative_counts),
            'rates':rates,'stop_reason':ledger.get('stop_reason'),'slots':slots,'sessions':summary,'usable_primary_slots':usable,
            'planned_primary_slots':len(slots),'first_attempt_acquisition_passes':first,
            'ordered_sessions_correct':ordered_sessions,'direction_failure_sessions':failures,
            'repeated_direction_failure':failures>=2,'directional_gate_passed':gate}
