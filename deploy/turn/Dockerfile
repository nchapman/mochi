FROM coturn/coturn:4.19.1@sha256:81f69dc7cb672eb73ab3414afbb199637c37ab8069919d1c6caaed96ff16fb88
COPY --chmod=0444 start.sh /mochi-start.sh
COPY --chmod=0444 turnserver.conf /mochi-turn.conf
ENTRYPOINT ["/bin/sh", "/mochi-start.sh"]
CMD []
