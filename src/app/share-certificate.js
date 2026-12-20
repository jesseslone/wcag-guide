import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

// TLS for the shared entrance. Uses the certificate at certPath/keyPath when
// one exists (for example one issued by the agency); otherwise creates a
// self-signed one there once, so browsers ask staff to accept it only once.
export function loadOrCreateShareCertificate({ certPath, keyPath, hostname }) {
  if (!existsSync(certPath) || !existsSync(keyPath)) {
    mkdirSync(path.dirname(certPath), { recursive: true });
    mkdirSync(path.dirname(keyPath), { recursive: true });
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "825",
      "-keyout", keyPath, "-out", certPath,
      "-subj", `/CN=${hostname}`,
      "-addext", `subjectAltName=DNS:${hostname},DNS:localhost,IP:127.0.0.1`
    ], { stdio: "ignore" });
    console.log(`Created a self-signed certificate for ${hostname} at ${certPath}`);
  }
  return { cert: readFileSync(certPath), key: readFileSync(keyPath) };
}
