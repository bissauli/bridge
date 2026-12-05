// Gives the running bridge Monika's Instagram token without it appearing on screen or in shell history.
// Usage: node ig-connect.js
const readline = require("readline");

const PORT = process.env.PORT || 11435;
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
let muted = false;
rl._writeToOutput = (s) => { if (!muted) process.stdout.write(s); };

rl.question("Paste Monika's Instagram access token and press Enter (hidden): ", async (token) => {
  rl.close();
  process.stdout.write("\n");
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/instagram/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessToken: token.trim() }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);
    console.log(`Connected as @${data.status.username} (${data.status.accountType}).`);
  } catch (err) {
    console.error(`Not connected: ${err.message}`);
    process.exitCode = 1;
  }
});
muted = true;
