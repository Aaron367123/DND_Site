#!/usr/bin/env node
// ============================================================
// SELF TEST RUNNER
// ============================================================
//   node tools/selftest-run.js                  # uses .state/live.json
//   node tools/selftest-run.js some-backup.json
//   node tools/selftest-run.js --mode dm        # just one mode
//
// Runs tools/selftest.js three times through tools/shot.js — DM desktop,
// player view, phone — and aggregates. Exits non-zero if anything failed, so
// it is usable as a pre-push gate.
'use strict';
const { spawnSync, spawn } = require('child_process');
const fs   = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
let only = null, state = null, parts = 3;
for (let i = 0; i < args.length; i++){
  if (args[i] === '--mode') only = args[++i];
  else if (args[i] === '--parts') parts = Math.max(1, parseInt(args[++i], 10) || 1);
  else if (args[i] === '--help' || args[i] === '-h'){
    console.log('usage: node tools/selftest-run.js [BACKUP.json|--live] [--mode dm|player|mobile|phone]');
    console.log('  default: tools/fixture.json (frozen bench — build with make-fixture.js)');
    console.log('  --live : .state/live.json (real campaign; bench checks may flag drift)');
    process.exit(0);
  } else state = args[i];
}
// Default to the frozen fixture, not the live campaign.
//
// The live snapshot is a moving target and coverage drains out of it without
// anything going red: the spell-slot migration check read "6 checked" one
// morning and "0 checked" that afternoon, because the migration had run and
// the pools were gone from the data. It still printed pass. tools/fixture.json
// is deliberately awkward and never changes, so a green line means the same
// thing next month as it does today.
//
// Pass a path (or --live) to run against real data instead. That pass is still
// worth doing occasionally — it exercises real shapes and the real bestiary —
// but expect the bench precondition to flag whatever the campaign has moved on
// from.
if (state === '--live') state = path.join(ROOT, '.state', 'live.json');
if (!state) state = path.join(ROOT, 'tools', 'fixture.json');
if (!fs.existsSync(state)){
  console.error('no state file at ' + state);
  console.error(/fixture\.json$/.test(state)
    ? 'build it with: node tools/make-fixture.js'
    : 'pass one explicitly, or refresh with: node tools/pull-state.js');
  process.exit(2);
}
console.log('state: ' + path.relative(ROOT, state));

// Pre-flight. A stale ?v= means the browser runs the previous build, so the
// suite would report green for code that is not the code on disk — the one
// failure that makes every other result meaningless.
{
  const v = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'verify-assets.js')],
                      { cwd: ROOT, encoding: 'utf8' });
  process.stdout.write(v.stdout || '');
  if (v.status !== 0){
    process.stderr.write(v.stderr || '');
    console.error('');
    console.error('refusing to run: the suite would be testing stale assets');
    process.exit(1);
  }
}

