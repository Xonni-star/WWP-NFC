# Proxy-Subpfad-Unterstützung

Wachtwerk bedient absolute Pfade (`/api/...`, `/app`, `/styles.css`). Wird die
Anwendung unter einem Unterpfad wie `https://alfasecuritysoft.com/apleona`
veröffentlicht, übernimmt `scripts/prefix-proxy.js` die Umsetzung:

- entfernt den Präfix vor der Weiterleitung an die App,
- setzt `X-Forwarded-Prefix`,
- schreibt absolute Verweise in HTML/JS/CSS-Antworten auf den Präfix um,
- passt `Location`-Weiterleitungen an,
- lauscht ausschließlich auf `127.0.0.1`; TLS beendet nginx davor.

Start:

```bash
UPSTREAM_PORT=8096 URL_PREFIX=/apleona PREFIX_PROXY_PORT=8097 node scripts/prefix-proxy.js
```

Das Session-Cookie der App gilt für den gesamten Host; unter dem Präfix bleibt
die Anmeldung damit funktionsfähig. Es ist ein Proxy, keine Änderung an der
Anwendungs- oder Buchungslogik.

## Standort /apleona für alfasecuritysoft.com (nginx)

### Was noch fehlt

Die öffentliche Erreichbarkeit erfordert eine Änderung an der nginx-Konfiguration,
die Root-Rechte benötigt. Sie konnte nicht selbst ausgeführt werden (kein sudo
ohne Passwort; das Terminal-Pane der Desktop-App ist read-only).

### Bereits vorbereitet (läuft)

- Unterpfad-Proxy auf `127.0.0.1:8097`.
- Lokal geprüft: Anmeldung, Session-Cookie, API und umgeschriebene Links unter
  `http://127.0.0.1:8097/apleona/` funktionieren.

### Einzutragender nginx-Standort

Im `server { listen 443 ssl; server_name alfasecuritysoft.com; ... }`-Block
(`/etc/nginx/sites-available/alfasecuritysoft.com`), vor den statischen
`location`-Blöcken:

```nginx
location = /apleona {
    return 301 /apleona/;
}

location ^~ /apleona/ {
    proxy_pass http://127.0.0.1:8097;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 120s;
    client_max_body_size 1m;
}
```

`proxy_pass http://127.0.0.1:8097;` ohne nachgestellten Pfad behält den
vollständigen Pfad `/apleona/...`; der Proxy entfernt den Präfix selbst.

Danach:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

### Dauerbetrieb

Vorlage: `deploy/wwp-prefix-proxy.service` (WorkingDirectory `/home/xonni/WWP-NFC`,
Node als ExecStart, Umgebungsvariablen für Port/Präfix).
