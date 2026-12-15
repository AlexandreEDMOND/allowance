# Allowance

**Your Claude and ChatGPT Codex plan limits, in the GNOME top bar.**

Allowance is a GNOME Shell extension that shows how much of your subscription
limits you have used: the 5-hour session window and the weekly window, for
Claude (Pro / Max) and Codex (ChatGPT Plus / Pro). It is the Linux take on what
menu-bar apps like CodexBar do on macOS.

![Allowance menu open in the GNOME top bar](docs/screenshot.png)

*(Sample data.)*

## What you get

- **Two mini meters in the top bar**, one per service: the top bar is the
  5-hour session, the bottom one the week. The number shows the session
  percentage (or weekly, or whichever is higher: your choice).
- **A detailed menu**: every window with its percentage, the time until it
  resets and the reset time, plus extra usage or credits when your plan has them.
- **A pace marker** on each bar: the thin tick shows how much of the window has
  already gone by. Fill past the tick means you are using it faster than time
  passes.
- **Colors that warn you**: meters turn amber at 75% and red at 90% (adjustable).
- Click a service name to open its usage page on the web.
- English and French.

## Requirements

- GNOME Shell 45 to 49 (developed and tested on Ubuntu 24.04, GNOME 46).
- For Claude: [Claude Code](https://docs.claude.com/en/docs/claude-code) signed
  in with your Claude subscription (it writes `~/.claude/.credentials.json`).
- For Codex: the [Codex CLI](https://github.com/openai/codex) signed in with
  ChatGPT (`codex login`, which writes `~/.codex/auth.json`).

You only need the one(s) you use; turn the other off in the settings.

## Install

```bash
git clone https://github.com/AlexandreEDMOND/allowance.git
cd allowance
./install.sh
```

Then log out and back in (GNOME on Wayland only loads new extensions at login),
and enable it:

```bash
gnome-extensions enable allowance@alexandreedmond.github.io
```

Settings: `gnome-extensions prefs allowance@alexandreedmond.github.io`, or
**Settings** at the bottom of the menu.

To update, `git pull && ./install.sh` and log in again.
To remove: `gnome-extensions uninstall allowance@alexandreedmond.github.io`.

## How it works, and privacy

Allowance does not ask for any password or API key. Every few minutes (5 by
default) it:

1. reads the access token that Claude Code / the Codex CLI already store in
   your home folder;
2. asks the same usage endpoint the official tool uses for its own `/usage`
   screen: `api.anthropic.com/api/oauth/usage` for Claude,
   `chatgpt.com/backend-api/wham/usage` for Codex.

Tokens are sent to those two hosts only. Nothing is stored or sent anywhere
else, and there is no telemetry.

Allowance never refreshes your tokens itself, so it cannot log you out of
Claude Code or Codex. If the Claude token has expired, the menu says so; just
open Claude Code once and Allowance picks the new token up.

## Limits

- The usage endpoints are **undocumented**. If Anthropic or OpenAI change them,
  Allowance may stop working until it is updated.
- It shows usage of your subscription (what claude.ai and chatgpt.com also count
  against your limits), not API spending.
- Not affiliated with, or endorsed by, Anthropic or OpenAI.

## Development

```bash
gjs -m tests/run.js       # unit tests for the parsing logic
./install.sh --pack       # build the zip without installing
```

`src/lib/providers.js` has no GNOME Shell dependency: it fetches and normalizes
the data, and the tests run it under plain `gjs`. `src/extension.js` is the top
bar indicator and menu; `src/prefs.js` the settings window.

To try changes without logging out, run a nested shell:

```bash
dbus-run-session -- gnome-shell --nested --wayland
```

Translations live in `po/`. `install.sh` compiles them with `tools/po2mo.py`,
so you do not need gettext installed.

## En français

Allowance affiche dans la barre du haut de GNOME ta consommation des forfaits
Claude et ChatGPT Codex : fenêtre de 5 h, semaine, temps restant avant
réinitialisation. Installation : `./install.sh`, puis déconnexion/reconnexion,
puis `gnome-extensions enable allowance@alexandreedmond.github.io`. L'interface
est traduite en français.

## License

[MIT](LICENSE)
