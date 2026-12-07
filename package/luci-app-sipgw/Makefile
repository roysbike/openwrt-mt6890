#
# Services > SIP Gateway: Asterisk PBX with SIP providers (trunks), LAN
# phones and prefix-based outgoing routes, configured from /etc/config/sipgw.
#
# This is free software, licensed under the GNU General Public License v2.
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=SIP gateway (Asterisk trunks, phones, prefix routes)
LUCI_DEPENDS:=+rpcd +ca-bundle +openssl-util \
	+asterisk +asterisk-pjsip +asterisk-res-srtp +asterisk-res-rtp-asterisk \
	+asterisk-codec-alaw +asterisk-codec-ulaw +asterisk-codec-g722 \
	+asterisk-codec-opus +asterisk-codec-gsm +asterisk-bridge-simple \
	+asterisk-res-timing-pthread +asterisk-app-stack \
	+asterisk-app-voicemail +asterisk-sounds +asterisk-res-convert +asterisk-app-senddtmf +asterisk-format-ogg-opus +asterisk-codec-opus \
	+asterisk-cdr +asterisk-cdr-csv
LUCI_PKGARCH:=all

PKG_LICENSE:=GPL-2.0
PKG_MAINTAINER:=roysbike <https://github.com/roysbike/openwrt-mt6890>

define Package/luci-app-sipgw/conffiles
/etc/config/sipgw
/etc/asterisk/keys/
/srv/sipgw-voicemail/
endef

# out-of-feed package: include luci.mk by its feed path (see luci-app-mt6890)
include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
