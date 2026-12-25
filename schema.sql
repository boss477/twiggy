DROP TABLE IF EXISTS chat_messages;
DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS confirmations;
DROP TABLE IF EXISTS cart_items;
DROP TABLE IF EXISTS group_members;
DROP TABLE IF EXISTS order_groups;
DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS dishes;
DROP TABLE IF EXISTS restaurants;

CREATE TABLE restaurants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, cuisine TEXT NOT NULL,
  description TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, rating REAL NOT NULL,
  open_hours TEXT NOT NULL, is_open INTEGER NOT NULL, price_band INTEGER NOT NULL
);
CREATE INDEX idx_restaurants_city ON restaurants(city);

CREATE TABLE dishes (
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id), name TEXT NOT NULL,
  veg_type TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')), jain_friendly INTEGER NOT NULL,
  spice_level INTEGER NOT NULL, allergens TEXT NOT NULL, -- JSON array
  price INTEGER NOT NULL, prep_minutes INTEGER NOT NULL, rating REAL NOT NULL
);
CREATE INDEX idx_dishes_restaurant ON dishes(restaurant_id);

CREATE TABLE users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE, password_hash TEXT, -- both NULL for eval users
  diet TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens TEXT NOT NULL, -- JSON array
  city TEXT NOT NULL, address TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL,
  budget INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE sessions ( -- only the SHA-256 of a token is stored
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL
);

CREATE TABLE cart_items (
  user_id TEXT NOT NULL REFERENCES users(id), dish_id TEXT NOT NULL REFERENCES dishes(id),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 50), PRIMARY KEY (user_id, dish_id)
);
CREATE TABLE order_groups ( -- the code in the shared link is the only way in
  code TEXT PRIMARY KEY, host_id TEXT NOT NULL UNIQUE REFERENCES users(id)
);
CREATE TABLE group_members ( -- includes the host. A user is in at most one group
  user_id TEXT PRIMARY KEY REFERENCES users(id), code TEXT NOT NULL REFERENCES order_groups(code), name TEXT NOT NULL
);
CREATE INDEX idx_group_members_code ON group_members(code);
CREATE TABLE confirmations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  cart_snapshot TEXT NOT NULL, total INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, asked_again_at INTEGER, used_at INTEGER
);
CREATE TABLE orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  confirmation_id TEXT NOT NULL UNIQUE REFERENCES confirmations(id), -- one order per confirmation
  total INTEGER NOT NULL, address TEXT NOT NULL, eta_minutes INTEGER NOT NULL,
  placed_at INTEGER NOT NULL, cancelled_at INTEGER
);
CREATE INDEX idx_orders_user ON orders(user_id, placed_at);
CREATE TABLE order_items (
  order_id TEXT NOT NULL REFERENCES orders(id), dish_id TEXT NOT NULL REFERENCES dishes(id),
  name TEXT NOT NULL, price INTEGER NOT NULL, quantity INTEGER NOT NULL, PRIMARY KEY (order_id, dish_id)
);

CREATE TABLE chat_messages ( -- Genie's memory of the conversation, one row per LLM message
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id),
  message TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX idx_chat_user ON chat_messages(user_id, id);
