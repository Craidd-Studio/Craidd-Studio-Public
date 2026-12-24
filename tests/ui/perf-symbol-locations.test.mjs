import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,writeFile,readFile} from 'node:fs/promises';
import {tmpdir,hostname,release} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {launch,openSolution,APP,ROOT} from './lib/harness.mjs';
import {showProfiler} from './lib/profiler.mjs';
const enabled=process.env.CRAIDD_TEST_PERF_SYMBOLS==='1';
async function button(app,label){await app.wd.click(await app.wd.find(`//button[normalize-space()=${JSON.stringify(label)}]`));}
async function value(app,label,text){await app.wd.execute('const e=document.querySelector(`[aria-label="${arguments[0]}"]`);Object.getOwnPropertyDescriptor(e.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,"value").set.call(e,String(arguments[1]));e.dispatchEvent(new Event("input",{bubbles:true}));',[label,text]);}
async function choose(app,label,text){await app.wd.execute('const e=document.querySelector(`[aria-label="${arguments[0]}"]`);e.value=String(arguments[1]);e.dispatchEvent(new Event("change",{bubbles:true}));',[label,text]);}
async function check(app,label,script){await app.waitFor(label,async()=>({done:await app.wd.execute(script)}),60000);}
test('Declare solution symbols, capture named stripped frames and inspect served provenance',{skip:!enabled,timeout:150000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'craidd-symbol-ui-')),solution=join(root,'Symbols.cln'),fixture=process.env.CRAIDD_SYMBOL_FIXTURE??join(root,'fixture');
 // Built fresh with g++ and binutils unless a prebuilt folder is given; build_fixture.py lists its layout.
 if(!process.env.CRAIDD_SYMBOL_FIXTURE)execFileSync('python3',[join(ROOT,'workspaces/profiling-symbol-locations/build_fixture.py'),fixture]);
 await writeFile(solution,'# keep this comment\n[solution]\nname="Symbol locations"\nversion="1.0"\nprojects=[]\n');const target=spawn(join(fixture,'build/fixture'),[join(fixture,'build/liblocation.so'),'2'],{stdio:['pipe','pipe','pipe']});let log='';target.stdout.on('data',v=>log+=v);target.stderr.on('data',v=>log+=v);t.after(async()=>{if(target.exitCode===null){target.stdin.end('stop\n');await new Promise(r=>target.once('exit',r));}});
 const app=await launch('perf-symbol-locations');t.after(async()=>{await app.close();});await app.waitFor('target ready',async()=>({done:log.includes('READY')}));await openSolution(app,solution);await showProfiler(app);await button(app,'Open metric imports');await button(app,'CPU sampling');
 await app.wd.click(await app.wd.find('//summary[normalize-space()="Debug-symbol locations · this solution"]'));await value(app,'Perf symbol locations',join(fixture,'elsewhere'));await button(app,'Save symbol locations');await check(app,'settings saved','return document.querySelector(".perf-symbol-settings")?.innerText.includes("Saved with this solution")');assert.ok((await readFile(solution,'utf8')).includes('# keep this comment'));assert.deepEqual(await app.invoke('perf_action',{request:{action:'symbolSettings'}}),[join(fixture,'elsewhere')]);
 await button(app,'Choose target…');await value(app,'Search processes',target.pid);await check(app,'target listed','return document.querySelectorAll(`[aria-label="Running processes"] [role=option]`).length===1');await app.wd.click(await app.wd.find('//*[@aria-label="Running processes"]//*[@role="option"]'));await button(app,'Profile only');await button(app,'CPU sampling');await value(app,'Perf duration',2);await choose(app,'Perf unwinding','dwarf');await button(app,'Review capture');await check(app,'review ready','return !!document.querySelector(".perf-plan")');await button(app,'Start capture');await check(app,'stripped hidden function resolved','return [...document.querySelectorAll(".perf-symbol")].some(e=>e.textContent.includes("hidden_symbol_location_hot"))');
 const capture=(await app.invoke('perf_action',{request:{action:'list'}}))[0];assert.ok(capture.symbolSearch.served.some(s=>s.debugFile.path.endsWith('arbitrary-artifact.elf')));assert.equal(target.exitCode,null);await button(app,'Coverage & details');await check(app,'served record','return document.querySelector(`[aria-label="Perf served symbols"]`)?.innerText.includes("Served by")');await app.wd.execute('document.querySelector(`[aria-label="Perf served symbols"]`).scrollIntoView({block:"center"})');await app.screenshot('01-served-symbols');
 const result={machine:hostname(),kernel:release(),binary:{path:APP,sha256:createHash('sha256').update(await readFile(APP)).digest('hex')},fixture,solution,capture,gates:{desktopSettings:'PASS',namedStrippedFrame:'PASS',servedProvenance:'PASS',targetSurvival:'PASS',humanAcceptance:'NOT TESTED'}};await writeFile(join(app.dir,'symbols-ui-results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({evidence:app.dir,gates:result.gates}));
});
