// Skillet: Nährwerte eines Rezepts aus dem Bundeslebensmittelschlüssel (BLS 4.0) berechnen.
//
// Die Zahlen kommen aus der BLS-Tabelle. Gemini hilft bei:
//   1. Suchbegriffe im BLS-Stil finden und schätzen, wie viel Gramm eine Einheit wiegt
//   2. aus den gefundenen Kandidaten den passenden Eintrag wählen - notfalls einen ähnlichen
//      (Pancetta → Bauchspeck), dann als „ähnlich“ markiert
//   3. nur wenn auch nichts Ähnliches im BLS steht (Chili, Chorizo): Werte je 100 g schätzen,
//      in der App als „KI-Schätzung“ gekennzeichnet
// Alles wird in sk_zutat_wissen gespeichert - bekannte Zutaten brauchen danach keine KI mehr.
import { type Bls, type Wissen, type Zutat, FESTE_GRAMM, gueltigeWerte, normEinheit, normName, rechneZutat, schluessel, summiere } from './logik.ts';

const GEMINI_API_KEY = Deno.env.get('GEMINI_API_KEY');
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const MODELL = 'gemini-3.1-flash-lite';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const SUCH_PROMPT = `Du bereitest die Zutaten eines Rezepts für eine Nährwertberechnung mit dem
deutschen Bundeslebensmittelschlüssel (BLS) vor. Du bekommst je Zutat i, menge, einheit, name.

Für JEDE Zutat:
- vernachlaessigbar: true NUR für Salz, Pfeffer, Wasser, Eiswürfel und getrocknete Gewürze oder
  Kräuter in Gewürzmengen (Prise, Messerspitze, bis etwa 2 TL). Sonst false.
- suchbegriffe: zwei kurze Suchbegriffe im Stil des BLS. Der BLS benennt Lebensmittel so:
  "Hähnchen Brust, ohne Haut, roh", "Speisezwiebel roh", "Hühnerei roh", "Teigwaren eifrei, roh",
  "Reis poliert, roh", "Tomate geschält, Konserve", "Kidneybohne reif, Konserve, abgetropft",
  "Schlagsahne mind. 30 % Fett", "Weizen Mehl, Type 405", "Schwein Bauchspeck, Rohpökelware, geräuchert",
  "Rind Gulasch (Bug) roh", "Kartoffel geschält, roh", "Vollmilch frisch, 3,5 % Fett", "Butter",
  "Zucker weiß (Raffinadezucker/Weißzucker)", "Parmesan mind. 30 % Fett i. Tr.", "Salami".
  Nimm den Zustand, in dem die Zutat ins Gericht geht: meist roh; Dosenware als Konserve;
  Nudeln und Reis trocken (roh). Bei vernachlaessigbar: leere Liste.
- gramm_pro_einheit: Gewicht in Gramm für EINE angegebene Einheit. Einheit leer = ein Stück.
  Dosen: Abtropfgewicht, wenn man sie üblicherweise abtropft (Bohnen, Mais, Kichererbsen),
  sonst die Füllmenge (gehackte Tomaten: 400). EL Öl oder Mehl etwa 10, TL etwa 4, ml Flüssigkeit
  etwa 1 (Öl 0,9). Fehlt die Menge, schätze die übliche Gesamtmenge für das Rezept.
  Bei vernachlaessigbar: 0.
- annahme: sehr kurz, was du angenommen hast, z. B. "1 mittelgroße Zwiebel ≈ 100 g",
  "1 Dose = 250 g abgetropft", "2 EL ≈ 20 g". Bei Gramm-Angaben leer.
- unsicher: true, wenn die Menge fehlt oder stark schwanken kann ("1 Schuss", "etwas",
  "1 Bund", "nach Belieben"), sonst false.

Antworte nur mit JSON:
{"zutaten":[{"i":0,"vernachlaessigbar":false,"suchbegriffe":["",""],"gramm_pro_einheit":0,"annahme":"","unsicher":false}]}`;

