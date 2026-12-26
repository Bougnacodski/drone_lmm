# Using a second computer

The app can use the Ollama of another computer on your network, for a drone or for the central. That computer runs a small daemon, `daemon/drone-daemon.mts`. It is a single file, with nothing else to install than Node.js.

```
Mac: Drone LLM app ══ encrypted, pairing code ══> Other computer: daemon ──> Ollama
```

## Install it on Windows

Do this on the other computer, in PowerShell.

1. Install Ollama and Node.js, if they are missing. Node.js must be 22.18 or later. Then close PowerShell and open it again.

   ```powershell
   winget install Ollama.Ollama
   winget install OpenJS.NodeJS.LTS
   ```

2. Download a small model. A laptop without a graphics card is slow, so start small:

   ```powershell
   ollama pull qwen3.5:4b
   ```

3. Download the daemon and start it:

   ```powershell
   mkdir "$HOME\drone-daemon"
   cd "$HOME\drone-daemon"
   curl.exe -O https://raw.githubusercontent.com/Bougnacodski/drone_lmm/main/daemon/drone-daemon.mts
   node drone-daemon.mts --name Huawei
   ```

4. Windows asks whether Node.js may use the network. Allow **private networks** only.
5. The daemon shows a **pairing code**. Leave its window open.

To start it each time you sign in to Windows, stop it with Ctrl+C, then run it once with `--install`. `--uninstall` undoes it.

```powershell
node drone-daemon.mts --install
```

It then uses the name of the computer. `node drone-daemon.mts --help` lists the other options. The daemon also works on macOS and Linux, without `--install`.

## Pair it with the app

1. Open the **Central** tab. The computer appears under **Servers**, as **found, not paired**.
2. Press **Pair** and type the code. Its models then appear in the list of each drone, in **Simulation**, and in **Assistant of the central**.

You only do this once. The app finds the computer again, even if its address changes.

## Which role to give it

The central is a good role for the slower computer: it is consulted before take-off, then every 10 rounds, while a pilot answers on every turn. Drones play in turn, so a slow pilot slows down the whole fleet.

## If something goes wrong

| Problem | What to try |
|---|---|
| The computer is not listed | Check that both are on the same network, not on a guest Wi-Fi, then press **Refresh**. Otherwise press **Add by address** and type its IPv4 address, given by `ipconfig`. |
| Still nothing | In the Windows settings of your Wi-Fi network, choose **Private network**. On a Mac, allow the app, or the terminal that started it, in **System Settings > Privacy & Security > Local Network**. |
| It is offline after a while | The computer is asleep. Change its sleep settings while it is plugged in. |
| Ollama is not running on this computer | The daemon answers, but Ollama is closed there. Open it. |
| The pairing code is refused | Type it again. It changes if you start the daemon with `--new-code`. |

## Security

- **Ollama stays closed to the network.** It has no password, so do not set `OLLAMA_HOST` to open it. Only the daemon talks to it.
- **The pairing code never travels.** It is the key of a TLS connection. Without it, nobody can use the models, read a flight or pass for the other computer.
- **Little is allowed.** The daemon can list the models and run them. It refuses to install or delete one.
- **Anyone on your network can see that the daemon exists**, with the name of the computer, because it answers when the app looks for it.
- **The code is saved** in `.drone-daemon.json`, in your user folder on that computer. The app keeps its copy encrypted with the system keychain. To cut off every paired app, start the daemon with `--new-code`.
- **Do not open its port (47800) on your router.** It is meant for your own network.
