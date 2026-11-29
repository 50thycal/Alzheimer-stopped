// Test-only preload for tools/test-ci-pr.mjs (node --import): answers the public registries from canned data so
// the checker runs offline, and passes every other request (the local mock GitHub, the local hub) through.
const real = globalThis.fetch;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init) => {
  const url = String(input?.url || input);
  if (url.includes('clinicaltrials.gov/api/v2/studies/'))
    return json(200, { protocolSection: { identificationModule: { briefTitle: 'A canned trial' }, statusModule: { overallStatus: 'COMPLETED' } }, hasResults: true });
  if (url.includes('eutils.ncbi.nlm.nih.gov')) {
    const id = new URL(url).searchParams.get('id');
    return json(200, { result: { [id]: { title: 'A canned paper.', pubtype: ['Journal Article'], source: 'N Engl J Med', pubdate: '2023 Jan 5' } } });
  }
  if (url.includes('api.crossref.org')) return json(200, { message: { title: ['A canned paper'], 'container-title': ['Nature'], issued: { 'date-parts': [[2023]] } } });
  return real(input, init);
};
