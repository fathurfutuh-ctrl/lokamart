-- Untuk database yang SUDAH dibuat sebelumnya. Jalankan SEKALI saja.
-- mysql -u root -p lokamart < database/migrasi_stok.sql
ALTER TABLE products ADD COLUMN stock INT NOT NULL DEFAULT 0;
-- Produk yang sudah ada diberi stok awal 20 supaya tetap bisa dibeli.
-- Atur ulang sesuai kondisi sebenarnya lewat Kelola Produk.
UPDATE products SET stock = 20;
