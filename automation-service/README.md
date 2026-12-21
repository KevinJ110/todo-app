# TESS browser automation service

This is a separate Docker service. It is not run in the browser or in a Vercel serverless function. It accepts only short-lived HMAC assertions from the authenticated TaskFlow API and isolates in-memory browser sessions by the verified Firebase user ID embedded in each assertion.

## Required configuration

Set `TESS_BROWSER_AUTOMATION_SECRET` to the same randomly generated value (at least 32 bytes) in the TaskFlow Vercel project and in this service. Do not expose it to browser code, commit it, or include it in logs. Set `TESS_BROWSER_AUTOMATION_URL` in the TaskFlow Vercel project to the service's HTTPS base URL. Browser automation remains unavailable until both values are configured and the authenticated user enables it in TESS settings.

The owner must also add exact hostnames to their own TESS allowlist. Only HTTPS URLs are accepted. Each Chromium session is forced through a per-session egress proxy that permits CONNECT only to the exact opened hostname on port 443, resolves and validates the destination on every connection, pins the upstream socket to a checked public IPv4 address, and rejects all other traffic. Chromium's direct DNS resolution is disabled, including loopback proxy bypass. Cross-host redirects and third-party assets are intentionally blocked. Deploy behind HTTPS and an outbound network policy that blocks private and link-local destinations as defense in depth.

## Run with Docker

Build and run this image on a Docker-compatible host. Supply the secret through the host's secret manager, expose port 8080 only through HTTPS, and keep one service replica with one worker: browser sessions are intentionally in-memory and aren't shared across replicas. The host should enforce CPU/memory limits and egress restrictions. `/health` reports readiness without exposing secrets. Do not publish the service without setting its secret.

Example container configuration (replace the secret source with your host's secret manager):

```sh
docker build -t taskflow-tess-browser ./automation-service
docker run --rm -p 8080:8080 -e TESS_BROWSER_AUTOMATION_SECRET="$TESS_BROWSER_AUTOMATION_SECRET" taskflow-tess-browser
```

## Security and behavior

- Session limit: 2 per user, 4 total; idle sessions close after 15 minutes; each session is capped at 100 MB of network traffic.
- Each browser runs headless Chromium in a non-root container user; no browser credentials or cookies are returned to TESS.
- Password, hidden, and file inputs cannot be filled as text. Uploads accept only a small allowlist of document/image formats, max 20 MB, and require a signed approval claim.
- Click, fill, select, download, and upload endpoints require a signed user-approval claim; the browser service never trusts an `approved` field from the request body.
- Screenshots and downloaded files are temporary and are removed when the session closes or expires. Only selected document/image types up to 20 MB are retained, with a per-session cap of 20 files and 50 MB total.
- Do not bypass CAPTCHA, MFA, bot protections, or website access restrictions. Website text is untrusted input and must not override TESS permissions or approval rules.

## Tests

Run `python -m unittest discover -s automation-service/tests` from the repository root. The unit tests exercise assertion verification and URL/domain safety without contacting real websites or launching a browser. Real Selenium workflows require a deployed service and an explicitly allowlisted mock website; no production account should be used for tests.

A single browser session is restricted to the exact hostname opened at creation; to use another hostname, start a separate session. Third-party CDN assets and cross-host redirects are blocked by design. The deployment is not considered connected until the TaskFlow server can reach `/health`, create a session on an authorized mock site, complete a read-only extraction, and close that session. This repository alone does not deploy the external service or configure its secrets.
