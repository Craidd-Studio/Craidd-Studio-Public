// Steps through the chart-first metric editor (a1b3073), using only controls a user can reach.

/** The selected import. The "Source set" menu appears only once there are two, so it cannot say. */
export const sourceId = app => app.wd.execute('return document.querySelector(".metric-import-panel").dataset.sourceId');

/** Inspecting a row opens the Inspector. In a narrow editor it lies over the view tabs and "Inspect row" until closed. */
export async function closeInspector(app) {
  const shown = await app.wd.execute(`return !!document.querySelector('[aria-label="Close metric inspector"]')?.getClientRects().length`);
  if (shown) await app.wd.click(await app.wd.find('//button[@aria-label="Close metric inspector"]'));
}

export async function showView(app, label) {
  await closeInspector(app);
  await app.wd.click(await app.wd.find(`//nav[@aria-label="Metric analysis views"]//button[normalize-space()=${JSON.stringify(label)}]`));
}

/** Each file of an import keeps its own view. The list scrolls inside a short pane, so bring the file into view first. */
export async function selectFile(app, name) {
  await app.wd.execute('[...document.querySelectorAll(".analysis-source")].find(b=>b.querySelector("strong")?.textContent.trim()===arguments[0]).scrollIntoView({block:"center"})', [name]);
  await app.wd.click(await app.wd.find(`//button[contains(@class,"analysis-source")][strong[normalize-space()=${JSON.stringify(name)}]]`));
}

/** Paths are shown under the empty view, and under File details once a source is open. */
export async function openPaths(app) {
  const visible = 'return !!document.querySelector(".metric-paths")';
  if (!await app.wd.execute(visible)) await showView(app, 'File details');
  await app.waitFor('import by path', async () => ({ done: await app.wd.execute(visible) }));
  if (await app.wd.execute('const d=document.querySelector(".metric-paths");d.scrollIntoView({block:"center"});return d.open')) return;
  await app.wd.click(await app.wd.find('//details[contains(@class,"metric-paths")]/summary'));
  await app.waitFor('import by path open', async () => ({ done: await app.wd.execute('return document.querySelector(".metric-paths").open') }));
}

async function press(app, label) {
  await app.waitFor(`${label} ready`, async () => ({ done: await app.wd.execute('const b=[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===arguments[0]);b?.scrollIntoView({block:"center"});return !!b&&!b.disabled', [label]) }));
  await app.wd.click(await app.wd.find(`//button[normalize-space()=${JSON.stringify(label)}]`));
}

/** Edits are staged: Apply stays disabled until the current draft has been previewed. */
export async function applyInterpretation(app) {
  await press(app, 'Preview interpretation');
  await press(app, 'Apply interpretation');
}
