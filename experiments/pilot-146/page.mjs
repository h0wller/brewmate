import * as pilot from './pilot.mjs';import {fixture,manifest} from './fixtures.mjs';
globalThis.pilot=pilot;globalThis.syntheticFixture=fixture;globalThis.syntheticManifest=manifest;
const el=document.getElementById('result');
const display=async(fn)=>{try{el.textContent=JSON.stringify(await fn(),null,2)}catch(e){el.textContent=String(e.message)}};
document.getElementById('seed').onclick=()=>display(()=>pilot.seedSynthetic(fixture()));
document.getElementById('activate').onclick=()=>display(()=>pilot.activate(manifest));
document.getElementById('check').onclick=()=>display(()=>pilot.status());
document.getElementById('download').onclick=()=>display(async()=>{const result=await pilot.exportEvidence();const blob=new Blob([JSON.stringify(result,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='pilot146-synthetic-evidence.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);return {exported:true,state:result.evidence.state}});
