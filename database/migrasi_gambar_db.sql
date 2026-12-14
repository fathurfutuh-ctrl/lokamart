-- Untuk database yang SUDAH dibuat sebelumnya. Aman dijalankan ulang.
-- mysql -u root -p lokamart < database/migrasi_gambar_db.sql
CREATE TABLE IF NOT EXISTS images (
  id CHAR(32) PRIMARY KEY,
  mime VARCHAR(20) NOT NULL,
  data MEDIUMBLOB NOT NULL,
  owner_id INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
);
