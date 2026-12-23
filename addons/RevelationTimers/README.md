# Revelation Timers

Revelation Timers shows three buff countdowns on your Paladin in World of Warcraft Forever (interface 16001). Each icon stays in its own spot and disappears when the buff ends.

| Left | Center | Right |
| --- | --- | --- |
| Serenity from Serenity Field | Revelation, with an optional chime | Innervate from any caster |
| Aura `1291103` | Aura `1323419` | Aura `29166` |

## Install

Copy this folder into `_forever_/Interface/AddOns/` so the game can find `RevelationTimers/RevelationTimers.toc`. Keep the Lua file and `Revelation.ogg` beside the manifest. Start the client and enable **Revelation Timers** for your Paladin. The addon runs entirely in the client, independently of the site and MCP server.

For local development you can [link the folder on Windows](../README.md#run-an-addon-from-this-repo-on-windows). Use `/reload` after editing the Lua file.

## Use

Run commands out of combat. The preview lasts five seconds and reports the main-hand enchant, timer availability and chime status in chat.

| Command | Action |
| --- | --- |
| `/revelation` | Preview all three icons. Drag any of them to move the row. |
| `/revelation mute` | Silence the Revelation chime. |
| `/revelation sound` | Enable and test the chime. |
| `/revelation reset` | Restore the default position and keep the sound preference. |

Position and mute settings are saved per character in `RevelationTimersDB`.

## Check the timers

1. Run `/revelation` and check that all three slots report ready. Drag the row and use `/reload` to verify its position.
2. Receive Innervate from a Druid and activate Serenity Field. Check that the left and right timers tick down independently. For full overlap, use Serenity within the first five seconds of a full 20-second Innervate.
3. When Revelation procs, check that only the center icon chimes. Consume the proc and confirm its icon disappears immediately, even if another buff is still active.

The client tracks each helpful aura on the player in a separate slot and supplies the live countdown. The addon tries the client's default timer if custom formatting fails. Only the preview uses a simulated timer. The main-hand enchant ID `8217` is used solely for the equipment check.

## Development

Run these checks from the repository root. The Lua 5.1 smoke test uses a simulated client to check the manifest, spell filters, chime registration, commands and handling of a missing slot. The game loads only the Lua file named in the manifest.

```sh
pnpm check:addons
lua5.1 addons/RevelationTimers/tests/smoke.lua
```

## License

The [MIT license](LICENSE) covers this addon, including its original two-tone chime. The game supplies the live spell icons.
