"""QA-local development phase store. Not an authentication or role boundary.

All expected phase digests must be retained separately by the QA custodian.
Only the QA operator runs this module in a trusted, access-controlled local
folder. Never transfer its files to readers or the candidate. A single-process
rehearsal does not demonstrate independent participants or real chronology.
"""
from pathlib import Path
import copy
from . import annotation_metrics as am, blind_exchange as bx, phase_receipts as pr, manifest
from . import development_study as dev, qa_integration as qi
from .manual_label import read_json, save_new

READERS=('a','b')


def _task(scope,scope_sha,maps,map_hashes):
    pr._hash(scope,scope_sha,'scope-hash')
    pr._keys(scope,('version','synthetic','ledger_sha256','codebook_sha256','disposition_sha256','roster','contexts'),'scope-contract')
    pr._require(scope['version']=='qa-scope-proposal-v1' and type(scope['synthetic']) is bool,'scope-mode')
    pr._require(all(manifest._digest(scope[k]) for k in ('ledger_sha256','codebook_sha256','disposition_sha256')),'scope-digests')
    roster=scope['roster'];pr._keys(roster,(*pr.ROLES,'qa'),'roster-contract')
    pr._require(all(am._id(v) for v in roster.values()) and len(set(roster.values()))==4,'distinct-roles')
    contexts=scope['contexts'];pr._require(isinstance(contexts,dict) and 0<len(contexts)<=pr.MAX_TILES and all(am._id(k) for k in contexts),'context-inventory')
    pr._require(len({am.digest(c) for c in contexts.values()})==len(contexts),'duplicate-context')
    for ctx in contexts.values():am._context(ctx)
    pr._keys(maps,READERS,'mapping-roles');pr._keys(map_hashes,READERS,'mapping-anchors')
    aliases=set();crops={}
    for role in READERS:
        m=maps[role];pr._hash(m,map_hashes[role],'mapping-hash')
        pr._keys(m,('version','scope_sha256','role','manifest_sha256','mapping'),'mapping-contract')
        pr._require(m['version']=='qa-blind-map-v1' and m['scope_sha256']==scope_sha and m['role']==role and manifest._digest(m['manifest_sha256']),'mapping-scope')
        entries=m['mapping'];pr._require(isinstance(entries,dict) and len(entries)==len(contexts),'mapping-inventory')
        own={}
        for alias,row in entries.items():
            pr._keys(row,('context_id','crop_sha256'),'mapping-row');cid=row['context_id']
            pr._require(bx._alias(alias) and alias not in aliases and cid in contexts and cid not in own and manifest._digest(row['crop_sha256']),'mapping-row')
            aliases.add(alias);own[cid]=row['crop_sha256']
        if role=='a':crops=own
        else:pr._require(own==crops,'reader-crop-mismatch')
    return {'version':'development-custody-task-v1','scope':scope,'scope_sha256':scope_sha,'maps':maps,'map_hashes':map_hashes}


def initialize(root,scope,scope_sha,maps,map_hashes):
    """Freeze a prelabel task after the separately pinned acquisition/export.

    Return its digest for separate QA retention. No raw photos are stored here.
    Caller must provide the exact verified development prelabel scope/mappings.
    """
    task=_task(scope,scope_sha,maps,map_hashes);h=am.digest(task)
    root=Path(root);root.mkdir(mode=0o700,exist_ok=False)
    save_new(root/'task.json',task)
    return h


class ReaderGeometryError(ValueError):
    """Return this reader's opaque alias, object and failure only, via QA."""
    def __init__(self,alias,object_id,reason):
        self.alias=alias;self.object_id=object_id;self.reason=reason
        super().__init__(f'{alias}: {object_id}: {reason}')


