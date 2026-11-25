# Capstone preflight — real local Compose, 2026-11-25

Command: `node benchmark/dist/cli.js capstone-preflight --confirm-docker --out <dir>`

This command is a **deterministic offline preflight**. It drives one unique local Compose project
(`buildasaas-capstone-preflight-…`, `node:22-alpine`) and removes only that project with
`docker compose down -v --remove-orphans`. It does not use the production `packages/deployment` Compose
provider, does not run a model, and never claims a human decision. The service is published on
`127.0.0.1` only, and the running binding is read back from the container and required to be loopback.

Labels in the timeline are explicit: `real` = the Compose service, its in-container config and its
health; `fixture` = the deterministic repair and the independent fixture reviewer; `pending` = the real
owner approval, which stays `pending` and resumable in `state.json`.

## Runs

| Run | Result | What it proved / why it stopped |
|---|---|---|
| `capstone-preflight-failed-digest.json` | NOT VERIFIED | The container id was read with `docker compose ps -q`; after a restart the service briefly had no running row. Fixed by reading `ps -a -q` (a stopped container still has an id). |
| `capstone-preflight-failed-loopback-recovery.json` | NOT VERIFIED | The repaired redeploy was unhealthy because a restart published a **new** random host port and the probe used the old one. Fixed by re-reading the loopback binding after every restart and by comparing the **in-container** config and the running port before diagnosing the redeploy. |
| `capstone-preflight-success.json` | **OK** | Deploy healthy with desired in-container config; benign port-9000 mismatch observed; diagnose from the in-container config + loopback port; deterministic repair; independent fixture review accepted; scripted offline approval recorded (real approval `pending`); redeploy verified by in-container config + loopback binding + health; lesson written and read back. |

The successful run's timeline names the two host ports it actually received (`127.0.0.1:4391` for the
incident, `127.0.0.1:4462` after the verified redeploy) and the image digest prefix.

## What is not claimed

- The repair is a deterministic fixture, not model assistance. A live, model-assisted capstone is a
  separately authorised campaign.
- The approval is scripted for the offline preflight. No real owner approval was fabricated; the
  resumable state says `awaiting-approval` with `realApproval: pending`.
- No production deployment was attempted.
