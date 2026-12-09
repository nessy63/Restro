// Orders (server-backed). Prices/totals are computed on the server.
const Orders = {
    DELIVERY_CHARGE: 1,

    async placeOrder() {
        if (!Auth.isLoggedIn()) { showNotification('Please sign in to place an order.', 'warning'); return; }
        if (Cart.items.length === 0) { showNotification('Your cart is empty!', 'warning'); return; }
        this.showOrderConfirmModal();
    },

    showOrderConfirmModal() {
        const modal = document.getElementById('orderCheckoutModal');
        const phoneInput = document.getElementById('checkoutPhone');
        const savedPhone = (Auth.getUser() && Auth.getUser().phone) || '';
        if (phoneInput) phoneInput.value = savedPhone;
        const defaultPayment = document.querySelector('input[name="paymentMethod"][value="cod"]');
        if (defaultPayment) defaultPayment.checked = true;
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
        const phone = (document.getElementById('checkoutPhone').value || '').trim();
        const modal = document.getElementById('orderCheckoutModal');
        if (!phone) { showNotification('Phone number is required to place an order.', 'error'); return; }
        if (!/^\+?[\d\s\-()]{7,15}$/.test(phone)) { showNotification('Please enter a valid phone number.', 'error'); return; }
        const form = document.getElementById('checkoutForm');
        const paymentInput = form ? form.querySelector('input[name="paymentMethod"]:checked') : null;
        const paymentMethod = paymentInput ? paymentInput.value : 'cod';

        showNotification('Getting your location...', 'info');
        try {
            const position = await this.getLocation();
            const { latitude, longitude } = position.coords;
            const address = await this.reverseGeocode(latitude, longitude);

            const { data } = await Api.post('/api/orders', {
                phone,
                paymentMethod,
                location: { latitude, longitude, address },
            });
            if (!data.success) {
                showNotification(data.message || 'Could not place order.', 'error');
                return;
            }

            // For eSewa: redirect browser to eSewa payment form
            if (data.requiresPayment && data.esewa && data.esewa.formUrl) {
                if (modal) modal.style.display = 'none';
                this._submitEsewaForm(data.esewa.formUrl, data.esewa.fields);
                return;
            }

            // COD: order placed
            if (modal) modal.style.display = 'none';
            await Cart.loadFromServer();
            Cart.updateUI();
            const cartModal = document.getElementById('cartModal');
            if (cartModal) cartModal.style.display = 'none';
            if (data.order) this.showOrderConfirmation(data.order);
            showNotification(data.message || 'Order placed!', 'success');
            return data.order;
        } catch (error) {
            console.error('Order failed: [REDACTED]');
            showNotification('Could not place order. Please allow location access and try again.', 'error');
        }
    },

    _submitEsewaForm(url, fields) {
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = url;
        Object.entries(fields || {}).forEach(([k, v]) => {
            const input = document.createElement('input');
            input.type = 'hidden';
            input.name = k;
            input.value = String(v);
            form.appendChild(input);
        });
        document.body.appendChild(form);
        form.submit();
    },

    getLocation() {
        return new Promise((resolve, reject) => {
            if (!navigator.geolocation) { reject(new Error('Geolocation not supported')); return; }
            navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
        });
    },

    async reverseGeocode(lat, lon) {
        try {
            const response = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}`, { headers: { 'Accept': 'application/json' } });
            const data = await response.json();
            return data.display_name || `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
        } catch (e) {
            return `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
        }
    },

    paymentLabel(method) {
        if (method === 'esewa') return 'eSewa';
        if (method === 'cod') return 'Cash on Delivery';
        return 'N/A';
    },

    async getUserOrders() {
        if (!Auth.isLoggedIn()) return [];
        const { data } = await Api.get('/api/orders/mine');
        return (data && data.orders) ? data.orders : [];
    },

    showOrderConfirmation(order) {
        const modal = document.getElementById('orderConfirmModal');
        const details = document.getElementById('orderDetails');
        if (details) {
            details.innerHTML = `
                <div class="order-confirm-info">
                    <h3>Order #${order.id}</h3>
                    <p><strong>Status:</strong> <span class="status-badge status-${Security.escapeHTML(String(order.status))}">${Security.escapeHTML(String(order.status).toUpperCase())}</span></p>
                    <p><strong>Total:</strong> $${Number(order.total).toFixed(2)}</p>
                    <p><strong>Payment:</strong> ${Security.escapeHTML(this.paymentLabel(order.paymentMethod))}</p>
                    <p><strong>Delivery Charge:</strong> $${Number(order.deliveryCharge || 0).toFixed(2)}</p>
                    <p><strong>Phone:</strong> ${Security.escapeHTML(String(order.userPhone || ''))}</p>
                    <p><strong>Delivery Location:</strong></p>
                    <p class="location-text">${Security.escapeHTML(String((order.location && order.location.address) || ''))}</p>
                    <hr>
                    <p><strong>Items Ordered:</strong></p>
                    <ul class="order-items-list">
                        ${(order.items || []).map(item => `<li>${Security.escapeHTML(String(item.name))} x${item.quantity} - $${Number(item.subtotal).toFixed(2)}</li>`).join('')}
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
                            <span class="status-badge status-${Security.escapeHTML(String(order.status))}">${Security.escapeHTML(String(order.status).toUpperCase())}</span>
                        </div>
                        <p class="order-date">${new Date(order.date).toLocaleString()}</p>
                        <p class="order-total">Total: $${Number(order.total).toFixed(2)}</p>
                        <p class="order-location">Payment: ${Security.escapeHTML(this.paymentLabel(order.paymentMethod))}${order.paymentStatus ? ' (' + Security.escapeHTML(String(order.paymentStatus)) + ')' : ''}</p>
                        <p class="order-location">Phone: ${Security.escapeHTML(String(order.userPhone || 'N/A'))}</p>
                        <p class="order-location">${Security.escapeHTML(String((order.location && order.location.address) || '').substring(0, 60))}...</p>
                    </div>
                `).join('');
            }
        }
        if (modal) modal.style.display = 'flex';
    }
};
