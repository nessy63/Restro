// Configuration — copy to config.js and fill in real values.
// config.js is gitignored and will NOT be committed.
//
// SECURITY: the app refuses to start if any of these are missing or still
// placeholders. On Render, build.sh injects real values from environment
// variables; locally, edit this file (or the copy you make as config.js).
(function () {
    'use strict';
    const CONFIG = {
        // Google OAuth Client ID (from Google Cloud Console > APIs & Services > Credentials)
        // This is a PUBLIC value by design for Google Identity Services.
        GOOGLE_CLIENT_ID: 'YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com',

        // Admin credentials (used for admin.html panel login)
        // IMPORTANT: For production, replace this with a real backend auth system.
        // Only a SHA-256 hash of the admin password is stored here — never plaintext.
        // On Render, build.sh hashes ADMIN_PASSWORD from env vars automatically.
        // Locally, generate it with:
        //   printf '%s' 'your-admin-password' | sha256sum
        ADMIN_EMAIL: 'admin@restaurant.com',
        ADMIN_PASSWORD_HASH: 'CHANGE_ME_TO_A_STRONG_PASSWORD_HASH',
    };

    // Runtime guard: refuse to start if any critical value is missing/placeholder.
    const REQUIRED = ['GOOGLE_CLIENT_ID', 'ADMIN_EMAIL', 'ADMIN_PASSWORD_HASH'];
    const PLACEHOLDERS = ['YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com', 'CHANGE_ME_TO_A_STRONG_PASSWORD_HASH', 'CHANGE_ME_TO_A_STRONG_PASSWORD', 'Admin@123', 'admin@restaurant.com'];
    for (const key of REQUIRED) {
        const val = CONFIG[key];
        if (!val || PLACEHOLDERS.includes(val)) {
            throw new Error('FATAL: CONFIG.' + key + ' is missing or still a placeholder. Fill it in config.js before using the app.');
        }
    }
    window.CONFIG = CONFIG;
})();
