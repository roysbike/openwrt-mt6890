'use strict';
'require baseclass';
'require ui';

/*
 * CPE theme menu: section tiles + sidebar, built from the LuCI menu tree.
 *
 * A tile groups pages that live in different places of the standard menu
 * (Internet = Ethernet WAN + failover + interfaces + LAN …). Pages that a
 * package does not install are left out; a tile without pages is hidden.
 * Everything else stays reachable through "More", which shows the complete
 * standard menu. Licensed to the public under the Apache License 2.0.
 */

const ICONS = {
	home: '<path d="M3 11.5 12 4l9 7.5M5.5 10v10h5v-6h3v6h5V10"/>',
	internet: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/>',
	wifi: '<path d="M2.5 9.5a14 14 0 0 1 19 0M5.5 13a9.5 9.5 0 0 1 13 0M8.5 16.5a5 5 0 0 1 7 0"/><circle cx="12" cy="19.6" r="1.1"/>',
	mobile: '<circle cx="12" cy="9" r="2"/><path d="M12 11v10M8.5 21h7M8 5a5.6 5.6 0 0 0 0 8M16 5a5.6 5.6 0 0 1 0 8M5 2.5a9.6 9.6 0 0 0 0 13M19 2.5a9.6 9.6 0 0 1 0 13"/>',
	phone: '<path d="M6 3.5h3.2l1.8 4.6-2.3 1.4a11.5 11.5 0 0 0 5.8 5.8l1.4-2.3 4.6 1.8V18a2.5 2.5 0 0 1-2.5 2.5A15.5 15.5 0 0 1 3.5 6 2.5 2.5 0 0 1 6 3.5z"/>',
	more: '<path d="M12 2.8 20 7.4v9.2l-8 4.6-8-4.6V7.4z"/><circle cx="12" cy="12" r="3"/>'
};

/* [ menu path, title ]; a string instead of a list = the children of that node */
const GROUPS = [
	{ id: 'home', title: _('Home'), pages: [
		[ 'admin/home', _('Home') ]
	] },
	{ id: 'internet', title: _('Internet'), pages: [
		[ 'admin/network/internet', _('Internet') ],
		[ 'admin/network/home', _('Home network') ],
		[ 'admin/network/wifi', _('Wi-Fi') ],
		[ 'admin/network/portfw', _('Port forwarding') ],
		[ 'admin/network/ethwan', _('Ethernet WAN') ],
		[ 'admin/status/mwan3', _('Failover status') ],
		[ 'admin/network/network', _('Interfaces') ],
		[ 'admin/network/dhcp', _('LAN, DHCP and DNS') ],
		[ 'admin/network/firewall', _('Firewall') ],
		[ 'admin/network/qos', _('Traffic priority') ],
		[ 'admin/statistics/insights', _('Traffic insights') ],
		[ 'admin/network/diagnostics', _('Diagnostics') ]
	] },
	{ id: 'wifi', title: _('Wi-Fi'), pages: [
		[ 'admin/network/wireless', _('Wi-Fi networks') ],
		[ 'admin/status/channel_analysis', _('Channel analysis') ]
	] },
	{ id: 'mobile', title: _('Mobile'), pages: [
		[ 'admin/mobile/cellular', _('Mobile network') ],
		[ 'admin/mobile/sms', _('SMS') ]
	] },
	{ id: 'phone', title: _('Telephony'), pages: 'admin/mobile/telephony' }
];

function svgIcon(name) {
	const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	s.setAttribute('viewBox', '0 0 24 24');
	s.setAttribute('aria-hidden', 'true');
	s.setAttribute('fill', 'none');
	s.setAttribute('stroke', 'currentColor');
	s.setAttribute('stroke-width', '1.6');
	s.setAttribute('stroke-linecap', 'round');
	s.setAttribute('stroke-linejoin', 'round');
	s.innerHTML = ICONS[name] || ICONS.more;
	return s;
}

function isUnder(path, page) {
	return path == page || path.indexOf(page + '/') == 0;
}

