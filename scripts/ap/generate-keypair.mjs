#!/usr/bin/env node
// Print a 2048-bit RSA JWK for `AP_RSA_PRIVATE_KEY`:
//   node scripts/ap/generate-keypair.mjs | npx wrangler secret put AP_RSA_PRIVATE_KEY

const { privateKey } = await crypto.subtle.generateKey(
	{
		name: "RSASSA-PKCS1-v1_5",
		modulusLength: 2048,
		publicExponent: new Uint8Array([1, 0, 1]),
		hash: "SHA-256",
	},
	true,
	["sign", "verify"],
);

process.stdout.write(JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey)));
