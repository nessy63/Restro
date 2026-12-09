// Cart (server-backed). The server owns prices and quantities.
const Cart = {
    items: [],

    async init() {
        if (Auth.isLoggedIn()) {
            await this.loadFromServer();
        } else {
            this.items = [];
        }
        this.updateUI();
    },

    async loadFromServer() {
        if (!Auth.isLoggedIn()) { this.items = []; return; }
        try {
            const { data } = await Api.get('/api/cart');
            this.items = (data && data.items) ? data.items : [];
        } catch (e) {
            this.items = [];
        }
    },

    async addItem(menuItem) {
        if (!Auth.isLoggedIn()) {
            showNotification('Please sign in to add items to cart.', 'warning');
            openSigninModal();
            return;
        }
        const { data } = await Api.post('/api/cart/items', { itemId: menuItem.id, delta: 1 });
        if (!data.success) {
            showNotification(data.message || 'Could not add item.', 'error');
            return;
        }
        await this.loadFromServer();
        this.updateUI();
        showNotification(
            menuItem.name + ' added to cart!',
            'success',
            {
                action: {
                    label: '\u{1F6D2} View Cart',
                    onClick: () => {
                        document.getElementById('cartModal').style.display = 'flex';
                        Cart.updateUI();
                    }
                }
            }
        );
    },

    async removeItem(cartId) {
        await Api.del('/api/cart/items/' + encodeURIComponent(cartId));
        await this.loadFromServer();
        this.updateUI();
    },

    async updateQuantity(cartId, newQty) {
        const { data } = await Api.put('/api/cart/items/' + encodeURIComponent(cartId), { quantity: newQty });
        if (!data.success && data.message) showNotification(data.message, 'error');
        await this.loadFromServer();
        this.updateUI();
    },

    async clear() {
        if (Auth.isLoggedIn()) {
            try { await Api.del('/api/cart'); } catch (e) { /* ignore */ }
        }
        this.items = [];
        this.updateUI();
    },

    clearLocal() {
        this.items = [];
        this.updateUI();
    },

    getTotal() {
        return this.items.reduce((sum, item) => sum + (Number(item.price) * item.quantity), 0);
    },

    getItemCount() {
        return this.items.reduce((sum, item) => sum + item.quantity, 0);
    },

    updateUI() {
        const cartCount = document.getElementById('cartCount');
        const cartItemsList = document.getElementById('cartItemsList');
        const cartTotal = document.getElementById('cartTotal');
        const cartBadge = document.querySelector('.cart-badge');

        const count = this.getItemCount();
        if (cartCount) cartCount.textContent = count;
        if (cartBadge) {
            cartBadge.textContent = count;
            cartBadge.style.display = count > 0 ? 'flex' : 'none';
        }

        if (cartItemsList) {
            if (this.items.length === 0) {
                cartItemsList.innerHTML = '<p class="empty-cart">Your cart is empty</p>';
            } else {
                cartItemsList.innerHTML = this.items.map(item => `
                    <div class="cart-item">
                        <div class="cart-item-info">
                            <span class="cart-item-name">${Security.escapeHTML(item.name)}</span>
                            <span class="cart-item-price">$${(Number(item.price) * item.quantity).toFixed(2)}</span>
                        </div>
                        <div class="cart-item-controls">
                            <button class="qty-btn" data-action="decrement" data-id="${item.id}">-</button>
                            <span class="qty-display">${item.quantity}</span>
                            <button class="qty-btn" data-action="increment" data-id="${item.id}">+</button>
                            <button class="remove-btn" data-action="remove" data-id="${item.id}">x</button>
                        </div>
                    </div>
                `).join('');

                cartItemsList.querySelectorAll('[data-action]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const id = parseInt(btn.dataset.id, 10);
                        const action = btn.dataset.action;
                        const current = Cart.items.find(i => i.id === id);
                        if (!current) return;
                        if (action === 'decrement') Cart.updateQuantity(id, current.quantity - 1);
                        else if (action === 'increment') Cart.updateQuantity(id, current.quantity + 1);
                        else if (action === 'remove') Cart.removeItem(id);
                    });
                });
            }
        }

        if (cartTotal) cartTotal.textContent = `$${this.getTotal().toFixed(2)}`;
    }
};
