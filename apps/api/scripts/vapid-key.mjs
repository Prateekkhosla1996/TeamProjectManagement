// Makes the key pair for push notifications (VAPID) and prints the private key as a JSON Web Key, for the
// VAPID_PRIVATE_JWK secret. Pipe it straight into wrangler so the key never shows on screen (run from apps/api):
//   node scripts/vapid-key.mjs | npx wrangler secret put VAPID_PRIVATE_JWK
// Make it once. A new key turns push off on every device until each person turns it on again.
import { generateKeyPairSync } from "node:crypto";

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
process.stdout.write(JSON.stringify(privateKey.export({ format: "jwk" })));
