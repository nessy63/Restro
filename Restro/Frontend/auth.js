// Authentication (server-backed). Sessions are HttpOnly cookies on the server;
// the browser stores no tokens, hashes, or passwords.
const Auth = {
    currentUser: null,
    googleClientId: null,

    async init() {
        try {
            const { data } = await Api.get('/api/auth/me');
            this.googleClientId = data.googleClientId || null;
            if (data.googleClientId) window.CONFIG = { ...(window.CONFIG || {}), GOOGLE_CLIENT_ID: data.googleClientId };
            if (data.user) {
                this.currentUser = data.user;
                this.updateUI(true);
                return;
            }
        } catch (e) { /* server unreachable */ }
        this.currentUser = null;
        this.updateUI(false);
    },

    async signup(name, email, password, phone) {
        const { data } = await Api.post('/api/auth/signup', {
            name: (name || '').trim(),
            email: (email || '').trim().toLowerCase(),
            password: password || '',
            phone: phone ? phone.trim() : '',
        });
        if (data.success && data.user) {
            this.currentUser = data.user;
            this.updateUI(true);
        }
        return data;
    },

    async signin(emailOrName, password) {
        const { data } = await Api.post('/api/auth/signin', {
            emailOrName: (emailOrName || '').trim(),
            password: password || '',
        });
        if (data.success && data.user) {
            this.currentUser = data.user;
            this.updateUI(true);
        }
        return data;
    },

    async googleSignIn(jwtResponse) {
        const { data } = await Api.post('/api/auth/google', { credential: jwtResponse && jwtResponse.credential });
        if (data.success && data.user) {
            this.currentUser = data.user;
            this.updateUI(true);
            return { success: true, message: data.message || `Welcome, ${data.user.name}!`, user: data.user };
        }
        return { success: false, message: data.message || 'Google sign-in failed.' };
    },

    async forgotPassword(identifier) {
        const { data } = await Api.post('/api/auth/forgot-password', { identifier: (identifier || '').trim() });
        return data;
    },

    async resetPassword(userId, newPassword, resetToken) {
        const { data } = await Api.post('/api/auth/reset-password', { userId, resetToken, newPassword });
        if (data.success && data.user) {
            this.currentUser = data.user;
            this.updateUI(true);
        }
        return data;
    },

    async updatePhone(phone) {
        if (!this.currentUser) return false;
        const { data } = await Api.put('/api/auth/phone', { phone: (phone || '').trim() });
        if (data.success && data.user) this.currentUser = data.user;
        return !!data.success;
    },

    async deleteAccount() {
        if (!this.currentUser) return { success: false, message: 'Not signed in.' };
        const { data } = await Api.del('/api/auth/account');
        if (data.success) {
            this.currentUser = null;
            this.updateUI(false);
            if (typeof Cart !== 'undefined') Cart.clearLocal();
        }
        return data;
    },

    async signout() {
        try { await Api.post('/api/auth/logout', {}); } catch (e) { /* ignore */ }
        this.currentUser = null;
        if (typeof google !== 'undefined' && google.accounts && google.accounts.id) {
            google.accounts.id.disableAutoSelect();
        }
        this.updateUI(false);
        if (typeof Cart !== 'undefined') Cart.clearLocal();
        showNotification('Signed out successfully.', 'info');
    },

    isLoggedIn() { return this.currentUser !== null; },
    getUser() { return this.currentUser; },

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
            // Backup/restore from the main site are retired (admin panel uses server API).
            if (backupBtn) backupBtn.style.display = 'none';
            if (restoreBtnLabel) restoreBtnLabel.style.display = 'none';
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

// Notification helper (plain text only; safe action button via callback)
function showNotification(message, type = 'success', options = {}) {
    const existing = document.querySelector('.notification');
    if (existing) existing.remove();

    const notification = document.createElement('div');
    notification.className = `notification notification-${type}`;
    notification.textContent = String(message);

    if (options.action && typeof options.action.label === 'string' && typeof options.action.onClick === 'function') {
        const btn = document.createElement('button');
        btn.className = 'notification-cart-btn';
        btn.type = 'button';
        btn.textContent = options.action.label;
        btn.addEventListener('click', () => {
            try { options.action.onClick(); } finally { notification.remove(); }
        });
        notification.appendChild(btn);
    }

    document.body.appendChild(notification);

    setTimeout(() => notification.classList.add('show'), 10);
    setTimeout(() => {
        notification.classList.remove('show');
        setTimeout(() => notification.remove(), 300);
    }, 4000);
}
