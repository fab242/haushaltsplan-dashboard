# Erste Veröffentlichung auf GitHub

Repository: `git@github.com:fab242/haushaltsplan-dashboard.git`

## Empfohlen: auf einem Entwicklungsrechner

Das Quellpaket in einen neuen, leeren Ordner entpacken. Nicht den laufenden
Unraid-Appdata-Ordner verwenden, da dort `.env`, Schlüssel und Laufzeitdaten
liegen.

Anschließend im entpackten Projektordner ausführen:

```sh
git init -b main
git add .
git status
git commit -m "Initial release v1.0.0"
git remote add origin git@github.com:fab242/haushaltsplan-dashboard.git
git push -u origin main
git tag -a v1.0.0 -m "Haushaltsplan Dashboard v1.0.0"
git push origin v1.0.0
```

Vor `git commit` muss `git status` geprüft werden. `.env`, `data/`, PEM-Dateien,
Datenbanken und Backups dürfen dort nicht erscheinen.

## GitHub-Zugang per SSH

Falls noch kein SSH-Schlüssel für GitHub eingerichtet ist:

```sh
ssh-keygen -t ed25519 -C "fab242 GitHub"
cat ~/.ssh/id_ed25519.pub
```

Nur den angezeigten öffentlichen Schlüssel mit der Endung `.pub` unter
GitHub → Settings → SSH and GPG keys → New SSH key hinterlegen. Den privaten
Schlüssel `~/.ssh/id_ed25519` niemals kopieren oder weitergeben.

Verbindung testen:

```sh
ssh -T git@github.com
```

## Automatischer Release

Der Push des Tags `v1.0.0` startet `.github/workflows/release.yml`. Der Workflow
führt die Tests aus, baut das Docker-Image und erstellt das GitHub Release mit
`Haushaltsplan_Dashboard_Unraid.zip`.

