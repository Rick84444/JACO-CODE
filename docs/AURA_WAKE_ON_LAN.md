# Wake a sleeping or switched-off computer

JACO Remote shows a **Wake computer** button when a paired computer is offline and another device of the same account can wake it. Nothing has to be configured by hand: helpers are detected automatically.

## How it works
1. Every computer running JACO reports how it can be woken (`wake_profile`): MAC, subnet, cable or Wi-Fi, whether Windows has *Wake on magic packet* on and *Fast Startup* off. Reported on connect and every 10 minutes (`wakeSupport.mjs`, `jacoLinkHost.mjs`).
2. The Link room stores the profile per device together with a hash of the public address the device connected from (`link.mjs`, `wake.mjs`). The MAC is never sent to the phone.
3. The phone sends `{type:"wake", target}`. The room picks an online device of the same account with the **same subnet and the same public address** (two homes that both use 192.168.1.x are never mixed up; cable ranks before Wi-Fi) and sends it `wake_request`.
4. The helper broadcasts a magic packet (UDP ports 9 and 7, subnet and 255.255.255.255) and answers `wake_sent`.
5. When the target connects again within 3 minutes the room marks the profile **verified** and tells the phone `WOKE`.

## What cannot be detected
- The BIOS/UEFI Wake-on-LAN setting. Only a real wake proves it (`verifiedAt`).
- Whether the router passes the broadcast, and whether power is on at the wall.
- Whether a helper is awake. With no other JACO device on the same network the app says so. A phone browser cannot send UDP, so the helper must be another computer, a Raspberry Pi running JACO Lite, or (later) a native Android app on the same Wi-Fi.
- Wake over Wi-Fi from fully off almost never works; the app warns when the computer is on Wi-Fi.

## Boundaries
- Only the signed-in phone session may ask; assistant clients (ChatGPT, Claude) get `NOT_PERMITTED`.
- 30 s cooldown per computer, 20 wake requests per minute per connection. Wake does not use up call quota.
- Only a magic packet is sent. This path cannot run commands.

## Not verified
Unit tests cover validation, helper choice, the room flow, packet bytes, Windows adapter parsing with a fake PowerShell, and the host. Not observed: a real wake on Windows hardware, UDP across a real router, PowerShell output on real adapters, the Cloudflare deploy, the phone UI.
Not built: the Windows service for work before sign-in, and admin approval levels.
