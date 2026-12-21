#!/bin/bash
set -euo pipefail
# The timer reduces accidental runtime. Delete the stack after testing.
shutdown -h +120
dnf install -y docker
systemctl enable --now docker
systemctl enable --now amazon-ssm-agent
install -d -m 0700 /opt/infermesh
cd /opt/infermesh
echo '__ARCHIVE__' | base64 -d | tar xzf -
docker build -t infermesh:local .
run=(docker run --restart unless-stopped --name infermesh -d -p 127.0.0.1:8080:8080 -v mesh-data:/data --log-opt max-size=5m --log-opt max-file=2)
if [ '__MODE__' = live ]; then
  umask 077
  aws ssm get-parameter --region ap-south-1 --name /infermesh/demo/live --with-decryption --query Parameter.Value --output text > /opt/infermesh/live.env
  grep -q '^UPSTREAMS=' live.env
  grep -q '^API_KEYS=' live.env
  chown 1000:1000 live.env
  chmod 0400 live.env
  "${run[@]}" --mount type=bind,source=/opt/infermesh/live.env,target=/run/live.env,readonly -e DB=/data/live.db infermesh:local node --env-file=/run/live.env server.js
else
  "${run[@]}" infermesh:local
fi
curl -fsS --retry 12 --retry-delay 2 --retry-all-errors http://127.0.0.1:8080/ready
