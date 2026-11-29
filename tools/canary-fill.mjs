// Fills a unit skeleton (written by `adx.sh next`) with the minimal valid answer the canary sends: verdict
// "insufficient", one real identifier, no new claims. Used by tools/canary.sh and exercised by tools/test-adx.sh.
//   node tools/canary-fill.mjs units/C-tau-13.json
import { readFileSync, writeFileSync } from 'node:fs';
const f = process.argv[2];
if (!f) { console.error('usage: node tools/canary-fill.mjs units/C-x-n.json'); process.exit(2); }
const d = JSON.parse(readFileSync(f, 'utf8'));
// kind evidence: insufficient -> conj; kind refute: insufficient -> checked (see join.txt)
d.verdict = 'insufficient';
d.proposed_status = d.kind === 'refute' ? 'checked' : 'conj';
d.summary = 'Canary run: a synthetic stranger sends this file to prove the contribution path works end to end. It cites one registered trial and makes no claim about the unit; the verdict is insufficient on purpose.';
d.evidence = [{ type: 'nct', id: 'NCT03887455', role: 'primary', finding: 'Registered phase 3 trial of lecanemab in early Alzheimer disease (used only as a real identifier).' }];
d.new_claims = [];
writeFileSync(f, JSON.stringify(d, null, 2) + '\n');
