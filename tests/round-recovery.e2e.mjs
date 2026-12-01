import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {_electron as electron} from 'playwright';
import {manualDataProfile} from './fixtures/manual-data-profile.mjs';

if (process.platform !== 'win32') throw new Error('Run this test on an interactive Windows desktop');
const root = path.resolve(import.meta.dirname, '..');
const executable = path.resolve(process.argv[2] || path.join(root, 'release/HexCompanion-win32-x64/HexCompanion.exe'));
const temp = await mkdtemp(path.join(tmpdir(), 'hex-rounds-'));
const fixtureExe = path.join(temp, 'HexRoundFixture.exe');
const phaseFile = path.join(temp, 'phase.txt');
const compile = promisify(execFile);
let app, page, fixture, fixtureExit;

// DOM activation leaves the independent test window in the foreground throughout both rounds.
const click = selector => page.locator(selector).first().evaluate(el => el.click());
const go = name => click(`[data-action="page"][data-page="${name}"]`);
const waitFor = (predicate, arg) => page.waitForFunction(predicate, arg, {timeout:45000, polling:100});
async function waitForRound(ids) {
  await waitFor(expected => {
    const state = JSON.parse(localStorage.getItem('hex-companion.session.v1'));
    return document.querySelector('.live-status')?.textContent.includes('本轮候选已确认')
      && expected.every((id, i) => state?.candidates[i] === id);
  }, ids);
}
try {
  await compile(path.join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), [
    '/nologo', '/target:winexe', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
    '/out:' + fixtureExe, path.join(import.meta.dirname, 'fixtures/RoundWindow.cs'),
  ]);
  app = await electron.launch({executablePath:executable, cwd:root, args:[],
    env:{...process.env, HEX_COMPANION_TEST_USER_DATA:await manualDataProfile(path.join(temp, 'profile'))}});
  page = await app.firstWindow();
  await go('stats');
  await page.locator('#stats-search').fill('艾希');
  await click('[data-action="stats-pick"][data-id="Ashe"]');
  await go('live');
  await page.evaluate(() => {
    window.roundEvents = [];
    window.desktop.onCapture(e => {
      if (e.type === 'game') return;
      window.roundEvents.push({type:e.type || 'ocr', roi:e.metrics?.roiMode, error:e.error?.code,
        foreground:e.foreground, text:e.frame?.text?.trim().slice(0, 120)});
      if (window.roundEvents.length > 300) window.roundEvents.shift();
    });
  });
  await writeFile(phaseFile, 'first');
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/index.html')).minimize());
  fixture = spawn(fixtureExe, [path.join(import.meta.dirname, 'fixtures/round-titles.png'), phaseFile], {stdio:'ignore'});
  fixtureExit = new Promise(resolve => fixture.once('exit', resolve));
  let size;
  for (let i=0; i<100 && !size; i++) {
    try { size = await readFile(phaseFile+'.ready', 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; await delay(100); }
  }
  assert.ok(size, 'the native test window became visible');
  console.log('Foreground fixture:', size.trim());
  await click('[data-action="live-refresh"]');
  await waitFor(() => Array.from(document.querySelectorAll('#capture-window option')).some(o => o.textContent.includes('Hex Round Recovery Fixture')));
  await page.locator('#capture-window').evaluate(select => {
    select.value = Array.from(select.options).find(o => o.textContent.includes('Hex Round Recovery Fixture')).value;
    select.dispatchEvent(new Event('change', {bubbles:true}));
  });
  await click('[data-action="live-start"]');
  await waitForRound(['ARAM_Firebrand','CriticalRhythm','ARAM_Marksmage']);
  await waitFor(() => window.roundEvents.some(e => e.roi === 'tracking' && e.type === 'heartbeat'));
  console.log('First round confirmed and tracking its title band.');
  await go('desk');
  await click('[data-action="choose"][data-id="ARAM_Firebrand"]');
  await go('live');
  await writeFile(phaseFile, 'gap');
  await waitFor(() => {
    const i = window.roundEvents.findIndex(e => e.roi === 'tracking' && e.error === 'FRAME_EMPTY');
    return i >= 0 && window.roundEvents.slice(i + 1).some(e => e.type === 'search-reset');
  });
  console.log('The old title band returned FRAME_EMPTY and the search widened.');
  await writeFile(phaseFile, 'second');
  await waitForRound(['ARAM_Homeguard','ARAM_FirstAidKit','ARAM_OceanSoul']);
  assert.equal(await page.locator('[data-action="live-stop"]').count(), 1);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('hex-companion.session.v1')).selected), ['ARAM_Firebrand']);
  await app.evaluate(async ({BrowserWindow}) => {
    for (let i=0; i<50; i++) {
      if (BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().endsWith('/overlay.html') && w.isVisible()).length === 3) return;
      await new Promise(resolve => setTimeout(resolve,100));
    }
    throw new Error('All three second-round card labels must be visible');
  });
  assert.equal(await page.evaluate(() => window.roundEvents.some(e => e.type === 'window-state' && e.foreground === false)), false);
  console.log('PASS: packaged GDI capture and local OCR recovered from an empty title band, retained the pick, and displayed all three new recommendations without restarting.');
} catch (error) {
  if (page && !page.isClosed()) console.error(await page.evaluate(() => ({
    status:document.querySelector('.live-status')?.innerText,
    windowOptions:document.querySelector('#capture-window')?.innerText,
    counts:window.roundEvents?.reduce((counts,e) => {
      const key=[e.type,e.roi,e.error].filter(Boolean).join('/');
      counts[key]=(counts[key] || 0)+1;
      return counts;
    }, {}),
    events:window.roundEvents?.slice(-18),
  })));
  throw error;
} finally {
  if (fixture && fixture.exitCode === null) {
    fixture.kill();
    await fixtureExit;
  }
  if (app) await app.close();
  await rm(temp, {recursive:true, force:true, maxRetries:8, retryDelay:250});
}
