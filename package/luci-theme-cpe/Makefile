#
# CPE theme: a router-style LuCI layout for the DWR-2000M port.
# Blue header, a row of section tiles (Home, Internet, Wi-Fi, Mobile,
# Telephony, More) and a sidebar with the pages of the current section.
# Widgets (forms, tables, buttons, modals) reuse luci-theme-bootstrap's
# cascade.css; this package adds the layout and colours on top.
# Original work: no files from the vendor firmware are used.
#
# This is free software, licensed under the Apache License, Version 2.0.
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=CPE theme (tiles + sidebar)
LUCI_DEPENDS:=+luci-base +luci-theme-bootstrap
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0

CONFIG_LUCI_CSSTIDY:=
CONFIG_LUCI_UTMIN:=
LUCI_MINIFY_UT:=0

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
