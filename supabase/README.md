# Skillet: Server-Teil

Skillet wohnt seit 26.12.2026 zur Untermiete im Supabase-Projekt von **Nest** (`qanbxxbbngctucjbzfeb`).

- `skillet.sql`: alle Tabellen (`sk_…`), Rechte und die BLS-Suche. Jede Zeile gehört einer Person, angemeldet wird mit dem Nest-Konto.
- `functions/rezept-import`, `rezept-text`, `rezept-naehrwerte`: Server-Funktionen. „Verify JWT“ ist aus, sie prüfen die Anmeldung selbst.
- Secret `GEMINI_API_KEY` steht nur in Supabase (Edge Functions → Secrets), nie im Repo.
- `alt/`: SQL aus der Zeit im eigenen Projekt, nur zum Nachlesen.

Soll Skillet wieder ausziehen: `skillet.sql` in einem neuen Projekt ausführen, die `sk_`-Tabellen und die Nutzerkonten übertragen, in `shared.js` Adresse und Schlüssel tauschen.
