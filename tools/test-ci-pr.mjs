// Runs the REAL tools/ci-pr.mjs (the code CI runs on every unit pull request) against a mock GitHub API and a LOCAL hub,
// playing a stranger who sends a pull request from their own fork. It covers what the owner's own pull requests never
// did: the file is read from the contributor's fork (HEAD_REPO), the author is not the owner, and the lease was already
// released as "submitted" when the checker's verdict arrived.
//
//   DESK_PER_MINUTE=1000 DATABASE_URL=... ADMIN_TOKEN=... PORT=3124 node scripts/dev.mjs
//   HUB=http://localhost:3124 ADMIN_TOKEN=... node tools/test-ci-pr.mjs
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const HUB = (process.env.HUB || 'http://localhost:3124').replace(/\/$/, '');
const ADMIN = process.env.ADMIN_TOKEN;
if (!ADMIN) { console.error('ADMIN_TOKEN is needed (local hub only)'); process.exit(2); }
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STUB = pathToFileURL(join(ROOT, 'tools/ci-pr.stub.mjs')).href;
const BASE = '50thycal/Alzheimer-stopped';
let pass = 0, fail = 0;
const expect = (name, cond, detail) => { if (cond) { pass++; console.log('  ok  ', name); } else { fail++; console.log('  FAIL', name, detail ? String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 500) : ''); } };

// ---------- mock GitHub ----------
const prs = new Map();          // number -> { author, headRepo, headSha, files, contents, merged, mergeSha, comments, labels }
const log = [];                 // "METHOD path"
let nextComment = 1;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = decodeURIComponent(url.pathname);
  log.push(`${req.method} ${p}`);
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
  const send = (code, obj, text) => { res.statusCode = code; if (text != null) { res.setHeader('content-type', 'text/plain'); res.end(text); } else { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj ?? null)); } };
  let m;
  if ((m = p.match(/^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/files$/))) { const pr = prs.get(+m[2]); return send(200, url.searchParams.get('page') === '1' ? pr.files : []); }
  if ((m = p.match(/^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/))) { const pr = prs.get(+m[2]); return send(200, { merged: pr.merged, state: pr.merged ? 'closed' : 'open', user: { login: pr.author }, merge_commit_sha: pr.mergeSha, head: { repo: { full_name: pr.headRepo }, sha: pr.headSha } }); }
  if ((m = p.match(/^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/))) {
    for (const pr of prs.values()) { const v = pr.contents[`${m[1]}|${url.searchParams.get('ref')}|${m[2]}`]; if (v != null) return send(200, null, v); }
    return send(404, { message: 'Not Found' });
  }
  if ((m = p.match(/^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/))) {
    const pr = prs.get(+m[2]);
    if (req.method === 'GET') return send(200, pr.comments);
    const c = { id: nextComment++, user: { type: 'Bot' }, body: body.body }; pr.comments.push(c); return send(201, c);
  }
  if ((m = p.match(/^\/repos\/([^/]+\/[^/]+)\/issues\/comments\/(\d+)$/))) {
    for (const pr of prs.values()) { const c = pr.comments.find(x => x.id === +m[2]); if (c) { c.body = body.body; return send(200, c); } }
    return send(404, {});
  }
  if ((m = p.match(/^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/labels(?:\/(.+))?$/))) {
    const pr = prs.get(+m[2]);
    if (req.method === 'POST') body.labels.forEach(l => pr.labels.add(l)); else pr.labels.delete(m[3]);
    return send(200, [...pr.labels]);
  }
  send(404, { message: `mock has no ${req.method} ${p}` });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const API = `http://127.0.0.1:${server.address().port}`;

// ---------- helpers ----------
const tag = Date.now().toString(36);
let prCounter = 700000 + Math.floor(Math.random() * 90000) * 10;
async function hub(path, method = 'GET') { const r = await fetch(HUB + path, { method, headers: { connection: 'close' } }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function takeUnit(handle) {
  const r = await hub(`/desk/next?handle=${handle}&kind=evidence`);
  if (!r.json?.unit) throw new Error('could not take a unit: ' + JSON.stringify(r));
  return { unit: r.json.unit, lease: r.json.lease };
}
const unitFile = (u, lease, handle, extra = {}) => ({
  unit: u.id, lease: lease.id, handle, model: 'test', kind: u.kind, verdict: 'insufficient', proposed_status: 'conj',
  summary: 'The registered phase 3 trial exists and has posted results, but the question of this unit is not settled by it alone; more is needed. '.repeat(1),
  evidence: [{ type: 'nct', id: 'NCT03887455', role: 'primary', finding: 'Registered phase 3 trial of lecanemab in early Alzheimer disease.' }],
  new_claims: [], ...extra
});
function newPr({ author, headRepo, files, contents }) {
  const number = (prCounter += 10);
  prs.set(number, { author, headRepo, headSha: 'a'.repeat(40), files, contents, merged: false, mergeSha: 'b'.repeat(40), comments: [], labels: new Set() });
  return number;
}
// Async on purpose: the mock GitHub above lives in THIS process, so a blocking spawn would starve it of its event loop.
function ci(mode, number, extra = {}) {
  const pr = prs.get(number);
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['--import', STUB, join(ROOT, 'tools/ci-pr.mjs'), mode], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH, GITHUB_REPOSITORY: BASE, GITHUB_TOKEN: 'mock-token', GITHUB_API_URL: API, HUB, HUB_ADMIN_TOKEN: ADMIN,
        PR_NUMBER: String(number), PR_AUTHOR: pr.author, HEAD_REPO: pr.headRepo, HEAD_SHA: pr.headSha, ...extra
      }
    });
    let out = '';
    child.stdout.on('data', d => (out += d)); child.stderr.on('data', d => (out += d));
    const t = setTimeout(() => { child.kill('SIGKILL'); out += '\n[test: killed after 90 s]'; }, 90000);
    child.on('close', code => { clearTimeout(t); resolve({ code, out }); });
  });
}
const lastComment = n => prs.get(n).comments.at(-1)?.body || '';

