-- The buyer's own estimate of an order's size: words to read and write in all.
ALTER TABLE service_orders ADD COLUMN estimate_words INTEGER;
