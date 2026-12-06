# HomeKit bridge for the DWR-2000M (fork addition). Go (brutella/hap),
# built with the packages feed golang toolchain; the binary is installed
# gzip'ed (flash is tight) and unpacked to /tmp by the init script.
include $(TOPDIR)/rules.mk

PKG_NAME:=mt6890-homekit
PKG_VERSION:=1.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_BUILD_DEPENDS:=golang/host
PKG_BUILD_PARALLEL:=1
PKG_BUILD_FLAGS:=no-mips16

GO_PKG:=mt6890-homekit
GO_PKG_LDFLAGS:=-s -w

include $(INCLUDE_DIR)/package.mk
include $(TOPDIR)/feeds/packages/lang/golang/golang-package.mk

define Package/mt6890-homekit
  SECTION:=net
  CATEGORY:=Network
  TITLE:=HomeKit bridge (presence and internet sensors)
  DEPENDS:=$(GO_ARCH_DEPENDS) +luci-app-mt6890
endef

define Build/Prepare
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Package/mt6890-homekit/conffiles
/etc/config/mt6890-homekit
/etc/homekit/
endef

define Package/mt6890-homekit/install
	$(INSTALL_DIR) $(1)/usr/lib/mt6890-homekit $(1)/etc/init.d $(1)/etc/config $(1)/usr/libexec/rpcd
	gzip -9 -c $(GO_PKG_BUILD_BIN_DIR)/mt6890-homekit > $(1)/usr/lib/mt6890-homekit/mt6890-homekit.gz
	$(INSTALL_BIN) ./files/mt6890-homekit.init $(1)/etc/init.d/mt6890-homekit
	$(INSTALL_CONF) ./files/mt6890-homekit.config $(1)/etc/config/mt6890-homekit
	$(INSTALL_BIN) ./files/luci.homekit $(1)/usr/libexec/rpcd/luci.homekit
endef

$(eval $(call GoBinPackage,mt6890-homekit))
$(eval $(call BuildPackage,mt6890-homekit))
