# LFG - Listening For Group

LFG stands for **Listening For Group**: shared audiobook listening rooms that keep everyone on the same sentence. A host signs in, picks a book, and shares one link. Guests join from the link without an account, and play, pause, seeks, chapter jumps, and speed changes travel to the whole room.

LFG stores no books of its own. It is a thin front end and sync layer for an Audiobookshelf (ABS) server - for example, a Monstrobook deployment - reached through `ABS_URL`. ABS supplies sign-in, libraries, covers, and audio streams; LFG adds rooms, synchronized playback, invite links, and listening history.

## Requirements

- Node 24 (the server uses built-in `node:sqlite`)
- npm
- An Audiobookshelf-compatible server reachable from LFG at `ABS_URL`

## Run locally

```sh
npm ci
npm run build
ABS_URL=http://audiobooks.example:13378 npm start
```

Then open <http://localhost:3000>.

`npm start` runs `node server/index.js` and serves the built front end from `dist/`. Nothing is loaded from `.env` automatically - pass variables inline, export them, or source the file yourself:

```sh
cp .env.example .env
set -a; . ./.env; set +a
npm start
```

### Development

Run the API server and Vite as two processes:

```sh
# terminal 1: API on http://localhost:3000
ABS_URL=http://audiobooks.example:13378 npm start

# terminal 2: Vite dev server, proxies /api to http://localhost:3000
npm run dev
```

The Vite proxy in `vite.config.js` forwards `/api` to `http://localhost:3000`.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `ABS_URL` | none | Base URL of the Audiobookshelf/Monstrobook server, for example `http://host:13378`. May stay internal; normal API calls use it. |
| `LFG_PUBLIC_URL` | none | Public root URL of LFG, for example `https://lfg.example.org` (no path). Setting it enables the **Sign in with OpenID Connect** button. |
| `ABS_PUBLIC_URL` | `ABS_URL` | Public URL of the same ABS/Monstrobook server used in the browser OIDC flow, for example `https://books.example.org` or `https://books.example.org/abs`. Must be HTTPS, reachable from LFG, and have the correct public origin; `http://` is accepted only for loopback testing. |
| `DATA_DIR` | `./data` | Directory for the SQLite database. Created if missing. |
| `PORT` | `3000` | HTTP listen port. |
| `COOKIE_SECURE` | `false` | Set to `true` behind TLS so session cookies include `Secure`. |

See [`.env.example`](.env.example) for a template. Remember that LFG does not read `.env` on its own.

## OpenID Connect sign-in

OIDC is opt-in: set `LFG_PUBLIC_URL` to the public root of LFG and `ABS_PUBLIC_URL` to the public origin (including any subpath) of the same ABS/Monstrobook server. Setting `LFG_PUBLIC_URL` shows a **Sign in with OpenID Connect** button alongside password sign-in; invites and guest listening are unchanged.

- Keep the existing ABS/Monstrobook OIDC (Authentik) integration. No separate LFG client or secret is needed in Authentik.
- In the existing Authentik provider's allowed redirect URLs, register `https://books.example.org/auth/openid/mobile-redirect`, prefixed by any ABS subpath.
- In ABS, under **Allowed Mobile Redirect URIs**, add `https://lfg.example.org/api/oidc/callback` exactly, with no wildcard.
- LFG uses PKCE and a state value stored server-side with the session cookie. The callback must arrive in the same browser session, and the flow completes against the same ABS instance where it started.
- Signing out of LFG clears the LFG session only; it does not perform single sign-out from ABS or the identity provider.

## User flows

