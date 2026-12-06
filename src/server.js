
const dns = require("dns");
try {
  dns.setDefaultResultOrder("ipv4first");
} catch (_) {
  // Ignore in environments where not supported
}

const app = require("./app");
const { PORT } = require("./config/env");

const server = app.listen(PORT, () => {
  // Carry on processing recordings that were interrupted by a restart
  require("./services/recordingStream.service").resumeInterrupted();
  console.log(`🚀 CITECH LMS Backend server running on http://localhost:${PORT}`);
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`❌ Port ${PORT} is already in use by another process. Please close it and retry.`);
  } else {
    console.error("❌ Server error:", err);
  }
});
