# Game changes (DDLC Desktop)

`ddlc-desktop.patch` holds our changes to [swzldev/DDLCDesktop](https://github.com/swzldev/DDLCDesktop) (MIT, see `LICENSE-DDLCDesktop.txt`), made against commit `290ea93`.

```powershell
git clone https://github.com/swzldev/DDLCDesktop
```

```powershell
git -C DDLCDesktop checkout 290ea93
```

```powershell
git -C DDLCDesktop apply --whitespace=nowarn ..\game-patch\ddlc-desktop.patch
```

Adjust the patch path to where this repo is.

## Building

Not included in the patch or upstream:

- Visual Studio 2026 C++ Build Tools (toolset `v145`) and a Windows SDK.
- `curl` and `nlohmann-json` from vcpkg, triplet `x64-windows`.
- `discord_partner_sdk.lib` in `DDLCDesktop/lib/discord_social_sdk/lib/release/`. It was generated from the installed `discord_partner_sdk.dll` with `dumpbin /exports` and `lib /def`.

Build `DDLCDesktop/DDLCDesktop.vcxproj`, Release x64, into a separate copy of the install. Never overwrite the installed game.

The "Ajustes de Monika" submenu needs `POST /api/game/action` in the bridge.

## Keeping it current

After changing the game, regenerate the patch (include new files with `git add -N`) and commit it here.
