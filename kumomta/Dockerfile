FROM ghcr.io/kumocorp/kumomta:latest

COPY init.lua /etc/kumomta/init.lua
COPY policy/ /etc/kumomta/policy/
COPY dkim-keys/ /etc/kumomta/dkim/

USER root
RUN mkdir -p /var/spool/kumomta /var/log/kumomta && chown -R kumod:kumod /var/spool/kumomta /var/log/kumomta /etc/kumomta
RUN chmod 640 /etc/kumomta/dkim/*.private 2>/dev/null || true
USER kumod

EXPOSE 8000

ENTRYPOINT ["kumod", "--user", "kumod", "--policy", "/etc/kumomta/init.lua"]
