# box by Simular

[box](https://box.simular.ai) gives Claude a computer of its own: a cloud Linux desktop with Chrome and a shell that Claude drives over MCP, while your own computer stays free. You can watch it live and take over at https://box.simular.ai/box.

## Install and sign in

Install **box by Simular** from the Claude plugin directory. Then sign in once with OAuth in the browser: in Claude Code, run `/mcp`, pick `plugin:simular-box:box` and choose Authenticate. There is no key to paste, and the plugin stores none.

## What this plugin contains

- **The box MCP server** (`.mcp.json`): `https://mcp.box.simular.ai/mcp`, over HTTP, signed in as you with OAuth.
- **The `box` skill** (`skills/box/SKILL.md`): when to use the box tools and which one fits.
- **Moving files** (in `skills/box/SKILL.md`), the only part of the plugin that runs a program on your computer: when you ask Claude to bring a file home from your box or send one to it, Claude runs the box CLI, pinned to an exact version (`npx -y @simular-ai/box@1.2.2 exec` or `rsh`, with `rsync` for folders), in your terminal.

## What goes to box

- **Box tool calls** go to `mcp.box.simular.ai`, signed in as you, and act only inside your own box.
- **Files you ask Claude to move**, and nothing else, go only to your own box over box's API. Claude never sends a secret (`.env`, keys, credentials, cloud or ssh config), and leaves `.env` out when it copies a folder up.
- **No other service's credentials.** The plugin asks for no API key of another service. It never sends your credentials, credential files or environment variables to box; an interactive `rsh` session passes only your terminal type.
- **The CLI's own sign-in** is to your box account (`npx -y @simular-ai/box@1.2.2 login`, in the browser). Its token is kept in the macOS Keychain, or on Linux in `~/.simular-box/credentials.json` with mode 0600, and is sent only to box.

## Permissions

The plugin starts no other Claude session or agent, and changes no permission setting. Each box tool and each command Claude runs on your computer asks for your permission as usual.

## Support

- Docs: https://box.simular.ai/docs
- Support: https://www.simular.ai/support
- Privacy policy: https://www.simular.ai/privacy-policy
- Terms of use: https://www.simular.ai/terms-of-use
