// SPDX-License-Identifier: MIT
//
// Allowance: Claude and Codex plan usage in the GNOME top bar.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {
    PROVIDER_IDS,
    createSession,
    elapsedFraction,
    fetchProvider,
    pickPanelWindow,
} from './lib/providers.js';

const PROVIDERS = {
    claude: {
        name: 'Claude',
        color: '#d97757',
        usageUrl: 'https://claude.ai/settings/usage',
        cli: 'claude',
    },
    codex: {
        name: 'Codex',
        color: '#3fa796',
        usageUrl: 'https://chatgpt.com/codex/settings/usage',
        cli: 'codex login',
    },
};

const WARNING_COLOR = '#e5a50a';
const CRITICAL_COLOR = '#e01b24';
const MUTED_COLOR = '#888888';

// Data older than this is refetched when the menu is opened.
const STALE_ON_OPEN_SEC = 60;

// ---------------------------------------------------------------- helpers ---

/** Minimal printf: replaces each %s / %d in order. */
function fmt(template, ...args) {
    let i = 0;
    return template.replace(/%[sd]/g, () => String(args[i++]));
}

function hexToRgba(hex, alpha = 1) {
    const n = parseInt(hex.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, alpha];
}

function formatPercent(p) {
    if (p === null || p === undefined)
        return '–';
    return `${Math.round(p)}%`;
}

