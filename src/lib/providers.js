// SPDX-License-Identifier: MIT
//
// Fetches plan usage from Claude and Codex (ChatGPT) and turns it into one
// common shape. This module has no GNOME Shell imports, so it can also run
// under plain `gjs -m` (see tests/).
//
// Both endpoints are the ones the official CLIs use for their own /usage
// screens. They are undocumented and may change without notice.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup?version=3.0';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Soup.Session.prototype, 'send_and_read_async');

const USER_AGENT = 'Allowance-GNOME-Extension/1 (+https://github.com/AlexandreEDMOND/allowance)';

const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';

/**
 * A provider snapshot:
 * {
 *   id: 'claude' | 'codex',
 *   status: 'ok' | 'error',
 *   error: null | { code: 'not-signed-in' | 'expired' | 'http' | 'network' | 'parse', detail?: string },
 *   plan: string | null,
 *   windows: [{ kind, percent, resetsAt: Date|null, durationSec: number|null }],
 *   extras: [{ kind, ... }],
 *   limitReached: boolean,
 *   fetchedAt: Date,
 * }
 *
 * Window kinds: 'session', 'weekly', 'weekly-opus', 'weekly-sonnet', 'window'
 * (generic, with durationSec). Extra kinds: 'extra-usage', 'credits'.
 */

export class ProviderError extends Error {
    constructor(code, detail = null) {
        super(detail ? `${code}: ${detail}` : code);
        this.code = code;
        this.detail = detail;
    }
}

function homePath(...parts) {
    return GLib.build_filenamev([GLib.get_home_dir(), ...parts]);
}

/** First existing file among the candidates, or null. */
function firstExisting(paths) {
    for (const p of paths) {
        if (p && GLib.file_test(p, GLib.FileTest.IS_REGULAR))
            return p;
    }
    return null;
}

async function readJson(path, cancellable) {
    const file = Gio.File.new_for_path(path);
    const [bytes] = await file.load_contents_async(cancellable);
    return JSON.parse(new TextDecoder().decode(bytes));
}

export function claudeCredentialsPath() {
    const dir = GLib.getenv('CLAUDE_CONFIG_DIR');
    return firstExisting([
        dir ? GLib.build_filenamev([dir, '.credentials.json']) : null,
        homePath('.claude', '.credentials.json'),
    ]);
}

export function codexAuthPath() {
    const dir = GLib.getenv('CODEX_HOME');
    return firstExisting([
        dir ? GLib.build_filenamev([dir, 'auth.json']) : null,
        homePath('.codex', 'auth.json'),
        homePath('.config', 'codex', 'auth.json'),
    ]);
}

function clampPercent(value) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return null;
    return Math.max(0, Math.min(100, n));
}

function parseIsoDate(value) {
    if (!value)
        return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
}

