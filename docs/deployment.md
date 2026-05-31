# Deployment

## GitHub Pages repository

For `github.com/jonbenfri/snorescope`:

1. Create the repository.
2. Upload the files in this folder to the repository root.
3. Go to repository **Settings**.
4. Open **Pages**.
5. Choose **Deploy from a branch**.
6. Select the main branch and `/root`.
7. Save.

The default project Pages URL is usually under the owner's GitHub Pages domain. If you use a dedicated `snorescope.github.io` repository or custom domain, upload the same files to that Pages root.

## Local testing

Run:

```bash
python3 -m http.server 8000
```

Then open:

```text
http://localhost:8000
```

Opening `index.html` directly can work for basic use, but browser worker behavior is more consistent from a local static server.

## No build step

SnoreScope v0.1.0 has no build step and no dependencies.
