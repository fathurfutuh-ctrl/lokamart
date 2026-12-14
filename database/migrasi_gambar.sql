-- Untuk database yang SUDAH dibuat sebelumnya. Jalankan SEKALI saja.
-- mysql -u root -p lokamart < database/migrasi_gambar.sql
ALTER TABLE users ADD COLUMN avatar VARCHAR(255) NULL;
ALTER TABLE products ADD COLUMN image VARCHAR(255) NULL;