function formatDuration(totalSec) {
    const sec = Math.max(0, Math.round(totalSec));
    const days = Math.floor(sec / 86400);
    const hours = Math.floor((sec % 86400) / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    if (days > 0)
        return fmt(_('%d d %d h'), days, hours);
    if (hours > 0)
        return fmt(_('%d h %d min'), hours, mins);
    return fmt(_('%d min'), Math.max(1, mins));
}

function formatClock(date) {
    if (!date)
        return '';
    const dt = GLib.DateTime.new_from_unix_local(Math.floor(date.getTime() / 1000));
    const now = GLib.DateTime.new_now_local();
    const sameDay = dt.get_year() === now.get_year() && dt.get_day_of_year() === now.get_day_of_year();
    return dt.format(sameDay ? '%H:%M' : '%a %H:%M');
}

function windowTitle(w) {
    switch (w.kind) {
    case 'session':
        return _('Session (5 h)');
    case 'weekly':
        return _('Weekly');
    case 'weekly-opus':
        return _('Weekly · Opus');
    case 'weekly-sonnet':
        return _('Weekly · Sonnet');
    default:
        return w.durationSec
            ? fmt(_('Window (%s)'), formatDuration(w.durationSec))
            : _('Usage window');
    }
}

function errorText(id, error) {
    const cli = PROVIDERS[id].cli;
    switch (error?.code) {
    case 'not-signed-in':
        return fmt(_('Not signed in. Run “%s” in a terminal.'), cli);
    case 'expired':
        return id === 'claude'
            ? _('Login expired. Open Claude Code once to refresh it.')
            : _('Login expired. Run “codex login” again.');
    case 'network':
        return _('Network error. Will retry.');
    case 'http':
        return fmt(_('The service answered %s.'), error.detail ?? '?');
    default:
        return _('Could not read usage data.');
    }
}

// ----------------------------------------------------------------- meters ---

/**
 * Draws horizontal usage bars. `bars` is a list of
 * {percent, color, marker} where marker (0..1) is the share of time elapsed.
 */
const Meter = GObject.registerClass(
class AllowanceMeter extends St.DrawingArea {
    _init(params = {}) {
        super._init(params);
        this.bars = [];
        this.gap = 2;
    }

    setBars(bars) {
        this.bars = bars;
        this.queue_repaint();
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const [width, height] = this.get_surface_size();
        const fg = this.get_theme_node().get_foreground_color();
        const n = Math.max(1, this.bars.length);
        const barH = (height - this.gap * (n - 1)) / n;

        this.bars.forEach((bar, i) => {
            const y = i * (barH + this.gap);
            const r = Math.min(barH / 2, 3);

            cr.setSourceRGBA(fg.red / 255, fg.green / 255, fg.blue / 255, 0.25);
            roundedRect(cr, 0, y, width, barH, r);
            cr.fill();

            const p = bar.percent ?? 0;
            if (p > 0) {
                cr.setSourceRGBA(...hexToRgba(bar.color));
                roundedRect(cr, 0, y, Math.max(barH, width * p / 100), barH, r);
                cr.fill();
            }

            if (bar.marker !== null && bar.marker !== undefined) {
                const x = Math.round(width * bar.marker);
                cr.setSourceRGBA(fg.red / 255, fg.green / 255, fg.blue / 255, 0.9);
                cr.rectangle(Math.min(width - 2, Math.max(0, x - 1)), y - 1, 2, barH + 2);
                cr.fill();
            }
        });
        cr.$dispose();
    }
});

function roundedRect(cr, x, y, w, h, r) {
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

// -------------------------------------------------------------- indicator ---

const Indicator = GObject.registerClass(
class AllowanceIndicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.5, 'Allowance', false);
        this._extension = extension;
        this._settings = extension.getSettings();
        this._session = createSession();
        this._cancellable = null;
        this._timerId = 0;
        this._snapshots = {};   // latest result per provider
        this._lastGood = {};    // latest successful result per provider

        this.add_style_class_name('allowance-indicator');
        this.menu.box.add_style_class_name('allowance-menu');

        this._box = new St.BoxLayout({style_class: 'allowance-panel-box'});
        this.add_child(this._box);
        this._chips = {};

        this._settingsIds = [
            this._settings.connect('changed::refresh-minutes', () => this._restartTimer()),
            this._settings.connect('changed', (_s, key) => {
                if (key.startsWith('enable-'))
                    this.refresh();
                this._rebuildPanel();
                this._updatePanel();
                if (this.menu.isOpen)
                    this._rebuildMenu();
            }),
        ];

        this.menu.connect('open-state-changed', (_m, open) => {
            if (!open)
                return;
            this._rebuildMenu();
            const oldest = Math.min(...this._enabledIds().map(id =>
                this._snapshots[id]?.fetchedAt?.getTime() ?? 0));
            if (Date.now() - oldest > STALE_ON_OPEN_SEC * 1000)
                this.refresh();
        });

        this._rebuildPanel();
        this._updatePanel();
        this._rebuildMenu();
        this._restartTimer();
        this.refresh();
    }

    _enabledIds() {
        return PROVIDER_IDS.filter(id => this._settings.get_boolean(`enable-${id}`));
    }

    _restartTimer() {
        if (this._timerId)
            GLib.source_remove(this._timerId);
        const minutes = Math.max(1, this._settings.get_uint('refresh-minutes'));
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, minutes * 60, () => {
            this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    async refresh() {
        if (this._cancellable)
            return; // a refresh is already running
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        this._setRefreshing(true);
        try {
            const results = await Promise.all(this._enabledIds().map(id =>
                fetchProvider(id, this._session, cancellable)));
            for (const snap of results) {
                this._snapshots[snap.id] = snap;
                if (snap.status === 'ok')
                    this._lastGood[snap.id] = snap;
            }
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                logError(e, 'Allowance: refresh failed');
            return;
        } finally {
            if (this._cancellable === cancellable)
                this._cancellable = null;
        }
        this._setRefreshing(false);
        this._updatePanel();
        if (this.menu.isOpen)
            this._rebuildMenu();
    }

    _setRefreshing(busy) {
        this._refreshItem?.label.set_text(busy ? _('Refreshing…') : _('Refresh now'));
    }

    // ---- colors

    _colorFor(id, percent) {
        const warn = this._settings.get_uint('warning-threshold');
        const crit = this._settings.get_uint('critical-threshold');
        if (percent >= crit)
            return CRITICAL_COLOR;
        if (percent >= warn)
            return WARNING_COLOR;
        return PROVIDERS[id].color;
    }

    /** Data to show: the latest success, even when the last fetch failed. */
    _displayed(id) {
        return this._lastGood[id] ?? this._snapshots[id] ?? null;
    }

    // ---- top bar

    _rebuildPanel() {
        this._box.destroy_all_children();
        this._chips = {};
        const ids = this._enabledIds();

        if (!ids.length) {
            this._box.add_child(new St.Label({
                text: _('Allowance'),
                y_align: Clutter.ActorAlign.CENTER,
            }));
            return;
        }

        for (const id of ids) {
            const chip = new St.BoxLayout({style_class: 'allowance-chip'});
            const meter = new Meter({
                style_class: 'allowance-panel-meter',
                y_align: Clutter.ActorAlign.CENTER,
            });
            meter.gap = 2;
            chip.add_child(meter);

            const label = new St.Label({
                style_class: 'allowance-panel-label',
                y_align: Clutter.ActorAlign.CENTER,
            });
            chip.add_child(label);
            this._box.add_child(chip);
            this._chips[id] = {meter, label};
        }
    }

    _updatePanel() {
        const mode = this._settings.get_string('panel-metric');
        const showNames = this._settings.get_boolean('show-names');
        const showPercent = this._settings.get_boolean('show-percent');

        for (const [id, {meter, label}] of Object.entries(this._chips)) {
            const snap = this._displayed(id);
            const name = PROVIDERS[id].name;
            const session = snap?.windows.find(w => w.kind === 'session') ?? snap?.windows[0];
            const weekly = snap?.windows.find(w => w.kind === 'weekly') ?? snap?.windows[1];

            const bars = [session, weekly].filter(Boolean).map(w => ({
                percent: w.percent,
                color: this._colorFor(id, w.percent),
                marker: null,
            }));
            meter.setBars(bars.length ? bars : [{percent: 0, color: MUTED_COLOR, marker: null}]);

            let text = '';
            if (!snap)
                text = '…';
            else if (snap.status === 'error' && !this._lastGood[id])
                text = '!';
            else if (showPercent)
                text = formatPercent(pickPanelWindow(snap, mode)?.percent);
            if (showNames)
                text = text ? `${name} ${text}` : name;

            label.text = text;
            label.visible = text !== '';
        }
    }

    // ---- menu

    _rebuildMenu() {
        this.menu.removeAll();
        this._refreshItem = null;
        const ids = this._enabledIds();

        if (!ids.length) {
            this._addNote(_('No provider enabled. Turn one on in the settings.'));
        }

        ids.forEach((id, i) => {
            if (i > 0)
                this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            this._addProviderSection(id);
        });

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const times = ids.map(id => this._snapshots[id]?.fetchedAt).filter(Boolean);
        if (times.length) {
            const last = new Date(Math.max(...times.map(t => t.getTime())));
            this._addNote(fmt(_('Updated at %s'), formatClock(last)));
        }

        this._refreshItem = this.menu.addAction(
            this._cancellable ? _('Refreshing…') : _('Refresh now'),
            () => this.refresh());
        this.menu.addAction(_('Settings'), () => this._extension.openPreferences());
    }

    _addNote(text, styleClass = 'allowance-note') {
        const item = new PopupMenu.PopupMenuItem(text, {reactive: false, can_focus: false});
        item.label.add_style_class_name(styleClass);
        item.label.clutter_text.line_wrap = true;
        item.label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this.menu.addMenuItem(item);
        return item;
    }

    _addProviderSection(id) {
        const info = PROVIDERS[id];
        const latest = this._snapshots[id];
        const snap = this._displayed(id);

        // Header: provider name and plan. Clicking opens the usage web page.
        const header = new PopupMenu.PopupBaseMenuItem({style_class: 'allowance-header'});
        const dot = new St.Widget({style_class: 'allowance-dot', y_align: Clutter.ActorAlign.CENTER});
        dot.set_style(`background-color: ${info.color};`);
        header.add_child(dot);
        header.add_child(new St.Label({
            text: info.name,
            style_class: 'allowance-provider-name',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        }));
        if (snap?.plan) {
            header.add_child(new St.Label({
                text: snap.plan,
                style_class: 'allowance-plan',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        header.connect('activate', () => {
            Gio.AppInfo.launch_default_for_uri_async(info.usageUrl, null, null, null);
        });
        this.menu.addMenuItem(header);

        if (!latest) {
            this._addNote(_('Loading…'));
            return;
        }

        if (latest.status === 'error') {
            this._addNote(errorText(id, latest.error), 'allowance-error');
            if (this._lastGood[id])
                this._addNote(fmt(_('Showing data from %s.'), formatClock(this._lastGood[id].fetchedAt)));
        }

        if (snap?.limitReached)
            this._addNote(_('Limit reached.'), 'allowance-error');

        for (const w of snap?.windows ?? [])
            this._addWindowRow(id, w);

        for (const extra of snap?.extras ?? [])
            this._addExtraRow(extra);
    }

    _addWindowRow(id, w) {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const col = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'allowance-row'});

        const top = new St.BoxLayout();
        top.add_child(new St.Label({text: windowTitle(w), x_expand: true, style_class: 'allowance-row-title'}));
        top.add_child(new St.Label({text: formatPercent(w.percent), style_class: 'allowance-row-value'}));
        col.add_child(top);

        const bar = new Meter({style_class: 'allowance-bar', x_expand: true});
        bar.setBars([{
            percent: w.percent,
            color: this._colorFor(id, w.percent),
            marker: elapsedFraction(w),
        }]);
        col.add_child(bar);

        if (w.resetsAt) {
            const secs = (w.resetsAt.getTime() - Date.now()) / 1000;
            const text = secs > 0
                ? fmt(_('Resets in %s · %s'), formatDuration(secs), formatClock(w.resetsAt))
                : _('Resetting now');
            col.add_child(new St.Label({text, style_class: 'allowance-row-sub'}));
        }

        item.add_child(col);
        this.menu.addMenuItem(item);
    }

    _addExtraRow(extra) {
        let text;
        if (extra.kind === 'extra-usage') {
            const cur = extra.currency ? ` ${extra.currency}` : '';
            text = extra.limit !== null
                ? fmt(_('Extra usage: %s / %s'), `${extra.used.toFixed(2)}${cur}`, `${extra.limit.toFixed(2)}${cur}`)
                : fmt(_('Extra usage: %s'), `${extra.used.toFixed(2)}${cur}`);
        } else if (extra.kind === 'credits') {
            text = extra.unlimited
                ? _('Credits: unlimited')
                : fmt(_('Credits: %s'), extra.balance);
        } else {
            return;
        }
        this._addNote(text, 'allowance-row-sub');
    }

    destroy() {
        this._cancellable?.cancel();
        this._cancellable = null;
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        for (const id of this._settingsIds)
            this._settings.disconnect(id);
        this._settingsIds = [];
        this._session.abort();
        this._session = null;
        this._settings = null;
        super.destroy();
    }
});

export default class AllowanceExtension extends Extension {
    enable() {
        this._indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator, 1, 'right');
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