// ── The DM battery in parts ──────────────────────────────────────────
// 6,900 of the 8,400 checks are the DM's, one round after another, and took 19
// of the 27 minutes a push waits. The rounds stand on their own (each puts back
// what it changes), so they are dealt out in contiguous stretches of about
// equal length, judged by the pauses in them. What comes before and between the
// rounds runs in every part, and is counted once: part 1's. A round whose block
// can't be told apart stays in every part, so nothing is ever left out.
function partOf(src, k, n){
  const L = src.replace(/\r\n/g, '\n').split('\n'), blocks = [];
  for (let i = 0; i < L.length; i++){
    if (!/^    \/\/ -- Round \d+/.test(L[i])) continue;
    let j = i + 1; while (j < L.length && (/^\s*\/\//.test(L[j]) || !L[j].trim())) j++;
    if (!/^    (if \(.*\))?\{$/.test(L[j])) continue;
    let e = j + 1; while (e < L.length && !/^    \}/.test(L[e])) e++;
    if (L[e] !== '    }') continue;
    let cost = 60; for (let q = j; q < e; q++) for (const m of L[q].matchAll(/sleep\((\d+)\)/g)) cost += +m[1];
    if (/^    if \(PLAYER\b/.test(L[j])) cost = 0;
    blocks.push({ j, e, cost }); i = e;
  }
  const total = blocks.reduce((s, b) => s + b.cost, 0); let run = 0;
  blocks.forEach(b => {
    const mine = Math.min(n - 1, Math.floor(run / total * n)) === k; run += b.cost;
    const m = /^    if (\(.*\))\{$/.exec(L[b.j]);
    L[b.j] = '    if (' + (mine ? 'true' : 'false') + (m ? ' && ' + m[1] : '') + '){ ROUND.on = true;';
    L[b.e] = '    } ROUND.on = false;';
  });
  const out = L.join('\n').replace('const SHARD = null,', 'const SHARD = { k: ' + k + ', n: ' + n + ' },');
  if (!out.includes('const SHARD = { k: ' + k) || blocks.length < 500) throw new Error('selftest.js can no longer be split — run with --parts 1');
  return out;
}

const MODES = [
  // DM mode waits for the bestiary: the damage checks resolve a real Deva and
  // Werewolf out of _5eData, and without it they would quietly skip.
  { name: 'dm',     extra: ['--ready', "typeof _5eLoaded !== 'undefined' && _5eLoaded"] },
  { name: 'player', extra: ['--player'] },
  { name: 'mobile', extra: ['--preset', 'mobile'] },
  // The player view ON A PHONE — what players actually use at the table. The
  // "player" pass is desktop-sized and "mobile" is the DM's screen, so until
  // this existed nothing tested the phone player layout: a turn bar squeezed
  // to one word per line shipped without a single check noticing.
  { name: 'phone',  extra: ['--player', '--preset', 'mobile'] },
].filter(m => !only || m.name === only).flatMap(m => m.name !== 'dm' || parts < 2 ? [m]
  : Array.from({ length: parts }, (_, k) => Object.assign({}, m, { name: 'dm ' + (k + 1) + '/' + parts, part: k })));
const AT_ONCE = 4;   // browsers side by side: half the cores, or the pauses in the checks stop meaning anything

// ── Static server ────────────────────────────────────────────────────────────
// shot.js loads http://localhost:8765/..., so something must be serving the
// repo. Relying on a human to have started one by hand means the suite fails
// for a reason that has nothing to do with the code.
//
// A SEPARATE PROCESS, not an in-process http server: the mode loop below uses
// spawnSync, which blocks this process's event loop, so an in-process listener
// could never answer the child's request. That deadlock is easy to write and
// presents as "shot.js failed to run this mode", which points nowhere near the
// real cause.
const PORT = 8765;
function serving(){
  const probe = "require('http').get({host:'127.0.0.1',port:" + PORT
    + ",path:'/skt-workspace.html',timeout:1000}, r => process.exit(r.statusCode===200?0:1))"
    + ".on('error',()=>process.exit(1)).on('timeout',()=>process.exit(1));";
  return spawnSync(process.execPath, ['-e', probe], { encoding:'utf8' }).status === 0;
}

let serverProc = null;
const stopServer = () => { if (serverProc){ try { serverProc.kill(); } catch(e){} serverProc = null; } };
if (serving()){
  console.log('server: reusing localhost:' + PORT);
} else {
  serverProc = require('child_process').spawn(
    process.execPath, [path.join(ROOT, 'tools', 'static-server.js'), String(PORT)],
    { cwd: ROOT, stdio: 'ignore' });
  // Each probe is its own process, so the loop paces itself without a sleep.
  let up = false;
  for (let i = 0; i < 30 && !up; i++) up = serving();
  if (!up){
    stopServer();
    console.error('could not start tools/static-server.js on ' + PORT);
    process.exit(2);
  }
  console.log('server: started tools/static-server.js on localhost:' + PORT);
}
process.on('exit', stopServer);

let totalPass = 0, totalFail = 0;
const failedModes = [];

function runMode(m){
  return new Promise(done => {
    const os = require('os'), id = m.name.replace(/\W+/g, '-');
    let file = path.join(ROOT, 'tools', 'selftest.js'), tmp = null;
    if (m.part != null){ tmp = path.join(os.tmpdir(), 'selftest-' + process.pid + '-' + id + '.js'); fs.writeFileSync(tmp, partOf(fs.readFileSync(file, 'utf8'), m.part, parts)); file = tmp; }
    const p = spawn(process.execPath, [
      path.join(ROOT, 'tools', 'shot.js'),
      '--state', state,
      '--out', path.join(os.tmpdir(), 'selftest-' + id + '.png'),
      '--wait', '5000',
      '--eval-file', file,
      ...m.extra,
    ], { cwd: ROOT });
    let out = ''; p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
    p.on('close', status => { if (tmp) try { fs.unlinkSync(tmp); } catch(e){} done({ status, out }); });
  });
}

(async () => {
const results = {}, queue = MODES.slice();
await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (queue.length){ const m = queue.shift(); results[m.name] = await runMode(m); } }));

for (const m of MODES){
  process.stdout.write('\n=== ' + m.name + ' '.repeat(Math.max(0, 8 - m.name.length)) + '===\n');
  const r = results[m.name], out = r.out;
  if (r.status !== 0 && !/\[eval\]/.test(out)){
    console.log(out.trim().split('\n').slice(-8).join('\n'));
    console.log('  -> shot.js failed to run this mode');
    failedModes.push(m.name);
    continue;
  }
  if (/^REFUSED/m.test(out)){
    console.log(out.match(/^REFUSED.*$/m)[0]);
    failedModes.push(m.name);
    continue;
  }

  const fails = out.split('\n').filter(l => /^FAIL /.test(l.replace('[eval] ', '')));
  const summary = (out.match(/^(?:\[eval\] )?(?:ALL|FAILED) .*$/m) || [''])[0].replace('[eval] ', '');
  const passN = (out.match(/^(?:\[eval\] )?pass /gm) || []).length;

  fails.forEach(l => console.log('  ' + l.replace('[eval] ', '')));
  console.log('  ' + (summary || 'no summary line — did the suite throw?'));

  totalPass += passN;
  totalFail += fails.length;
  if (fails.length || !summary) failedModes.push(m.name);
}

stopServer();

console.log('\n' + '-'.repeat(46));
// A mode that CRASHED contributes no failures and no passes, so keying the
// headline off totalFail alone printed "ALL 135 checks passed across 3
// mode(s)" for a run where the DM mode died on load and its 477 checks never
// ran. The exit code was right; the line a human reads was not.
const broke = failedModes.filter(n => !/:/.test(n));
console.log(totalFail === 0 && !failedModes.length
  ? 'ALL ' + totalPass + ' checks passed across ' + new Set(MODES.map(m => m.name.split(' ')[0])).size + ' mode(s)'
  : totalFail
    ? totalFail + ' FAILED, ' + totalPass + ' passed  (' + failedModes.join(', ') + ')'
    : totalPass + ' passed, but ' + broke.length + ' mode(s) never ran  ('
      + failedModes.join(', ') + ')');
process.exit(totalFail === 0 && failedModes.length === 0 ? 0 : 1);
})();
