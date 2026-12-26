// Diktiertes oder eingefügtes Rezept mit Gemini in Titel, Zutaten und Schritte sortieren.
const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const SYSTEM_PROMPT = `Du extrahierst ein Rezept aus der diktierten oder getippten Beschreibung eines
Hobbykochs, der gerade frei (ohne festes Rezept) gekocht hat.

Finde: Titel (kurzer, treffender Name fürs Gericht - falls nicht genannt, selbst sinnvoll
ableiten), Zutaten mit Mengen (falls genannt), Zubereitungsschritte in der beschriebenen
Reihenfolge, Anzahl Portionen (falls erwähnt).

WICHTIG: Erfinde KEINE Mengen oder Zutaten, die nicht erwähnt wurden. Falls eine Menge
nicht genannt wurde, setze sie auf null, nimm die Zutat aber trotzdem mit auf, falls sie
erwähnt wird. Formuliere die Schritte klar und in der Reihenfolge, wie sie beschrieben
wurden - keine Schritte hinzuerfinden, die nicht erwähnt wurden.

Antworte AUSSCHLIESSLICH mit validem JSON in genau diesem Format, ohne Markdown-
Codeblock, ohne einleitenden oder abschließenden Text:

{
  "titel": "string",
  "zutatenStrukturiert": [{"menge": null, "einheit": null, "name": "string"}],
  "anleitungSchritte": ["string"],
  "basisPortionen": null
}`;

async function callGemini(userPrompt: string) {
  if (!GEMINI_API_KEY) throw new Error("Der Gemini-Schlüssel fehlt noch in Supabase");
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ parts: [{ text: userPrompt }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0 },
      }),
    }
  );
  const data = await res.json();
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Keine gültige Antwort von Gemini: " + JSON.stringify(data));
  return JSON.parse(text);
}

// Nur angemeldete Nest-Konten. Geprüft wird hier und nicht am Eingang (verify_jwt aus),
// weil dort auch der öffentliche App-Schlüssel durchkäme.
async function angemeldet(req: Request): Promise<boolean> {
  const auth = req.headers.get("Authorization") || "";
  if (!/^Bearer \S+$/.test(auth)) return false;
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {
    headers: { Authorization: auth, apikey: Deno.env.get("SUPABASE_ANON_KEY")! },
  });
  return res.ok;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    if (!(await angemeldet(req))) {
      return new Response(JSON.stringify({ error: "Bitte neu anmelden" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const { text } = await req.json();
    if (typeof text !== "string" || !text.trim()) {
      return new Response(JSON.stringify({ error: "Kein Text übergeben" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const result = await callGemini(text.slice(0, 15000));

    return new Response(JSON.stringify(result), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