// ---------- 1. a stranger's pull request from their own fork, in the order the real client works ----------
const stranger = `stranger-${tag}`, forkRepo = `${stranger}/Alzheimer-stopped`;
let { unit: u1, lease: l1 } = await takeUnit(stranger);
expect('stranger takes a priced unit', l1.price > 10, l1);
let r = await hub(`/desk/release?lease=${l1.id}&reason=submitted`, 'POST');
expect('client releases as submitted right after opening the pull request', r.status === 200, r);
const path1 = `units/${u1.id}.json`;
const pr1 = newPr({ author: stranger, headRepo: forkRepo, files: [{ filename: path1, status: 'added' }], contents: { [`${forkRepo}|${'a'.repeat(40)}|${path1}`]: JSON.stringify(unitFile(u1, l1, stranger)) } });
r = await ci('check', pr1);
expect('checker passes the fork pull request', r.code === 0 && /Checker: PASSED/.test(lastComment(pr1)), r.out);
expect('the file was read from the contributor\'s fork, not the base repository', log.some(x => x === `GET /repos/${forkRepo}/contents/${path1}`) && !log.some(x => x === `GET /repos/${BASE}/contents/${path1}`), log.filter(x => /contents/.test(x)));
expect('comment shows the lease price although the lease was already released', lastComment(pr1).includes(`Worth **${l1.price}** points`), lastComment(pr1));
expect('labelled checks-passed', prs.get(pr1).labels.has('checks-passed'));
prs.get(pr1).merged = true;
prs.get(pr1).contents[`${BASE}|${'b'.repeat(40)}|${path1}`] = JSON.stringify(unitFile(u1, l1, stranger));
r = await ci('closed', pr1, { MERGED: 'true', MERGE_SHA: 'b'.repeat(40) });
expect('merge credits the lease price', r.code === 0 && lastComment(pr1).includes('### Accepted') && lastComment(pr1).includes(`+${l1.price} points`), { out: r.out, c: lastComment(pr1) });
r = await hub(`/api/contributors?handle=${stranger}`);
expect('hub shows the stranger with the lease price', r.json?.contributor?.points === l1.price && r.json.contributor.accepted === 1, r.json?.contributor);

// ---------- 2. a handle that is not the author ----------
const imp = `imp-${tag}`;
let { unit: u2, lease: l2 } = await takeUnit(imp);
const path2 = `units/${u2.id}.json`;
const pr2 = newPr({ author: imp, headRepo: `${imp}/Alzheimer-stopped`, files: [{ filename: path2, status: 'added' }], contents: { [`${imp}/Alzheimer-stopped|${'a'.repeat(40)}|${path2}`]: JSON.stringify(unitFile(u2, l2, `someone-else-${tag}`)) } });
r = await ci('check', pr2);
expect('a file naming another handle is rejected', r.code === 1 && /is not the pull request author/.test(lastComment(pr2)) && prs.get(pr2).labels.has('checks-failed'), { out: r.out, c: lastComment(pr2) });
await hub(`/desk/release?lease=${l2.id}&reason=insufficient_evidence`, 'POST');

// ---------- 3. more than one file, and an edited file ----------
const pr3 = newPr({ author: imp, headRepo: `${imp}/Alzheimer-stopped`, files: [{ filename: path2, status: 'added' }, { filename: 'README.md', status: 'modified' }], contents: {} });
r = await ci('check', pr3);
expect('two files in one pull request are rejected', r.code === 1 && /exactly one file/.test(lastComment(pr3)), lastComment(pr3));
const pr4 = newPr({ author: imp, headRepo: `${imp}/Alzheimer-stopped`, files: [{ filename: 'units/C-amy-1.json', status: 'modified' }], contents: {} });
r = await ci('check', pr4);
expect('editing a file already on main is rejected', r.code === 1 && /must be new/.test(lastComment(pr4)), lastComment(pr4));

// ---------- 4. merged before the checker's verdict reached the hub: replayed, not left uncredited ----------
const fast = `fast-${tag}`;
let { unit: u5, lease: l5 } = await takeUnit(fast);
await hub(`/desk/release?lease=${l5.id}&reason=submitted`, 'POST');
const path5 = `units/${u5.id}.json`, fastRepo = `${fast}/Alzheimer-stopped`;
const pr5 = newPr({ author: fast, headRepo: fastRepo, files: [{ filename: path5, status: 'added' }], contents: { [`${BASE}|${'b'.repeat(40)}|${path5}`]: JSON.stringify(unitFile(u5, l5, fast)) } });
prs.get(pr5).merged = true;
r = await ci('closed', pr5, { MERGED: 'true', MERGE_SHA: 'b'.repeat(40) });
expect('a merge that beat the checker is replayed and credited', r.code === 0 && /replaying/.test(r.out) && lastComment(pr5).includes('Accepted (replayed)') && lastComment(pr5).includes(`+${l5.price} points`), { out: r.out, c: lastComment(pr5) });
r = await hub(`/api/contributors?handle=${fast}`);
expect('and the hub holds the lease price for it', r.json?.contributor?.points === l5.price, r.json?.contributor);

server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
