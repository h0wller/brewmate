from pathlib import Path
import subprocess
p = Path('candidate/src/sync/applyLocal.ts')
assert subprocess.check_output(['git','hash-object',str(p)],text=True).strip() == '314491c83761e592f6e9322dced8c24e169503fd'
s = p.read_text()
for call in ['saveSessions(d.sessions)', 'saveBeans(d.beans)', 'saveChecks(d.grindChecks)', 'saveDialInProfiles(d.dialInProfiles)']:
    old = 'write: () => ' + call
    assert s.count(old) == 1, old
    s = s.replace(old, 'write: () => markerSaved && ' + call)
p.write_text(s)
subprocess.run(['git','-C','candidate','diff','--check'],check=True)
print('PATCHED_BLOB',subprocess.check_output(['git','hash-object',str(p)],text=True).strip())
subprocess.run(['git','-C','candidate','diff','--','src/sync/applyLocal.ts'],check=True)
