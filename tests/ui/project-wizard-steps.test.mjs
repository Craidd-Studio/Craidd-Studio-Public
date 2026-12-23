// The wizard's steps under real clicks and key presses, in WebKitGTK, the engine the app uses.
// Needs no native build: Vite serves the real component to WebKitGTK's own MiniBrowser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createSocket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebDriver } from './lib/webdriver.mjs';

const enabled = process.env.CRAIDD_TEST_PROJECT_WIZARD === '1';
const minibrowser = [process.env.CRAIDD_MINIBROWSER, ...['/usr/lib', '/usr/libexec', '/usr/lib64', '/usr/lib/x86_64-linux-gnu']
  .map(directory => `${directory}/webkit2gtk-4.1/MiniBrowser`)].find(path => path && existsSync(path));

test('with a folder open, each step of the project wizard waits for its own click', { skip: !enabled, timeout: 60000 }, async t => {
  assert.ok(minibrowser, 'WebKitGTK MiniBrowser not found; set CRAIDD_MINIBROWSER');
  const cacheDir = await mkdtemp(join(tmpdir(), 'craidd-wizard-vite-'));
  const { createServer } = await import('vite');
  const server = await createServer({ cacheDir, logLevel: 'error', optimizeDeps: { entries: ['tests/ui/project-wizard.html'] }, server: { host: '127.0.0.1', port: 0, strictPort: false } });
  t.after(async () => { await server.close(); await rm(cacheDir, { recursive: true, force: true }); });
  await server.listen();
  const page = `http://127.0.0.1:${server.httpServer.address().port}/tests/ui/project-wizard.html`;

  const probe = createSocket(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address(); await new Promise(resolve => probe.close(resolve));
  const driver = spawn('WebKitWebDriver', [`--port=${port}`], { stdio: 'ignore' });
  t.after(() => driver.kill());
  const base = `http://127.0.0.1:${port}`;
  const until = async (what, check) => {
    for (const deadline = Date.now() + 20000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 100))) if (await check().catch(() => false)) return;
    assert.fail(`Timed out: ${what}`);
  };
  await until('WebKitWebDriver', async () => (await fetch(`${base}/status`)).ok);
  const { value } = await (await fetch(`${base}/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ capabilities: { alwaysMatch: {
    'webkitgtk:browserOptions': { binary: minibrowser, args: ['--automation'] } } } }) })).json();
  assert.ok(value.sessionId, JSON.stringify(value));
  const wd = new WebDriver(base, value.sessionId);
  t.after(() => wd.command('DELETE', '').catch(() => {}));

  const state = () => wd.execute('return { title: document.querySelector("#project-wizard-title")?.textContent, focused: document.activeElement?.id, calls: window.wizardCalls };');
  const open = async () => { await wd.command('POST', '/url', { url: page }); await until('wizard', async () => (await state()).title === 'Create a project'); };
  const button = text => wd.find(`//button[contains(normalize-space(.),${JSON.stringify(text)})]`);
  // Long enough for a stray form submission to reach the backend and change the step.
  const settle = () => new Promise(resolve => setTimeout(resolve, 500));

  for (const [how, press] of [
    ['a click', async () => wd.pointerClick(await button('Next'))],
    ['the Enter key', async () => wd.sendKeys(await button('Next'), '\uE007')],
  ]) {
    await open(); await press(); await settle();
    assert.deepEqual(await state(), { title: 'Make it yours', focused: 'project-wizard-title', calls: [] }, `${how} on Next opens Configure and stops there`);
  }
  await wd.pointerClick(await button('Review project'));
  await until('review', async () => (await state()).title === 'Ready to create');
  assert.deepEqual((await state()).calls, ['preview_project_creation']);
  await wd.pointerClick(await button('Back')); await settle();
  assert.equal((await state()).title, 'Make it yours');
  await wd.pointerClick(await button('Back')); await settle();
  assert.equal((await state()).title, 'Create a project');
  assert.deepEqual((await state()).calls, ['preview_project_creation'], 'going back never asks for another preview');
});