const WAHL_PROMPT = `Du ordnest Rezept-Zutaten Einträgen des Bundeslebensmittelschlüssels (BLS) zu.
Je Zutat bekommst du eine Liste von Kandidaten (code, name). Wähle genau den Kandidaten, der der
Zutat so entspricht, wie sie ins Gericht geht:
- Grundlebensmittel statt fertiger Gerichte oder Produkte mit weiteren Zutaten
- roh statt zubereitet, außer die Zutat sagt etwas anderes (z. B. "gekochte Kartoffeln")
- bei Dosenware den Konserven-Eintrag
Gibt es keinen genau passenden, aber einen ähnlichen Kandidaten mit vergleichbaren Nährwerten
(z. B. Pancetta → "Schwein Bauchspeck, geräuchert", Chorizo → "Salami"), nimm ihn und setze aehnlich: true.
Passt auch nichts Ähnliches (anderes Lebensmittel, ganz andere Nährwerte), antworte mit code null.
Verwende nur Codes aus den Kandidaten.

Antworte nur mit JSON: {"wahl":[{"i":0,"code":"G480100","aehnlich":false}]}`;

const SCHAETZ_PROMPT = `Diese Zutaten stehen nicht im deutschen Bundeslebensmittelschlüssel. Schätze für jede die
Nährwerte je 100 g, so wie sie ins Gericht geht (roh, sofern nicht anders angegeben), nach üblichen
Nährwerttabellen: kcal, eiweiss, kh (verfügbare Kohlenhydrate) und fett, jeweils in Gramm bzw. kcal.

Antworte nur mit JSON: {"werte":[{"i":0,"kcal":0,"eiweiss":0,"kh":0,"fett":0}]}`;

// Gemini ist zeitweise überlastet (503) oder kurz am Limit (429) - dann mit wachsender Pause neu versuchen
const VORUEBERGEHEND = [429, 500, 503];

async function gemini(system: string, daten: unknown) {
  if (!GEMINI_API_KEY) throw new Error('Der Gemini-Schlüssel fehlt noch in Supabase');
  let letzterFehler = '';
  for (let versuch = 0; versuch < 4; versuch++) {
    if (versuch > 0) await new Promise(r => setTimeout(r, 1500 * 2 ** (versuch - 1)));
    const ergebnis = await geminiEinmal(system, daten);
    if (ergebnis.ok) return ergebnis.json;
    letzterFehler = ergebnis.fehler;
    console.log(`Gemini Versuch ${versuch + 1}: ${ergebnis.status} ${ergebnis.fehler}`);
    if (!VORUEBERGEHEND.includes(ergebnis.status)) break;
  }
  throw new Error('Gemini: ' + letzterFehler);
}

async function geminiEinmal(system: string, daten: unknown) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${MODELL}:generateContent?key=${GEMINI_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: system }] },
        contents: [{ parts: [{ text: JSON.stringify(daten) }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0 },
      }),
    },
  );
  const data = await res.json().catch(() => ({}));
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (res.ok && text) {
    try { return { ok: true as const, json: JSON.parse(text) }; } catch (_) { /* kaputtes JSON: wie Fehler behandeln */ }
    return { ok: false as const, status: 500, fehler: 'Antwort war kein gültiges JSON' };
  }
  const status = res.ok ? 500 : res.status;
  return { ok: false as const, status, fehler: `${status} ${data.error?.status || ''} ${data.error?.message || 'leere Antwort'}`.slice(0, 300) };
}

// Datenbank mit den Rechten der angemeldeten Person (RLS): Rezepte und Zutatenwissen nur die eigenen
type Rest = (pfad: string, init?: RequestInit) => Promise<any>;
const restMit = (auth: string): Rest => async (pfad, init = {}) => {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${pfad}`, {
    ...init,
    headers: {
      apikey: ANON_KEY,
      Authorization: auth,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`Datenbank (${pfad.split('?')[0]}): ${res.status} ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
};