return baseclass.extend({
	__init__() {
		ui.menu.load().then(tree => {
			/* LuCI keeps the menu tree for the whole login session; pages
			   installed after login stay hidden until the cache is dropped.
			   Rebuild it once per distinct set of missing pages. */
			this.tree = tree;
			const missing = GROUPS.filter(g => typeof g.pages != 'string')
				.reduce((a, g) => a.concat(g.pages.map(p => p[0])), [])
				.filter(p => !this.node(p)).join(' ');
			let seen = null;
			try { seen = sessionStorage.getItem('cpe-menu-missing'); } catch (e) {}
			if (!missing || missing === seen)
				return tree;
			try { sessionStorage.setItem('cpe-menu-missing', missing); } catch (e) {}
			ui.menu.flushCache();
			ui.menu.menu = null;
			return ui.menu.load();
		}).then(L.bind(this.render, this));
	},

	node(path) {
		let n = this.tree;
		for (const seg of path.split('/')) {
			n = n && n.children ? n.children[seg] : null;
			if (!n) return null;
		}
		return n;
	},

	childPages(path) {
		const n = this.node(path);
		return n ? ui.menu.getChildren(n).map(c => ({ path: path + '/' + c.name, title: _(c.title) })) : [];
	},

	groupPages(g) {
		if (typeof g.pages == 'string')
			return this.childPages(g.pages);
		return g.pages.filter(p => this.node(p[0])).map(p => ({ path: p[0], title: p[1] }));
	},

	render(tree) {
		this.tree = tree;
		const dp = L.env.dispatchpath || [];
		const path = dp.join('/');

		const groups = GROUPS.map(g => Object.assign({}, g, { list: this.groupPages(g) }))
			.filter(g => g.list.length);

		/* the page whose path is the longest prefix of the current path */
		let group = null, page = null;
		groups.forEach(g => g.list.forEach(p => {
			if (isUnder(path, p.path) && (!page || p.path.length > page.path.length)) {
				group = g;
				page = p;
			}
		}));

		/* the bare parent of a children group (admin/mobile/telephony) = its first page */
		if (!group)
			groups.forEach(g => {
				if (typeof g.pages == 'string' && path == g.pages) {
					group = g;
					page = g.list[0];
				}
			});

		let side = group ? group.list : null;

		/* "More": sidebar = the pages of the current standard category */
		if (!group && dp.length >= 2) {
			side = this.childPages(dp[0] + '/' + dp[1]);
			page = side.filter(p => isUnder(path, p.path))[0] || null;
		}

		this.renderTiles(groups, group);
		this.renderSide(side, page);
		this.renderMore(path);

		if (page) {
			const n = this.node(page.path);
			if (n && ui.menu.getChildren(n).length && !(group && typeof group.pages == 'string'))
				this.renderTabMenu(n, page.path);
		}
	},

	renderTiles(groups, active) {
		const nav = document.querySelector('#cpe-tiles');
		if (!nav) return;

		groups.forEach(g => {
			nav.appendChild(E('a', {
				'class': 'cpe-tile' + (g === active ? ' active' : ''),
				'href': L.url(g.list[0].path),
				'data-tile': g.id
			}, [ svgIcon(g.id), E('span', [ g.title ]) ]));
		});

		const more = E('a', {
			'class': 'cpe-tile' + (active ? '' : ' active'),
			'href': '#',
			'data-tile': 'more',
			'aria-expanded': 'false',
			'click': ev => {
				ev.preventDefault();
				const panel = document.querySelector('#cpe-more');
				panel.hidden = !panel.hidden;
				more.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
			}
		}, [ svgIcon('more'), E('span', [ _('More') ]) ]);
		nav.appendChild(more);

		document.addEventListener('click', ev => {
			const panel = document.querySelector('#cpe-more');
			if (panel && !panel.hidden && !panel.contains(ev.target) && !more.contains(ev.target)) {
				panel.hidden = true;
				more.setAttribute('aria-expanded', 'false');
			}
		});
	},

	renderSide(list, active) {
		const aside = document.querySelector('#cpe-side');
		if (!aside || !list || list.length < 2) return;

		aside.appendChild(E('ul', list.map(p => E('li', [
			E('a', { 'href': L.url(p.path), 'class': (active && p.path == active.path) ? 'active' : '' }, [ p.title ])
		]))));
		aside.hidden = false;
	},

	renderMore(path) {
		const panel = document.querySelector('#cpe-more');
		const admin = this.node('admin');
		if (!panel || !admin) return;

		ui.menu.getChildren(admin).forEach(cat => {
			if (cat.name == 'home' || cat.name == 'logout') return;
			const base = 'admin/' + cat.name;
			const items = ui.menu.getChildren(cat);
			panel.appendChild(E('div', [
				E('h4', [ _(cat.title) ]),
				E('ul', (items.length ? items : [ cat ]).map(c => {
					const p = items.length ? base + '/' + c.name : base;
					return E('li', [ E('a', { 'href': L.url(p), 'class': isUnder(path, p) ? 'active' : '' }, [ _(c.title) ]) ]);
				}))
			]));
		});
	},

	/* tabs for pages that have sub-pages (Firewall, MultiWAN status, …) */
	renderTabMenu(tree, url) {
		const container = document.querySelector('#tabmenu');
		const depth = url.split('/').length;
		const ul = E('ul', { 'class': 'tabs' });
		let activeNode = null;

		ui.menu.getChildren(tree).forEach(child => {
			const isActive = (L.env.dispatchpath[depth] == child.name);
			ul.appendChild(E('li', { 'class': 'tabmenu-item-%s%s'.format(child.name, isActive ? ' active' : '') }, [
				E('a', { 'href': L.url(url, child.name) }, [ _(child.title) ])
			]));
			if (isActive) activeNode = child;
		});

		if (!ul.children.length) return;
		container.appendChild(ul);
		container.style.display = '';

		if (activeNode && ui.menu.getChildren(activeNode).length)
			this.renderTabMenu(activeNode, url + '/' + activeNode.name);
	}
});