class Custody:
    def __init__(self,root,expected_task_sha256,*,acquisition=None):
        self.root=Path(root);self.expected_task_sha256=expected_task_sha256
        self.acquisition=acquisition
        self._load_task()

    def _load_task(self):
        task=read_json(self.root/'task.json');pr._hash(task,self.expected_task_sha256,'task-hash')
        pr._keys(task,('version','scope','scope_sha256','maps','map_hashes'),'task-contract')
        pr._require(task==_task(task['scope'],task['scope_sha256'],task['maps'],task['map_hashes']),'task-contract')
        return task

    @staticmethod
    def _receipt(task,role,docs):
        s=task['scope'];pr._keys(docs,s['contexts'],'document-inventory')
        for cid,doc in docs.items():
            am._read(doc,am.digest(doc),s['contexts'][cid],True)
            pr._require(doc['annotator_id']==s['roster'][role],'document-roster')
        return {'version':'qa-reader-proposal-v1','phase':'before-adjudication','role':role,'scope_sha256':task['scope_sha256'],'qa_id':s['roster']['qa'],'documents':{cid:am.digest(doc) for cid,doc in docs.items()}}

    def _preflight_geometry(self,t,role,docs):
        # Recheck source/evidence/layout bytes against the already frozen task
        # before EVERY reader commitment. No caller-supplied geometry, no
        # reader-supplied calibration, no cached verdict or opt-out.
        pr._require(isinstance(self.acquisition,(tuple,list)) and len(self.acquisition)==5,'verified-acquisition-required')
        ledger,index,digest,artifacts,layouts=self.acquisition
        s=t['scope'];synthetic=s['synthetic']
        pr._require(digest==s['ledger_sha256'],'acquisition-task-mismatch')
        audit=dev._replay(ledger,index,digest,artifacts,synthetic)
        pr._require(audit['verified'],'ledger-integrity')
        derived=qi._derive_acquisition(ledger,index,digest,artifacts,layouts,s['roster'],s['codebook_sha256'],audit,synthetic=synthetic)
        pr._hash(derived['scope'],t['scope_sha256'],'acquisition-scope-hash')
        aliases={row['context_id']:alias for alias,row in t['maps'][role]['mapping'].items()}
        # Refused captures have no measurable geometry in the final report.
        # Excluded classes and ignore regions remain unmeasured, not relabeled.
        for cid,geometry in derived['geometry'].items():
            doc=docs[cid];ctx=s['contexts'][cid]
            for key,result in qi._measure_clear(ctx,doc,am.digest(doc),geometry):
                if not result['resolved']:
                    raise ReaderGeometryError(aliases[cid],key,result['reason'])

    def commit_reader(self,role,submission):
        pr._require(role in READERS,'reader-role');t=self._load_task()
        docs=bx.bind_submission(t['scope'],t['scope_sha256'],t['maps'][role],t['map_hashes'][role],submission)
        self._preflight_geometry(t,role,docs)
        record={'task_sha256':self.expected_task_sha256,'documents':docs,'receipt':self._receipt(t,role,docs)}
        pin=am.digest(record);save_new(self.root/f'reader-{role}.json',record);return pin

    def _prior(self,pins):
        t=self._load_task();pr._keys(pins,READERS,'reader-pins')
        docs={cid:{} for cid in t['scope']['contexts']};receipts={};anchors={'scope':t['scope_sha256']}
        for role in READERS:
            record=read_json(self.root/f'reader-{role}.json');pr._hash(record,pins[role],'reader-record-hash')
            pr._keys(record,('task_sha256','documents','receipt'),'reader-record')
            pr._require(record['task_sha256']==self.expected_task_sha256 and record['receipt']==self._receipt(t,role,record['documents']),'reader-record-contract')
            receipts[role]=record['receipt'];anchors[role]=am.digest(record['receipt'])
            for cid,doc in record['documents'].items():docs[cid][role]=doc
        return t,docs,receipts,anchors

    @staticmethod
    def _packet(t,docs):
        m=t['maps']['a'];anns={}
        for alias,row in m['mapping'].items():
            anns[alias]={role:{'crop_sha256':row['crop_sha256'],**{k:docs[row['context_id']][role][k] for k in ('exhaustive','objects','ignore_runs')}} for role in READERS}
        return {'version':'blind-adjudication-v1','manifest_sha256':m['manifest_sha256'],'annotations':anns}

    def reveal(self,pins):
        """Both independently retained record pins required before disclosure.

        Return only the reviewer packet (A aliases), and a QA-private reveal
        pin. Supply A's already verified public crops to the reviewer separately.
        Never transmit this store, its scope, mappings or source IDs.
        """
        t,docs,_,_=self._prior(pins);packet=self._packet(t,docs)
        record={'task_sha256':self.expected_task_sha256,'reader_pins':dict(pins),'packet':packet}
        h=am.digest(record);save_new(self.root/'reveal.json',record);return copy.deepcopy(packet),h

    def finalize(self,expected_reveal_sha256,consensus,decisions):
        rev=read_json(self.root/'reveal.json');pr._hash(rev,expected_reveal_sha256,'reveal-hash')
        pr._keys(rev,('task_sha256','reader_pins','packet'),'reveal-contract')
        t,docs,receipts,anchors=self._prior(rev['reader_pins']);s=t['scope'];m=t['maps']['a']
        pr._require(rev['task_sha256']==self.expected_task_sha256 and rev['packet']==self._packet(t,docs),'reveal-contract')
        # The third reviewer edits the same native crops as A, not a resampled
        # consensus canvas. Bind exact aliases through the frozen map, then use
        # the distinct consensus ID from QA's roster (never reader supplied).
        cdocs=bx.bind_submission(s,t['scope_sha256'],m,t['map_hashes']['a'],consensus)
        pr._keys(decisions,m['mapping'],'review-decision-inventory')
        log={m['mapping'][alias]['context_id']:rows for alias,rows in decisions.items()}
        for cid,doc in cdocs.items():
            doc['annotator_id']=s['roster']['consensus'];docs[cid]['consensus']=doc
        receipts['consensus']={'version':'qa-consensus-proposal-v1','phase':'after-adjudication','scope_sha256':anchors['scope'],'qa_id':s['roster']['qa'],'a_receipt_sha256':anchors['a'],'b_receipt_sha256':anchors['b'],'documents':{cid:am.digest(doc) for cid,doc in cdocs.items()},'decisions_sha256':am.digest(log)}
        anchors['consensus']=am.digest(receipts['consensus'])
        report=pr._verify_chain(s,docs,log,receipts,anchors,synthetic=s['synthetic'])
        pr._require(report['receipt_chain_consistent'],report['reason'] or 'chain')
        qa={'version':'qa-development-journal-v1','ledger_sha256':s['ledger_sha256'],'codebook_sha256':s['codebook_sha256'],'roster':s['roster'],'anchors':anchors}
        final={'task_sha256':self.expected_task_sha256,'reveal_sha256':expected_reveal_sha256,'documents':docs,'decisions':log,'receipts':receipts,'qa_record':qa}
        pin=am.digest(final);save_new(self.root/'final.json',final);return pin

    def _final(self,pin):
        t=self._load_task();f=read_json(self.root/'final.json');pr._hash(f,pin,'final-hash')
        pr._keys(f,('task_sha256','reveal_sha256','documents','decisions','receipts','qa_record'),'final-contract')
        pr._require(f['task_sha256']==self.expected_task_sha256,'final-task')
        s=t['scope'];qa=f['qa_record'];pr._keys(qa,('version','ledger_sha256','codebook_sha256','roster','anchors'),'qa-record')
        pr._require(qa['version']=='qa-development-journal-v1' and qa['ledger_sha256']==s['ledger_sha256'] and qa['codebook_sha256']==s['codebook_sha256'] and qa['roster']==s['roster'] and qa['anchors']['scope']==t['scope_sha256'],'qa-scope')
        r=pr._verify_chain(s,f['documents'],f['decisions'],f['receipts'],qa['anchors'],synthetic=s['synthetic']);pr._require(r['receipt_chain_consistent'],r['reason'] or 'chain')
        return f

    def candidate(self,expected_final_sha256):
        """Export only data to evaluate, not the independently held anchor."""
        f=self._final(expected_final_sha256);return {k:f[k] for k in ('documents','decisions','receipts')}

    def qa_record(self,expected_final_sha256):
        """QA sends record + digest through a separate trusted channel."""
        qa=self._final(expected_final_sha256)['qa_record'];return qa,am.digest(qa)
