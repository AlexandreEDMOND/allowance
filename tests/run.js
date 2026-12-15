// SPDX-License-Identifier: MIT
// Run with: gjs -m tests/run.js
import System from 'system';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const root = GLib.path_get_dirname(GLib.path_get_dirname(
    Gio.File.new_for_uri(import.meta.url).get_path()));
const {parseClaudeUsage, parseCodexUsage, pickPanelWindow, elapsedFraction} =
    await import(`file://${root}/src/lib/providers.js`);

function fixture(name) {
    const [, bytes] = GLib.file_get_contents(`${root}/tests/fixtures/${name}`);
    return JSON.parse(new TextDecoder().decode(bytes));
}

let failures = 0;
function check(name, cond) {
    print(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
    if (!cond)
        failures++;
}

// Claude
const claude = parseClaudeUsage(fixture('claude-usage.json'), {subscriptionType: 'max'});
check('claude plan', claude.plan === 'Max');
check('claude has session, weekly, weekly-sonnet',
    claude.windows.map(w => w.kind).join() === 'session,weekly,weekly-sonnet');
check('claude uses precise utilization', claude.windows[0].percent === 17.4);
check('claude reset date parsed', claude.windows[0].resetsAt.toISOString() === '2026-12-15T22:30:00.330Z');
check('claude extra usage in currency units',
    claude.extras[0].used === 2.5 && claude.extras[0].limit === 17 && claude.extras[0].currency === 'EUR');
check('claude not at limit', claude.limitReached === false);
check('claude null windows skipped', !claude.windows.some(w => w.kind === 'weekly-opus'));
check('claude empty response', parseClaudeUsage({}).windows.length === 0);

// Codex
const codex = parseCodexUsage(fixture('codex-usage.json'));
check('codex plan', codex.plan === 'Plus');
check('codex windows by duration', codex.windows.map(w => w.kind).join() === 'session,weekly');
check('codex reset from epoch', codex.windows[1].resetsAt.getTime() === 1797758120 * 1000);
check('codex credits', codex.extras[0].kind === 'credits' && codex.extras[0].balance === 12.5);
check('codex limit flag', parseCodexUsage({rate_limit: {limit_reached: true}}).limitReached);
check('codex unknown window is generic',
    parseCodexUsage({rate_limit: {primary_window: {used_percent: 5, limit_window_seconds: 3600}}})
        .windows[0].kind === 'window');
check('percent clamped', parseCodexUsage({rate_limit: {primary_window: {used_percent: 140}}})
    .windows[0].percent === 100);

// Panel choice and pace marker
check('panel session', pickPanelWindow(codex, 'session').percent === 7);
check('panel weekly', pickPanelWindow(codex, 'weekly').percent === 27);
check('panel highest', pickPanelWindow(claude, 'highest').kind === 'weekly-sonnet');
check('panel empty', pickPanelWindow({windows: []}, 'session') === null);
const w = {resetsAt: new Date(10_000 + 3600 * 1000), durationSec: 4 * 3600};
check('elapsed fraction', Math.abs(elapsedFraction(w, 10_000) - 0.75) < 1e-9);
check('elapsed unknown', elapsedFraction({resetsAt: null, durationSec: 10}) === null);

print(failures ? `\n${failures} failing` : '\nall passed');
if (failures)
    System.exit(1);
