const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function packageGooglePhotos(context) {
  if (context.electronPlatformName !== "win32") return;

  const secret = process.env.FILMLAB_GOOGLE_OAUTH_DESKTOP_SECRET?.trim();
  const destination = path.join(context.appOutDir, "resources", "google-photos-oauth.txt");

  // Google treats installed apps as public clients. This desktop credential is
  // distributed with the binary. User tokens and web client secrets stay out.
  if (secret) {
    await fs.writeFile(destination, secret, { mode: 0o600 });
  } else {
    await fs.rm(destination, { force: true });
  }
};
