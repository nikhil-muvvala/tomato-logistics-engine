import crypto from 'node:crypto';
import 'dotenv/config';

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || 'whsec_aiopen_r2_test';

async function request(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  return res.json();
}

function signWebhook(body) {
  const raw = JSON.stringify(body);
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${raw}`).digest('hex');
  return { raw, signature: `t=${t},v1=${v1}` };
}

async function main() {
  console.log('Seeding 100 riders, 10 restaurants, 50 customers...');
  const actors = await request('/api/eval/actors', {
    method: 'POST',
    body: JSON.stringify({
      riders: 100,
      restaurants: 10,
      customers: 50,
      near: { lat: 12.9716, lng: 77.5946 },
      rider_capacity: 2,
    }),
  });

  // Start rider movement pings & offer acceptance
  const pingInterval = setInterval(async () => {
    await Promise.all(
      actors.riders.map(async (r) => {
        await request(`/api/riders/${r.id}/location`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${r.token}` },
          body: JSON.stringify({
            lat: 12.9716 + (Math.random() - 0.5) * 0.02,
            lng: 77.5946 + (Math.random() - 0.5) * 0.02,
          }),
        });
        const { offers } = await request(`/api/riders/${r.id}/offers`, {
          headers: { Authorization: `Bearer ${r.token}` },
        });
        for (const offer of offers || []) {
          await request(`/api/riders/${r.id}/offers/${offer.offer_id}/accept`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${r.token}` },
          });
        }
      })
    );
  }, 5000);

  console.log('Creating 200 orders...');
  for (let i = 0; i < 200; i++) {
    const customer = actors.customers[i % actors.customers.length];
    const restaurant = actors.restaurants[i % actors.restaurants.length];

    const order = await request('/api/orders', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${customer.token}`,
        'Idempotency-Key': `sim-${Date.now()}-${i}`,
      },
      body: JSON.stringify({
        restaurant_id: restaurant.id,
        items: [{ name: 'Margherita Pizza', qty: 1, price: 299 }],
        delivery_lat: 12.9716 + (Math.random() - 0.5) * 0.02,
        delivery_lng: 77.5946 + (Math.random() - 0.5) * 0.02,
      }),
    });

    const webhookBody = {
      id: `evt_sim_${i}_${Date.now()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    };
    const { raw, signature } = signWebhook(webhookBody);

    await fetch(`${BASE_URL}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Signature': signature },
      body: raw,
    });

    await request(`/api/orders/${order.id}/status`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${restaurant.token}` },
      body: JSON.stringify({ status: 'ACCEPTED' }),
    });

    await request(`/api/orders/${order.id}/status`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${restaurant.token}` },
      body: JSON.stringify({ status: 'READY' }),
    });
  }

  console.log('200 orders created and marked READY. Riders are pinging. Press Ctrl+C to stop.');
  setTimeout(() => {
    clearInterval(pingInterval);
    console.log('Simulation complete.');
    process.exit(0);
  }, 15000);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
