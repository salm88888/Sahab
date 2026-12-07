import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// 1. User profiles linked to Firebase Auth UID or Admin-created Driver Accounts
export const profiles = pgTable(
  'profiles',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').notNull().unique(),
    email: text('email').notNull(),
    fullName: text('full_name').notNull(),
    phone: text('phone'),
    role: text('role').notNull().default('customer'), // 'admin' | 'driver' | 'customer'
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_profiles_role').on(table.role),
    index('idx_profiles_email').on(table.email),
  ]
);

// 1b. Admin-managed Driver Username & Password credentials (salted scrypt hashes only)
export const driverCredentials = pgTable(
  'driver_credentials',
  {
    id: serial('id').primaryKey(),
    profileId: integer('profile_id')
      .references(() => profiles.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    username: text('username').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    passwordUpdatedAt: timestamp('password_updated_at').defaultNow().notNull(),
    createdBy: integer('created_by').references(() => profiles.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_driver_credentials_username').on(table.username)]
);

// 1c. Factory-wide settings (e.g., unified price per liter across all areas)
export const factorySettings = pgTable('factory_settings', {
  id: serial('id').primaryKey(),
  settingKey: text('setting_key').notNull().unique(),
  settingValue: text('setting_value').notNull(),
  updatedBy: integer('updated_by').references(() => profiles.id),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 2. Delivery areas in Al-Wadi District, Ma'rib
export const areas = pgTable(
  'areas',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull().unique(),
    description: text('description'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_areas_active').on(table.isActive)]
);

// 3. Manual per-liter area prices (delivery included, YER)
export const areaPrices = pgTable(
  'area_prices',
  {
    id: serial('id').primaryKey(),
    areaId: integer('area_id')
      .references(() => areas.id, { onDelete: 'restrict' })
      .notNull(),
    pricePerLiter: numeric('price_per_liter', { precision: 10, scale: 2 }).notNull(),
    effectiveFrom: timestamp('effective_from').defaultNow().notNull(),
    effectiveTo: timestamp('effective_to'),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: integer('created_by').references(() => profiles.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_area_prices_area_active').on(table.areaId, table.isActive),
  ]
);

// 4. Customers
export const customers = pgTable(
  'customers',
  {
    id: serial('id').primaryKey(),
    profileId: integer('profile_id')
      .references(() => profiles.id, { onDelete: 'set null' })
      .unique(),
    fullName: text('full_name').notNull(),
    phone: text('phone').notNull(),
    areaId: integer('area_id').references(() => areas.id, { onDelete: 'restrict' }),
    detailedAddress: text('detailed_address'),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    tankCapacityLiters: integer('tank_capacity_liters').notNull().default(3000),
    manualTankLevelPercent: integer('manual_tank_level_percent'),
    lastFillDate: timestamp('last_fill_date'),
    lastDeliveredLiters: integer('last_delivered_liters'),
    reminderIntervalDays: integer('reminder_interval_days'),
    nextReminderDate: timestamp('next_reminder_date'),
    notes: text('notes'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_customers_phone').on(table.phone),
    index('idx_customers_area').on(table.areaId),
    index('idx_customers_name').on(table.fullName),
  ]
);

// 5. Special customer prices (overrides area price when active and within start/end dates)
export const customerPrices = pgTable(
  'customer_prices',
  {
    id: serial('id').primaryKey(),
    customerId: integer('customer_id')
      .references(() => customers.id, { onDelete: 'cascade' })
      .notNull(),
    pricePerLiter: numeric('price_per_liter', { precision: 10, scale: 2 }).notNull(),
    startDate: timestamp('start_date').notNull(),
    endDate: timestamp('end_date'),
    isActive: boolean('is_active').notNull().default(true),
    notes: text('notes'),
    createdBy: integer('created_by').references(() => profiles.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_customer_prices_customer_active').on(table.customerId, table.isActive),
  ]
);

// 6. Drivers
export const drivers = pgTable(
  'drivers',
  {
    id: serial('id').primaryKey(),
    profileId: integer('profile_id')
      .references(() => profiles.id, { onDelete: 'set null' })
      .unique(),
    fullName: text('full_name').notNull(),
    phone: text('phone').notNull(),
    licenseNumber: text('license_number'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_drivers_active').on(table.isActive)]
);

// 7. Tankers (Factory starts with Tanker 1 = 3,000L and Tanker 2 = 6,000L; extensible)
export const tankers = pgTable(
  'tankers',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull().unique(),
    plateNumber: text('plate_number').notNull(),
    capacityLiters: integer('capacity_liters').notNull(),
    defaultDriverId: integer('default_driver_id').references(() => drivers.id, {
      onDelete: 'set null',
    }),
    status: text('status').notNull().default('available'), // 'available' | 'on_trip' | 'maintenance'
    notes: text('notes'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_tankers_status').on(table.status)]
);

// 8. Water Orders (price snapshot locked on confirmation)
export const orders = pgTable(
  'orders',
  {
    id: serial('id').primaryKey(),
    orderNumber: text('order_number').notNull().unique(),
    clientRequestId: text('client_request_id').unique(),
    customerId: integer('customer_id')
      .references(() => customers.id, { onDelete: 'restrict' })
      .notNull(),
    areaId: integer('area_id')
      .references(() => areas.id, { onDelete: 'restrict' })
      .notNull(),
    requestedLiters: integer('requested_liters').notNull(),
    deliveredLiters: integer('delivered_liters').notNull().default(0),
    remainingLiters: integer('remaining_liters').notNull(),
    pricePerLiter: numeric('price_per_liter', { precision: 10, scale: 2 }).notNull(),
    priceSource: text('price_source').notNull().default('area_standard'), // 'customer_special' | 'area_standard'
    totalAmount: numeric('total_amount', { precision: 12, scale: 2 }).notNull(),
    paidAmount: numeric('paid_amount', { precision: 12, scale: 2 }).notNull().default('0'),
    deliveryAddress: text('delivery_address').notNull(),
    deliveryLat: doublePrecision('delivery_lat'),
    deliveryLng: doublePrecision('delivery_lng'),
    customerNotes: text('customer_notes'),
    rejectionReason: text('rejection_reason'),
    status: text('status').notNull().default('new'),
    // 'new' | 'under_review' | 'approved' | 'assigned' | 'in_transit' | 'partially_delivered' | 'delivered' | 'cancelled' | 'rejected'
    paymentMethod: text('payment_method').notNull().default('cash_on_delivery'),
    createdBy: integer('created_by').references(() => profiles.id),
    approvedBy: integer('approved_by').references(() => profiles.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_orders_customer').on(table.customerId),
    index('idx_orders_status').on(table.status),
    index('idx_orders_created_at').on(table.createdAt),
    index('idx_orders_area').on(table.areaId),
  ]
);

// 9. Delivery Trips (must be approved by Admin before driver can start)
export const trips = pgTable(
  'trips',
  {
    id: serial('id').primaryKey(),
    tripNumber: text('trip_number').notNull().unique(),
    tankerId: integer('tanker_id')
      .references(() => tankers.id, { onDelete: 'restrict' })
      .notNull(),
    driverId: integer('driver_id')
      .references(() => drivers.id, { onDelete: 'restrict' })
      .notNull(),
    assignedTotalLiters: integer('assigned_total_liters').notNull().default(0),
    deliveredTotalLiters: integer('delivered_total_liters').notNull().default(0),
    status: text('status').notNull().default('draft'), // 'draft' | 'approved' | 'in_progress' | 'completed' | 'cancelled'
    approvedBy: integer('approved_by').references(() => profiles.id),
    approvedAt: timestamp('approved_at'),
    startedAt: timestamp('started_at'),
    endedAt: timestamp('ended_at'),
    startLat: doublePrecision('start_lat'),
    startLng: doublePrecision('start_lng'),
    endLat: doublePrecision('end_lat'),
    endLng: doublePrecision('end_lng'),
    notes: text('notes'),
    createdBy: integer('created_by').references(() => profiles.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_trips_driver_status').on(table.driverId, table.status),
    index('idx_trips_tanker').on(table.tankerId),
    index('idx_trips_created_at').on(table.createdAt),
  ]
);

// 10. Trip-Orders junction (multiple orders per trip, checked against tanker capacity)
export const tripOrders = pgTable(
  'trip_orders',
  {
    id: serial('id').primaryKey(),
    tripId: integer('trip_id')
      .references(() => trips.id, { onDelete: 'cascade' })
      .notNull(),
    orderId: integer('order_id')
      .references(() => orders.id, { onDelete: 'restrict' })
      .notNull(),
    allocatedLiters: integer('allocated_liters').notNull(),
    sequenceOrder: integer('sequence_order').notNull().default(1),
    status: text('status').notNull().default('pending'), // 'pending' | 'partial' | 'completed' | 'skipped'
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_trip_orders_trip_order').on(table.tripId, table.orderId),
    index('idx_trip_orders_order').on(table.orderId),
  ]
);

// 11. Deliveries (supports partial deliveries and offline sync deduplication)
export const deliveries = pgTable(
  'deliveries',
  {
    id: serial('id').primaryKey(),
    clientEventId: text('client_event_id').unique(),
    tripId: integer('trip_id')
      .references(() => trips.id, { onDelete: 'restrict' })
      .notNull(),
    orderId: integer('order_id')
      .references(() => orders.id, { onDelete: 'restrict' })
      .notNull(),
    driverId: integer('driver_id')
      .references(() => drivers.id, { onDelete: 'restrict' })
      .notNull(),
    requestedLiters: integer('requested_liters').notNull(),
    deliveredLiters: integer('delivered_liters').notNull(),
    remainingLiters: integer('remaining_liters').notNull(),
    cashCollected: numeric('cash_collected', { precision: 12, scale: 2 })
      .notNull()
      .default('0'),
    notes: text('notes'),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    deviceRecordedAt: timestamp('device_recorded_at').notNull(),
    serverReceivedAt: timestamp('server_received_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_deliveries_trip').on(table.tripId),
    index('idx_deliveries_order').on(table.orderId),
  ]
);

// 12. Payments (Cash on Delivery, partial collections, admin-only overpayment override)
export const payments = pgTable(
  'payments',
  {
    id: serial('id').primaryKey(),
    clientEventId: text('client_event_id').unique(),
    orderId: integer('order_id')
      .references(() => orders.id, { onDelete: 'restrict' })
      .notNull(),
    tripId: integer('trip_id').references(() => trips.id, { onDelete: 'set null' }),
    driverId: integer('driver_id').references(() => drivers.id, { onDelete: 'set null' }),
    deliveryId: integer('delivery_id').references(() => deliveries.id, {
      onDelete: 'set null',
    }),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    orderTotalSnapshot: numeric('order_total_snapshot', {
      precision: 12,
      scale: 2,
    }).notNull(),
    remainingAfterPayment: numeric('remaining_after_payment', {
      precision: 12,
      scale: 2,
    }).notNull(),
    paymentMethod: text('payment_method').notNull().default('cash_on_delivery'),
    isOverpaymentAuthorized: boolean('is_overpayment_authorized').notNull().default(false),
    overpaymentReason: text('overpayment_reason'),
    collectedAt: timestamp('collected_at').notNull(),
    recordedBy: integer('recorded_by').references(() => profiles.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_payments_order').on(table.orderId),
    index('idx_payments_collected_at').on(table.collectedAt),
  ]
);

// 13. GPS Logs (deviceRecordedAt is the immutable source of truth; serverReceivedAt stored separately)
export const gpsLogs = pgTable(
  'gps_logs',
  {
    id: serial('id').primaryKey(),
    clientEventId: text('client_event_id').notNull().unique(),
    tripId: integer('trip_id')
      .references(() => trips.id, { onDelete: 'cascade' })
      .notNull(),
    driverId: integer('driver_id')
      .references(() => drivers.id, { onDelete: 'restrict' })
      .notNull(),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    speedKmh: doublePrecision('speed_kmh'),
    accuracyMeters: doublePrecision('accuracy_meters'),
    eventType: text('event_type').notNull().default('track'),
    // 'trip_start' | 'track' | 'stop_start' | 'stop_end' | 'delivery' | 'trip_end'
    stopDurationSeconds: integer('stop_duration_seconds'),
    sequenceNumber: integer('sequence_number'),
    deviceRecordedAt: timestamp('device_recorded_at').notNull(),
    serverReceivedAt: timestamp('server_received_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_gps_logs_trip_time').on(table.tripId, table.deviceRecordedAt),
    index('idx_gps_logs_trip_seq_time').on(
      table.tripId,
      table.sequenceNumber,
      table.deviceRecordedAt
    ),
    index('idx_gps_logs_driver').on(table.driverId),
  ]
);

// 14. Expenses (Factory & Trips)
export const expenses = pgTable(
  'expenses',
  {
    id: serial('id').primaryKey(),
    expenseType: text('expense_type').notNull(), // 'fuel' | 'maintenance' | 'wages' | 'operational' | 'other'
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    expenseDate: text('expense_date').notNull(), // YYYY-MM-DD
    description: text('description').notNull(),
    tankerId: integer('tanker_id').references(() => tankers.id, { onDelete: 'set null' }),
    tripId: integer('trip_id').references(() => trips.id, { onDelete: 'set null' }),
    recordedBy: integer('recorded_by')
      .references(() => profiles.id, { onDelete: 'restrict' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_expenses_date').on(table.expenseDate),
    index('idx_expenses_type').on(table.expenseType),
  ]
);

// 15. Notifications
export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    recipientProfileId: integer('recipient_profile_id')
      .references(() => profiles.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    type: text('type').notNull().default('system'),
    referenceType: text('reference_type'),
    referenceId: integer('reference_id'),
    isRead: boolean('is_read').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_notifications_recipient_read').on(table.recipientProfileId, table.isRead),
  ]
);

// 16. Audit Logs (Sensitive financial & administrative changes)
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorProfileId: integer('actor_profile_id').references(() => profiles.id),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: integer('entity_id'),
    oldValue: jsonb('old_value'),
    newValue: jsonb('new_value'),
    reason: text('reason'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_audit_logs_entity').on(table.entityType, table.entityId),
    index('idx_audit_logs_created_at').on(table.createdAt),
  ]
);

// Relations
export const areasRelations = relations(areas, ({ many }) => ({
  prices: many(areaPrices),
  customers: many(customers),
  orders: many(orders),
}));

export const customersRelations = relations(customers, ({ one, many }) => ({
  profile: one(profiles, { fields: [customers.profileId], references: [profiles.id] }),
  area: one(areas, { fields: [customers.areaId], references: [areas.id] }),
  specialPrices: many(customerPrices),
  orders: many(orders),
}));

export const driversRelations = relations(drivers, ({ one, many }) => ({
  profile: one(profiles, { fields: [drivers.profileId], references: [profiles.id] }),
  trips: many(trips),
}));

export const tankersRelations = relations(tankers, ({ one, many }) => ({
  defaultDriver: one(drivers, {
    fields: [tankers.defaultDriverId],
    references: [drivers.id],
  }),
  trips: many(trips),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
  customer: one(customers, { fields: [orders.customerId], references: [customers.id] }),
  area: one(areas, { fields: [orders.areaId], references: [areas.id] }),
  tripOrders: many(tripOrders),
  deliveries: many(deliveries),
  payments: many(payments),
}));

export const tripsRelations = relations(trips, ({ one, many }) => ({
  tanker: one(tankers, { fields: [trips.tankerId], references: [tankers.id] }),
  driver: one(drivers, { fields: [trips.driverId], references: [drivers.id] }),
  tripOrders: many(tripOrders),
  deliveries: many(deliveries),
  gpsLogs: many(gpsLogs),
}));
