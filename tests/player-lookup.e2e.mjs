// Exercise the packaged UI, native directory picker result, IPC, TLS and LCU responses together.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import https from 'node:https';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {_electron as electron} from 'playwright';
import {manualDataProfile} from './fixtures/manual-data-profile.mjs';

const root = path.resolve(import.meta.dirname, '..');
const temp = await mkdtemp(path.join(tmpdir(),'hex-player-'));
const directory = path.join(temp,'Game','LeagueClient');
const sample = {gameName:'河道观察员', tagLine:'00001'};
const target = 'fixture-player', teammate = 'fixture-teammate';
let outcome = 'history', server, app;
const seen = [];

function game(id, championId, stats) {
  return {gameId:id, queueId:2400, platformId:'HN1', gameCreation:Date.UTC(2026,10,28,10,37)-3600000*(901-id),
    gameDuration:1187, participantIdentities:[{participantId:1,player:{puuid:teammate}},{participantId:2,player:{puuid:target}}],
    participants:[{participantId:1,championId:17,stats:{playerAugment1:111111}},
      {participantId:2,championId,stats}]};
}
function fixture(req,res) {
  const url = new URL(req.url, 'https://localhost');
  const route = url.pathname;
  seen.push(route);
  function send(status,value) {
    res.writeHead(status, {'Content-Type':'application/json'});
    res.end(JSON.stringify(value));
  }
  if (req.method !== 'GET' || req.headers.authorization !== 'Basic '+Buffer.from('riot:sample-password').toString('base64'))
    return send(401,{});
  if (route === '/lol-summoner/v1/alias/lookup' && url.searchParams.get('gameName') === sample.gameName && url.searchParams.get('tagLine') === sample.tagLine)
    return send(200,{alias:sample, puuid:target});
  if (route === '/lol-summoner/v2/summoners/puuid/'+target) return send(200,{...sample,puuid:target,privacy:'PUBLIC'});
  if (route === '/lol-match-history/v1/products/lol/'+target+'/matches') {
    if (outcome === 'denied') return send(403,{});
    const ordinary = {queueId:450,gameId:999};
    const summary = game(901,157,{win:true,kills:14,deaths:6,assists:17});
    return send(200,{games:{games:outcome === 'empty' ? [ordinary] : [
      ordinary, summary, game(900,22,{win:false,kills:8,deaths:7,assists:21,playerAugment1:1022,playerAugment2:1092,playerAugment3:1025,playerAugment4:0}),
      game(899,17,{win:true,kills:11,deaths:5,assists:20})]}});
  }
  if (route === '/lol-match-history/v1/games/901') return send(200,game(901,157,{win:true,kills:14,deaths:6,assists:17,
    playerAugment1:1036,playerAugment2:1092,playerAugment3:1019,playerAugment4:0}));
  if (route === '/lol-match-history/v1/games/899') return send(200,game(899,17,{win:true,kills:11,deaths:5,assists:20}));
  return send(404,{});
}
try {
  await mkdir(directory,{recursive:true});
  const profile = await manualDataProfile(path.join(temp,'profile'));
  const keyFile = path.join(temp,'key.pem'), certFile = path.join(temp,'cert.pem');
  const configFile = path.join(temp,'openssl.cnf');
  await writeFile(configFile, '[req]\ndistinguished_name=dn\nx509_extensions=extensions\nprompt=no\n[dn]\nCN=127.0.0.1\n[extensions]\nsubjectAltName=IP:127.0.0.1\n');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-config',configFile,
    '-keyout',keyFile,'-out',certFile],{stdio:'ignore',windowsHide:true});
  const cert = await readFile(certFile,'utf8');
  server = https.createServer({key:await readFile(keyFile),cert}, fixture);
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const lockfile = path.join(directory,'lockfile');
  await writeFile(lockfile, 'LeagueClient:1000:'+server.address().port+':sample-password:https');
  const executablePath = process.argv[2] && path.resolve(process.argv[2]);
  app = await electron.launch({cwd:root,args:executablePath ? [] : [root], ...(executablePath ? {executablePath} : {}),
    env:{...process.env,HEX_COMPANION_TEST_USER_DATA:profile}});
  const page = await app.firstWindow();
  await page.locator('[data-page="player-lookup"]').first().click();
  await app.evaluate(({dialog}, directory) => { dialog.showOpenDialog = async () => ({canceled:false,filePaths:[directory]}); }, path.dirname(directory));
  await page.locator('[data-action="lookup-directory"]').click();
  const input = page.locator('#lookup-id'), submit = page.locator('#lookup-form [type=submit]');
  const message = page.locator('.lookup-message');
  const query = async expected => {
    await input.fill(sample.gameName+'＃'+sample.tagLine);
    await submit.click();
    await page.waitForFunction(phrase=>document.querySelector('.lookup-message')?.textContent.includes(phrase),expected);
  };
  // First confirm the actual bundled trust store rejects the synthetic local service.
  await query('证书');
  assert.equal(seen.length,0);
  // Trust only this test server for this Electron process. Production code has no fixture switch.
  await app.evaluate((_electron, {port,cert}) => {
    const https = process.getBuiltinModule('https'), get = https.get;
    https.get = function(options,...rest) {
      if (options.host === '127.0.0.1' && options.port === port)
        return get.call(this,{...options,ca:cert},...rest);
      return get.call(this,options,...rest);
    };
  }, {port:server.address().port,cert});
  await query('已找到 3 场');
  const rows = page.locator('.lookup-match');
  assert.equal(await rows.count(),3);
  const first = await rows.nth(0).innerText();
  assert.match(first,/14 \/ 6 \/ 17/);
  assert.match(first,/火上浇油/);
  assert.match(first,/对局平台 HN1/);
  assert.doesNotMatch(first,/111111/);
  assert.match(await rows.nth(2).innerText(),/无法确认选择/);
  if (process.env.HEX_LOOKUP_SCREENSHOT) {
    await page.locator('#player-lookup img').evaluateAll(imgs=>Promise.all(imgs.map(img=>img.decode())));
    await page.locator('#player-lookup').screenshot({path:process.env.HEX_LOOKUP_SCREENSHOT});
  }
  outcome='empty';
  await query('未找到可核实');
  assert.equal(await rows.count(),0);
  outcome='denied';
  await query('未开放');
  await page.locator('.lookup-diagnostics summary').click();
  const diagnostics = await page.locator('.lookup-diagnostics pre').innerText();
  assert.match(diagnostics,/HTTP 403/);
  assert.doesNotMatch(diagnostics,/fixture-player|河道观察员|sample-password/);
  await writeFile(lockfile,'');
  await query('连接文件为空');
  assert.match(await message.innerText(),/尚未开始查人/);
  console.log('Verified lookup through desktop UI and local TLS fixture: matched participant, picks, partial fields, empty history, denied history, empty session.');
} finally {
  if (app) await app.close();
  if (server?.listening) await new Promise(resolve=>server.close(resolve));
  await rm(temp,{recursive:true,force:true});
}
