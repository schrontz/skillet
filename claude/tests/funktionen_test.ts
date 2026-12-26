// Server-Funktionen ohne Server: Deno, Anmeldung, Datenbank und Gemini sind nachgestellt.
// node --experimental-strip-types claude/tests/funktionen_test.ts
let ok = 0, fail = 0;
const check = (c: boolean, m: string) => { if (c) { ok++; console.log('OK   ' + m); } else { fail++; console.log('FAIL ' + m); } };
const env: Record<string, string> = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon' };
let handler: (r: Request) => Promise<Response>;
(globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
let aufrufe: { url: string; init: any }[] = [];
let seite = '';
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
(globalThis as any).fetch = async (url: string, init: any = {}) => {
  aufrufe.push({ url, init });
  if (url.endsWith('/auth/v1/user')) return init.headers.Authorization === 'Bearer jan' ? json({ id: 'u1' }) : json({}, 401);
  if (url.includes('/rest/v1/sk_zutat_wissen?select')) return json([{ name_norm: 'zwiebeln', einheit_norm: '', bls_code: 'G480100', gramm_pro_einheit: 100, unsicher: false, quelle: 'ki', aehnlich: false, ki_je100: null }]);
  if (url.includes('/rest/v1/sk_bls?')) return json([{ code: 'G480100', name: 'Speisezwiebel roh', kcal: 30, eiweiss: 1, kh: 5, fett: 0 }]);
  if (url.includes('/rest/v1/')) return new Response('', { status: 200 });
  return new Response(seite, { status: 200 });
};
const lade = async (name: string) => { await import(`../../supabase/functions/${name}/index.ts`); return handler; };
const ruf = async (h: any, body: unknown, token?: string) => {
  aufrufe = [];
  const r = await h(new Request('https://f', { method: 'POST', headers: token ? { Authorization: 'Bearer ' + token } : {}, body: JSON.stringify(body) }));
  return { status: r.status, data: await r.json() };
};
const imp = await lade('rezept-import'), txt = await lade('rezept-text'), nw = await lade('rezept-naehrwerte');

for (const [n, h, b] of [['import', imp, { url: 'https://a.de/x' }], ['text', txt, { text: 'x' }], ['naehrwerte', nw, { zutaten: [{ name: 'x' }] }]] as const) {
  const ohne = await ruf(h, b), anon = await ruf(h, b, 'anon');
  check(ohne.status === 401 && anon.status === 401, `${n}: ohne Anmeldung und mit öffentlichem Schlüssel 401`);
  check(aufrufe.every(a => a.url.endsWith('/auth/v1/user')), `${n}: dabei keine weiteren Aufrufe (kein Gemini, keine Seite)`);
}
seite = '<script type="application/ld+json">{"@graph":[{"@type":"Recipe","name":"Curry","recipeYield":"4 Portionen","recipeIngredient":["500 g Linsen","1/2 Bund Koriander","Salz"],"recipeInstructions":[{"text":"Kochen"},{"text":"Essen"}]}]}</script>';
let r = await ruf(imp, { url: 'https://www.chefkoch.de/x' }, 'jan');
check(r.status === 200 && r.data.source === 'structured' && r.data.basisPortionen === 4, 'import: strukturierte Seite gelesen');
check(JSON.stringify(r.data.zutatenStrukturiert) === JSON.stringify([{ menge: 500, einheit: 'g', name: 'Linsen' }, { menge: 0.5, einheit: 'Bund', name: 'Koriander' }, { menge: null, einheit: null, name: 'Salz' }]), 'import: Zutaten zerlegt');
check(/Mozilla.*Chrome/.test(aufrufe.at(-1)!.init.headers['User-Agent']), 'import: Browser-Kennung (für Chefkoch)');
for (const u of ['http://localhost/x', 'http://169.254.169.254/x', 'file:///etc/passwd', 'http://[::1]/', 'http://db.internal/', 'quatsch'])
  check((await ruf(imp, { url: u }, 'jan')).status === 400, 'import: abgelehnt ' + u);
seite = '<p>Kein Rezept</p>';
r = await ruf(imp, { url: 'https://a.de/x' }, 'jan');
check(/Gemini-Schlüssel fehlt/.test(r.data.error), 'import: ohne Gemini-Schlüssel klare Meldung');
r = await ruf(txt, { text: 'Nudeln' }, 'jan');
check(/Gemini-Schlüssel fehlt/.test(r.data.error), 'text: ohne Gemini-Schlüssel klare Meldung');
r = await ruf(nw, { recipe_id: 'r1', zutaten: [{ menge: 3, einheit: null, name: 'Zwiebeln' }] }, 'jan');
check(r.status === 200 && r.data.summe.kcal === 90, 'naehrwerte: bekannte Zutat ohne KI gerechnet');
const db = aufrufe.filter(a => a.url.includes('/rest/v1/'));
check(db.length === 3 && db.every(a => a.init.headers.Authorization === 'Bearer jan' && /\/sk_/.test(a.url)), 'naehrwerte: Datenbank nur mit eigener Anmeldung und nur sk_-Tabellen');
console.log(`\n${ok} bestanden, ${fail} fehlgeschlagen`);
