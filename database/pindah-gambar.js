// Memindahkan gambar lama dari folder public/uploads ke database.
// Jalankan SETELAH migrasi_gambar_db.sql:  npm run pindah-gambar
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

(async () => {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1', port: +process.env.DB_PORT || 3306,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
  });
  const dir = path.join(__dirname, '..', 'public', 'uploads');
  let moved = 0, missing = 0;

  for (const [table, col] of [['users', 'avatar'], ['products', 'image']]) {
    const [rows] = await db.query(`SELECT id,${col} AS v FROM ${table} WHERE ${col} LIKE '/uploads/%'`);
    for (const r of rows) {
      const m = /^\/uploads\/([a-f0-9]{32})\.(jpg|png|webp)$/.exec(r.v);
      const file = m && path.join(dir, path.basename(r.v));
      if (m && fs.existsSync(file)) {
        await db.query('INSERT IGNORE INTO images(id,mime,data) VALUES(?,?,?)', [m[1], MIME[m[2]], fs.readFileSync(file)]);
        await db.query(`UPDATE ${table} SET ${col}=? WHERE id=?`, ['/img/' + m[1], r.id]);
        moved++;
      } else {
        await db.query(`UPDATE ${table} SET ${col}=NULL WHERE id=?`, [r.id]); // file sudah hilang: kosongkan tautan rusak
        missing++;
      }
    }
  }
  console.log(`Dipindahkan ke database: ${moved}`);
  console.log(`Gambar yang filenya sudah hilang (tautan dikosongkan, silakan upload ulang): ${missing}`);
  await db.end();
})().catch((e) => { console.error('Gagal:', e.message); process.exit(1); });
