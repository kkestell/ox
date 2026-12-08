# Use Ox in a browser

The web client drives the sessions `oxd` runs on your Mac from a browser. `ox`,
a small server built from the checkout, serves it and relays each page to `oxd`.
Above 700 pixels wide it lays out as Ox.app does on the Mac; below, as it does
on iPhone.

**Before you start:** [install Ox](installation.md) and open Ox.app once, so
`oxd` is running.

## 1. Build and start `ox`

1. In the Ox checkout, build the binaries, which embeds the web client in
   `bin/ox`:

   ```sh
   make build-go
   ```

2. Start `ox`:

   ```sh
   bin/ox
   ```

   `ox` serves on `web_address` from your [configuration](configuration.md),
   `localhost:8080` in the built-in one, and connects to the `oxd` socket in
   your runtime directory. `-web-address HOST:PORT` serves on another loopback
   address, and is required when your configuration has no `web_address`.

3. Open `http://localhost:8080`.

The page shows the session in its address, so a link or a reload opens the same
session. When the connection to `ox` drops, the page reconnects on its own; when
`ox` has stopped, it asks you to reload.

### Settings

Settings lets you save or remove the OpenRouter API key. In a desktop browser
connected locally to the Mac running Ox, it also shows the iPhone pairing code
and Unpair All iPhones. Phone layouts and remote connections show only the
OpenRouter settings.

### Composer shortcuts

On a hardware keyboard, Return sends and Shift-Return inserts a newline. On a
touch screen, Return inserts a newline. The browser keeps Command-N and
Command-D, so Ox uses Shift-Command-O for a new session and Shift-Command-Return
to deny a permission request or decline a question. Command-Return allows a
permission request, Shift-Command-D sends in a session, and Command-period or
Escape in the message editor stops the session.

## 2. Reach it over Tailscale

`ox` has no sign-in, so it serves only `localhost` and your tailnet: anyone who
reaches it drives your sessions.

1. Find your Mac's Tailscale address, in `100.64.0.0/10`:

   ```sh
   tailscale ip -4
   ```

2. Add it and a port to your configuration:

   ```json
   {
     "tailscale_ip": "100.101.102.103",
     "tailscale_port": 8443
   }
   ```

3. Restart `ox`. It serves on both `web_address` and the Tailscale address.

4. On a device in your tailnet, open `http://100.101.102.103:8443`. On iPhone,
   **Share → Add to Home Screen** opens it as an app.