function prettyPlan(raw) {
    if (!raw)
        return null;
    const s = String(raw).replace(/[_-]+/g, ' ').trim();
    return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------------------------------------------------------------- Claude ---

const CLAUDE_WINDOWS = [
    ['five_hour', 'session', 5 * 3600],
    ['seven_day', 'weekly', 7 * 86400],
    ['seven_day_opus', 'weekly-opus', 7 * 86400],
    ['seven_day_sonnet', 'weekly-sonnet', 7 * 86400],
];

/** Turns the /api/oauth/usage response into windows and extras. */
export function parseClaudeUsage(json, credentials = {}) {
    const windows = [];
    for (const [key, kind, durationSec] of CLAUDE_WINDOWS) {
        const w = json?.[key];
        if (!w)
            continue;
        const percent = clampPercent(w.utilization_precise ?? w.utilization);
        if (percent === null)
            continue;
        windows.push({kind, percent, resetsAt: parseIsoDate(w.resets_at), durationSec});
    }

    const extras = [];
    const extra = json?.extra_usage;
    if (extra?.is_enabled) {
        const scale = 10 ** (Number(extra.decimal_places) || 0);
        extras.push({
            kind: 'extra-usage',
            used: Number(extra.used_credits ?? 0) / scale,
            limit: extra.monthly_limit != null ? Number(extra.monthly_limit) / scale : null,
            currency: extra.currency ?? null,
            percent: clampPercent(extra.utilization),
        });
    }

    return {
        plan: prettyPlan(credentials.subscriptionType),
        windows,
        extras,
        limitReached: windows.some(w => w.percent >= 100),
    };
}

async function fetchClaude(session, cancellable) {
    const path = claudeCredentialsPath();
    if (!path)
        throw new ProviderError('not-signed-in');

    let oauth;
    try {
        oauth = (await readJson(path, cancellable))?.claudeAiOauth;
    } catch (e) {
        throw new ProviderError('parse', e.message);
    }
    if (!oauth?.accessToken)
        throw new ProviderError('not-signed-in');

    // We never refresh the token ourselves: doing so would rotate the refresh
    // token behind Claude Code's back. Claude Code refreshes it when used.
    if (oauth.expiresAt && Number(oauth.expiresAt) < Date.now())
        throw new ProviderError('expired');

    const json = await getJson(session, CLAUDE_USAGE_URL, {
        'Authorization': `Bearer ${oauth.accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
    }, cancellable);
    return parseClaudeUsage(json, oauth);
}

// ----------------------------------------------------------------- Codex ---

function codexWindow(w, now) {
    if (!w)
        return null;
    const percent = clampPercent(w.used_percent);
    if (percent === null)
        return null;
    const durationSec = Number(w.limit_window_seconds) || null;
    let resetsAt = null;
    if (w.reset_at)
        resetsAt = new Date(Number(w.reset_at) * 1000);
    else if (w.reset_after_seconds != null)
        resetsAt = new Date(now + Number(w.reset_after_seconds) * 1000);

    let kind = 'window';
    if (durationSec === 5 * 3600)
        kind = 'session';
    else if (durationSec === 7 * 86400)
        kind = 'weekly';
    return {kind, percent, resetsAt, durationSec};
}

/** Turns the /backend-api/wham/usage response into windows and extras. */
export function parseCodexUsage(json, now = Date.now()) {
    const rl = json?.rate_limit ?? {};
    const windows = [codexWindow(rl.primary_window, now), codexWindow(rl.secondary_window, now)]
        .filter(Boolean);

    const extras = [];
    const credits = json?.credits;
    if (credits?.unlimited)
        extras.push({kind: 'credits', unlimited: true, balance: null});
    else if (credits?.has_credits)
        extras.push({kind: 'credits', unlimited: false, balance: Number(credits.balance) || 0});

    return {
        plan: prettyPlan(json?.plan_type),
        windows,
        extras,
        limitReached: Boolean(rl.limit_reached) || rl.allowed === false,
    };
}

async function fetchCodex(session, cancellable) {
    const path = codexAuthPath();
    if (!path)
        throw new ProviderError('not-signed-in');

    let tokens;
    try {
        tokens = (await readJson(path, cancellable))?.tokens;
    } catch (e) {
        throw new ProviderError('parse', e.message);
    }
    if (!tokens?.access_token)
        throw new ProviderError('not-signed-in');

    const headers = {'Authorization': `Bearer ${tokens.access_token}`};
    if (tokens.account_id)
        headers['ChatGPT-Account-Id'] = tokens.account_id;

    const json = await getJson(session, CODEX_USAGE_URL, headers, cancellable);
    return parseCodexUsage(json);
}

// ------------------------------------------------------------------ HTTP ---

async function getJson(session, url, headers, cancellable) {
    const msg = Soup.Message.new('GET', url);
    const h = msg.get_request_headers();
    h.append('Accept', 'application/json');
    h.append('User-Agent', USER_AGENT);
    for (const [k, v] of Object.entries(headers))
        h.append(k, v);

    let bytes;
    try {
        bytes = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancellable);
    } catch (e) {
        if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw e;
        throw new ProviderError('network', e.message);
    }

    const status = msg.get_status();
    if (status === 401 || status === 403)
        throw new ProviderError('expired', `HTTP ${status}`);
    if (status < 200 || status >= 300)
        throw new ProviderError('http', `HTTP ${status}`);

    try {
        return JSON.parse(new TextDecoder().decode(bytes.toArray()));
    } catch (e) {
        throw new ProviderError('parse', e.message);
    }
}

export function createSession() {
    const session = new Soup.Session({timeout: 20});
    session.set_user_agent(USER_AGENT);
    return session;
}

const FETCHERS = {claude: fetchClaude, codex: fetchCodex};

export const PROVIDER_IDS = Object.keys(FETCHERS);

/** Fetches one provider. Never throws, except when cancelled. */
export async function fetchProvider(id, session, cancellable = null) {
    const fetchedAt = new Date();
    try {
        const data = await FETCHERS[id](session, cancellable);
        return {id, status: 'ok', error: null, fetchedAt, ...data};
    } catch (e) {
        if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw e;
        const error = e instanceof ProviderError
            ? {code: e.code, detail: e.detail}
            : {code: 'parse', detail: String(e?.message ?? e)};
        return {id, status: 'error', error, fetchedAt, plan: null, windows: [], extras: [], limitReached: false};
    }
}

/**
 * The window shown in the top bar for a snapshot.
 * mode: 'session' | 'weekly' | 'highest'
 */
export function pickPanelWindow(snapshot, mode) {
    const ws = snapshot?.windows ?? [];
    if (!ws.length)
        return null;
    if (mode === 'highest')
        return ws.reduce((a, b) => (b.percent > a.percent ? b : a));
    const wanted = mode === 'weekly' ? 'weekly' : 'session';
    return ws.find(w => w.kind === wanted) ?? ws[0];
}

/** Share of the window already elapsed (0..1), or null if unknown. */
export function elapsedFraction(window, now = Date.now()) {
    if (!window?.resetsAt || !window.durationSec)
        return null;
    const remaining = (window.resetsAt.getTime() - now) / 1000;
    const f = 1 - remaining / window.durationSec;
    return Math.max(0, Math.min(1, f));
}
