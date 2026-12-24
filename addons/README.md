# Addons

| Addon | What it does | Command | License |
| --- | --- | --- | --- |
| [GearLedger](GearLedger/README.md) | Records your gear for each talent spec, your bags and your bank in a file | `/gearledger` | [MIT](GearLedger/LICENSE) |
| [Revelation Timers](RevelationTimers/README.md) | Tracks Serenity, Revelation and Innervate on a Paladin | `/revelation` | [MIT](RevelationTimers/LICENSE) |

## Folder layout

One folder per addon, laid out as the game expects:

```
addons/
  MyAddon/
    MyAddon.toc
    MyAddon.lua
```

`pnpm check:addons` checks that each folder has a matching `.toc` with an interface number and a title, and that every file the `.toc` lists exists. CI also checks that all Lua files parse as Lua 5.1. If an addon includes `tests/smoke.lua`, CI runs it from the repository root with Lua 5.1.

## Run an addon from this repo on Windows

Link the folder into your client so edits show up after `/reload`. In Command Prompt, with your own two paths:

```bat
mklink /J "<client folder>\Interface\AddOns\MyAddon" "<this repo>\addons\MyAddon"
```