// Nur angemeldete Nest-Konten. Geprüft wird hier und nicht am Eingang (verify_jwt aus),
// weil dort auch der öffentliche App-Schlüssel durchkäme.
async function angemeldet(req: Request): Promise<boolean> {
  const auth = req.headers.get('Authorization') || '';
  if (!/^Bearer \S+$/.test(auth)) return false;
  const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/user`, {
    headers: { Authorization: auth, apikey: Deno.env.get('SUPABASE_ANON_KEY')! },
  });
  return res.ok;
}

const inListe = (werte: string[]) =>
  encodeURIComponent('(' + werte.map(w => '"' + w.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"').join(',') + ')');

// Unbekannte Zutaten mit Gemini und der BLS-Suche einordnen
async function lerneZutaten(neue: Zutat[], rest: Rest): Promise<Wissen[]> {
  const a = await gemini(SUCH_PROMPT, neue.map((z, i) => ({ i, menge: z.menge, einheit: z.einheit, name: z.name })));
  const vorbereitet = new Map<number, any>((a.zutaten || []).map((x: any) => [x.i, x]));

  // Kandidaten je Zutat aus beiden Suchbegriffen, ohne Doppelte
  const kandidaten = new Map<number, { code: string; name: string }[]>();
  await Promise.all(neue.map(async (_z, i) => {
    const v = vorbereitet.get(i);
    if (!v || v.vernachlaessigbar) return;
    const gesehen = new Map<string, { code: string; name: string }>();
    // Gemini-Begriffe plus der Zutatenname selbst (findet z. B. „Zucker weiß“ auch, wenn die Begriffe danebenliegen)
    const begriffe = [...(v.suchbegriffe || []).slice(0, 3), neue[i].name];
    for (const begriff of begriffe) {
      if (!begriff) continue;
      const treffer = await rest('rpc/sk_bls_kandidaten', { method: 'POST', body: JSON.stringify({ suche: begriff, anzahl: 6 }) });
      for (const t of treffer) if (!gesehen.has(t.code)) gesehen.set(t.code, { code: t.code, name: t.name });
    }
    kandidaten.set(i, [...gesehen.values()]);
  }));

  const anfragen = [...kandidaten.entries()].filter(([, k]) => k.length > 0)
    .map(([i, k]) => ({ i, zutat: [neue[i].menge, neue[i].einheit, neue[i].name].filter(x => x !== null && x !== '').join(' '), kandidaten: k }));
  const gewaehlt = new Map<number, { code: string; aehnlich: boolean }>();
  if (anfragen.length > 0) {
    const b = await gemini(WAHL_PROMPT, anfragen);
    for (const w of b.wahl || []) {
      if (kandidaten.get(w.i)?.some(k => k.code === w.code)) gewaehlt.set(w.i, { code: w.code, aehnlich: !!w.aehnlich });
    }
  }

  // Letzte Stufe: nichts im BLS → Werte je 100 g schätzen lassen
  const ohne = neue.map((z, i) => ({ z, i })).filter(({ i }) => {
    const v = vorbereitet.get(i);
    return v && !v.vernachlaessigbar && !gewaehlt.has(i);
  });
  const geschaetzt = new Map<number, any>();
  if (ohne.length > 0) {
    try {
      const c = await gemini(SCHAETZ_PROMPT, ohne.map(({ z, i }) => ({ i, name: z.name })));
      for (const w of c.werte || []) {
        const werte = gueltigeWerte(w);
        if (werte) geschaetzt.set(w.i, werte);
      }
    } catch (_) { /* dann bleibt es bei „nicht gefunden“ - die Berechnung geht trotzdem durch */ }
  }

  return neue.map((z, i) => {
    const v = vorbereitet.get(i) || {};
    const fest = FESTE_GRAMM[normEinheit(z.einheit)];
    return {
      name_norm: normName(z.name),
      einheit_norm: normEinheit(z.einheit),
      bls_code: v.vernachlaessigbar ? null : (gewaehlt.get(i)?.code ?? null),
      aehnlich: !v.vernachlaessigbar && !!gewaehlt.get(i)?.aehnlich,
      ki_je100: v.vernachlaessigbar ? null : (geschaetzt.get(i) ?? null),
      gramm_pro_einheit: v.vernachlaessigbar ? 0 : (fest ?? (Number(v.gramm_pro_einheit) || null)),
      annahme: v.vernachlaessigbar ? 'vernachlässigbar' : (fest ? null : (v.annahme || null)),
      unsicher: !!v.unsicher,
      quelle: 'ki' as const,
    };
  });
}

export async function berechne(zutatenRoh: Zutat[], rest: Rest) {
  const zutaten = zutatenRoh.filter(z => z && z.name && z.name.trim())
    .map(z => ({ menge: typeof z.menge === 'number' && isFinite(z.menge) ? z.menge : null, einheit: z.einheit || null, name: z.name.trim() }));

  // 1. Was schon bekannt ist
  const namen = [...new Set(zutaten.map(z => normName(z.name)))];
  const bekannt = new Map<string, Wissen>();
  if (namen.length) {
    const rows: Wissen[] = await rest(`sk_zutat_wissen?select=*&name_norm=in.${inListe(namen)}`);
    for (const w of rows) bekannt.set(w.name_norm + '|' + w.einheit_norm, w);
  }

  // 2. Neues lernen (je Schlüssel nur einmal). Früher „nicht gefunden“ (ohne Code, ohne KI-Werte, nicht von Hand)
  //    wird nochmal versucht - seit es „ähnlich“ und die KI-Schätzung gibt, klappt das meist.
  const nochmal = (w: Wissen | undefined) =>
    !!w && w.quelle === 'ki' && !w.bls_code && !gueltigeWerte(w.ki_je100) && Number(w.gramm_pro_einheit) > 0;
  const neueMap = new Map<string, Zutat>();
  for (const z of zutaten) {
    const k = schluessel(z);
    if ((!bekannt.has(k) || nochmal(bekannt.get(k))) && !neueMap.has(k)) neueMap.set(k, z);
  }
  let gelernt = 0;
  if (neueMap.size > 0) {
    const neu = await lerneZutaten([...neueMap.values()], rest);
    for (const w of neu) bekannt.set(w.name_norm + '|' + w.einheit_norm, w);
    await rest('sk_zutat_wissen?on_conflict=user_id,name_norm,einheit_norm', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(neu.map(w => ({ ...w, aktualisiert_am: new Date().toISOString() }))),
    });
    gelernt = neu.length;
  }

  // 3. BLS-Werte holen und rechnen
  const codes = [...new Set([...bekannt.values()].map(w => w.bls_code).filter(Boolean) as string[])];
  const bls = new Map<string, Bls>();
  if (codes.length) {
    const rows: Bls[] = await rest(`sk_bls?select=code,name,kcal,eiweiss,kh,fett&code=in.${inListe(codes)}`);
    for (const b of rows) bls.set(b.code, b);
  }
  const zeilen = zutaten.map(z => {
    const w = bekannt.get(schluessel(z));
    return rechneZutat(z, w, w?.bls_code ? bls.get(w.bls_code) : undefined);
  });
  return { zeilen, summe: summiere(zeilen), gelernt };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    if (!(await angemeldet(req))) {
      return new Response(JSON.stringify({ error: 'Bitte neu anmelden' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const rest = restMit(req.headers.get('Authorization')!);
    const { recipe_id, zutaten, stand } = await req.json();
    if (!Array.isArray(zutaten) || zutaten.length === 0) {
      return new Response(JSON.stringify({ error: 'Keine Zutaten übergeben' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const { zeilen, summe, gelernt } = await berechne(zutaten.slice(0, 60), rest);
    const naehrwerte = { version: 3, stand: stand || null, berechnet_am: new Date().toISOString(), quelle: 'BLS 4.0', summe, zutaten: zeilen };
    if (recipe_id) {
      await rest(`sk_recipes?id=eq.${encodeURIComponent(recipe_id)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ naehrwerte }) });
    }
    return new Response(JSON.stringify({ ...naehrwerte, gelernt }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  } catch (err) {
    console.log('Fehler: ' + String(err));
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});
