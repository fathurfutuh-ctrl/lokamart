-- Untuk database yang SUDAH dibuat sebelumnya. Jalankan SEKALI saja.
-- mysql -u root -p lokamart < database/migrasi_pembatalan.sql
ALTER TABLE orders
  MODIFY status ENUM('menunggu_pembayaran','diproses','dikirim','selesai','dibatalkan') NOT NULL DEFAULT 'menunggu_pembayaran',
  ADD COLUMN cancelled_by ENUM('konsumen','umkm') NULL,
  ADD COLUMN cancel_reason VARCHAR(255) NULL;
