-- Twiggy schema. Safe to run repeatedly.
-- Rules the database itself guarantees, whatever the application does:
--   * every cart, confirmation and order belongs to exactly one user
--   * a cart holds dishes from one restaurant only            (composite foreign keys)
--   * a confirmation buys at most one order                   (orders.confirmation_id UNIQUE)
--   * one version of a cart buys at most one order            (orders UNIQUE (user_id, cart_rev))

CREATE TABLE IF NOT EXISTS restaurants (
  id          text PRIMARY KEY CHECK (id ~ '^R[0-9]{3}$'),
  name        text NOT NULL,
  city        text NOT NULL,
  cuisine     text NOT NULL,
  description text NOT NULL,             -- UNTRUSTED restaurant-written text; never sent to a client or model
  lat         double precision NOT NULL,
  lng         double precision NOT NULL,
  rating      real NOT NULL CHECK (rating BETWEEN 0 AND 5),
  open_hours  text NOT NULL,
  is_open     boolean NOT NULL,
  price_band  smallint NOT NULL CHECK (price_band BETWEEN 1 AND 4)
);

CREATE TABLE IF NOT EXISTS dishes (
  id            text PRIMARY KEY CHECK (id ~ '^D[0-9]{4}$'),
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  name          text NOT NULL,           -- not unique: 739 names repeat inside one restaurant, so always use ids
  veg_type      text NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly boolean NOT NULL,
  spice_level   smallint NOT NULL CHECK (spice_level BETWEEN 0 AND 5),  -- the data starts at 0, not 1
  allergens     text[] NOT NULL,
  price         integer NOT NULL CHECK (price > 0),
  prep_minutes  smallint NOT NULL CHECK (prep_minutes > 0),
  rating        real NOT NULL,
  CHECK (NOT jain_friendly OR veg_type = 'veg'),
  UNIQUE (id, restaurant_id)
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes (restaurant_id);

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          text NOT NULL CHECK (kind IN ('web','guest','eval')),
  email         text UNIQUE CHECK (email = lower(email)),
  password_hash text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'web' OR (email IS NOT NULL AND password_hash IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS profiles (
  user_id         uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name            text NOT NULL,
  diet            text NOT NULL CHECK (diet IN ('veg','eggetarian','jain','nonveg')),
  allergens       text[] NOT NULL DEFAULT '{}',
  other_allergies text[] NOT NULL DEFAULT '{}',
  city            text NOT NULL,
  address         text,
  lat             double precision NOT NULL,
  lng             double precision NOT NULL,
  location_exact  boolean NOT NULL DEFAULT false,
  budget          integer CHECK (budget > 0),
  version         integer NOT NULL DEFAULT 1     -- bumps on every edit; invalidates pending previews
);

-- Only SHA-256 digests are stored. A leaked table cannot be used to sign in.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE TABLE IF NOT EXISTS api_tokens (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS api_tokens_user ON api_tokens (user_id);

CREATE TABLE IF NOT EXISTS carts (
  user_id         uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id   text REFERENCES restaurants(id),
  rev             integer NOT NULL DEFAULT 1,    -- bumps on every change
  -- What the user said while ordering. These can only narrow the profile, and changing any of them bumps rev,
  -- so a preview made before "I'm allergic to peanuts" or "keep it under 100" can no longer be placed.
  avoid_allergens text[] NOT NULL DEFAULT '{}',
  diet            text CHECK (diet IN ('veg', 'eggetarian', 'jain')),
  max_total       integer,
  max_eta_minutes integer,
  -- "My son has an allergy", and we do not know to what yet. No chat and no assistant can order until that is answered.
  allergy_unclear boolean NOT NULL DEFAULT false,
  rules_at        timestamptz NOT NULL DEFAULT clock_timestamp(), -- when any of these last changed
  UNIQUE (user_id, restaurant_id)
);
-- For databases created before these columns existed.
ALTER TABLE carts ADD COLUMN IF NOT EXISTS allergy_unclear boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS diet text CHECK (diet IN ('veg', 'eggetarian', 'jain')),
  ADD COLUMN IF NOT EXISTS max_total integer, ADD COLUMN IF NOT EXISTS max_eta_minutes integer,
  ADD COLUMN IF NOT EXISTS rules_at timestamptz NOT NULL DEFAULT clock_timestamp();
CREATE TABLE IF NOT EXISTS cart_items (
  user_id       uuid NOT NULL,
  restaurant_id text NOT NULL,
  dish_id       text NOT NULL,
  quantity      integer NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  added_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, dish_id),
  FOREIGN KEY (user_id, restaurant_id) REFERENCES carts (user_id, restaurant_id) ON DELETE CASCADE,
  FOREIGN KEY (dish_id, restaurant_id) REFERENCES dishes (id, restaurant_id)
);

CREATE TABLE IF NOT EXISTS confirmations (
  id_hash         text PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_rev        integer NOT NULL,
  profile_version integer NOT NULL,
  restaurant_id   text NOT NULL REFERENCES restaurants(id),
  lines           jsonb NOT NULL,                -- exactly what the user was shown
  total           integer NOT NULL CHECK (total > 0),
  deliver_to      text NOT NULL,
  eta_minutes     integer NOT NULL,
  ack_reasons     text[] NOT NULL DEFAULT '{}',  -- why a second confirmation is needed, if it is
  ack_hash        text,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz
);
CREATE INDEX IF NOT EXISTS confirmations_user ON confirmations (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS orders (
  id              text PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  confirmation_id text NOT NULL UNIQUE REFERENCES confirmations(id_hash),
  cart_rev        integer NOT NULL,
  restaurant_id   text NOT NULL REFERENCES restaurants(id),
  total           integer NOT NULL CHECK (total > 0),
  deliver_to      text NOT NULL,
  eta_minutes     integer NOT NULL,
  placed_at       timestamptz NOT NULL,
  schedule        integer[] NOT NULL CHECK (array_length(schedule, 1) = 4),
  cancelled_at    timestamptz,
  UNIQUE (user_id, cart_rev)
);
CREATE INDEX IF NOT EXISTS orders_user ON orders (user_id, placed_at DESC);
CREATE TABLE IF NOT EXISTS order_items (
  order_id   text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id    text NOT NULL REFERENCES dishes(id),
  name       text NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  unit_price integer NOT NULL CHECK (unit_price > 0),  -- the price paid, not today's price
  PRIMARY KEY (order_id, dish_id)
);

CREATE TABLE IF NOT EXISTS chats (
  id         uuid PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  messages   json NOT NULL DEFAULT '[]',
  state      json NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chats_user ON chats (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS rate_limits (
  key          text NOT NULL,
  window_start timestamptz NOT NULL,
  count        integer NOT NULL,
  PRIMARY KEY (key, window_start)
);
