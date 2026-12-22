// Test helper: a leader that starts a grandchild, reports its pid, logs to stderr, then waits.
// argv[2] === "stubborn" makes the leader ignore SIGTERM, to exercise the SIGKILL path.
if (process.argv[2] === "stubborn") process.on("SIGTERM", () => {});
const child = Bun.spawn(["sleep", "30"]);
for (let i = 1; i <= 5; i++) console.error(`log line ${i}`);
console.log(String(child.pid));
setInterval(() => {}, 1000);
