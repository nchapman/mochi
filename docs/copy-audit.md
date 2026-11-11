# Mochi copy cleanup

Inventory of the small messages before this cleanup, including state-dependent copy. Routine button labels, filenames, progress values, and technical error messages are not decorative copy and stay unless noted below.

## The important ideas

1. **What this does:** send files between devices, without an account.
2. **What to do next:** connect with a code or QR, then choose or drop files.
3. **Who is connected:** clear device names, remembered locally, and actual connection status.
4. **Receive is not save:** the receiver consents first, then explicitly saves files or a ZIP. Warn before replacing downloads.
5. **Limits and privacy:** 20 files / 100 MB total when relayed or undetermined, 250 MB when confirmed direct; encrypted in transit, never stored on our server. Show an “Encrypted” shield badge in the files header; explain relay use and server privacy in the how-it-works cards.

Remove the hero headline. Use one explanation on the right side of the header: **Send files between devices. No account needed.** Let the mochi characters and visual design supply the personality. Everything else should explain a state, an action, a limit, or a consequence.

## Header and introduction

| Existing message                                                     | Decision                                                                              |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| “Little files. Big connections.”                                     | Remove: a second slogan.                                                              |
| “A LITTLE FILE DROP”                                                 | Remove: repeats the product purpose.                                                  |
| “From here. To there.”                                               | Remove the hero headline to put the workspace first.                                  |
| “Your files, a little closer. Send them straight to another device.” | Replace with “Send files between devices.” Avoid implying every connection is direct. |
| “No accounts. No cables. No big deal.”                               | Keep only “No account needed.” in the header description.                             |
| “How it works” header link                                           | Use three concise how-it-works cards under a divider below the workspace.             |

## Device and pairing card

| Existing message                                                      | Decision                                                      |
| --------------------------------------------------------------------- | ------------------------------------------------------------- |
| “MEET YOUR DEVICE” / “YOUR TWO DEVICES”                               | Use “CONNECT DEVICES” / “YOUR DEVICES”.                       |
| “Online” / “Offline” / “Waking up”                                    | Keep status; use “Connecting…” instead of “Waking up”.        |
| “You're a”                                                            | Use “This device”.                                            |
| “Remembered in this browser.” / “Your name for this visit.”           | Keep: explains identity persistence and its fallback.         |
| “Your secret hello”                                                   | Use “Pairing code”.                                           |
| Code expiry countdown / “Just a moment…”                              | Keep expiry; use “Loading…” for the placeholder.              |
| “Enter this code on your other device.”                               | Keep.                                                         |
| “Or enter theirs below. Either way works.”                            | Remove: the labeled input and divider already explain it.     |
| “Or scan to connect”                                                  | Keep as the QR action.                                        |
| “OR, SAY HELLO FIRST”                                                 | Shorten to “OR”.                                              |
| “Your other device's code”                                            | Keep the input label.                                         |
| “Just the two of you. That's the whole guest list.”                   | Remove the card footer; the paired-device view shows this.    |
| “A fresh start?”                                                      | Use “Code expired” or “Connection ended”, matching the state. |
| “New drop, new code, same little magic.”                              | Remove.                                                       |
| “Get a fresh code”                                                    | Use “Get a new code”.                                         |
| “This code has had its little moment. Get a fresh one to keep going.” | Use “This pairing code expired. Get a new code to continue.”  |

## QR and connected states

| Existing message                                                                             | Decision                                                            |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| “Point your other device's camera here. You'll connect automatically.”                       | Shorten to “Scan with your other device's camera to connect.”       |
| “Same code. Same expiry. Just less typing.”                                                  | Remove.                                                             |
| Localhost warning explaining why a phone cannot reach the address                            | Keep: essential troubleshooting.                                    |
| “Connecting…” / “Connected”                                                                  | Keep.                                                               |
| “Finding a path between you.”                                                                | Remove: duplicates the connecting state.                            |
| “Ready to send, both ways.”                                                                  | Explain that either device can send in the first how-it-works card. |
| “This device” / “Other device”                                                               | Keep.                                                               |
| “Setting up your secure connection”                                                          | Keep as connection detail.                                          |
| “Encrypted · Direct connection” / “Encrypted · TURN relay” / “Encrypted · WebRTC connection” | Keep actual route/status information.                               |

