import {
  pgTable,
  uuid,
  text,
  integer,
  doublePrecision,
  boolean,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull(), // customer | restaurant | rider | admin
  name: text('name').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const restaurants = pgTable('restaurants', {
  id: uuid('id').defaultRandom().primaryKey(),
  ownerId: uuid('owner_id').references(() => users.id).notNull(),
  name: text('name').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const riders = pgTable('riders', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').references(() => users.id).notNull().unique(),
  capacity: integer('capacity').default(2).notNull(),
  activeOrdersCount: integer('active_orders_count').default(0).notNull(),
  isOnline: boolean('is_online').default(false).notNull(),
  lastPingAt: timestamp('last_ping_at'),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerId: uuid('customer_id').references(() => users.id).notNull(),
    restaurantId: uuid('restaurant_id').references(() => restaurants.id).notNull(),
    riderId: uuid('rider_id').references(() => riders.id),
    status: text('status').default('PLACED').notNull(), // PLACED | ACCEPTED | READY | PICKED_UP | DELIVERED | CANCELLED
    total: integer('total').notNull(), // in smallest currency unit (e.g. paise/cents) or integer amount
    items: jsonb('items').notNull(),
    deliveryLat: doublePrecision('delivery_lat').notNull(),
    deliveryLng: doublePrecision('delivery_lng').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    paymentStatus: text('payment_status').default('PENDING').notNull(), // PENDING | SUCCEEDED | FAILED
    delayReason: text('delay_reason'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
    readyAt: timestamp('ready_at'),
    pickedUpAt: timestamp('picked_up_at'),
    deliveredAt: timestamp('delivered_at'),
  },
  (table) => [
    uniqueIndex('orders_customer_idempotency_idx').on(table.customerId, table.idempotencyKey),
    index('orders_status_idx').on(table.status),
    index('orders_rider_idx').on(table.riderId),
  ]
);

export const dispatchOffers = pgTable(
  'dispatch_offers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id').references(() => orders.id).notNull(),
    riderId: uuid('rider_id').references(() => riders.id).notNull(),
    status: text('status').default('PENDING').notNull(), // PENDING | ACCEPTED | EXPIRED | REJECTED
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('dispatch_offers_order_idx').on(table.orderId),
    index('dispatch_offers_rider_status_idx').on(table.riderId, table.status),
  ]
);

export const paymentEvents = pgTable('payment_events', {
  id: text('id').primaryKey(), // webhook event ID for idempotency
  orderId: uuid('order_id').references(() => orders.id).notNull(),
  type: text('type').notNull(),
  amount: integer('amount').notNull(),
  processedAt: timestamp('processed_at').defaultNow().notNull(),
});
