'use strict';
'require baseclass';

/*
 * Labels and colours for Netify Agent (netifyd) categories and
 * applications, shared by Traffic insights and Traffic classes.
 * NOT IN STOCK (original work).
 */

var CAT = {
	'streaming-media': [ _('Streaming'), '#e5484d' ],
	'social-media': [ _('Social'), '#d6409f' ],
	'messaging': [ _('Messaging'), '#8e4ec6' ],
	'voip': [ _('Calls'), '#6e56cf' ],
	'games': [ _('Games'), '#f76b15' ],
	'web': [ _('Web'), '#3e63dd' ],
	'cdn': [ _('CDN'), '#0090ff' ],
	'hosting': [ _('Cloud'), '#00a2c7' ],
	'technology': [ _('Technology'), '#12a594' ],
	'os-software-updates': [ _('Updates'), '#30a46c' ],
	'business': [ _('Business'), '#46a758' ],
	'mail': [ _('Mail'), '#7c9b2f' ],
	'file-sharing': [ _('File sharing'), '#ffb224' ],
	'shopping': [ _('Shopping'), '#ad7f58' ],
	'news': [ _('News'), '#978365' ],
	'entertainment': [ _('Entertainment'), '#f2555a' ],
	'advertiser': [ _('Ads & tracking'), '#8d8d8d' ],
	'vpn-and-proxy': [ _('VPN'), '#5b5bd6' ],
	'vpn': [ _('VPN'), '#5b5bd6' ],
	'remote-desktop': [ _('Remote access'), '#0d74ce' ],
	'device-iot': [ _('Smart home'), '#29a383' ],
	'networking': [ _('Network'), '#6f6e77' ],
	'infrastructure': [ _('Network'), '#6f6e77' ],
	'cybersecurity': [ _('Security'), '#9aa5b1' ],
	'education': [ _('Education'), '#5eb1ef' ],
	'financial': [ _('Finance'), '#2f9e6e' ],
	'telco': [ _('Telecom'), '#7d66d9' ],
	'portal': [ _('Portals'), '#6e8bd9' ],
	'reference': [ _('Reference'), '#86a0b8' ],
	'unclassified': [ _('Other'), '#b4b4b4' ]
};

var NAMES = {
	youtube: 'YouTube', netflix: 'Netflix', whatsapp: 'WhatsApp', facebook: 'Facebook', instagram: 'Instagram',
	tiktok: 'TikTok', telegram: 'Telegram', twitter: 'X (Twitter)', google: 'Google', 'google-apis': 'Google APIs',
	apple: 'Apple', icloud: 'iCloud', 'apple-push': 'Apple Push', microsoft: 'Microsoft', outlook: 'Outlook',
	office365: 'Microsoft 365', teams: 'Teams', zoom: 'Zoom', cloudflare: 'Cloudflare', amazon: 'Amazon',
	aws: 'AWS', spotify: 'Spotify', discord: 'Discord', steam: 'Steam', twitch: 'Twitch', snapchat: 'Snapchat',
	linkedin: 'LinkedIn', github: 'GitHub', openai: 'OpenAI', anthropic: 'Anthropic', yandex: 'Yandex',
	'apple-icloud': 'iCloud', 'icloud-private-relay': 'iCloud Private Relay', 'apple-itunes': 'App Store',
	'google-play': 'Google Play', 'microsoft-365': 'Microsoft 365', 'whatsapp-call': 'WhatsApp call',
	vk: 'VK', mail_ru: 'Mail.ru', 'disney-plus': 'Disney+', 'amazon-prime': 'Prime Video', dropbox: 'Dropbox'
};

function appLabel(k) {
	k = String(k || '');
	if (k.indexOf('site.') == 0) return k.substr(5);
	if (k.indexOf('proto.') == 0) {
		var p = k.substr(6);
		return { 'HTTP/S': _('Web (HTTPS)'), 'TLS': _('Encrypted (TLS)'), 'QUIC': _('Encrypted (QUIC)') }[p] || p;
	}
	var n = k.replace(/^netify\./, '');
	return NAMES[n] || n.replace(/[-_]/g, ' ').replace(/\b\w/g, function(c) { return c.toUpperCase(); });
}

/* a site seen by its name only (no application signature) */
function isSite(k) { return String(k || '').indexOf('site.') == 0; }

function cat(c) { return CAT[c] || [ (c || 'other').replace(/-/g, ' '), '#9aa5b1' ]; }

return baseclass.extend({
	CAT: CAT,
	NAMES: NAMES,
	appLabel: appLabel,
	isSite: isSite,
	cat: cat
});
