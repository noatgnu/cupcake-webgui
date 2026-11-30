#!/bin/bash
set -eux

cat > /etc/systemd/system/cupcake-firstboot.service << 'UNITEOF'
[Unit]
Description=Cupcake First Boot Setup
After=network-online.target local-fs.target
Wants=network-online.target
Before=cupcake-backend.service

[Service]
Type=oneshot
RemainAfterExit=yes
User=root
ExecStart=/opt/cupcake/first-boot.sh

[Install]
WantedBy=multi-user.target
UNITEOF

cat > /etc/systemd/system/cupcake-backend.service << 'UNITEOF'
[Unit]
Description=Cupcake Django Backend (Gunicorn)
After=network.target postgresql.service redis-server.service cupcake-firstboot.service
Requires=postgresql.service redis-server.service
Wants=cupcake-firstboot.service

[Service]
Type=simple
User=cupcake-svc
Group=cupcake-svc
WorkingDirectory=/opt/cupcake/backend
EnvironmentFile=/opt/cupcake/.env
ExecStart=/opt/cupcake/venv/bin/gunicorn cupcake_vanilla.asgi:application \
    --bind 127.0.0.1:8000 \
    --workers 4 \
    --timeout 300 \
    -k uvicorn.workers.UvicornWorker \
    --log-level info \
    --access-logfile /var/log/cupcake/gunicorn-access.log \
    --error-logfile /var/log/cupcake/gunicorn-error.log
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNITEOF

cat > /etc/systemd/system/cupcake-rqworker.service << 'UNITEOF'
[Unit]
Description=Cupcake RQ Worker (default high low)
After=cupcake-backend.service
Requires=cupcake-backend.service

[Service]
Type=simple
User=cupcake-svc
Group=cupcake-svc
WorkingDirectory=/opt/cupcake/backend
EnvironmentFile=/opt/cupcake/.env
ExecStartPre=/opt/cupcake/venv/bin/python manage.py cleanup_dead_workers
ExecStart=/opt/cupcake/venv/bin/python manage.py rqworker default high low
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNITEOF

cat > /etc/systemd/system/cupcake-transcribe-worker.service << 'UNITEOF'
[Unit]
Description=Cupcake Transcribe Worker
After=cupcake-backend.service
Requires=cupcake-backend.service

[Service]
Type=simple
User=cupcake-svc
Group=cupcake-svc
WorkingDirectory=/opt/cupcake/backend
EnvironmentFile=/opt/cupcake/.env
ExecStartPre=/opt/cupcake/venv/bin/python manage.py cleanup_dead_workers
ExecStart=/opt/cupcake/venv/bin/python manage.py rqworker transcribe
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNITEOF

systemctl daemon-reload
systemctl enable cupcake-firstboot.service
systemctl enable cupcake-backend.service
systemctl enable cupcake-rqworker.service
systemctl enable cupcake-transcribe-worker.service

cp "$(dirname "$0")/update.sh" /opt/cupcake/update.sh
chmod +x /opt/cupcake/update.sh
chown root:root /opt/cupcake/update.sh

cp "$(dirname "$0")/configure-tailscale.sh" /opt/cupcake/configure-tailscale.sh
chmod +x /opt/cupcake/configure-tailscale.sh
chown root:root /opt/cupcake/configure-tailscale.sh

cp "$(dirname "$0")/configure-cloudflared.sh" /opt/cupcake/configure-cloudflared.sh
chmod +x /opt/cupcake/configure-cloudflared.sh
chown root:root /opt/cupcake/configure-cloudflared.sh

cp "$(dirname "$0")/configure-storage.sh" /opt/cupcake/configure-storage.sh
chmod +x /opt/cupcake/configure-storage.sh
chown root:root /opt/cupcake/configure-storage.sh

cp "$(dirname "$0")/restore-backup.sh" /opt/cupcake/restore-backup.sh
chmod +x /opt/cupcake/restore-backup.sh
chown root:root /opt/cupcake/restore-backup.sh

install -m 755 "$(dirname "$0")/cupcake-selftest" "$(dirname "$0")/cupcake-selftest-report" \
    "$(dirname "$0")/cupcake-credentials" /usr/local/sbin/
install -m 755 "$(dirname "$0")/test-storage.sh" /usr/local/sbin/cupcake-test-storage
install -D -m 755 "$(dirname "$0")/cupcake-remote-access-motd" /etc/update-motd.d/60-cupcake-remote-access
install -m 755 "$(dirname "$0")/cupcake-tailscale-https" "$(dirname "$0")/cupcake-tailscale-join" /usr/local/sbin/
install -m 644 "$(dirname "$0")/cupcake-tailscale-https.service" "$(dirname "$0")/cupcake-tailscale-https.timer" \
    "$(dirname "$0")/cupcake-tailscale-join.service" "$(dirname "$0")/cupcake-tailscale-join.timer" /etc/systemd/system/
install -m 644 "$(dirname "$0")/cupcake-selftest.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable cupcake-selftest.service
systemctl enable cupcake-tailscale-https.timer
systemctl enable cupcake-tailscale-join.timer

mkdir -p /opt/cupcake/examples
EXAMPLES_DIR="$(dirname "$0")/../config-examples"
if [ ! -d "$EXAMPLES_DIR" ]; then
    EXAMPLES_DIR=/tmp/config-examples
fi
cp "${EXAMPLES_DIR}/"*.example /opt/cupcake/examples/
chmod 644 /opt/cupcake/examples/*.example
chown root:root /opt/cupcake/examples/*.example

apt-get clean
apt-get autoremove -y
rm -rf /var/lib/apt/lists/*
rm -rf /tmp/*
