import copy
import hashlib
import unittest
from unittest.mock import patch

from src import annotation_metrics as am, binding, capture, tiles
from src.qa_integration import derive_scope, derive_acquisition_scope
from test_annotation_audit import setup, bundle
from test_qa_integration import CODEBOOK, ROSTER


def layouts_for(case):
    _, _, _, index, items = case
    return {h: None if ix is None else {
        'layout_sha256': ix['layout_sha256'],
        'paper_rects': copy.deepcopy(items[h]['paper_rects']),
    } for h, ix in index.items()}


def prelabel(case, layouts=None, digest=None):
    ledger, ei, arts, _, _ = case
    return derive_acquisition_scope(ledger, ei,
        binding.plan_digest(ledger, ei) if digest is None else digest,
        arts, layouts_for(case) if layouts is None else layouts,
        ROSTER, CODEBOOK, synthetic=True)


class PrelabelTests(unittest.TestCase):
    def test_scope_before_labels_matches_after_labels(self):
        case=setup(); l,ei,arts,ix,it=case
        before=prelabel(case)
        after=derive_scope(l,ei,binding.plan_digest(l,ei),arts,ix,it,ROSTER,CODEBOOK,synthetic=True)
        for key in ('scope','disposition','selected'):
            self.assertEqual(before[key],after[key])
        self.assertNotIn('documents',before)
        self.assertEqual(len(before['scope']['contexts']),2)
        self.assertEqual(len(before['disposition']['slots']),12)
        self.assertEqual(am.digest(before['scope']),am.digest(after['scope']))

    def test_no_annotation_reader_or_candidate_access(self):
        case=setup(); ls=layouts_for(case)
        case[3].clear();case[4].clear()
        with patch('src.annotation_metrics._read', side_effect=AssertionError('annotation accessed')), patch('src.b0.propose', side_effect=AssertionError('candidate accessed')):
            result=prelabel(case,ls)
        self.assertEqual(len(result['scope']['contexts']),2)

    def test_layout_inventory_and_hash_fail_closed(self):
        case=setup();ls=layouts_for(case);h=next(iter(ls))
        for invalid in ({}, {**ls,'f'*64:None}, {h:None}, {h:{**ls[h],'layout_sha256':'f'*64}}):
            with self.subTest(layout=invalid), self.assertRaises(ValueError):
                prelabel(case,invalid)
        with self.assertRaisesRegex(ValueError,'ledger-integrity'):
            prelabel(case,digest='f'*64)

    def test_layout_changes_cannot_match_prior_scope_anchor(self):
        case=setup();ls=layouts_for(case);h=next(iter(ls));before=prelabel(case)
        ls[h]['paper_rects'][0][0]+=1
        ls[h]['layout_sha256']=tiles.capture_layout_digest(h,case[1][h],ls[h]['paper_rects'])
        after=prelabel(case,ls)
        self.assertNotEqual(am.digest(before['scope']),am.digest(after['scope']))

    def test_invalid_refused_layout_keeps_retry_and_no_invented_context(self):
        case=setup(True);l,ei,arts,ix,it=case;h=next(iter(arts));it[h]['paper_rects']=[[0,0,1,1],[0,0,1,1]];ix[h]['layout_sha256']=tiles.capture_layout_digest(h,ei[h],it[h]['paper_rects'])
        for role in ('a','b','consensus'):it[h][role]=[];ix[h][role]=[]
        h2,art,d,item,idx=bundle();l['sessions'][0]['shots'][0]['attempts'].append({'number':2,'sha256':h2,'status':'pass','reason':None});arts[h2]=art;ei[h2]=d;ix[h2]=idx;it[h2]=item
        before=prelabel(case);rows=before['disposition']['slots']['S1/O1'];self.assertEqual(rows[0]['status'],'layout-unavailable');self.assertEqual(rows[0]['contexts'],[]);self.assertEqual(len(rows[1]['contexts']),2);self.assertEqual(before['selected']['S1/O1'],h2)
        self.assertEqual(before['scope'],derive_scope(l,ei,binding.plan_digest(l,ei),arts,ix,it,ROSTER,CODEBOOK,synthetic=True)['scope'])

    def test_eligible_invalid_layout_refuses(self):
        case=setup();ls=layouts_for(case);h=next(iter(ls));ls[h]['paper_rects']=[[0,0,1,1],[0,0,1,1]];ls[h]['layout_sha256']=tiles.capture_layout_digest(h,case[1][h],ls[h]['paper_rects'])
        with self.assertRaisesRegex(ValueError,'eligible-layout-invalid'):
            prelabel(case,ls)

    def test_undecodable_and_nofile_retained(self):
        case=setup();l,ei,arts,ix,it=case;h=next(iter(arts));raw,ev=arts.pop(h);ei.pop(h);ix.pop(h);it.pop(h);bad=b'not an image';n=hashlib.sha256(bad).hexdigest();ei[n]=capture.evidence_digest(n,ev);arts[n]=(bad,ev);ix[n]=it[n]=None
        l['sessions'][0]['shots'][0]['attempts']=[{'number':1,'sha256':n,'status':'fail','reason':'corrupt'},{'number':2,'sha256':None,'status':'fail','reason':'capture'}]
        result=prelabel(case);self.assertEqual(result['scope']['contexts'],{});self.assertEqual([x['status'] for x in result['disposition']['slots']['S1/O1']],['no-native-decode','declared-no-file']);self.assertEqual(len(result['disposition']['slots']),12)
