#!/bin/sh
# fw3 include: the firewall flushed mangle, put the QoS classes back
[ -x /etc/init.d/mt6890-qos ] && /etc/init.d/mt6890-qos enabled && /etc/init.d/mt6890-qos start
exit 0
