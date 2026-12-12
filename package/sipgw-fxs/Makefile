# SPDX-License-Identifier: GPL-2.0-only
# Analog phone (FXS port) bridge for luci-app-sipgw. Original work.
include $(TOPDIR)/rules.mk

PKG_NAME:=sipgw-fxs
PKG_VERSION:=0.1
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only

include $(INCLUDE_DIR)/package.mk

define Package/sipgw-fxs
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Analog phone (FXS) bridge for the sipgw Asterisk setup
  DEPENDS:=+alsa-utils +asterisk-app-audiosocket +asterisk-res-audiosocket +asterisk-chan-rtp +asterisk-res-rtp-multicast +asterisk-app-userevent +asterisk-app-senddtmf +libspeexdsp
endef

define Package/sipgw-fxs/description
  Rings the phone on the FXS port, plays tones, reads dialled digits and
  carries the voice between the SLIC and Asterisk (AMI + AudioSocket).
  Needs the stock voice daemons and libqlslic in /usr/lib/sipgw-fxs.
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) -Wall -o $(PKG_BUILD_DIR)/sipgw-fxs ./src/sipgw-fxs.c $(TARGET_LDFLAGS) -rdynamic -lpthread -ldl -lm
	$(TARGET_CC) $(TARGET_CFLAGS) -Wall -o $(PKG_BUILD_DIR)/sipgw-sim ./src/sipgw-sim.c $(TARGET_LDFLAGS) -lpthread -ldl -lm
	$(TARGET_CC) $(TARGET_CFLAGS) -Wall -o $(PKG_BUILD_DIR)/pcmtest ./src/pcmtest.c $(TARGET_LDFLAGS) -lm
endef

define Package/sipgw-fxs/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/etc/init.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/sipgw-fxs $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/sipgw-sim $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/pcmtest $(1)/usr/sbin/sipgw-fxs-pcmtest
	$(INSTALL_BIN) ./files/sipgw-fxs.init $(1)/etc/init.d/sipgw-fxs
endef

$(eval $(call BuildPackage,sipgw-fxs))
