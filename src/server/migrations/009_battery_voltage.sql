-- 009_battery_voltage.sql: Store exact battery voltage (e.g. 4.244 V) alongside percentage
ALTER TABLE readings ADD COLUMN IF NOT EXISTS battery_v DOUBLE PRECISION;
