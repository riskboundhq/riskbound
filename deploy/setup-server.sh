#!/bin/sh
# One-time setup of a fresh Ubuntu 24.04 Lightsail instance. Run as root:
#   sudo sh setup-server.sh
# Installs Docker and Caddy, opens nothing but SSH, HTTP and HTTPS, and makes
# the two environment folders. See docs/deployment.md.
set -eu

apt-get update
apt-get install -y ca-certificates curl gnupg ufw debian-keyring debian-archive-keyring apt-transport-https

# Docker Engine and the compose plugin, from Docker's own repository.
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $VERSION_CODENAME stable" \
  > /etc/apt/sources.list.d/docker.list

# Caddy, from its own repository.
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
  | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
  > /etc/apt/sources.list.d/caddy-stable.list

apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin caddy

# The host firewall. Lightsail's own firewall should match: 22, 80, 443.
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

for env in production staging; do
  mkdir -p "/opt/riskbound-$env"
  chown ubuntu:ubuntu "/opt/riskbound-$env"
  chmod 700 "/opt/riskbound-$env"
done

echo "Done. Next: put the Caddyfile in /etc/caddy/Caddyfile and run: systemctl reload caddy"
