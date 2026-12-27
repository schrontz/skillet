// Teil von Skillet - wird als letztes Skript geladen. Die App startet erst nach der Anmeldung.

  // Nach einem Neuladen ist keine Karte offen - alten Verlaufs-Eintrag dafür neutralisieren
  if (history.state && history.state.skilletKarte) history.replaceState({}, '');

function starteApp() {
  addZutatRow();
  addSchrittRow();

  // ---- Letzten aktiven Bereich wiederherstellen (übersteht ein versehentliches Neuladen) ----
  (function restoreLastSection() {
    let letzteSektion;
    try { letzteSektion = localStorage.getItem('skillet_active_section'); } catch (e) {}
    if (letzteSektion && letzteSektion !== 'start' && document.getElementById('view-' + letzteSektion)) {
      openSection(letzteSektion);
    } else {
      zeigeStart();
    }
  })();

  // ---- Kochmodus: aus Nests Essensplan (?kochen=…) oder eine laufende Session wiederherstellen ----
  kochenAusNest().then(gestartet => { if (!gestartet) return restoreKochmodusSessionIfAny(); });

  // ---- Geteilte URL empfangen (Web Share Target API) ----
  (function handleSharedUrl() {
    const params = new URLSearchParams(window.location.search);
    const geteilteUrl = params.get('shared_url') || params.get('shared_text') || '';
    // manche Apps legen den Link in "text" statt "url" ab - grob nach http(s) suchen
    const urlMatch = geteilteUrl.match(/https?:\/\/\S+/);
    if (urlMatch) {
      zeigeRezeptFormular();
      document.getElementById('import-url-input').value = urlMatch[0];
      // kurze Verzögerung, damit die Rezepte-Ansicht sicher aufgebaut ist
      setTimeout(() => importRecipeFromUrl(), 300);
      // URL-Parameter aus der Adresszeile entfernen, damit ein Neuladen nicht erneut importiert
      window.history.replaceState({}, '', window.location.pathname);
    }
  })();
}

  pruefeAnmeldung();
