/* eslint-disable no-console */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import https from "https";
import { x } from "tar";

if (process.env.SKIP_BUILD_GEO) {
  console.log("SKIP_BUILD_GEO is set. Skipping geo setup.");
  process.exit(0);
}

if (process.env.VERCEL && !process.env.BUILD_GEO) {
  console.log("Vercel environment detected. Skipping geo setup.");
  process.exit(0);
}

const db = "GeoLite2-City";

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

const dest = path.resolve(process.cwd(), "geo");

if (!fs.existsSync(dest)) {
  fs.mkdirSync(dest);
}

// Check if URL points to a direct .mmdb file (already extracted)
const isDirectMmdb = url.endsWith(".mmdb");

// Download handler for compressed tar.gz files (tar v8 async API)
const getStream = async (url) => {
  for (let i = 0; i < 5; i += 1) {
    const res = await new Promise((resolve, reject) => {
      https.get(url, (r) => resolve(r)).on("error", reject);
    });
    if (res.statusCode === 301 || res.statusCode === 302) {
      res.resume();
      url = res.headers.location;
      continue;
    }
    if (res.statusCode !== 200) {
      res.resume();
      throw new Error(`HTTP ${res.statusCode} for ${url}`);
    }
    return res;
  }
  throw new Error("Too many redirects");
};

const downloadCompressed = async (url) => {
  const tmp = path.join(dest, "geo-download.tar.gz");
  const res = await getStream(url);
  await new Promise((resolve, reject) => {
    res.pipe(fs.createWriteStream(tmp)).on("finish", resolve).on("error", reject);
  });
  // Extract only the .mmdb (tar v8 async API), flattening the versioned folder
  await x({ file: tmp, cwd: dest, filter: (p) => p.endsWith(".mmdb") });
  const target = path.join(dest, "GeoLite2-City.mmdb");
  if (!fs.existsSync(target)) {
    const stack = [dest];
    let found = null;
    while (stack.length) {
      const dir = stack.pop();
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) stack.push(p);
        else if (e.isFile() && e.name.endsWith(".mmdb")) { found = p; break; }
      }
      if (found) break;
    }
    if (!found) throw new Error("GeoLite2-City.mmdb not found in archive");
    fs.renameSync(found, target);
  }
  fs.unlinkSync(tmp);
};

// Download handler for direct .mmdb files
const downloadDirect = (url, originalUrl) =>
  new Promise((resolve, reject) => {
    https.get(url, (res) => {
      // Follow redirects
      if (res.statusCode === 301 || res.statusCode === 302) {
        downloadDirect(res.headers.location, originalUrl || url)
          .then(resolve)
          .catch(reject);
        return;
      }

      const filename = path.join(dest, path.basename(originalUrl || url));
      const fileStream = fs.createWriteStream(filename);

      res.pipe(fileStream);

      fileStream.on("finish", () => {
        fileStream.close();
        console.log("Saved geo database:", filename);
        resolve();
      });

      fileStream.on("error", (e) => {
        reject(e);
      });
    });
  });

// Execute download based on file type
if (isDirectMmdb) {
  downloadDirect(url).catch((e) => {
    console.error("Failed to download geo database:", e);
    process.exit(1);
  });
} else {
  downloadCompressed(url).catch((e) => {
    console.error("Failed to download geo database:", e);
    process.exit(1);
  });
}
