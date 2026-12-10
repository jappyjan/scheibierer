#!/usr/bin/env node
// Prints the SHA-256 fingerprint of a Bambu Lab printer's FTPS certificate,
// for the `certificateFingerprint` field in printers.json.
// Usage: npm run printer-fingerprint -- <printer-ip> [port]
// Run it while you are on the same (trusted) network as the printer.
import { connect } from "node:tls";

const [host, port = "990"] = process.argv.slice(2);
if (!host) {
  console.error("Usage: npm run printer-fingerprint -- <printer-ip> [port]");
  process.exit(1);
}

const socket = connect({
  host,
  port: Number(port),
  rejectUnauthorized: false,
  timeout: 10_000,
});
socket.once("secureConnect", () => {
  const cert = socket.getPeerCertificate();
  console.log(`Subject:     ${cert.subject?.CN ?? "?"}`);
  console.log(`Issuer:      ${cert.issuer?.CN ?? "?"}`);
  console.log(`Valid until: ${cert.valid_to}`);
  console.log(`\n"certificateFingerprint": "${cert.fingerprint256}"`);
  socket.end();
});
socket.once("timeout", () => {
  console.error("Timed out");
  socket.destroy();
  process.exit(1);
});
socket.once("error", (error) => {
  console.error(`Connection failed: ${error.message}`);
  process.exit(1);
});
