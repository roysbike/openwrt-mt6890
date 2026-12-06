'use strict';
'require view';
'require form';
'require uci';
'require view.sipgw.common as common';

/* Telephony > Call routing: outgoing routes, incoming calls, number check. */

function trunkChoices(opt, withNone) {
	if (withNone) opt.value('', _('none'));
	uci.sections('sipgw', 'trunk').forEach(function(t) {
		opt.value(t['.name'], (t.label || t['.name']) + (t.enabled == '1' ? '' : ' (' + _('off') + ')'));
	});
}

return view.extend({
	load: function() {
		return uci.load('sipgw');
	},

	render: function() {
		var m, s, o;

		m = new form.Map('sipgw', _('Call routing'),
			_('Outgoing: the dialled number picks a provider. Incoming: each provider rings the phones you choose.'));

		/* --- number check -------------------------------------------- */
		s = m.section(form.NamedSection, 'general', 'general', _('Where does a number go?'),
			_('Type a number the way you would dial it. Uses the saved routes below.'));
		o = s.option(form.DummyValue, '_tester', _('Number'));
		o.renderWidget = function() {
			var out = E('span', { 'style': 'margin-left:1em' });
			var input = E('input', {
				'class': 'cbi-input-text', 'type': 'text', 'style': 'width:14em',
				'placeholder': '+79161234567',
				'input': function() {
					var r = common.simulate(input.value);
					var ok = r && r.kind != 'none' && r.kind != 'blocked';
					out.replaceChildren(r ? E('span', [ common.badge(ok ? '✓' : '✕', ok ? 'ok' : 'err'), ' ', r.text ]) : '');
				}
			});
			return E('div', [ input, out ]);
		};

		/* --- outgoing ---------------------------------------------------- */
		s = m.section(form.GridSection, 'route', _('Outgoing calls'),
			_('Full numbers are written internationally without "+" (7916…, 971…): +7…, 007… and, if enabled, 8XXXXXXXXXX all become 7…. ' +
			  'The route with the longest matching prefix wins; an empty prefix catches everything else. ' +
			  'Short numbers (a provider\'s PBX extensions) need "Exact length".'));
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		s.nodescriptions = true;
		s.addbtntitle = _('Add route');
		s.modaltitle = function(sid) { return _('Route') + ' » ' + (uci.get('sipgw', sid, 'name') || ''); };

		o = s.option(form.Value, 'name', _('Name'));
		o.placeholder = _('Russia');

		o = s.option(form.DummyValue, '_numbers', _('Numbers'));
		o.modalonly = false;
		o.textvalue = function(sid) { return common.routeNumbers(uci.get('sipgw', sid) || {}); };

		o = s.option(form.Value, 'prefix', _('Prefix'),
			_('Digits the number starts with, country code first: 7 = Russia, 971 = UAE, 1 = USA. Empty = all other numbers.'));
		o.placeholder = _('(all)');
		o.modalonly = true;
		o.validate = function(sid, v) { return (!v || /^[0-9]+$/.test(v)) ? true : _('Digits only'); };

		o = s.option(form.Value, 'length', _('Exact length'),
			_('Only for short numbers: prefix 1 + length 3 = 100–199, sent as dialled (PBX extensions of the provider).'));
		o.placeholder = _('any');
		o.datatype = 'range(2,15)';
		o.modalonly = true;

		o = s.option(form.ListValue, 'trunk', _('Provider'));
		trunkChoices(o, false);
		o.rmempty = false;
		o.textvalue = function(sid) { return common.trunkLabel(uci.get('sipgw', sid, 'trunk')); };

		o = s.option(form.ListValue, 'fallback', _('If it fails'),
			_('Second provider when the first is offline or rejects the call (not when the other side is busy).'));
		trunkChoices(o, true);
		o.textvalue = function(sid) {
			var v = uci.get('sipgw', sid, 'fallback');
			return v ? common.trunkLabel(v) : _('reject');
		};

		o = s.option(form.Value, 'strip', _('Remove first digits'),
			_('How many leading digits to cut before sending, e.g. 1 turns 201 into 01.'));
		o.placeholder = '0';
		o.datatype = 'range(0,15)';
		o.modalonly = true;

		o = s.option(form.Value, 'prepend', _('Add in front'),
			_('Digits added after cutting, e.g. cut 1 + add 1 turns 201 into 101.'));
		o.modalonly = true;
		o.validate = function(sid, v) { return (!v || /^[0-9]+$/.test(v)) ? true : _('Digits only'); };

		/* --- incoming ---------------------------------------------------- */
		s = m.section(form.GridSection, 'trunk', _('Incoming calls'),
			_('Which phones ring when a call arrives through a provider. Nothing selected = all phones ring. A provider that hands its calls to the main PBX (Trunks page) rings these phones only when the PBX does not take the call.'));
		s.addremove = false;
		s.anonymous = false;
		s.nodescriptions = true;
		s.filter = function(sid) { return uci.get('sipgw', sid, 'role') != 'pbx'; };

		o = s.option(form.DummyValue, 'label', _('Provider'));
		o.textvalue = function(sid) {
			var t = uci.get('sipgw', sid) || {};
			return E('strong', [ (t.label || sid) + (t.enabled == '1' ? '' : ' (' + _('off') + ')') ]);
		};

		o = s.option(form.MultiValue, 'ring', _('Ring these phones'));
		o.editable = true;
		o.placeholder = _('all phones');
		common.phones().forEach(function(p) { o.value(p.ext, p.ext + ' — ' + p.name); });

		return m.render();
	}
});
