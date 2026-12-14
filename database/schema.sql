-- Jalankan: mysql -u root -p < database/schema.sql
CREATE DATABASE IF NOT EXISTS lokamart CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE lokamart;

CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(120) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  address VARCHAR(255) NOT NULL DEFAULT '',
  role ENUM('konsumen','umkm') NOT NULL DEFAULT 'konsumen',
  avatar VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS shops (
  id INT AUTO_INCREMENT PRIMARY KEY,
  owner_id INT NOT NULL UNIQUE,
  name VARCHAR(100) NOT NULL,
  address VARCHAR(255) NOT NULL DEFAULT '',
  distance_km DECIMAL(4,1) NOT NULL DEFAULT 1.0,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS products (
  id INT AUTO_INCREMENT PRIMARY KEY,
  shop_id INT NOT NULL,
  name VARCHAR(120) NOT NULL,
  price INT NOT NULL,
  category ENUM('Makanan','Minuman','Kerajinan','Lainnya') NOT NULL DEFAULT 'Makanan',
  description TEXT,
  image VARCHAR(255) NULL,
  stock INT NOT NULL DEFAULT 0,
  active TINYINT(1) NOT NULL DEFAULT 1,
  FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE,
  INDEX (category), INDEX (name)
);

CREATE TABLE IF NOT EXISTS reviews (
  id INT AUTO_INCREMENT PRIMARY KEY,
  product_id INT NOT NULL,
  user_id INT NOT NULL,
  rating TINYINT NOT NULL,
  comment VARCHAR(255),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS favorites (
  user_id INT NOT NULL,
  product_id INT NOT NULL,
  PRIMARY KEY (user_id, product_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id INT NOT NULL,
  product_id INT NOT NULL,
  qty INT NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, product_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS vouchers (
  code VARCHAR(30) PRIMARY KEY,
  discount INT NOT NULL,
  min_purchase INT NOT NULL DEFAULT 0,
  active TINYINT(1) NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS orders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(20) UNIQUE,
  user_id INT NOT NULL,
  shop_id INT NOT NULL,
  subtotal INT NOT NULL,
  shipping INT NOT NULL DEFAULT 10000,
  discount INT NOT NULL DEFAULT 0,
  total INT NOT NULL,
  voucher_code VARCHAR(30),
  payment_method VARCHAR(30) NOT NULL DEFAULT 'QRIS',
  address VARCHAR(255) NOT NULL,
  status ENUM('menunggu_pembayaran','diproses','dikirim','selesai','dibatalkan') NOT NULL DEFAULT 'menunggu_pembayaran',
  cancelled_by ENUM('konsumen','umkm') NULL,
  cancel_reason VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (shop_id) REFERENCES shops(id)
);

CREATE TABLE IF NOT EXISTS order_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  product_id INT,
  product_name VARCHAR(120) NOT NULL,
  price INT NOT NULL,
  qty INT NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
);

-- Catatan keuangan (uang masuk/keluar) konsumen & UMKM
CREATE TABLE IF NOT EXISTS transactions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  type ENUM('masuk','keluar') NOT NULL,
  amount INT NOT NULL,
  category VARCHAR(40) NOT NULL,
  description VARCHAR(255) NOT NULL DEFAULT '',
  entry_date DATE NOT NULL,
  source ENUM('manual','pesanan','stok') NOT NULL DEFAULT 'manual',
  order_id INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  UNIQUE KEY uq_order_entry (order_id, user_id, type),
  INDEX idx_user_date (user_id, entry_date)
);

-- Gambar (foto profil & produk) disimpan di database
CREATE TABLE IF NOT EXISTS images (
  id CHAR(32) PRIMARY KEY,
  mime VARCHAR(20) NOT NULL,
  data MEDIUMBLOB NOT NULL,
  owner_id INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
);
