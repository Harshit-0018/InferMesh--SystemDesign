# Local operations

All profiles use simulations with known credentials. Keep them private. No cloud account required.

## Compose
Set STATE_SECRET to a random local value. In PowerShell run
```powershell
$env:STATE_SECRET = node -p "require('crypto').randomBytes(32).toString('hex')"
docker compose --profile monitoring up --build -d
```
On Linux or macOS use `export STATE_SECRET=$(openssl rand -hex 32)` then the same Compose command.
Open http://localhost:8080. The two gateway containers use independent worker processes and a shared coordinator volume. Inspect the replica column after multiple requests. Check http://localhost:9091/targets and query `infermesh_recent_requests`. These are rolling counts by status, including 0 for pending, scoped to the sandbox tenant. Remove the monitoring profile for just the gateway.

Run `docker compose stop west`, send new requests through ingress and inspect the replica. An in-flight request may fail. Restore with `docker compose start west`. Stop the coordinator to observe HTTP 503, then restart it. Use `docker compose --profile monitoring down` to stop without erasing state. Known fault switches persist in the volume. Resume paused providers in the UI.

## Kubernetes simulation
Use a disposable local kind cluster with default storage. The CPU autoscaler needs metrics-server. Run from the repository root in Bash.
```sh
kind create cluster --name infermesh
docker build -t infermesh:local .
kind load docker-image infermesh:local --name infermesh
kubectl --context kind-infermesh create secret generic mesh-auth --from-literal=STATE_SECRET="$(openssl rand -hex 32)"
kubectl --context kind-infermesh apply -f deploy/kubernetes.yaml
kubectl --context kind-infermesh rollout status deployment/mesh-api
kubectl --context kind-infermesh port-forward service/mesh-api 8080:8080
```
Port forwarding selects one pod. Test service balancing from inside the cluster. When finished, remove only the disposable cluster created above with `kind delete cluster --name infermesh`. Its local data will be lost.

## Deployment boundaries
Compose and Kubernetes are deployment templates. YAML parsing does not prove runtime behavior. Use a private trusted network for coordinator traffic. Before public exposure replace demo credentials, restrict admin access, provision TLS for internal and external traffic, apply network policies, protect cached content, set retention limits, and test restore procedures. Do not scale the SQLite coordinator beyond one replica. No AWS resources are created.
