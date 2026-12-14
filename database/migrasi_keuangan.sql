-- Untuk database yang SUDAH dibuat sebelumnya. Aman dijalankan ulang.
-- mysql -u root -p lokamart < database/migrasi_keuangan.sql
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

-- Catat otomatis pesanan lama yang sudah dibayar (uang keluar pembeli)
INSERT IGNORE INTO transactions(user_id,type,amount,category,description,entry_date,source,order_id)
SELECT o.user_id,'keluar',o.total,'Belanja',CONCAT('Pesanan ',o.code,' di ',s.name),DATE(o.created_at),'pesanan',o.id
FROM orders o JOIN shops s ON s.id=o.shop_id WHERE o.status<>'menunggu_pembayaran';

-- Catat otomatis pesanan lama yang sudah dibayar (uang masuk penjual)
INSERT IGNORE INTO transactions(user_id,type,amount,category,description,entry_date,source,order_id)
SELECT s.owner_id,'masuk',o.subtotal-o.discount,'Penjualan',CONCAT('Penjualan pesanan ',o.code),DATE(o.created_at),'pesanan',o.id
FROM orders o JOIN shops s ON s.id=o.shop_id WHERE o.status<>'menunggu_pembayaran';