1. **Sign in** with ABS credentials, or with **Sign in with OpenID Connect** when configured. LFG keeps the session in memory and uses it to read books and stream media.
2. **Open a room** from the library, or resume a book from **Continue listening**.
3. **Invite listeners** with the room link (`/room/<roomId>`). Anyone with the link can join; guests get a generated name and no account is required. A guest can sign in while staying in the room.
4. **Listen together.** The host assigns who can control playback ([Listener controls](#listener-controls)); the fixed bottom player offers Chapter/Book seeking and local mute.
5. **End the room** when finished. The invite link stops working immediately, and progress is saved to the host's and signed-in participants' history.
6. **Resume later** from history. Resuming opens a new room with a fresh link; the old link stays invalid. The person who resumes becomes the room's new host, listener controls start off again, and explicit control decisions are cleared.

## Listener controls

- The host can allow or revoke playback control for specific signed-in accounts or anonymous browser sessions in the current room. Selected listeners can play, pause, seek, skip chapters and change speed, but cannot grant or revoke control or end the room.
- **Allow all** and **Revoke all** set the room-wide default and clear individual exceptions; the default determines how listeners who join later are treated. Explicit per-listener decisions are preserved across brief disconnects.
- An individual decision for an anonymous browser session is not carried over when that listener signs in. Resuming a book starts a fresh room and clears all individual control decisions.

## Library and theme

- The library shows about 20 books first, then reveals more in small chunks as you scroll or choose **Show more**. Books are fetched from ABS in pages of up to 200, and covers load lazily. Search filters the books loaded so far, so results are partial while pages are still arriving or after a partial load until **Retry** completes it.
- The dark theme follows the system setting until you choose a theme with the toggle. Your choice is saved per device (browser storage) and applied before the page paints.

## Sync model

- The server owns the group clock: position, playing state, rate, and chapter/track boundaries. Clients subscribe to room updates through `/api/rooms/<roomId>/events` (Server-Sent Events) and also poll room state roughly once per second as a fallback, with one request in flight at a time. Control changes trigger an SSE nudge and an immediate refresh. If no listener polls for 8 seconds, playback pauses automatically on the server.
- Browsers play audio through LFG's `/api/rooms/<roomId>/audio/<trackIndex>` endpoint, which proxies `Range` requests to ABS using the server-side ABS login token. LFG does not transcode, so each browser must support the book's source audio format. The fixed bottom player provides chapter/book seeking, falling back to track seeking when needed, and local mute.
- Each client estimates one-way latency from low-RTT samples, realigns after pauses, and aligns itself to the shared clock: small drift is corrected with a temporary proportional playback-rate adjustment of up to about +/-10% of the nominal rate, while large drift is fixed by jumping to the shared position. Synchronization is approximate and does not claim perfect accuracy.
- Browsers require a user gesture before playing audio. If a room is already playing when a guest joins, LFG shows a **Tap to enable sound** prompt; tapping it unlocks playback and resyncs to the group clock. Returning from a background tab, sleep, or a network drop resyncs the same way.
- If the connection hiccups, the UI reconnects while local playback keeps going, then snaps back to the shared state.

## Session history and link rotation

- History is stored in SQLite under `DATA_DIR`, one entry per book/session shared by its signed-in participants, with progress and members. Positions are checkpointed while playing and on changes, ending, or idle expiry.
- Open rooms live in server memory and expire after 30 minutes with no polling activity. Expiry preserves history under the same entry.
- Each room has its own unguessable `roomId` in the link. Ending or resuming that entry rotates the room id, so previously shared links stop working. Resuming makes the resumer the new host, starts listener controls off again, and clears all explicit per-listener control decisions. Previous signed-in participants still share the history entry and can see the active **Room open** link there to rejoin.

## Restarts and persistence

- Logins (sessions, including the upstream ABS token) and open rooms are held in memory. Restarting the process signs everyone out and invalidates active room links, even though books and progress remain in SQLite.
- Run a **single replica** only. Active rooms are per-process, and the SQLite database expects one writer with a `ReadWriteOnce` volume.

## Containers

The published image is `ghcr.io/sepffuzzball/listening-for-group:latest` (built on `node:24-slim`). It listens on port `3000`, stores data at `/data`, and runs as uid/gid `1000` (`node`).

```sh
docker run -d --name lfg \
  -p 3000:3000 \
  -v lfg-data:/data \
  -e ABS_URL=http://audiobooks.example:13378 \
  -e COOKIE_SECURE=true \
  ghcr.io/sepffuzzball/listening-for-group:latest
```

Mount `/data` as a volume the container user (uid 1000) can write, and set `COOKIE_SECURE=true` when serving over HTTPS.

## Security notes

- **A room link is a bearer credential.** Anyone who has the link can join, see the room state, and stream the cover and audio for the current book. The media endpoints also allow direct download of the book's audio without an account. Share invite links only with people you trust, and end the room when done to rotate the link.
- **Avoid logging room URLs and query strings.** Invite links appear in request paths, and OIDC callbacks carry `code` and `state` in the query string. Access logs from a reverse proxy, ingress, CDN, or analytics capture these values; keep access logging minimal or redact `/room/`, `/api/rooms/`, and OIDC callback query strings.
- Serve LFG behind HTTPS and set `COOKIE_SECURE=true`. Cookies are `HttpOnly` and `SameSite=Lax`; state-changing `/api` requests require same-origin JSON.
- Login attempts are rate-limited per IP. Failed and successful logins pass through ABS, whose credentials LFG never stores on disk.

## Kubernetes and Flux

Manifests live in `deploy/base` (Deployment, Service, PVC). Pushing to `main` triggers the release workflow, which automatically increments the patch version by workflow run number (`0.1.<run_number>`) and publishes two OCI artifacts to GHCR:

- `ghcr.io/sepffuzzball/listening-for-group:0.1.<run_number>` - the app image
- `ghcr.io/sepffuzzball/listening-for-group-manifests:0.1.<run_number>` - the rendered `deploy/base` manifests, with the Deployment pinned to that same version

`deploy/flux.yaml` defines an `OCIRepository` (source API `v1`) in `flux-system` that tracks `>=0.1.0 <0.2.0` from the manifests repository, and a `Kustomization` in `flux-system` that builds that artifact into namespace `lfg`. Because the manifests and image are published together under one version, no Git writeback or manual image rollout step is needed. This requires a recent Flux with `source.toolkit.fluxcd.io/v1` OCIRepository support.

The single-replica Deployment uses `Recreate`, mounts a 1Gi `ReadWriteOnce` PVC at `/data`, reads `ABS_URL` as well as optional `LFG_PUBLIC_URL` and `ABS_PUBLIC_URL` keys from a Secret named `lfg` in namespace `lfg`, and serves a `ClusterIP` on port `3000`. Ingress is left to the operator.

Prerequisites:

- A namespace named `lfg`
- A Secret named `lfg` in namespace `lfg` with key `ABS_URL` and, optionally, keys `LFG_PUBLIC_URL` and `ABS_PUBLIC_URL`
- Read access to both GHCR packages. Either make both `listening-for-group` and `listening-for-group-manifests` public in GitHub, or supply credentials: a `secretRef` on the `OCIRepository` in `flux-system` for the manifests artifact, and an `imagePullSecrets` entry on the workload in `lfg` for the app image. The base manifests do not include an image pull secret, so add one if the image package stays private.

```sh
kubectl create namespace lfg
kubectl -n lfg create secret generic lfg \
  --from-literal=ABS_URL=http://audiobooks.example:13378
kubectl apply -f deploy/flux.yaml
```

To add OIDC later, patch the existing Secret with `stringData`. This updates only the named keys and leaves `ABS_URL` in place. A Secret change does not restart the pod, so roll the Deployment yourself:

```sh
kubectl -n lfg patch secret lfg --type merge \
  -p '{"stringData":{"LFG_PUBLIC_URL":"https://lfg.example.org","ABS_PUBLIC_URL":"https://books.example.org"}}'
kubectl -n lfg rollout restart deployment/listening-for-group
```

Rollouts happen automatically when a newer matching manifests artifact is published (for example, pushing to `main`); Flux replaces the pod and the old version stops. Because logins and active rooms are in memory, **every rollout - automatic or manual - ends active rooms and signs everyone out** - listeners need the new invite link after the new pod is ready.

Terminate TLS at your own ingress or reverse proxy. Proxies must forward `Range` headers and stream responses without buffering so audio seeking works. Disable response buffering for Server-Sent Events too, so `/api/rooms/<roomId>/events` updates arrive as they happen (for example `proxy_buffering off` or `X-Accel-Buffering: no`). Set `COOKIE_SECURE=true` (already set in the Deployment) and keep access logging free of invite links where possible.

> These instructions reflect the current commands and manifests; they have not been verified against a live deployment.
