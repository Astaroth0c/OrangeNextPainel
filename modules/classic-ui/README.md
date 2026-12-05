# NexPanel Classic UI

**Version 1.1.1** — a NexPanel module (module API 3, NexPanel 1.2.151 or later).

An XUI-style look for NexPanel, designed by [Voxiatech](https://github.com/Voxiatech/nexpanel-classic-ui) and rebuilt as a
regular module: it uses the panel's module API instead of patching the panel's files, so it stays after every NexPanel update.

## What it does

- **Desktop top menu.** Dashboard, Content, Business, Access, System and Account in the same centered column as the pages.
  Sub-menus open as flyouts. Quick Tools and Mass Edit sit at the right end of the menu bar.
- **Mobile menu.** An accordion panel under the top bar, opened by a large menu button right after the logo.
- **Live Streams Status.** The online time (`02h 31m 42s`) in the colour of the panel's Online level (Settings > Streaming:
  restarts of the last hours). An orange `!` shows when there are restarts or failed connection attempts. A click opens the
  restart history.

- **Themes (1.1.0).** A Theme card on Account > My Account: Default, Midnight Neon, X Classic, Tron, Blade Runner. Kept in the browser, applied instantly, removed with the module.

## Install

**System > Modules > Module market > NexPanel Classic UI > Install** (or *Install a module* with
`https://github.com/Voxiatech/nexpanel-classic-ui/tree/main/module` for this version with themes).

## Back to the panel's own look

Turn the module off (or remove it) in **System > Modules**: the sidebar and the panel's Status badges are back at once, without
reloading. If the panel cannot be used, open `/modules?np_safe=1`: the panel opens without any module script in that tab.

## Licence

GNU Affero General Public License v3.0 (LICENSE), like the original project by Voxiatech.
