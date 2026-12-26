// Teil von Skillet - Anmeldung mit dem Nest-Konto und der eine Weg zur Datenbank (skFetch)
//
// Nest und Skillet liegen auf derselben Adresse (schrontz.github.io). Der Client nutzt
// absichtlich denselben Speicherplatz für die Sitzung: Wer im selben Browser in Nest
// angemeldet ist, ist es hier auch - und umgekehrt beim Abmelden.

const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
let appGestartet = false;

// Wie fetch, aber mit Anmeldung. pfad beginnt mit /rest/v1/ oder /functions/v1/
// Direkt nach dem Auffrischen der Anmeldung kommt manchmal kurz ein 401 zurück: dann
// warten und nochmal fragen. Unbedenklich, eine abgewiesene Anfrage wurde nie ausgeführt.
async function skFetch(pfad, init = {}) {
  for (const pause of [400, 1200, 0]) {
    const { data, error } = await sb.auth.getSession();
    if (error) throw new Error('Keine Verbindung');
    if (!data.session) { zeigeAnmeldung(); throw new Error('Bitte neu anmelden'); }
    const antwort = await fetch(SUPABASE_URL + pfad, {
      ...init,
      headers: { ...(init.headers || {}), apikey: SUPABASE_KEY, Authorization: `Bearer ${data.session.access_token}` }
    });
    if (antwort.status !== 401 || !pause) return antwort;
    await new Promise(weiter => setTimeout(weiter, pause));
  }
}

function zeigeAnmeldung() {
  document.getElementById('app-view').style.display = 'none';
  document.getElementById('login-view').style.display = 'block';
}

function appOeffnen() {
  document.getElementById('login-view').style.display = 'none';
  document.getElementById('app-view').style.display = 'block';
  if (appGestartet) { zeigeStart(); return; }
  appGestartet = true;
  starteApp(); // init.js
}

async function anmelden(ereignis) {
  ereignis.preventDefault();
  const status = document.getElementById('login-status');
  const knopf = document.getElementById('login-knopf');
  knopf.disabled = true;
  status.textContent = 'Anmelden …';
  const { error } = await sb.auth.signInWithPassword({
    email: document.getElementById('login-email').value.trim(),
    password: document.getElementById('login-passwort').value
  });
  knopf.disabled = false;
  if (error) {
    status.textContent = error.code === 'invalid_credentials' || /invalid login/i.test(error.message)
      ? 'E-Mail oder Passwort stimmt nicht.' : 'Das hat nicht geklappt: ' + error.message;
    return;
  }
  status.textContent = '';
  document.getElementById('login-passwort').value = '';
  appOeffnen();
}

async function abmelden() {
  if (!confirm('Abmelden? In diesem Browser bist du dann auch in Nest abgemeldet.')) return;
  await sb.auth.signOut({ scope: 'local' });
}

async function pruefeAnmeldung() {
  // Abgemeldet (auch von Nest aus): fremde Daten nicht im Speicher stehen lassen
  sb.auth.onAuthStateChange(ereignis => {
    if (ereignis !== 'SIGNED_OUT') return;
    allRecipesCache = [];
    tagebuchCache = null;
    zeigeAnmeldung();
  });
  const { data, error } = await sb.auth.getSession();
  // Ohne Netz lässt sich die Sitzung nicht auffrischen: App trotzdem öffnen (Kochmodus läuft weiter)
  if (data.session || error) appOeffnen();
  else zeigeAnmeldung();
}