## Sending card

| Existing message                                          | Decision                                                                                       |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| “MAKE THE LITTLE LEAP”                                    | Use “SEND FILES”.                                                                              |
| “Good things come in files.”                              | Use “Connect your devices first”.                                                              |
| “A photo, a document, a little something.”                | Remove.                                                                                        |
| “Connect your devices to send it over.”                   | Remove: now covered by the heading.                                                            |
| “Ready when you are.”                                     | Use “Drop files here”.                                                                         |
| “Drop a few files here and let them hop over.”            | Remove: now covered by the heading.                                                            |
| “Your friend gets the final say.”                         | Remove here; keep precise consent guidance on the receiver.                                    |
| “A soft landing, right here.”                             | Use “Drop to send”.                                                                            |
| “Any file type · Up to 20 files · 100 MB total”           | Keep the actionable limits: “Up to 20 files · {limit} MB total”, reflecting the current route. |
| “A tiny bridge to [name]”                                 | Remove: repeats the paired identity.                                                           |
| “Waiting for a friendly connection”                       | Remove: repeats the disconnected send heading.                                                 |
| “Keep it little: each drop can be up to 100 MB in total.” | Use “Each drop can be up to {limit} MB in total.”                                              |

## Transfer cards and ZIPs

| Existing message                                                             | Decision                                                                   |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| “[N] files from/to [name]”, sizes, progress, cancellation and refusal status | Keep functional feedback.                                                  |
| “Your file is here.” / “Your files are here.”                                | Use “File received” / “Files received”.                                    |
| “Delivered to [name]”                                                        | Keep.                                                                      |
| “Review the drop below”                                                      | Remove: the visible file list and receive guidance already explain it.     |
| “Waiting for them to receive”                                                | Keep.                                                                      |
| “Received · Save to your device below”                                       | Shorten to “Save to your device below.”                                    |
| “Received on their device. Ready for them to save.”                          | Keep: delivered is not the same as saved.                                  |
| “No files were sent”                                                         | Keep.                                                                      |
| “You can try another drop”                                                   | Remove: adds little after “Drop cancelled”.                                |
| “Receive first, then choose what to save. Nothing downloads automatically.”  | Keep: this distinction previously caused confusion.                        |
| “Save your previous drop first. Receiving this one replaces its downloads.”  | Keep: prevents data loss.                                                  |
| “One ZIP, or save files individually above.”                                 | Remove: the Save links and Download all (.zip) action explain the choices. |
| “Preparing ZIP…” and ZIP failure/retry guidance                              | Keep: actionable progress and recovery.                                    |

## Benefits and footer

| Existing message                                                                       | Decision                                                                                      |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| “Device to device”                                                                     | Remove the marketing section; the header description already explains this.                   |
| “Your file takes the direct route. No upload-and-wait detour.”                         | Remove: repeats the header description and is inaccurate when relayed.                        |
| “Private by nature”                                                                    | Remove the slogan.                                                                            |
| “Encrypted in transit. Never stored on our server. Just passing through.”              | Put “Encrypted” in the files header and the no-server-storage fact in the Send securely card. |
| “Less is lovely”                                                                       | Remove.                                                                                       |
| “No sign-ups, no apps to install. Just open, connect, and share.”                      | Remove: account-free sharing is already in the header description.                            |
| “Some networks need a relay. When available, your file stays encrypted the whole way.” | Explain in the Send securely card that files stay encrypted even through a relay.             |
| “A little less friction. A little more mochi.”                                         | Remove.                                                                                       |
| “Made for the space between your devices”                                              | Remove.                                                                                       |

## How-it-works cards

Three concise, always-visible cards sit under a divider below the sharing columns: **Connect your devices**, **Send securely**, and **Receive & save**. They explain pairing, encryption and server privacy, and saving downloads. Cards appear side by side on larger screens and stack on phones. The files header has an **Encrypted** shield badge matching the device's Online badge; the standalone privacy line and expandable disclosure are removed.
