// IndexedDB wrapper for Delicious Restaurant
const DB_NAME = 'DeliciousRestaurantDB';
const DB_VERSION = 2;

const DB = {
    db: null,

    async init() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);

            request.onupgradeneeded = (e) => {
                const db = e.target.result;

                // Users store
                if (!db.objectStoreNames.contains('users')) {
                    const userStore = db.createObjectStore('users', { keyPath: 'id', autoIncrement: true });
                    userStore.createIndex('email', 'email', { unique: true });
                    userStore.createIndex('name', 'name', { unique: false });
                }

                // Orders store
                if (!db.objectStoreNames.contains('orders')) {
                    const orderStore = db.createObjectStore('orders', { keyPath: 'id', autoIncrement: true });
                    orderStore.createIndex('userId', 'userId', { unique: false });
                    orderStore.createIndex('date', 'date', { unique: false });
                }

                // Cart store (per-user temporary cart)
                if (!db.objectStoreNames.contains('cart')) {
                    const cartStore = db.createObjectStore('cart', { keyPath: 'id', autoIncrement: true });
                    cartStore.createIndex('userId', 'userId', { unique: false });
                    cartStore.createIndex('itemId', 'itemId', { unique: false });
                }

                // Reservations store
                if (!db.objectStoreNames.contains('reservations')) {
                    const resStore = db.createObjectStore('reservations', { keyPath: 'id', autoIncrement: true });
                    resStore.createIndex('tableId', 'tableId', { unique: false });
                    resStore.createIndex('userId', 'userId', { unique: false });
                    resStore.createIndex('status', 'status', { unique: false });
                }
            };

            request.onsuccess = (e) => {
                this.db = e.target.result;
                resolve(this.db);
            };

            request.onerror = () => {
                // Generic — never expose internal error codes to callers
                reject('Database could not be opened.');
            };
        });
    },

    // Generic CRUD helpers
    async add(storeName, data) {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(storeName, 'readwrite');
            const store = tx.objectStore(storeName);
            const request = store.add(data);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    },

    async get(storeName, key) {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(storeName, 'readonly');
            const store = tx.objectStore(storeName);
            const request = store.get(key);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    },

    async getAll(storeName) {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(storeName, 'readonly');
            const store = tx.objectStore(storeName);
            const request = store.getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    },

    async getByIndex(storeName, indexName, value) {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(storeName, 'readonly');
            const store = tx.objectStore(storeName);
            const index = store.index(indexName);
            const request = index.getAll(value);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    },

    async getOneByIndex(storeName, indexName, value) {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(storeName, 'readonly');
            const store = tx.objectStore(storeName);
            const index = store.index(indexName);
            const request = index.get(value);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    },

    async update(storeName, data) {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(storeName, 'readwrite');
            const store = tx.objectStore(storeName);
            const request = store.put(data);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    },

    async delete(storeName, key) {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(storeName, 'readwrite');
            const store = tx.objectStore(storeName);
            const request = store.delete(key);
            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
        });
    },

    async clearStore(storeName) {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(storeName, 'readwrite');
            const store = tx.objectStore(storeName);
            const request = store.clear();
            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
        });
    },

    // Export all data as JSON backup
    // Security: password hashes and salts are NEVER exported. Restored accounts
    // are marked passwordResetRequired so the user resets via Forgot Password.
    async exportBackup() {
        const stores = ['users', 'orders', 'cart', 'reservations'];
        const backup = { version: DB_VERSION, exportedAt: new Date().toISOString(), data: {} };

        for (const storeName of stores) {
            let items = await this.getAll(storeName);
            if (storeName === 'users') {
                items = items.map(u => {
                    const { password, salt, ...safe } = u;
                    return { ...safe, passwordResetRequired: true };
                });
            }
            backup.data[storeName] = items;
        }

        return backup;
    },

    // Import data from JSON backup
    async importBackup(backup) {
        if (!backup || !backup.data || typeof backup.data !== 'object') {
            throw new Error('Invalid backup file.');
        }

        const stores = ['users', 'orders', 'cart', 'reservations'];
        let imported = { users: 0, orders: 0, cart: 0, reservations: 0 };

        for (const storeName of stores) {
            const items = backup.data[storeName];
            if (!items || !Array.isArray(items)) continue;

            // Clear existing data in this store
            await this.clearStore(storeName);

            // Re-insert all items
            for (const raw of items) {
                if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
                const data = { ...raw };

                // Never trust credential material from a backup file. Force every
                // imported user to reset their password (same as export does).
                if (storeName === 'users') {
                    delete data.password;
                    delete data.salt;
                    delete data.sessionTokenHash;
                    delete data.resetTokenHash;
                    delete data.resetTokenExpiry;
                    // Preserve explicit admin flag only when it's a boolean true;
                    // never let a backup inject arbitrary privilege-like fields.
                    data.isAdmin = data.isAdmin === true;
                    data.passwordResetRequired = true;
                }

                try {
                    await this.add(storeName, data);
                    imported[storeName]++;
                } catch (e) {
                    // Skip malformed/duplicate records but keep importing the rest
                    console.warn('Skipped invalid record during restore.');
                }
            }
        }

        return imported;
    },

    // Count records in each store
    async getStats() {
        const stores = ['users', 'orders', 'cart', 'reservations'];
        const stats = {};

        for (const storeName of stores) {
            const items = await this.getAll(storeName);
            stats[storeName] = items.length;
        }

        return stats;
    }
};
