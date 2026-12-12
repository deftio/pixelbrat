# Privacy

Pixelbrat has no accounts, no cloud service and no telemetry. Nothing the camera sees leaves your network
unless you send it somewhere yourself. A camera can show people: point it, record and share with care, and
follow the law where you are.

## The camera

- **Stores** in its own flash: your WiFi name and password, its access point password, the web password if
  you set one, its name and its settings. `wifi forget` erases the WiFi credentials; `config reset all`
  erases everything.
- **Stores** on the SD card, if one is in: the photos, recordings, timelapses and motion clips you or your
  settings make. Nothing else.
- **Sends** pictures only to the browsers and programs you point at it: on your own network, or over Bluetooth
  to a browser that asks for a photo (with your web password, if you set one). Console text goes over USB or
  Bluetooth.
- **Announces** itself on your network as `pixelbrat.local` (mDNS, or `<name>.local`), and over Bluetooth
  and as an access point as `pixelbrat-xxxxxx` (from the end of its MAC address) or the name you gave it.
- **Contacts** no server on the internet, with one opt-in exception: with `time ntp on` it asks
  `pool.ntp.org` for the time. It is off by default; the web app sets the clock from your browser instead.

## The web app on the camera

Served by the camera itself; it loads nothing from anywhere else. Your light/dark choice is kept in your
browser's `localStorage` (`pb-theme`). Photos and recordings made in the browser stay in that tab until you
download them.

## The website (deftio.github.io/pixelbrat)

- Hosted on GitHub Pages. GitHub receives the usual request data (such as your IP address) when you load a page;
  see the [GitHub Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
- No analytics, cookies, trackers, ads or third-party fonts.
- The **Docs** page fetches `README.md` from `raw.githubusercontent.com` (also GitHub).
- The **Demo** runs a simulated camera in your browser. Nothing is sent anywhere.
- The **Connect** page talks to your camera directly over Bluetooth (Web Bluetooth). The browser asks your
  permission first; the WiFi password you type goes to the camera, not to any server, and photos come from the
  camera to that page only. It keeps the camera's last address in your browser's `localStorage`
  (`pb-camera`) to offer it next time; "Forget" removes it.

## Questions

Open an issue, or email <deftio@deftio.com>.
