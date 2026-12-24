// Native M1 usability checks. File chooser/screen-reader/human gates stay separate.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {launch,openSolution} from './lib/harness.mjs';
import {showProfiler,resizeProfiler} from './lib/profiler.mjs';
import {sourceId,openPaths,showView,applyInterpretation} from './lib/metrics.mjs';
const enabled=process.env.CRAIDD_TEST_METRICS==='1';
async function button(app,text){
  await app.wd.execute('const el=[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===arguments[0]);el?.scrollIntoView({block:"center"});',[text]);
  await app.wd.click(await app.wd.find(`//button[normalize-space()=${JSON.stringify(text)}]`));
}
async function value(app,selector,text){await app.wd.execute(`const el=document.querySelector(arguments[0]);const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,arguments[1]);el.dispatchEvent(new Event('input',{bubbles:true}));`,[selector,String(text)]);}

test('Metric M1 public-release UX: compact widths, keyboard, retained inspection and retries',{skip:!enabled,timeout:120000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'craidd-metric-ux-'));const runtime=join(root,'runtime');await mkdir(runtime,{mode:0o700});
  const solution=join(root,'Metrics.cln'),csv=join(root,'run.csv'),sections=join(root,'run-sections.csv'),notes=join(root,'notes.txt');
  await writeFile(notes,'Return to metric inspection without losing its range.\n');
  await writeFile(solution,'[solution]\nname="Metric UX"\nversion="1.0"\nprojects=[]\n');
  await writeFile(csv,`time_s,value_ms,note\n0,1,start\n1,99,${'LongAttribute'.repeat(45)}\n2,bad,rejected\n3,2,end\n`);
  await writeFile(sections,'time_s,section_ms\n0,1\n1,80\n3,1\n');const original=await readFile(csv);
  const app=await launch('metric-ux',{environment:{XDG_RUNTIME_DIR:runtime}});t.after(()=>app.close());
  await openSolution(app,solution);await showProfiler(app);
  assert.equal(await app.wd.execute('return !!document.querySelector(".metric-import-panel")'),false);
  for(const width of [288,360,420]){
    await resizeProfiler(app,width);
    const sidebar=await app.wd.execute('const p=document.querySelector("[aria-label=\\"Profiler sidebar\\"]");return {width:p.getBoundingClientRect().width,csv:!!p.querySelector(".metric-import-panel"),standard:!!p.querySelector("[aria-label=\\"Compact Profiler\\"]")};');
    assert.equal(sidebar.csv,false);assert.equal(sidebar.standard,true);await app.screenshot(`00-standard-sidebar-${width}`);app.record('standard-sidebar',{requestedWidth:width,...sidebar});
  }
  await app.wd.execute('const b=[...document.querySelectorAll("button")].find(b=>b.textContent==="Open metric imports");b.focus()');await app.wd.keys('\uE007');
  await app.waitFor('keyboard opens editor-only analysis',async()=>({done:await app.wd.execute('return !!document.querySelector("[aria-label=\\"Profiler editor\\"] .metric-empty")&&!document.querySelector("[aria-label=\\"Right panel\\"]")')}));
  const focus={action:'Open metric imports',method:'native Enter key'};
  await app.screenshot('01-empty-editor');
  await openPaths(app);
  await value(app,'[aria-label="Metric import paths"]',join(root,'missing.csv'));await button(app,'Import paths');
  await app.waitFor('error visible',async()=>({done:await app.wd.execute('return !!document.querySelector(".metric-import-panel [role=alert]")')}));
  await value(app,'[aria-label="Metric import paths"]',csv+'\n'+sections);await button(app,'Import paths');
  await app.waitFor('retry imported',async()=>({done:await app.wd.execute('return !!document.querySelector("[aria-label=\\"Metric range graph\\"]")')}));
  assert.equal(await app.wd.execute('return !!document.querySelector(".metric-import-panel [role=alert]")'),false);
  const id=await sourceId(app);
  const action=request=>app.invoke('metric_action',{request});
  // value_ms is the only numeric column that is not a clock, so it is plotted without choosing it.
  assert.equal(await app.wd.execute('return document.querySelector("[aria-label=\\"Metric range graph\\"]").dataset.column'),'1');
  await app.wd.click(await app.wd.find('//button[@aria-label="Zoom in"]'));
  await app.waitFor('selected range',async()=>({done:await app.wd.execute('return document.querySelector("[aria-label=\\"Metric range graph\\"]")?.getAttribute("data-start")==="1"')}));
  await value(app,'[aria-label="Metric row number"]',2);
  await app.wd.execute('document.querySelector("[aria-label=\\"Metric row number\\"]").focus()');await app.wd.keys('\uE007');
  await app.waitFor('keyboard row inspection',async()=>({done:await app.wd.execute('return document.querySelector("[aria-label=\\"Inspected metric row\\"] h3")?.textContent.startsWith("Row 2")')}));
  await button(app,'Process / Gold');await button(app,'Imported metrics');
  await app.waitFor('retained source inspection',async()=>({done:await app.wd.execute('const g=document.querySelector("[aria-label=\\"Metric range graph\\"]");return g?.getAttribute("data-start")==="1"&&g?.getAttribute("data-end")==="2"&&g?.getAttribute("data-column")==="1"&&document.querySelector("[aria-label=\\"Inspected metric row\\"] h3")?.textContent.startsWith("Row 2")')}));
  assert.equal(await app.invoke('get_profile'),null,'source switching never starts a collector');
  await app.wd.click(await app.wd.find("//*[@title='"+notes+"']"));
  await app.waitFor('code restores standard sidebar',async()=>({done:await app.wd.execute('return !!document.querySelector("[aria-label=\\"Profiler sidebar\\"] [aria-label=\\"Compact Profiler\\"]")&&!document.querySelector(".metric-import-panel")')}));
  await button(app,'Open metric imports');
  await app.waitFor('code to metrics retains range and row',async()=>({done:await app.wd.execute('return document.querySelector("[aria-label=\\"Metric range graph\\"]")?.getAttribute("data-start")==="1"&&document.querySelector("[aria-label=\\"Inspected metric row\\"] h3")?.textContent.startsWith("Row 2")')}));
  for(const width of [900,1280,1600]){
    await app.wd.command('POST','/window/rect',{width,height:1000});
    const layout=await app.wd.execute(`const panel=document.querySelector('.metric-import-panel'),results=panel.querySelector('.profiler-results'),graph=panel.querySelector('[aria-label="Metric range graph"]'),rect=results.getBoundingClientRect();
    const outside=[...panel.querySelectorAll('button,input,select')].filter(el=>!el.closest('.metric-settings')).filter(el=>{const r=el.getBoundingClientRect();return r.width&&r.height&&(r.left<rect.left-2||r.right>rect.right+2);}).map(el=>el.textContent||el.getAttribute('aria-label'));
    return {panelWidth:panel.getBoundingClientRect().width,clientWidth:results.clientWidth,scrollWidth:results.scrollWidth,chartHeight:graph.getBoundingClientRect().height,outside};`);
    assert.ok(layout.scrollWidth<=layout.clientWidth+2,JSON.stringify(layout));assert.deepEqual(layout.outside,[]);
    // Was exactly 150, the old chart's fixed height. The chart now fills its pane and stops shrinking at 140.
    assert.ok(layout.chartHeight>=140,JSON.stringify(layout));
    await app.wd.execute('document.querySelector("[aria-label=\\"Imported metric timeline\\"]").scrollIntoView({block:"center"})');await app.screenshot(`02-editor-${width}`);
    app.record('import-editor-layout',{windowWidth:width,...layout});
  }
  // Was x1="500" in the old 1000-unit chart. The new one is drawn in pixels, so compare the mark with the plot area's centre.
  const single=await app.wd.execute(`const g=document.querySelector('[aria-label="Metric range graph"]'),marks=[...g.querySelectorAll('.metric-lone-point')].map(e=>e.getBoundingClientRect()),area=[...g.querySelectorAll('.metric-gridline.is-vertical')].map(e=>e.getBoundingClientRect().left);
    return {marks:marks.map(r=>({x:r.left+r.width/2,width:r.width,height:r.height})),centre:(Math.min(...area)+Math.max(...area))/2};`);
  assert.equal(single.marks.length,1,JSON.stringify(single));
  assert.ok(single.marks[0].width>=4&&single.marks[0].height>=4&&Math.abs(single.marks[0].x-single.centre)<=1,'single-row chart stays visible and centred: '+JSON.stringify(single));
  assert.ok(await app.wd.execute('return !!document.querySelector(".metric-long-value summary")'),'long attributes have an explicit full-value disclosure');
  await showView(app,'Columns…');await value(app,'[aria-label="Metric join tolerance"]','0.5');await button(app,'Stage join rule');await applyInterpretation(app);
  await app.waitFor('toleranced rule',async()=>({done:(await action({op:'status',id})).joins[0]?.tolerance===0.5}));
  const before=(await action({op:'status',id})).tables[0];
  await value(app,'[aria-label="Unit time_s"]','ms');await button(app,'Preview interpretation'); // refused here, before Apply
  await app.waitFor('unit conflict',async()=>({done:await app.wd.execute('return document.querySelector(".metric-import-panel [role=alert]")?.textContent.includes("Toleranced joins require numeric keys with the same declared unit")')}));
  assert.equal((await action({op:'status',id})).tables[0].interpretationRevision,before.interpretationRevision);
  await value(app,'[aria-label="Unit time_s"]','s');await applyInterpretation(app);
  await app.waitFor('corrected retry rendered',async()=>{const revision=(await action({op:'status',id})).tables[0].interpretationRevision;const ui=await app.wd.execute('return {alerts:[...document.querySelectorAll(".metric-import-panel [role=alert]")].map(el=>el.textContent),notices:[...document.querySelectorAll(".metric-import-panel [role=status]")].map(el=>el.textContent)}');return {done:revision>before.interpretationRevision&&!ui.alerts.length&&ui.notices.some(v=>v.startsWith("Interpretation, companion links and threshold lines applied.")),revision,before:before.interpretationRevision,...ui};});
  assert.equal(await app.wd.execute('return !!document.querySelector(".metric-import-panel [role=alert]")'),false);
  const final=await app.wd.execute(`const p=document.querySelector('.metric-import-panel'),r=p.querySelector('.profiler-results');return {clientWidth:r.clientWidth,scrollWidth:r.scrollWidth,join:[...p.querySelectorAll('.metric-interpretation li')].map(e=>e.textContent)};`);
  // The scope and the chart moved to views of their own, and the chart's description now has a generated id.
  await showView(app,'File details');final.snapshotScope=await app.wd.execute('return [...document.querySelectorAll(".metric-document p")].map(e=>e.textContent).find(v=>v.startsWith("Snapshot scope"))');
  await showView(app,'Time series');await app.waitFor('chart shown again',async()=>({done:await app.wd.execute('return !!document.querySelector("[aria-label=\\"Metric range graph\\"]")')}));
  final.description=await app.wd.execute('return document.getElementById(document.querySelector("[aria-label=\\"Metric range graph\\"]").getAttribute("aria-describedby"))?.textContent');
  assert.ok(final.scrollWidth<=final.clientWidth+2,JSON.stringify(final));assert.ok(final.snapshotScope.includes('rows 2–2'));assert.equal(final.join.length,1);assert.match(final.join[0],/run\.csv \[time_s\] ↔ run-sections\.csv \[time_s\] · ±0\.5/);assert.match(final.description,/value_ms/);
  assert.deepEqual(await readFile(csv),original);
  await app.wd.execute('document.querySelector("[aria-label=\\"Imported metric timeline\\"]").scrollIntoView({block:"center"})');await app.screenshot('03-editor-analysis');
  app.record('keyboard-state-error-recovery',{focus,final,producerBytesUnchanged:true,rangeAndRowSurvivedSourceAndHostSwitch:true});
  console.log(JSON.stringify({evidence:app.dir,final},null,2));
});
