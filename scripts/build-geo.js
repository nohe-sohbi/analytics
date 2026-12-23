/* eslint-disable no-console */
import 'dotenv/config';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { list } from 'tar';

if (process.env.SKIP_BUILD_GEO) {
  console.log('SKIP_BUILD_GEO is set. Skipping geo setup.');
  process.exit(0);
}

if (process.env.VERCEL && !process.env.BUILD_GEO) {
  console.log('Vercel environment detected. Skipping geo setup.');
  process.exit(0);
}

const db = 'GeoLite2-City';

// Support custom URL via environment variable
let url = process.env.GEO_DATABASE_URL;

// Fallback to default URLs if not provided
if (!url) {
  if (process.env.MAXMIND_LICENSE_KEY) {
    url =
      `https://download.maxmind.com/app/geoip_download` +
      `?edition_id=${db}&license_key=${process.env.MAXMIND_LICENSE_KEY}&suffix=tar.gz`;
  } else {
    url = `https://raw.githubusercontent.com/GitSquared/node-geolite2-redist/master/redist/${db}.tar.gz`;
  }
}

const dest = path.resolve(process.cwd(), 'geo');

if (!fs.existsSync(dest)) {
  fs.mkdirSync(dest);
}

// Check if URL points to a direct .mmdb file (already extracted)
const isDirectMmdb = url.endsWith('.mmdb');

// Resolves with the response once a 200 arrives, following redirects.
const requestStream = (url, timeout) =>
  new Promise((resolve, reject) => {
    const req = https.get(url, timeout ? { timeout } : {}, res => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        res.resume();
        requestStream(res.headers.location, timeout).then(resolve, reject);
        return;
      }

      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }

      resolve(res);
    });

    if (timeout) {
      req.on('timeout', () => req.destroy(new Error('Timed out')));
    }
    req.on('error', reject);
  });

// Download handler for compressed tar.gz files
const downloadCompressed = async url => {
  const res = await requestStream(url);

  await list({
    input: res,
    onEntry: async entry => {
      if (!entry.path.endsWith('.mmdb')) {
        return;
      }

      const filename = path.join(dest, path.basename(entry.path));
      await pipeline(entry.body, fs.createWriteStream(filename));
      console.log('Saved geo database:', filename);
    },
  });
};

// Download handler for direct .mmdb files
const downloadDirect = async (url, originalUrl) => {
  const res = await requestStream(url);
  const filename = path.join(dest, path.basename(originalUrl || url));
  await pipeline(res, fs.createWriteStream(filename));
  console.log('Saved geo database:', filename);
};

// Execute download based on file type
if (isDirectMmdb) {
  downloadDirect(url).catch(e => {
    console.error('Failed to download geo database:', e);
    process.exit(1);
  });
} else {
  downloadCompressed(url).catch(e => {
    console.error('Failed to download geo database:', e);
    process.exit(1);
  });
}

// ASN database, loaded at runtime only when IGNORE_ASN is set. It's optional, so a
// failed download logs a warning instead of failing the build.
const asnDb = 'GeoLite2-ASN';
const asnUrl = process.env.MAXMIND_LICENSE_KEY
  ? `https://download.maxmind.com/app/geoip_download` +
    `?edition_id=${asnDb}&license_key=${process.env.MAXMIND_LICENSE_KEY}&suffix=tar.gz`
  : `https://raw.githubusercontent.com/GitSquared/node-geolite2-redist/master/redist/${asnDb}.tar.gz`;

const skipAsn = e => console.warn(`Skipping ${asnDb} (IGNORE_ASN will not work):`, e.message || e);

// Extracts to temporary files and only renames them into place once the whole download
// succeeded, so a failure at any point in the stream chain leaves no partial database behind.
const downloadAsn = async url => {
  const files = [];

  try {
    const res = await requestStream(url, 30000);

    await list({
      input: res,
      onEntry: async entry => {
        if (!entry.path.endsWith('.mmdb')) {
          return;
        }

        const filename = path.join(dest, path.basename(entry.path));
        const tmp = `${filename}.tmp`;
        files.push({ filename, tmp });

        await pipeline(entry.body, fs.createWriteStream(tmp));
      },
    });

    for (const { filename, tmp } of files) {
      fs.renameSync(tmp, filename);
      console.log('Saved geo database:', filename);
    }
  } catch (e) {
    for (const { tmp } of files) {
      fs.rmSync(tmp, { force: true });
    }

    skipAsn(e);
  }
};

downloadAsn(asnUrl);
