# Use Ox on iPhone

Your sessions run on your Mac inside `oxd`, and the native Ox iPhone app
connects directly to `oxd` over your local network or a VPN such as Tailscale.
You can monitor sessions, answer permission prompts, browse files, and start new
sessions from your phone.

**Before you start:** [install Ox on your Mac and iPhone](installation.md).

## 1. Enable `iphone_port` on your Mac

1. Open `~/.config/ox/config.json` (or `$XDG_CONFIG_HOME/ox/config.json`) and
   add `"iphone_port"` set to an unused TCP port from `1024` through `65535`:

   ```json
   {
     "iphone_port": 9443
   }
   ```

   Keep the rest of your configuration intact; see
   [Configuration](configuration.md).
2. Quit `oxd` from the macOS menu bar (**Ox → Quit**) and reopen **Ox.app** so
   `oxd` starts with the new port.
3. If the macOS firewall asks whether `oxd` may accept incoming connections,
   allow it.

On first start with `iphone_port`, `oxd` generates a self-signed TLS 1.3
certificate and a 32-byte pairing secret in `~/.local/state/ox/pairing.json`.

## 2. Pair your iPhone

1. On your Mac, open **Ox → Settings** (**⌘,**) and select the **iPhone** tab.
   Ox displays a QR code and your Mac's local address
   (`<hostname>.local:<port>`).

<p>
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="images/settings-iphone-dark.png"
    >
    <img
      alt="Ox Settings on Mac showing the iPhone tab with a pairing QR code, macbook-pro.local:9443 address, and Unpair All iPhones button"
      src="images/settings-iphone-light.png"
      width="420"
    >
  </picture>
</p>

2. Open **Ox** on your iPhone, tap **Scan Code**, allow camera access if
   prompted, and point the camera at the QR code on your Mac.

Anyone who scans the code can control Ox on your Mac. Your iPhone stores the
pairing certificate fingerprint and secret in its device-only Keychain.

## 3. Connect over Tailscale or a custom address

The QR code encodes your Mac's `.local` name for your local network. To reach
your Mac away from home over Tailscale or another VPN without re-pairing:

1. Tap the gear button (**Connection**) in the top bar of the iPhone sidebar.
2. Replace **Mac** with your Mac's Tailscale hostname or IP address (and update
   **Port** if needed).
3. Tap **Connect**.

You can also tap **Scan Code** from the **Connection** sheet to pair with a
different Mac or after unpairing.

## 4. Drive sessions from your iPhone

The iPhone sidebar mirrors your Mac's **Active**, **Workspaces**, and
**Archived** sections, showing live status marks for running turns, unread
replies, and sessions waiting for your approval.

<p>
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="images/iphone-sidebar-dark.png"
    >
    <img
      alt="Ox in a phone browser showing the sidebar of workspaces and sessions with status indicators, section picker, and Add Workspace button"
      src="images/iphone-sidebar-light.png"
      height="520"
    >
  </picture>
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="images/approval-ios-dark.png"
    >
    <img
      alt="Ox on iPhone showing a session transcript and an Allow Bash permission card with Deny, Allow, and reply field"
      src="images/approval-ios-light.png"
      height="520"
    >
  </picture>
</p>

- **Answer approvals and questions:** permission cards and `AskUserQuestion`
  forms appear in the composer just like on Mac, with **Deny** and **Allow**
  placed on the leading edge away from the **Stop** button.
- **Attach photos and files:** tap **+** in the composer to attach from your
  Photo Library or Files, or paste/drop images. Non-native formats such as HEIC
  are converted to PNG or JPEG automatically.
- **Inspect files:** tap the folder button in a session's top bar to browse its
  file tree, Git status colors, and syntax-highlighted previews.
- **Add a workspace:** tap **Add Workspace** at the bottom of the sidebar, enter
  the folder's absolute path on your Mac, and tap **Add**.
- **Manage sessions:** long-press a session to open its menu, or tap its chevron
  to toggle the family. Tap a workspace heading to collapse it. Tap a session to
  open it, and use Back to return to the sidebar.
- **Drafts:** unsent drafts are saved on your iPhone per paired Mac.

When Ox moves to the background on iPhone, it suspends its connection and
reconnects automatically when you return.

## Unpair all iPhones

To revoke access from every paired iPhone:

1. On your Mac, open **Ox → Settings → iPhone**.
2. Choose **Unpair All iPhones…** and confirm **Unpair**.

`oxd` immediately replaces the TLS certificate and secret in `pairing.json`,
disconnects every paired iPhone, and shows a new QR code. Previously paired
iPhones stay disconnected until they scan the new code.
