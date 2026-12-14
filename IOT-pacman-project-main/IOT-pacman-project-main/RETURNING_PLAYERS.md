# Returning players

Choose **Create account** once with a player name and a unique game passcode. On another device, open the same game URL and choose **Sign in** with those details. A returning player can see their personal best by changing map or difficulty. Open the player name to sign out, especially on a shared device.

A game-over or victory saves the best completed score for that map and difficulty. Live scores can change during a run. Leaving mid-game does not save a checkpoint. Guest runs do not add shared scores. The personal high-score display is separate from the public ranking. An account may have up to ten remembered sessions, each lasting 30 days. Signing out removes this browser's session.

## Keep existing players

Before changing a running deployment, preserve the current private leaderboard.json or verify a complete copy of the old board in the existing Gist. Stop score changes during the final migration. Do not commit account files, passcodes or access tokens. If the only copy is on temporary hosting storage, back it up before restarting or changing the service.

1. Use one Node 24 process serving the game and API on the same HTTPS origin. Mount a persistent disk outside the web root, for example /var/data. Set BURGER_DATA_DIR to that directory. The service refuses to start on Render without this variable. A directory on a temporary filesystem will not survive replacement.
2. Copy the complete existing leaderboard.json into that directory with permissions restricted to the service user. Alternatively, for an empty disk only, configure the existing GIST_TOKEN and GIST_ID privately for the first startup. The server imports the previous board once. A missing or truncated configured Gist stops startup. An existing disk file always wins. Without an existing file or import settings a new board starts empty.
3. From the folder containing server.js run `node server.js`. Check the player list and known personal bests before reopening play. Confirm the mounted disk survives a restart. Remove legacy import credentials once verified. Schedule private disk backups. Updates are saved to disk only.
4. Returning quick-join players should use their original browser once. Enter the same name and a new passcode, then select **Sign in**. The old device key authorises the change. Without the original key or a known passcode there is no automatic recovery by name.
5. Keep a backup before rollback. The previous app does not automatically read this new external directory. Never replace a newer board with an older copy.

## Verification

The Returning players Actions workflow tests a disposable server, including an abrupt restart, independent browser profiles, incorrect passcodes, logout, guest isolation and conversion of a legacy device key. The scores in this test are fixtures. No hosted accounts are used.

For local development without BURGER_DATA_DIR the server still uses leaderboard.json beside server.js. Use the Node server to play across devices. File-only offline play remains device-local. The server verifies the player session on score writes. Score calculation is still client-side, so this feature does not certify gameplay authenticity.
