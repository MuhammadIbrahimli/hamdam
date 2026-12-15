import { newVaultKey } from '../vault/crypto.ts';

console.log(`HAMDAM_VAULT_KEY=${newVaultKey()}`);
console.error('Put this line in .env and keep a copy somewhere safe (a password manager). Without it the saved logins cannot be opened.');
