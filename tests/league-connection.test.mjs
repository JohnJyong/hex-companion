import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { connectLeague, getJson, readSession } from '../desktop/league-connection.cjs';

const run = promisify(execFile);
const bundledCa = await readFile(new URL('../desktop/riotgames.pem', import.meta.url));
const sessionLine = port => `LeagueClient:12345:${port}:fixture-only:https`;
const historyPath = '/lol-match-history/v1/games/42';
const identityPath = '/lol-summoner/v1/alias/lookup?gameName=Test&tagLine=01';

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'hex-league-connection-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('reads the standard install directory and the Tencent LeagueClient subdirectory', async t => {
  const directory = await temporaryDirectory(t);
  const tencent = join(directory, '英雄联盟');
  const nested = join(tencent, 'LeagueClient');
  await mkdir(nested, { recursive: true });
  await writeFile(join(nested, 'lockfile'), sessionLine(47653) + '\r\n');
  const expected = { port: 47653, password: 'fixture-only' };
  assert.deepEqual(await readSession([nested]), expected);
  assert.deepEqual(await readSession([tencent]), expected);
  await writeFile(join(tencent, 'lockfile'), sessionLine(41987));
  assert.deepEqual(await readSession([tencent]), { ...expected, port: 41987 });
});

test('distinguishes a missing, empty, or malformed client session', async t => {
  const directory = await temporaryDirectory(t);
  const file = join(directory, 'lockfile');
  await assert.rejects(readSession([directory]), { code: 'client-not-found' });
  await writeFile(file, '');
  await assert.rejects(readSession([directory]), { code: 'empty-session' });
  for (const malformed of [
    sessionLine(0), sessionLine(65536), sessionLine(1234).replace('https', 'http'),
    'LeagueClient:123:2345::https', 'OtherClient:123:2345:fixture-only:https',
    sessionLine(2345) + ' '.repeat(1100),
  ]) {
    await writeFile(file, malformed);
    await assert.rejects(readSession([directory]), { code: 'invalid-session' });
  }
});

test('connectLeague uses GET with a fixed loopback origin and the bundled trust root', async t => {
  const directory = await temporaryDirectory(t);
  await writeFile(join(directory, 'lockfile'), sessionLine(42701));
  const get = await connectLeague(directory);
  const sentinel = new Error('stop after inspecting request options');
  const requests = t.mock.method(https, 'get', options => {
    assert.equal(options.host ?? options.hostname, '127.0.0.1');
    assert.equal(options.port, 42701);
    assert.equal(options.auth, 'riot:fixture-only');
    assert.equal(options.method ?? 'GET', 'GET');
    assert.deepEqual(options.ca, bundledCa);
    assert.notEqual(options.rejectUnauthorized, false);
    assert.equal(options.checkServerIdentity, undefined);
    throw sentinel;
  });
  for (const path of [identityPath, historyPath]) {
    await assert.rejects(async () => get(path), error => error === sentinel);
  }
  for (const path of ['/other-api', '//example.invalid/matches', 'https://example.invalid/lol-summoner/v1/alias/lookup']) {
    await assert.rejects(async () => get(path), { code: 'invalid-path' });
  }
  assert.deepEqual(requests.mock.calls.map(call => call.arguments[0].path), [identityPath, historyPath]);
});

test('trusted TLS returns JSON, redirects are terminal, and an untrusted server receives no query', async t => {
  const directory = await temporaryDirectory(t);
  const keyFile = join(directory, 'key.pem'), certFile = join(directory, 'cert.pem');
  const configFile = join(directory, 'test.cnf');
  await writeFile(configFile, '[req]\ndistinguished_name=dn\nx509_extensions=extensions\nprompt=no\n[dn]\nCN=127.0.0.1\n[extensions]\nsubjectAltName=IP:127.0.0.1\n');
  try {
    await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-config', configFile,
      '-keyout', keyFile, '-out', certFile], { windowsHide: true, timeout: 10000 });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    t.skip('OpenSSL is required to generate the temporary TLS certificate');
    return;
  }
  const cert = await readFile(certFile);
  const seen = [];
  const server = https.createServer({ cert, key: await readFile(keyFile) }, (req, res) => {
    seen.push([req.method, req.url]);
    if (req.url === historyPath) {
      res.writeHead(302, { Location: '/redirect-target' });
      res.end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end('{"seen":true}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const session = { port: server.address().port, password: 'fixture-only' };
  assert.deepEqual(await getJson(session, cert, identityPath), { seen: true });
  await assert.rejects(getJson(session, cert, historyPath), { code: 'client-http', statusCode: 302 });
  await writeFile(join(directory, 'lockfile'), sessionLine(session.port));
  const get = await connectLeague(directory);
  await assert.rejects(get(identityPath), error => ['DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN'].includes(error.code));
  assert.deepEqual(seen, [['GET', identityPath], ['GET', historyPath]]);
});
