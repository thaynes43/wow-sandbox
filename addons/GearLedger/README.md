# GearLedger

GearLedger writes down what your characters wear and own in World of Warcraft Forever (interface 16001): the gear for each talent spec, your bags and your bank. It works by itself. There is nothing to set up and no button to press.

## Install

Copy this folder into `_forever_/Interface/AddOns/` so the game can find `GearLedger/GearLedger.toc`. Start the client and enable **GearLedger** for each character. For local development you can [link the folder on Windows](../README.md#run-an-addon-from-this-repo-on-windows).

## Use

Play. Open your bank once in a while, because the game shows it only while it is open. A line in chat tells you when it is recorded.

`/gearledger` lists what is recorded and how old it is. It also names anything that could not be read.

The game writes the file when you log out or type `/reload`, and not when it crashes:

`_forever_/WTF/Account/<account>/SavedVariables/GearLedger.lua`

One file holds all characters of the account, with their names. Send it to the site on its Gear page, under Upload, or let your PC send it by itself (the link is there too).

## What it records

| Part | When |
| --- | --- |
| What you wear now | All the time |
| Gear for each spec | Once it counts for that spec, see below |
| Bags and keyring | All the time |
| Bank and account bank | While the bank is open. In between, the last state stays |
| The game's equipment sets | All the time |
| Talent points per tree, level and money | All the time |

It never reads anything in combat and catches up when combat ends. It also waits for items the game is still loading, so a bag is never recorded as empty or half full by mistake.

## Which gear belongs to which spec

Right after a switch you still wear the other spec's gear. So what you wear counts for a spec only after a while:

- **2 minutes** in that spec without changing anything.
- **10 minutes** if it is the gear on record for your other spec. If you forget to swap for a few minutes, nothing is overwritten. If you wear the same gear in both specs, it still gets recorded.
- **At once** if it is one of the game's equipment sets and you put it on after switching. The first gear the addon sees on a character also counts at once, and so does everything you put on while you have only one spec.

Until then the spec keeps its last record. Logging out or `/reload` starts the wait again. Anything you keep on long enough counts, a fishing pole too, until you have changed back for 2 minutes.

## What it never does

It only reads. It never moves, equips, buys, sells or sends anything, and it does not connect to the site. The file stays on your computer until you upload it or set up your PC to do so.

## Development

Run these checks from the repository root. The Lua 5.1 smoke test plays through all of the above with a simulated client. With `GEARLEDGER_EXAMPLE` set to a path, it also writes an example of the saved file there, with made-up characters.

```sh
pnpm check:addons
lua5.1 addons/GearLedger/tests/smoke.lua
```

## License

[MIT](LICENSE)
