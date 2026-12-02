const https = require('node:https');
const path = require('node:path');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);

function failure(code) {
  return Object.assign(new Error(code), { code });
}

async function runningDirectories() {
  if (process.platform !== 'win32') return [];
  const command = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Get-Process -Name LeagueClient,LeagueClientUx -ErrorAction SilentlyContinue | ForEach-Object { if ($_.Path) { $_.Path } }";
  try {
    const {stdout} = await run('powershell.exe', ['-NoProfile','-NonInteractive','-Command',command],
      { windowsHide:true, timeout:4000, maxBuffer:16384, encoding:'utf8' });
    return stdout.split(/\r?\n/).filter(name => /^[A-Z]:\\/i.test(name)).map(name => path.dirname(name));
  } catch { return []; }
}

async function readSession(directories) {
  let issue;
  const files = new Set();
  for (const dir of directories.filter(Boolean)) {
    for (const sub of ['', 'LeagueClient']) files.add(path.join(dir, sub, 'lockfile'));
  }
  for (const file of files) {
    let handle;
    try {
      handle = await fs.open(file, 'r');
      const buffer = Buffer.alloc(1025);
      const { bytesRead } = await handle.read(buffer);
      const raw = buffer.toString('utf8', 0, bytesRead).trim();
      if (!raw) { issue = 'empty-session'; continue; }
      const match = /^LeagueClient:[1-9]\d{0,9}:(\d{1,5}):([\x21-\x39\x3b-\x7e]{1,512}):https$/i.exec(raw);
      if (!match || bytesRead > 1024 || +match[1] < 1 || +match[1] > 65535) {
        issue = 'invalid-session';
        continue;
      }
      return {port:Number(match[1]), password:match[2]};
    } catch (error) {
      if (!['ENOENT','ENOTDIR'].includes(error.code)) issue = 'unreadable-session';
    } finally { await handle?.close(); }
  }
  throw failure(issue || 'client-not-found');
}

async function connectLeague(preferredDirectory) {
  let session;
  if (preferredDirectory) {
    try { session = await readSession([preferredDirectory]); }
    catch (error) { if (error.code !== 'client-not-found') throw error; }
  }
  if (!session) {
    const running = await runningDirectories();
    const drive = process.env.SystemDrive || 'C:';
    const common = process.platform === 'win32' ? [
      path.join(drive + '\\', 'Riot Games', 'League of Legends'), path.join(drive + '\\', 'WeGameApps','英雄联盟'),
      path.join(drive + '\\', 'Program Files', '腾讯游戏','英雄联盟'),
    ] : [];
    session = await readSession([...running, ...common]);
  }
  const ca = await fs.readFile(path.join(__dirname,'riotgames.pem'));
  const signal = AbortSignal.timeout(45000);
  return apiPath => getJson(session, ca, apiPath, signal);
}

// Only internal query modules construct API paths. The host, trust root and method are fixed.
function getJson(session, ca, apiPath, signal) {
  if (!/^\/lol-(summoner|match-history)\//.test(apiPath)) throw failure('invalid-path');
  return new Promise((resolve,reject) => {
    const request = https.get({host:'127.0.0.1', port:session.port, path:apiPath, ca,
      auth:'riot:' + session.password, headers:{Accept:'application/json'}, agent:false, signal}, response => {
      const statusCode = response.statusCode;
      if (statusCode !== 200) {
        response.destroy();
        reject(Object.assign(failure('client-http'), {statusCode}));
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('error', reject);
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) request.destroy(failure('response-too-large'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(failure('invalid-response')); }
      });
    });
    const timer = setTimeout(() => request.destroy(failure('ETIMEDOUT')), 7500);
    request.on('error', reject);
    request.on('close', () => clearTimeout(timer));
  });
}

module.exports = {connectLeague, readSession, getJson};
