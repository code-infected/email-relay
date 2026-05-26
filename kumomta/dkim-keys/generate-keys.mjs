import crypto from 'node:crypto';
import fs from 'node:fs';

const generateKeys = (tenant) => {
  const privPath = new URL(`${tenant}.private`, import.meta.url);
  const pubPath = new URL(`${tenant}.public`, import.meta.url);
  
  if (!fs.existsSync(privPath)) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    fs.writeFileSync(privPath, privateKey.export({ type: 'pkcs1', format: 'pem' }));
    fs.writeFileSync(pubPath, publicKey.export({ type: 'pkcs1', format: 'pem' }));
    console.log(`${tenant} DKIM keys generated`);
  }
  
  const pubKeyString = fs.readFileSync(pubPath, 'utf8');
  return pubKeyString.replace(/-----.*?-----/g, '').replace(/\n/g, '');
};

const b64pub1 = generateKeys('tenant1');
const b64pub2 = generateKeys('tenant2');

console.log('\nTenant 1 DKIM DNS:');
console.log('s1._domainkey.example1.com  TXT  "v=DKIM1; k=rsa; p=' + b64pub1 + '"');
console.log('\nTenant 2 DKIM DNS:');
console.log('s2._domainkey.example2.com  TXT  "v=DKIM1; k=rsa; p=' + b64pub2 + '"');
