// SPDX-License-Identifier: MIT

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const METRICS = ['session', 'weekly', 'highest'];

export default class AllowancePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;

        const page = new Adw.PreferencesPage({
            title: _('General'),
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        // Providers
        const providers = new Adw.PreferencesGroup({
            title: _('Providers'),
            description: _('Uses the login of Claude Code and of the Codex CLI already on this computer.'),
        });
        page.add(providers);
        providers.add(this._switch(settings, 'enable-claude', _('Claude'),
            _('Reads ~/.claude/.credentials.json')));
        providers.add(this._switch(settings, 'enable-codex', _('Codex (ChatGPT)'),
            _('Reads ~/.codex/auth.json')));

        // Top bar
        const panel = new Adw.PreferencesGroup({title: _('Top bar')});
        page.add(panel);

        const metricLabels = [_('5-hour session'), _('Weekly'), _('Whichever is higher')];
        const metric = new Adw.ComboRow({
            title: _('Percentage shown'),
            model: Gtk.StringList.new(metricLabels),
        });
        const syncMetric = () => {
            const i = METRICS.indexOf(settings.get_string('panel-metric'));
            metric.selected = i < 0 ? 0 : i;
        };
        syncMetric();
        metric.connect('notify::selected', () => {
            settings.set_string('panel-metric', METRICS[metric.selected] ?? 'session');
        });
        settings.connect('changed::panel-metric', syncMetric);
        panel.add(metric);

        panel.add(this._switch(settings, 'show-percent', _('Show percentage')));
        panel.add(this._switch(settings, 'show-names', _('Show provider names')));

        // Refresh and colors
        const behavior = new Adw.PreferencesGroup({title: _('Behavior')});
        page.add(behavior);
        behavior.add(this._spin(settings, 'refresh-minutes', _('Refresh every (minutes)'), 1, 60));
        behavior.add(this._spin(settings, 'warning-threshold', _('Amber from (%)'), 1, 100));
        behavior.add(this._spin(settings, 'critical-threshold', _('Red from (%)'), 1, 100));

        // About
        const about = new Adw.PreferencesGroup({
            title: _('About'),
            description: _('Usage comes from the same undocumented endpoints the official CLIs use, so it may stop working if they change. Tokens are only sent to api.anthropic.com and chatgpt.com. Not affiliated with Anthropic or OpenAI.'),
        });
        page.add(about);
        const link = new Adw.ActionRow({
            title: _('Source code and issues'),
            subtitle: 'github.com/AlexandreEDMOND/allowance',
            activatable: true,
        });
        link.add_suffix(new Gtk.Image({icon_name: 'adw-external-link-symbolic'}));
        link.connect('activated', () => {
            Gtk.show_uri(window, 'https://github.com/AlexandreEDMOND/allowance', 0);
        });
        about.add(link);
    }

    _switch(settings, key, title, subtitle = null) {
        const row = new Adw.SwitchRow({title});
        if (subtitle)
            row.subtitle = subtitle;
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _spin(settings, key, title, lower, upper) {
        const row = Adw.SpinRow.new_with_range(lower, upper, 1);
        row.title = title;
        settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }
}
