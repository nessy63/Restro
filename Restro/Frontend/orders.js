// Orders module - handles order placement with geolocation
const Orders = {
    // Flat $1 delivery charge applied to every order (both payment methods)
    DELIVERY_CHARGE: 1,

    async placeOrder() {
        if (!Auth.isLoggedIn()) {
            showNotification('Please sign in to place an order.', 'warning');
            return;
        }

        if (Cart.items.length === 0) {
            showNotification('Your cart is empty!', 'warning');
            return;
        }

        // Show confirmation modal with phone + password fields
        this.showOrderConfirmModal();
    },

    showOrderConfirmModal() {
        const modal = document.getElementById('orderCheckoutModal');
        const phoneInput = document.getElementById('checkoutPhone');
        const passwordInput = document.getElementById('checkoutPassword');
        const savedPhone = Auth.getUser().phone || '';

        if (phoneInput) phoneInput.value = savedPhone;
        if (passwordInput) passwordInput.value = '';

        // Reset to the default payment method (eSewa) each time the modal opens
        const defaultPayment = document.querySelector('input[name="paymentMethod"][value="esewa"]');
        if (defaultPayment) defaultPayment.checked = true;

        // Refresh the order summary (subtotal + delivery charge + total)
        const subtotal = Cart.getTotal();
        const subtotalEl = document.getElementById('checkoutSubtotal');
        const deliveryEl = document.getElementById('checkoutDeliveryCharge');
        const totalEl = document.getElementById('checkoutTotal');
        if (subtotalEl) subtotalEl.textContent = '$' + subtotal.toFixed(2);
        if (deliveryEl) deliveryEl.textContent = '$' + this.DELIVERY_CHARGE.toFixed(2);
        if (totalEl) totalEl.textContent = '$' + (subtotal + this.DELIVERY_CHARGE).toFixed(2);

        if (modal) modal.style.display = 'flex';
    },

    async confirmOrder() {
        const phone = document.getElementById('checkoutPhone').value.trim();
        const password = document.getElementById('checkoutPassword').value;
        const modal = document.getElementById('orderCheckoutModal');

        // Validate phone
        if (!phone) {
            showNotification('Phone number is required to place an order.', 'error');
            return;
        }

        if (!/^\+?[\d\s\-()]{7,15}$/.test(phone)) {
            showNotification('Please enter a valid phone number.', 'error');
            return;
        }

        // Verify password
        if (!password) {
            showNotification('Please enter your password to confirm the order.', 'error');
            return;
        }

        const valid = await Auth.verifyPassword(password);
        if (!valid) {
            showNotification('Incorrect password. Please try again.', 'error');
            return;
        }

        // Read the selected payment method (eSewa or Cash on Delivery)
        const form = document.getElementById('checkoutForm');
        const paymentInput = form ? form.querySelector('input[name="paymentMethod"]:checked') : null;
        const paymentMethod = paymentInput ? paymentInput.value : 'cod';

        // Save phone to user profile
        await Auth.updatePhone(phone);

        // Close confirmation modal
        if (modal) modal.style.display = 'none';

        // Proceed with placing the order
        showNotification('Getting your location...', 'info');

        try {
            const position = await this.getLocation();
            const { latitude, longitude } = position.coords;
            const address = await this.reverseGeocode(latitude, longitude);

            // CRITICAL FIX: never trust client-editable cart prices/quantities.
            // Recompute each line from the trusted menu (MENU_ITEMS) and clamp
            // quantity to a sane range so totals cannot be manipulated to $0/
            // negative amounts. Prices are server-defined constants in app.js.
            const MAX_QTY_PER_ITEM = 20;
            const trustedItems = Cart.items.map(item => {
                const menuItem = (typeof MENU_ITEMS !== 'undefined' ? MENU_ITEMS : [])
                    .find(m => m.id === item.itemId);
                const price = menuItem ? menuItem.price : 0;
                const quantity = Math.min(Math.max(1, Math.floor(item.quantity || 0)), MAX_QTY_PER_ITEM);
                return {
                    itemId: item.itemId,
                    name: menuItem ? menuItem.name : (item.name || 'Unknown'),
                    price: price,
                    quantity: quantity,
                    subtotal: price * quantity
                };
            }).filter(i => i.price > 0 && i.quantity > 0);

            if (trustedItems.length === 0) {
                showNotification('Your cart is empty or contains invalid items.', 'error');
                return;
            }

            const subtotal = trustedItems.reduce((sum, i) => sum + i.subtotal, 0);

            const order = {
                userId: Auth.getUser().id,
                userName: Auth.getUser().name,
                userEmail: Auth.getUser().email,
                userPhone: phone,
                items: trustedItems,
                subtotal: subtotal,
                deliveryCharge: this.DELIVERY_CHARGE,
                total: subtotal + this.DELIVERY_CHARGE,
                paymentMethod: paymentMethod, // 'esewa' | 'cod'
                location: {
                    latitude: latitude,
                    longitude: longitude,
                    address: address
                },
                status: 'placed',
                statusUpdatedAt: new Date().toISOString(),
                date: new Date().toISOString()
            };

            const orderId = await DB.add('orders', order);
            order.id = orderId;

            await DB.clearStore('cart');
            Cart.items = [];
            Cart.updateUI();

            const cartModal = document.getElementById('cartModal');
            if (cartModal) cartModal.style.display = 'none';

            this.showOrderConfirmation(order);

            return order;
        } catch (error) {
            // Log without any user data (no PII, no coordinates)
            console.error('Order failed: [REDACTED]');
            showNotification('Could not get your location. Please allow location access and try again.', 'error');
        }
    },

    getLocation() {
        return new Promise((resolve, reject) => {
            if (!navigator.geolocation) {
                reject(new Error('Geolocation not supported'));
                return;
            }

            navigator.geolocation.getCurrentPosition(
                resolve,
                reject,
                {
                    enableHighAccuracy: true,
                    timeout: 10000,
                    maximumAge: 0
                }
            );
        });
    },

    async reverseGeocode(lat, lon) {
        try {
            const response = await fetch(
                `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}`,
                { headers: { 'Accept': 'application/json' } }
            );
            const data = await response.json();
            return data.display_name || `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
        } catch (e) {
            return `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
        }
    },

    // Human-readable label for a stored payment method ('esewa' | 'cod')
    paymentLabel(method) {
        if (method === 'esewa') return 'eSewa';
        if (method === 'cod') return 'Cash on Delivery';
        return 'N/A';
    },

    async getUserOrders() {
        if (!Auth.isLoggedIn()) return [];
        return await DB.getByIndex('orders', 'userId', Auth.getUser().id);
    },

    showOrderConfirmation(order) {
        const modal = document.getElementById('orderConfirmModal');
        const details = document.getElementById('orderDetails');

        if (details) {
            details.innerHTML = `
                <div class="order-confirm-info">
                    <h3>Order #${order.id}</h3>
                    <p><strong>Status:</strong> <span class="status-badge status-${Security.escapeHTML(order.status)}">${Security.escapeHTML(order.status.toUpperCase())}</span></p>
                    <p><strong>Total:</strong> $${order.total.toFixed(2)}</p>
                    <p><strong>Payment:</strong> ${Security.escapeHTML(this.paymentLabel(order.paymentMethod))}</p>
                    <p><strong>Delivery Charge:</strong> $${(order.deliveryCharge || 0).toFixed(2)}</p>
                    <p><strong>Phone:</strong> ${Security.escapeHTML(order.userPhone)}</p>
                    <p><strong>Delivery Location:</strong></p>
                    <p class="location-text">${Security.escapeHTML(order.location.address)}</p>
                    <p><strong>Coordinates:</strong> ${order.location.latitude.toFixed(6)}, ${order.location.longitude.toFixed(6)}</p>
                    <hr>
                    <p><strong>Items Ordered:</strong></p>
                    <ul class="order-items-list">
                        ${order.items.map(item => `<li>${Security.escapeHTML(item.name)} x${item.quantity} - $${item.subtotal.toFixed(2)}</li>`).join('')}
                    </ul>
                </div>
            `;
        }

        if (modal) modal.style.display = 'flex';
    },

    async showOrderHistory() {
        const orders = await this.getUserOrders();
        const modal = document.getElementById('orderHistoryModal');
        const list = document.getElementById('orderHistoryList');

        if (list) {
            if (orders.length === 0) {
                list.innerHTML = '<p class="empty-cart">No orders yet.</p>';
            } else {
                list.innerHTML = orders.sort((a, b) => new Date(b.date) - new Date(a.date)).map(order => `
                    <div class="order-history-item">
                        <div class="order-history-header">
                            <span>Order #${order.id}</span>
                            <span class="status-badge status-${Security.escapeHTML(order.status)}">${Security.escapeHTML(order.status.toUpperCase())}</span>
                        </div>
                        <p class="order-date">${new Date(order.date).toLocaleString()}</p>
                        <p class="order-total">Total: $${order.total.toFixed(2)}</p>
                        <p class="order-location">Payment: ${Security.escapeHTML(this.paymentLabel(order.paymentMethod))}</p>
                        <p class="order-location">Phone: ${Security.escapeHTML(order.userPhone || 'N/A')}</p>
                        <p class="order-location">${Security.escapeHTML(order.location.address.substring(0, 60))}...</p>
                    </div>
                `).join('');
            }
        }

        if (modal) modal.style.display = 'flex';
    }
};
