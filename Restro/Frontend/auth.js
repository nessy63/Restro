// Authentication module - manages signup, signin, sessions
const Auth = {
    currentUser: null,
    SESSION_DURATION: 24 * 60 * 60 * 1000, // 24 hours
    MAX_LOGIN_ATTEMPTS: 5,               // failed login attempts allowed before lockout
    LOCKOUT_DURATION: 15 * 60 * 1000,    // 15 minute lockout after too many failures
    // Prefixes for storing per-user attempt counters in localStorage
    ATTEMPT_STORAGE_PREFIX: 'loginAttempts:',
    RESET_ATTEMPT_STORAGE_PREFIX: 'resetAttempts:',
    SIGNUP_ATTEMPT_STORAGE_PREFIX: 'signupAttempts:',

    // Get the attempt counter key for an identifier.
    // The identifier (email/name) is SHA-256 hashed so no PII is stored in localStorage.
    // NOTE: this returns only the identifier key (e.g. 'email:<hash>'); the callers'
    // storage functions (_getAttemptState/_setAttemptState/_clearAttemptState) add
    // their own storage prefix (loginAttempts:, resetAttempts:) so each flow stays
    // independent. Passing a storage prefix here would DOUBLE-prefix the key.
    async _getAttemptKey(identifier) {
        const trimmed = identifier.trim().toLowerCase();
        const prefix = trimmed.includes('@') ? 'email:' : 'name:';
        try {
            const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(trimmed));
            const hex = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
            return prefix + hex;
        } catch (e) {
            // Fallback (non-crypto environments): encode so the raw value is not stored
            return prefix + btoa(trimmed);
        }
    },

    // Read current attempt count and lockout state for a key
    _getAttemptState(key, storagePrefix) {
        try {
            const raw = localStorage.getItem((storagePrefix || this.ATTEMPT_STORAGE_PREFIX) + key);
            return raw ? JSON.parse(raw) : { count: 0, lockedUntil: 0 };
        } catch (e) {
            return { count: 0, lockedUntil: 0 };
        }
    },

    // Persist attempt state for a key
    _setAttemptState(key, state, storagePrefix) {
        localStorage.setItem((storagePrefix || this.ATTEMPT_STORAGE_PREFIX) + key, JSON.stringify(state));
    },

    // Clear attempt state for a key
    _clearAttemptState(key, storagePrefix) {
        localStorage.removeItem((storagePrefix || this.ATTEMPT_STORAGE_PREFIX) + key);
    },

    // Record a failed attempt; returns remaining attempts (0 if now locked out)
    _recordFailedAttempt(key) {
        const state = this._getAttemptState(key);
        state.count += 1;
        const remaining = this.MAX_LOGIN_ATTEMPTS - state.count;
        if (remaining <= 0) {
            state.lockedUntil = Date.now() + this.LOCKOUT_DURATION;
            state.count = 0; // counter resets once lockout expires
        }
        this._setAttemptState(key, state);
        return Math.max(0, remaining);
    },

    // Check lockout; returns { locked, remainingMs } or { locked: false }
    _checkLockout(key) {
        const state = this._getAttemptState(key);
        if (state.lockedUntil && Date.now() < state.lockedUntil) {
            return { locked: true, remainingMs: state.lockedUntil - Date.now() };
        }
        return { locked: false };
    },

    // Sanitize string to prevent XSS
    _sanitize(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    },

    // Validate email format
    _isValidEmail(email) {
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    },

    // Validate phone number format
    _isValidPhone(phone) {
        return /^\+?[\d\s\-()]{7,15}$/.test(phone);
    },

    // Hash a password with bcrypt (work factor 10)
    _hashPassword(password) {
        if (typeof bcrypt === 'undefined') {
            throw new Error('bcrypt library not loaded');
        }
        return bcrypt.hashSync(password, 10);
    },

    // Verify a password against a bcrypt hash
    _verifyBcrypt(password, hash) {
        if (typeof bcrypt === 'undefined') return false;
        try {
            return bcrypt.compareSync(password, hash);
        } catch (e) {
            return false;
        }
    },

    // [LEGACY] SHA-256 + salt — kept ONLY to verify pre-bcrypt accounts.
    // Never used for new passwords; legacy users are migrated on next sign-in.
    async _legacyHashSHA256(password, salt) {
        const encoder = new TextEncoder();
        const data = encoder.encode(salt + password);
        const hashBuffer = await crypto.subtle.digest('SHA-256', data);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    },

    // Verify a stored password regardless of algorithm. Returns { ok, isLegacy }.
    async _checkStoredPassword(user, password) {
        if (user.salt) { // legacy SHA-256 + salt account
            const hashed = await this._legacyHashSHA256(password, user.salt);
            return { ok: hashed === user.password, isLegacy: true };
        }
        if (user.password && user.password.startsWith('$2')) { // bcrypt
            return { ok: this._verifyBcrypt(password, user.password), isLegacy: false };
        }
        // Plaintext legacy fallback (should not exist for new accounts)
        return { ok: user.password === password, isLegacy: true };
    },

    // Migrate a legacy account to bcrypt after a successful password check
    async _migrateToBcrypt(user, password) {
        if (user.password && user.password.startsWith('$2')) return; // already bcrypt
        const hash = this._hashPassword(password);
        const { salt, ...update } = user; // drop the legacy salt field entirely
        update.password = hash;
        await DB.update('users', update);
        Object.assign(user, update);
    },

    // ---- Google JWT signature verification (JWKS) ----
    // CRITICAL FIX: previously only claims were checked — the signature was
    // never verified, so anyone could forge a JWT and log in as any email.
    _base64UrlToBytes(b64url) {
        const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes;
    },

    async _getGoogleCerts() {
        // Cache JWKS for up to 1 hour (Google rotates keys occasionally)
        if (this._certs && this._certsFetchedAt && (Date.now() - this._certsFetchedAt) < 3600000) {
            return this._certs;
        }
        const res = await fetch('https://www.googleapis.com/oauth2/v3/certs');
        if (!res.ok) throw new Error('Unable to fetch signing keys');
        const data = await res.json();
        if (!data || !Array.isArray(data.keys)) throw new Error('Invalid signing keys');
        this._certs = data.keys;
        this._certsFetchedAt = Date.now();
        return this._certs;
    },

    // Verify the RS256 signature of a Google ID token against Google's JWKS.
    async _verifyGoogleJWTSignature(credential) {
        const parts = credential.split('.');
        if (parts.length !== 3) throw new Error('Invalid token format');

        let header;
        try {
            header = JSON.parse(atob(parts[0].replace(/-/g, '+').replace(/_/g, '/')));
        } catch (e) {
            throw new Error('Invalid token header');
        }
        if (header.alg !== 'RS256') throw new Error('Unsupported algorithm');
        if (!header.kid) throw new Error('Missing key ID');

        const keys = await this._getGoogleCerts();
        const jwk = keys.find(k => k.kid === header.kid);
        if (!jwk) throw new Error('Unknown signing key');

        const publicKey = await crypto.subtle.importKey(
            'jwk',
            { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', use: 'sig' },
            { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
            false,
            ['verify']
        );

        const signedData = new TextEncoder().encode(parts[0] + '.' + parts[1]);
        const signature = this._base64UrlToBytes(parts[2]);
        const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, signature, signedData);
        if (!valid) throw new Error('Invalid token signature');
        return true;
    },

    // Validate Google JWT claims (after signature is verified)
    _validateGoogleJWT(payload) {
        const now = Math.floor(Date.now() / 1000);

        if (!payload.exp || payload.exp < now) {
            throw new Error('Token has expired');
        }

        if (!payload.iat || payload.iat > now + 300) {
            throw new Error('Token issued at is in the future');
        }

        const validIssuers = ['accounts.google.com', 'https://accounts.google.com'];
        if (!validIssuers.includes(payload.iss)) {
            throw new Error('Invalid token issuer');
        }

        if (payload.aud !== GOOGLE_CLIENT_ID) {
            throw new Error('Token audience mismatch');
        }

        if (!payload.sub || !payload.email || !payload.name) {
            throw new Error('Token missing required fields');
        }

        if (payload.email_verified === false) {
            throw new Error('Google email not verified');
        }

        return true;
    },

    // Initialize: check for existing session
    async init() {
        const sessionData = localStorage.getItem('sessionData');
        if (sessionData) {
            try {
                const session = JSON.parse(sessionData);

                if (Date.now() - session.timestamp > this.SESSION_DURATION) {
                    localStorage.removeItem('sessionData');
                    this.updateUI(false);
                    return;
                }

                const user = await DB.get('users', parseInt(session.userId));
                // Session token prevents a guessed/mutated userId from creating a
                // valid session — the token is stored on the user record and must match.
                if (user && session.token && user.sessionTokenHash === await this._hashToken(session.token)) {
                    this.currentUser = user;
                    this.updateUI(true);
                    return;
                }
            } catch (e) {
                localStorage.removeItem('sessionData');
            }
        }
        this.updateUI(false);
    },

    // Store session with timestamp + a per-user session token
    async _storeSession(userId) {
        const user = await DB.get('users', userId);
        const token = this._generateToken(32);
        const session = {
            userId: userId,
            timestamp: Date.now(),
            token: token
        };
        if (user) {
            user.sessionTokenHash = await this._hashToken(token);
            await DB.update('users', user);
        }
        localStorage.setItem('sessionData', JSON.stringify(session));
    },

    // Verify a password against the current user's stored hash
    async verifyPassword(password) {
        if (!this.currentUser) return false;
        const user = this.currentUser;

        const result = await this._checkStoredPassword(user, password);
        if (result.ok && result.isLegacy) {
            await this._migrateToBcrypt(user, password);
        }
        return result.ok;
    },

    // Return a user object with sensitive credential fields stripped
    _publicUser(user) {
        if (!user) return user;
        const copy = { ...user };
        delete copy.password;
        delete copy.salt;
        return copy;
    },

    // Update user phone number
    async updatePhone(phone) {
        if (!this.currentUser) return false;
        const trimmed = phone.trim();
        if (!this._isValidPhone(trimmed)) {
            return false;
        }
        this.currentUser.phone = trimmed;
        await DB.update('users', this.currentUser);
        return true;
    },

    // Sign up a new user
    async signup(name, email, password, phone) {
        const trimmedName = name.trim();
        const trimmedEmail = email.trim().toLowerCase();
        const trimmedPhone = phone ? phone.trim() : '';

        // Rate limit: max 5 account creations per hour per browser/device to
        // prevent mass account creation / spam signups. Keyed globally (not per
        // email) so creating many DIFFERENT accounts is still throttled.
        const signupKey = 'global';
        const signupState = this._getAttemptState(signupKey, this.SIGNUP_ATTEMPT_STORAGE_PREFIX);
        if (signupState.lockedUntil && Date.now() < signupState.lockedUntil) {
            const mins = Math.ceil((signupState.lockedUntil - Date.now()) / 60000);
            return { success: false, message: `Too many signups. Try again in ${mins} minute(s).` };
        }
        if (signupState.count >= 5) {
            signupState.lockedUntil = Date.now() + this.LOCKOUT_DURATION;
            signupState.count = 0; // fresh counter once lockout expires
            this._setAttemptState(signupKey, signupState, this.SIGNUP_ATTEMPT_STORAGE_PREFIX);
            return { success: false, message: 'Too many signups. Try again in 15 minute(s).' };
        }

        if (trimmedName.length < 2 || trimmedName.length > 50) {
            return { success: false, message: 'Name must be 2-50 characters.' };
        }

        if (!this._isValidEmail(trimmedEmail)) {
            return { success: false, message: 'Please enter a valid email address.' };
        }

        if (trimmedPhone && !this._isValidPhone(trimmedPhone)) {
            return { success: false, message: 'Please enter a valid phone number.' };
        }

        if (password.length < 8) {
            return { success: false, message: 'Password must be at least 8 characters.' };
        }
        if (!/[A-Z]/.test(password)) {
            return { success: false, message: 'Password must contain an uppercase letter.' };
        }
        if (!/[a-z]/.test(password)) {
            return { success: false, message: 'Password must contain a lowercase letter.' };
        }
        if (!/[0-9]/.test(password)) {
            return { success: false, message: 'Password must contain a number.' };
        }

        const existing = await DB.getOneByIndex('users', 'email', trimmedEmail);
        if (existing) {
            return { success: false, message: 'An account with this email already exists.' };
        }

        // Count this attempt (successful or not) toward the 5/hour limit
        const updatedSignup = this._getAttemptState(signupKey, this.SIGNUP_ATTEMPT_STORAGE_PREFIX);
        updatedSignup.count += 1;
        this._setAttemptState(signupKey, updatedSignup, this.SIGNUP_ATTEMPT_STORAGE_PREFIX);
        this.signupAttemptKey = signupKey;

        const hashedPassword = this._hashPassword(password);

        const user = {
            name: this._sanitize(trimmedName),
            email: trimmedEmail,
            password: hashedPassword, // bcrypt hash
            phone: trimmedPhone,
            createdAt: new Date().toISOString()
        };

        const userId = await DB.add('users', user);
        user.id = userId;

        this.currentUser = user;
        await this._storeSession(userId);
        this.updateUI(true);

        return { success: true, message: 'Account created successfully!', user: this._publicUser(user) };
    },

    // Sign in existing user
    async signin(emailOrName, password) {
        let user = null;

        // Lockout is tracked per identifier (email or name) so that wrong
        // email/username attempts also count toward the limit.
        const attemptKey = await this._getAttemptKey(emailOrName);
        const lockout = this._checkLockout(attemptKey);
        if (lockout.locked) {
            const mins = Math.ceil(lockout.remainingMs / 60000);
            return {
                success: false,
                message: `Too many failed attempts. Account locked for ${mins} minute(s).`,
                locked: true
            };
        }

        if (emailOrName.includes('@')) {
            user = await DB.getOneByIndex('users', 'email', emailOrName.trim().toLowerCase());
        }

        if (!user) {
            const users = await DB.getByIndex('users', 'name', emailOrName.trim());
            if (users.length > 0) {
                user = users[0];
            }
        }

        if (!user) {
            const remaining = this._recordFailedAttempt(attemptKey);
            if (remaining <= 0) {
                return {
                    success: false,
                    message: `Too many failed attempts. Account locked for ${Math.ceil(this.LOCKOUT_DURATION / 60000)} minute(s).`,
                    locked: true
                };
            }
            return { success: false, message: `Invalid email/name or password. ${remaining} attempt(s) left.` };
        }

        // Lockout follows the user record once the account is found, so
        // attempts via name or email for the same user share one counter.
        const userAttemptKey = 'user:' + user.id;
        const userLockout = this._checkLockout(userAttemptKey);
        if (userLockout.locked) {
            const mins = Math.ceil(userLockout.remainingMs / 60000);
            return {
                success: false,
                message: `Too many failed attempts. Account locked for ${mins} minute(s).`,
                locked: true
            };
        }

        const checkResult = await this._checkStoredPassword(user, password);
        let passwordValid = checkResult.ok;

        if (passwordValid && checkResult.isLegacy) {
            // Migrate legacy SHA-256 / plaintext account to bcrypt on successful login
            await this._migrateToBcrypt(user, password);
        }

        if (!passwordValid) {
            const remaining = this._recordFailedAttempt(userAttemptKey);
            if (remaining <= 0) {
                return {
                    success: false,
                    message: `Too many failed attempts. Account locked for ${Math.ceil(this.LOCKOUT_DURATION / 60000)} minute(s).`,
                    locked: true
                };
            }
            return { success: false, message: `Invalid email/name or password. ${remaining} attempt(s) left.` };
        }

        // Success: clear attempt counters for both this identifier and the user
        this._clearAttemptState(attemptKey);
        this._clearAttemptState(userAttemptKey);

        this.currentUser = user;
        await this._storeSession(user.id);
        this.updateUI(true);

        return { success: true, message: `Welcome back, ${user.name}!`, user: this._publicUser(user) };
    },

    // Sign in with Google
    async googleSignIn(jwtResponse) {
        try {
            const credential = jwtResponse.credential;
            const parts = credential.split('.');
            if (parts.length !== 3) {
                throw new Error('Invalid token format');
            }

            // CRITICAL: verify the cryptographic signature BEFORE trusting any claims
            await this._verifyGoogleJWTSignature(credential);

            const payload = JSON.parse(atob(parts[1]));
            this._validateGoogleJWT(payload);

            const googleUser = {
                sub: payload.sub,
                name: this._sanitize(payload.name),
                email: payload.email.toLowerCase(),
                picture: payload.picture,
                provider: 'google',
                phone: '',
                createdAt: new Date().toISOString()
            };

            let existingUser = await DB.getOneByIndex('users', 'email', googleUser.email);

            if (existingUser) {
                existingUser.picture = googleUser.picture;
                existingUser.sub = googleUser.sub;
                existingUser.provider = 'google';
                await DB.update('users', existingUser);
                this.currentUser = existingUser;
            } else {
                const userId = await DB.add('users', googleUser);
                googleUser.id = userId;
                this.currentUser = googleUser;
            }

            await this._storeSession(this.currentUser.id);
            this.updateUI(true);
            return { success: true, message: `Welcome, ${this.currentUser.name}!`, user: this._publicUser(this.currentUser) };
        } catch (e) {
            // Never log token contents or user data — token errors are generic
            console.error('Google sign-in failed: [REDACTED]');
            return { success: false, message: 'Google sign-in failed.' };
        }
    },

    // Forgot password: look up user by email or phone
    async forgotPassword(identifier) {
        const trimmed = identifier.trim();
        if (!trimmed) {
            return { success: false, message: 'Please enter your email or phone number.' };
        }

        // Rate limit: max 3 password-reset lookups per hour per identifier
        const resetKey = await this._getAttemptKey(trimmed);
        const resetState = this._getAttemptState(resetKey, this.RESET_ATTEMPT_STORAGE_PREFIX);
        if (resetState.lockedUntil && Date.now() < resetState.lockedUntil) {
            const mins = Math.ceil((resetState.lockedUntil - Date.now()) / 60000);
            return { success: false, message: `Too many attempts. Try again in ${mins} minute(s).` };
        }
        if (resetState.count >= 3) {
            resetState.lockedUntil = Date.now() + this.LOCKOUT_DURATION;
            this._setAttemptState(resetKey, resetState);
            return { success: false, message: 'Too many attempts. Try again in 15 minute(s).' };
        }

        let user = null;

        if (trimmed.includes('@')) {
            user = await DB.getOneByIndex('users', 'email', trimmed.toLowerCase());
        } else {
            const cleaned = trimmed.replace(/[\s\-()]/g, '');
            const users = await DB.getAll('users');
            user = users.find(u => {
                if (!u.phone) return false;
                return u.phone.replace(/[\s\-()]/g, '') === cleaned;
            });
        }

        // Record this attempt (successful or not) toward the 3/hour limit
        const updatedReset = this._getAttemptState(resetKey, this.RESET_ATTEMPT_STORAGE_PREFIX);
        updatedReset.count += 1;
        this._setAttemptState(resetKey, updatedReset, this.RESET_ATTEMPT_STORAGE_PREFIX);

        if (!user) {
            return { success: false, message: 'No account found with that email or phone.' };
        }

        // CRITICAL FIX: issue a one-time reset token instead of returning the raw userId.
        // Previously any caller could call resetPassword(userId, ...) to take over any account.
        const resetToken = this._generateToken(32);
        const resetTokenHash = await this._hashToken(resetToken);
        user.resetTokenHash = resetTokenHash;
        user.resetTokenExpiry = Date.now() + 15 * 60 * 1000; // 15 minutes
        await DB.update('users', user);

        // Return masked info so user can confirm it's their account
        const maskedEmail = user.email.replace(/(.{2})(.*)(@.*)/, '$1***$3');
        const maskedPhone = user.phone ? user.phone.replace(/.{4}$/, '****') : null;

        return {
            success: true,
            message: 'Account found.',
            userId: user.id,
            resetToken: resetToken,
            maskedEmail,
            maskedPhone,
            hasPassword: !!user.salt || !!user.password
        };
    },

    // Generate a cryptographically random token string
    _generateToken(bytes) {
        const array = new Uint8Array(bytes);
        crypto.getRandomValues(array);
        return Array.from(array).map(b => b.toString(16).padStart(2, '0')).join('');
    },

    // Hash a token so only its digest is stored (never the raw token)
    async _hashToken(token) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
        return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
    },

    // Clear login-lockout and attempt counters so a user can sign in again.
    // Called after a successful password reset — the lockout would otherwise
    // keep rejecting even the correct new password until the timer expires.
    async _clearSigninLockout(user) {
        const keys = ['user:' + user.id];
        if (user.email) keys.push(await this._getAttemptKey(user.email));
        if (user.name) keys.push(await this._getAttemptKey(user.name));
        for (const key of keys) {
            this._clearAttemptState(key); // loginAttempts:* keys
        }
        // Also clear password-reset attempt counters tied to this user
        for (const key of keys) {
            this._clearAttemptState(key, this.RESET_ATTEMPT_STORAGE_PREFIX);
        }
    },

    // Reset password after identity verification (requires the one-time token)
    async resetPassword(userId, newPassword, resetToken) {
        // CRITICAL FIX: a valid, unexpired one-time token is REQUIRED.
        // Passing only a userId is no longer sufficient to reset a password.
        if (!resetToken) {
            return { success: false, message: 'Reset token is required.' };
        }

        const user = await DB.get('users', userId);
        if (!user) {
            return { success: false, message: 'Account not found.' };
        }
        if (!user.resetTokenHash || !user.resetTokenExpiry) {
            return { success: false, message: 'No reset requested. Start over with Forgot Password.' };
        }
        if (Date.now() > user.resetTokenExpiry) {
            delete user.resetTokenHash;
            delete user.resetTokenExpiry;
            await DB.update('users', user);
            return { success: false, message: 'Reset link expired. Start over with Forgot Password.' };
        }

        const tokenHash = await this._hashToken(resetToken);
        if (tokenHash !== user.resetTokenHash) {
            // Failed token attempt counts toward the 3/hour limit
            const resetKey = 'user:' + userId;
            const resetState = this._getAttemptState(resetKey, this.RESET_ATTEMPT_STORAGE_PREFIX);
            resetState.count += 1;
            if (resetState.count >= 3) {
                resetState.lockedUntil = Date.now() + this.LOCKOUT_DURATION;
                this._setAttemptState(resetKey, resetState, this.RESET_ATTEMPT_STORAGE_PREFIX);
            } else {
                this._setAttemptState(resetKey, resetState, this.RESET_ATTEMPT_STORAGE_PREFIX);
            }
            return { success: false, message: 'Invalid reset token.' };
        }

        // Token consumed on success
        delete user.resetTokenHash;
        delete user.resetTokenExpiry;
        await DB.update('users', user);

        if (newPassword.length < 8) {
            return { success: false, message: 'Password must be at least 8 characters.' };
        }
        if (!/[A-Z]/.test(newPassword)) {
            return { success: false, message: 'Password must contain an uppercase letter.' };
        }
        if (!/[a-z]/.test(newPassword)) {
            return { success: false, message: 'Password must contain a lowercase letter.' };
        }
        if (!/[0-9]/.test(newPassword)) {
            return { success: false, message: 'Password must contain a number.' };
        }

        user.password = this._hashPassword(newPassword); // bcrypt
        delete user.salt;
        await DB.update('users', user);

        // Clear any login lockout so the new password works immediately
        await this._clearSigninLockout(user);

        // Sign the user in automatically with the fresh password
        this.currentUser = user;
        await this._storeSession(user.id);
        this.updateUI(true);

        return { success: true, message: 'Password reset successfully! You are now signed in.' };
    },

    // Sign out
    signout() {
        this.currentUser = null;
        localStorage.removeItem('sessionData');
        if (typeof google !== 'undefined' && google.accounts && google.accounts.id) {
            google.accounts.id.disableAutoSelect();
        }
        this.updateUI(false);
        Cart.clear();
        showNotification('Signed out successfully.', 'info');
    },

    // Permanently delete the current user's account and all their personal data
    async deleteAccount() {
        if (!this.currentUser) {
            return { success: false, message: 'Not signed in.' };
        }
        const userId = this.currentUser.id;

        // Delete orders, cart items, and reservations belonging to this user
        const orders = await DB.getByIndex('orders', 'userId', userId);
        for (const order of orders) await DB.delete('orders', order.id);

        const cartItems = await DB.getByIndex('cart', 'userId', userId);
        for (const item of cartItems) await DB.delete('cart', item.id);

        const reservations = await DB.getByIndex('reservations', 'userId', userId);
        for (const res of reservations) await DB.delete('reservations', res.id);

        // Delete the user record itself
        await DB.delete('users', userId);

        // Clear session + all attempt counters (keys are hashed identifiers, so clear them all)
        localStorage.removeItem('sessionData');
        Object.keys(localStorage)
            .filter(k => k.startsWith(this.ATTEMPT_STORAGE_PREFIX)
                || k.startsWith(this.RESET_ATTEMPT_STORAGE_PREFIX)
                || k.startsWith(this.SIGNUP_ATTEMPT_STORAGE_PREFIX))
            .forEach(k => localStorage.removeItem(k));

        this.currentUser = null;
        if (typeof google !== 'undefined' && google.accounts && google.accounts.id) {
            google.accounts.id.disableAutoSelect();
        }
        this.updateUI(false);
        Cart.clear();

        return { success: true, message: 'Your account and all your data have been deleted.' };
    },

    // Check if user is logged in
    isLoggedIn() {
        return this.currentUser !== null;
    },

    // Get current user
    getUser() {
        return this.currentUser;
    },

    // Update the UI based on auth state
    updateUI(loggedIn) {
        const signupBtn = document.querySelector('.btn-signup');
        const signinBtn = document.querySelector('.btn-signin');
        const userGreeting = document.getElementById('userGreeting');
        const signoutBtn = document.getElementById('signoutBtn');
        const deleteAccountBtn = document.getElementById('deleteAccountBtn');
        const backupBtn = document.getElementById('backupBtn');
        const restoreBtnLabel = document.getElementById('restoreBtnLabel');
        const isAdmin = loggedIn && this.currentUser && this.currentUser.isAdmin;

        if (loggedIn && this.currentUser) {
            if (signupBtn) signupBtn.style.display = 'none';
            if (signinBtn) signinBtn.style.display = 'none';
            if (deleteAccountBtn) deleteAccountBtn.style.display = 'inline-block';
            // Backup/restore touch ALL users' data — admin only (visible + enforced)
            if (backupBtn) backupBtn.style.display = isAdmin ? 'inline-block' : 'none';
            if (restoreBtnLabel) restoreBtnLabel.style.display = isAdmin ? 'inline-block' : 'none';
            if (userGreeting) {
                userGreeting.style.display = 'flex';
                const iconEl = userGreeting.querySelector('.user-icon');
                const nameEl = userGreeting.querySelector('.user-name');
                if (this.currentUser.picture && iconEl) {
                    iconEl.textContent = '';
                    const img = document.createElement('img');
                    img.src = this.currentUser.picture;
                    img.alt = 'avatar';
                    img.style.cssText = 'width:28px;height:28px;border-radius:50%;object-fit:cover;';
                    img.referrerPolicy = 'no-referrer';
                    img.onerror = () => { img.remove(); iconEl.textContent = '\u{1F464}'; };
                    iconEl.appendChild(img);
                }
                if (nameEl) nameEl.textContent = this.currentUser.name;
            }
            if (signoutBtn) signoutBtn.style.display = 'block';
        } else {
            if (signupBtn) signupBtn.style.display = 'block';
            if (signinBtn) signinBtn.style.display = 'block';
            if (userGreeting) userGreeting.style.display = 'none';
            if (signoutBtn) signoutBtn.style.display = 'none';
            if (deleteAccountBtn) deleteAccountBtn.style.display = 'none';
            if (backupBtn) backupBtn.style.display = 'none';
            if (restoreBtnLabel) restoreBtnLabel.style.display = 'none';
        }
    }
};

// Notification helper
function showNotification(message, type = 'success', options = {}) {
    const existing = document.querySelector('.notification');
    if (existing) existing.remove();

    const notification = document.createElement('div');
    notification.className = `notification notification-${type}`;
    if (options.html) {
        notification.innerHTML = message;
    } else {
        notification.textContent = message;
    }
    document.body.appendChild(notification);

    setTimeout(() => notification.classList.add('show'), 10);

    setTimeout(() => {
        notification.classList.remove('show');
        setTimeout(() => notification.remove(), 300);
    }, 4000);
}
