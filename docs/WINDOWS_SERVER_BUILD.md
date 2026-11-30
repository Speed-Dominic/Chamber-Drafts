# CHAMBER DRAFT — Windows Central Server & Multi-Device Guide

## 1. Local Standalone vs. Multi-Device Central Server

- **Default Install Behaviour**: On first launch on a Windows PC, **CHAMBER DRAFT** runs safely in standalone local mode (`127.0.0.1`) with LAN hosting disabled. All existing drafting tools, DOCX/ODT/PDF exports, Master Templates, Mention Memos, and Knowledge Base work locally even offline.
- **Central Data Folder**: All central records, SQLite database (`Database/chamber.db` in WAL mode), uploaded/generated files, backups, and append-only audit logs are stored under:
  - Windows EXE: `%USERPROFILE%\Documents\Chamber Draft\`
  - Node/Server mode: `./Chamber Draft/` (or `CHAMBER_DATA_DIR` environment variable)

## 2. Turning On Multi-Device LAN Hosting

1. Open **Vault & Security** in the left navigation sidebar and locate **NETWORK & DEVICE ACCESS**.
2. Create the initial **Administrator** account (stored with Argon2id password hashing in SQLite).
3. Click **Sync Local Records to Central Server** if migrating older local browser data into `Existing Documents/`.
4. Toggle **Enable Network Hosting** ON and set the desired port (default `3000`).
5. Allow the port through Windows Defender Firewall using an **elevated PowerShell** prompt (the exact ready-to-copy command is shown inside **NETWORK & DEVICE ACCESS**):
   ```powershell
   New-NetFirewallRule -DisplayName "CHAMBER DRAFT Server (Port 3000)" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private
   ```
6. Other devices on the same Wi-Fi/LAN (iPad, Mac, another Windows laptop, phone) can now open the displayed **LAN Access URL** (for example `http://192.168.1.42:3000`).

## 3. Background Service & System Tray Behaviour

- When **Network Hosting** or **Keep Server Running in Background** is enabled, closing the Chamber Draft desktop window minimizes it to the **Windows System Tray** while the HTTP server remains active for connected LAN devices.
- Right-click the system tray icon to:
  - Re-open the Chamber Draft desktop window
  - Copy the active LAN Access URL
  - Open the `Chamber Draft` data folder
  - Enable/disable **Start in Background with Windows**
  - Restart or completely stop the background server

## 4. Registering & Approving Remote Devices

1. In **Vault & Security -> NETWORK & DEVICE ACCESS -> Users & Security**, create individual advocate/staff user accounts.
2. In **Devices, Approvals & Sessions**, generate an **Administrator Invitation Code**.
3. On the iPad/laptop browser, open the LAN Access URL (`http://<PC-IP>:3000`), choose **Register This Device**, enter the invitation code and device name, and submit.
4. Back on the Windows host, click **Approve** and assign the authorized user to that device.
5. The remote device can now sign in with its individual username, password, and optional TOTP 2FA authenticator code.
6. Revoking or suspending a device immediately terminates all active sessions for that device.

## 5. Encrypted Remote Access (Outside Office Wi-Fi via Tailscale)

Do **not** open router port forwarding or expose port `3000` to the public internet.

1. Install **Tailscale** on the Windows host PC and on authorized remote devices.
2. Sign in to the same Tailnet.
3. Run Tailscale HTTPS reverse proxy on the Windows PC so remote devices connect over encrypted HTTPS (`https://<machine-name>.<tailnet>.ts.net`):
   ```powershell
   tailscale serve --bg 3000
   ```
4. Enable **Remote Access (Tailscale)** inside **Vault & Security -> NETWORK & DEVICE ACCESS -> Remote Access (Tailscale)**.

## 6. Building the Windows Installer & Portable EXE

The GitHub Actions workflow `.github/workflows/build-windows.yml` bundles:
- Vite frontend (`dist/`)
- Express + SQLite backend (`desktop/server.mjs` via `esbuild`, keeping `node:sqlite` and `@node-rs/argon2` external)
- Electron main/tray wrapper (`electron/main.cjs`)
- Windows NSIS installer and Portable `.exe` artifacts without requiring Node.js to be preinstalled on the target Windows PC.
